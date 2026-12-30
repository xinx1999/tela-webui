from __future__ import annotations

import math
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from webui.base.core import (
    APP_ROOT,
    WATERMARK_POSITION_LABELS,
    ApiError,
    all_origin_output_dirs,
    settings_output_root,
    strip_ansi,
    utc_now,
    write_json_atomic,
)
from webui.engine import memory_guard
from webui.engine.commands import _color_match_source
from webui.engine.tela_hud import (
    TelaHudParser,
    should_replace_hud_frame,
    split_hud_row,
)
from webui.engine.tela_runtime import prepare_tela_command
from webui.models.media import (
    color_match_image,
)
from webui.models.models import tela_environment
from webui.models.refmods import make_refmod_thumbnail
from webui.server_parts.jobs.completion import (
    completion_marker_path,
    remove_completion_marker,
    write_completion_marker,
)
from webui.workspaces.jobs_data import (
    _query_gpu_memory_used_mb,
    public_job,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class JobRunnerMixin:
    """worker 执行循环、取消/删除、宿主内存守护与关停。"""

    _SHOT_POSITION_RE = re.compile(
        r"(?:→\s*shot_(\d+)_(\d+)\b|\bshot\s+i=(\d+)/(\d+)\b)",
        re.IGNORECASE,
    )

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        process: subprocess.Popen[str] | None = None
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if job["status"] == "queued":
                job["status"] = "canceled"
                job["error"] = "任务在开始前已取消。"
                job["finished_at"] = utc_now()
                self._append_log(job, "[canceled] 任务已取消")
                self._persist()
                return public_job(job)
            if job["status"] != "running":
                raise ApiError("该任务当前无法取消。", 409)
            job["cancel_requested"] = True
            if self.current_id == job_id:
                process = self.current_process
            self._append_log(job, "[cancel] 正在停止 Tela 进程…")
        if process is not None and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass
            kill_timer = threading.Timer(3.0, self._force_kill, args=(process,))
            kill_timer.daemon = True
            kill_timer.start()
        return self.get_job(job_id)

    def delete_job(self, job_id: str) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if job["status"] in {"queued", "running"} or self.current_id == job_id:
                raise ApiError("任务正在排队或运行中，请先停止后再删除。", 409)
            self.jobs.pop(job_id, None)
            candidates = [job.get("log_path")]
            if job.get("delete_output", True):
                candidates.append(job.get("output_path"))
            output_path = job.get("output_path")
            if output_path and job.get("delete_output", True):
                candidates.append(str(Path(output_path).with_suffix(".meta.json")))
                candidates.append(str(completion_marker_path(job)))
                candidates.append(
                    str(Path(output_path).with_name(f"{Path(output_path).stem}.storyboard.json"))
                )
            storyboard_path = (job.get("params") or {}).get("storyboard_path")
            if storyboard_path:
                candidates.append(str(storyboard_path))
            stage1_saved = (job.get("params") or {}).get("stage1_saved")
            if stage1_saved:
                candidates.append(str(stage1_saved))
            latent_path = (job.get("params") or {}).get("latent_path")
            if latent_path:
                candidates.append(str(latent_path))
            settings = self.settings_store.snapshot()
            allowed_roots = [
                path.resolve()
                for path in all_origin_output_dirs(settings_output_root(settings))
            ]
            removed: list[str] = []
            for raw in candidates:
                if not raw:
                    continue
                path = Path(raw)
                try:
                    resolved = path.resolve()
                    if not any(
                        resolved == root or root in resolved.parents
                        for root in allowed_roots
                    ):
                        continue
                    if resolved.is_file():
                        resolved.unlink()
                        removed.append(str(path))
                except (OSError, RuntimeError):
                    pass
            self._persist()
        return {"ok": True, "id": job_id, "removed": removed}

    @staticmethod
    def _force_kill(process: subprocess.Popen[str]) -> None:
        try:
            if process.poll() is None:
                process.kill()
        except OSError:
            pass

    def _track_shot_position(self, job: dict[str, Any], text: str) -> bool:
        """Update the 1-based storyboard shot index parsed from Tela output."""
        match = self._SHOT_POSITION_RE.search(str(text or ""))
        if not match:
            return False
        index = int(match.group(1) or match.group(3))
        total = int(match.group(2) or match.group(4))
        if total <= 1 or index <= 0:
            return False
        job["_shot_index"] = min(index, total)
        job["_shot_total"] = total
        return True

    def _wait_for_host_memory(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        stage: dict[str, Any],
    ) -> bool:
        """Wait until host headroom covers the decode stage; True if canceled.

        Tela only checks ``os::require_host_ram()`` after sampling, right
        before the VAE decode, and aborts with "needs X GiB host RAM, but
        only Y GiB headroom".  Waiting here mirrors that formula so other
        programs can release memory instead of losing the whole run.
        """
        if str(stage.get("role") or "generate") != "generate":
            return False
        need = memory_guard.decode_need_bytes_for_job(job.get("params") or {})
        if need <= 0:
            return False
        # Mirror the exact flag baked into this stage's command so the guard
        # and the engine agree on the budget clamp even if settings changed
        # between queueing and launching the render.
        budget = ""
        stage_command = stage.get("command") or []
        if "--ram-budget" in stage_command:
            index = stage_command.index("--ram-budget")
            if index + 1 < len(stage_command):
                budget = str(stage_command[index + 1])
        required = memory_guard.required_headroom_bytes(need)
        deadline = time.monotonic() + memory_guard.wait_timeout_seconds()
        poll_seconds = 3.0
        first_wait_logged = False
        cleanup_done = False
        while True:
            if self.stop_event.is_set() or job.get("cancel_requested"):
                return True
            snapshot = memory_guard.host_memory_snapshot(budget)
            if snapshot is None:
                # 读不到系统内存时交给 Tela 自己判定，不阻塞渲染。
                return False
            if snapshot.headroom_bytes >= required:
                # 与实时守护同一判定：只有余量进入“接近安全线”区间才预先清理；
                # 余量充足时什么都不做，避免无意义的缺页与缓存清空。
                if (
                    not first_wait_logged
                    and memory_guard.auto_cleanup_enabled(settings.get("ram_auto_clean", True))
                    and snapshot.headroom_bytes
                    < required + memory_guard.CLEAN_TRIGGER_MARGIN_BYTES
                ):
                    before_clean = snapshot
                    notes = _server_module().auto_cleanup_for_memory(
                        settings,
                        exclude_pids={int(job["pid"])} if job.get("pid") else None,
                        include_diagnostics=True,
                    )
                    if notes:
                        refreshed = memory_guard.host_memory_snapshot(budget)
                        if refreshed is not None:
                            snapshot = refreshed
                        with self.lock:
                            self._append_log(
                                job,
                                "[mem] 渲染前可用物理内存偏低（"
                                f"{memory_guard.gib_text(before_clean.physical_available_bytes)}），"
                                "已预先清理：" + "；".join(notes)
                                + f"；清理后可用物理 {memory_guard.gib_text(snapshot.physical_available_bytes)}，"
                                f"余量 {memory_guard.gib_text(snapshot.headroom_bytes)}。",
                            )
                            self._emit_progress(job, force=True)
                with self.lock:
                    if job.get("cancel_requested") or self.stop_event.is_set():
                        return True
                    line = (
                        memory_guard.describe_recovered(snapshot, need)
                        if first_wait_logged
                        else memory_guard.describe_ready(snapshot, need)
                    )
                    self._append_log(job, line)
                    if first_wait_logged:
                        job["hud_status"] = ""
                    self._emit_progress(job, force=True)
                return False
            if not cleanup_done:
                cleanup_done = True
                if memory_guard.auto_cleanup_enabled(settings.get("ram_auto_clean", True)):
                    notes = _server_module().auto_cleanup_for_memory(
                        settings,
                        exclude_pids={int(job["pid"])} if job.get("pid") else None,
                        include_diagnostics=True,
                        deep_emergency=True,
                    )
                    if notes:
                        with self.lock:
                            self._append_log(job, memory_guard.describe_cleanup(notes))
                            self._emit_progress(job, force=True)
                        refreshed = memory_guard.host_memory_snapshot(budget)
                        if refreshed is not None:
                            snapshot = refreshed
                            if snapshot.headroom_bytes >= required:
                                with self.lock:
                                    self._append_log(
                                        job,
                                        memory_guard.describe_recovered(snapshot, need),
                                    )
                                    self._emit_progress(job, force=True)
                                return False
                    elif not first_wait_logged:
                        with self.lock:
                            self._append_log(job, memory_guard.describe_cleanup([]))
            remaining = deadline - time.monotonic()
            if not first_wait_logged:
                first_wait_logged = True
                with self.lock:
                    self._append_log(
                        job,
                        memory_guard.describe_waiting(
                            snapshot, need, required, max(0, int(remaining))
                        ),
                    )
                    job["hud_status"] = "等待主机内存释放…"
                    self._emit_progress(job, force=True)
            if remaining <= 0:
                with self.lock:
                    self._append_log(
                        job, memory_guard.describe_timeout(snapshot, need, required)
                    )
                    job["hud_status"] = ""
                    self._emit_progress(job, force=True)
                return False
            wake = time.monotonic() + min(poll_seconds, max(0.2, remaining))
            while time.monotonic() < wake:
                if self.stop_event.is_set() or job.get("cancel_requested"):
                    return True
                time.sleep(0.25)

    def _watch_render_host_memory(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        stage: dict[str, Any],
        need: int,
        stop_event: threading.Event,
        *,
        sampling_done: threading.Event | None = None,
        interval: float = 1.5,
    ) -> None:
        """Real-time host memory guard while Tela samples and decodes.

        Polls every 0.5-2s (instead of a coarse 15s tick) so cleanup lands
        *while* memory is collapsing:
        * pre-warning (``required + 1 GiB``) -> light proactive tidy (max 3);
        * danger (``< required``) -> emergency tidy at most every 2s (max 12),
          including kernel ``MemoryEmptyWorkingSets`` + full standby purge when
          WebUI runs elevated, matching a PC manager's cleanup button;
        * ``sampling_done`` -> forced emergency pass right before decode.
        """
        required = memory_guard.required_headroom_bytes(need)
        pre_warn_line = required + memory_guard.CLEAN_TRIGGER_MARGIN_BYTES
        budget = ""
        stage_command = stage.get("command") or []
        if "--ram-budget" in stage_command:
            index = stage_command.index("--ram-budget")
            if index + 1 < len(stage_command):
                budget = str(stage_command[index + 1])
        warned = False
        pre_warned = False
        decode_cleaned = False
        danger_passes = 0
        pre_passes = 0
        last_cleanup_at = 0.0
        min_danger_interval = 2.0
        min_pre_interval = 10.0
        max_danger_passes = 12
        max_pre_passes = 3
        poll_s = max(0.5, min(float(interval), 2.0))

        def log(line: str) -> None:
            with self.lock:
                self._append_log(job, line)
                self._emit_progress(job, force=True)

        def cleanup_notes(*, force: bool = False, tier: str = "danger") -> list[str]:
            nonlocal danger_passes, pre_passes, last_cleanup_at
            if not memory_guard.auto_cleanup_enabled(settings.get("ram_auto_clean", True)):
                return []
            now = time.monotonic()
            if tier == "pre":
                if pre_passes >= max_pre_passes and not force:
                    return []
                if not force and now - last_cleanup_at < min_pre_interval:
                    return []
                pre_passes += 1
            else:
                if danger_passes >= max_danger_passes and not force:
                    return []
                if not force and now - last_cleanup_at < min_danger_interval:
                    return []
                danger_passes += 1
            last_cleanup_at = now
            return _server_module().auto_cleanup_for_memory(
                settings,
                exclude_pids={int(job["pid"])} if job.get("pid") else None,
                include_diagnostics=True,
                deep_emergency=(tier == "danger"),
            )

        while not stop_event.is_set():
            triggered = False
            wait_until = time.monotonic() + poll_s
            while not stop_event.is_set():
                remaining = wait_until - time.monotonic()
                if remaining <= 0:
                    break
                if sampling_done is not None and not decode_cleaned:
                    if sampling_done.wait(min(0.2, remaining)):
                        triggered = True
                        break
                elif stop_event.wait(min(0.2, remaining)):
                    return
            if stop_event.is_set():
                return
            snapshot = memory_guard.host_memory_snapshot(budget)
            if snapshot is None:
                return

            # 采样刚结束（进入最终步 / decode 阶段）：只在余量不够时兜底清理；
            # 余量充足就跳过，避免白白清空 Tela 工作集导致解码缺页变慢。
            if triggered and not decode_cleaned:
                decode_cleaned = True
                before = snapshot
                if snapshot.headroom_bytes >= required + memory_guard.CLEAN_TRIGGER_MARGIN_BYTES:
                    log(
                        "[mem] 实时清理（解码前）：当前余量 "
                        f"{memory_guard.gib_text(snapshot.headroom_bytes)} 已高于安全线 "
                        f"{memory_guard.mib_text(required)}（解码需 {memory_guard.mib_text(need)}），"
                        "无需清理，直接进入解码。"
                    )
                    continue
                tier = "danger" if snapshot.headroom_bytes < required else "pre"
                notes = cleanup_notes(force=True, tier=tier)
                refreshed = memory_guard.host_memory_snapshot(budget)
                if refreshed is not None:
                    snapshot = refreshed
                if snapshot.headroom_bytes < required and tier != "danger":
                    # 轻度整理仍未过线，升级为内核级紧急清理。
                    notes = notes + cleanup_notes(force=True, tier="danger")
                    refreshed = memory_guard.host_memory_snapshot(budget)
                    if refreshed is not None:
                        snapshot = refreshed
                delta = (
                    f"可用物理 {memory_guard.gib_text(before.physical_available_bytes)} → "
                    f"{memory_guard.gib_text(snapshot.physical_available_bytes)}"
                )
                if snapshot.headroom_bytes >= required:
                    detail = "；".join(notes) if notes else "无可清理项"
                    log(
                        "[mem] 实时清理（解码前）："
                        f"{detail}；{delta}，当前余量 {memory_guard.gib_text(snapshot.headroom_bytes)}，"
                        f"满足解码安全线 {memory_guard.mib_text(required)}（解码需 {memory_guard.mib_text(need)}）。"
                    )
                else:
                    detail = (
                        "已自动清理：" + "；".join(notes)
                        if notes
                        else "无可清理项（自动清理未开启或无占用可释放）"
                    )
                    log(
                        "[mem] 实时清理（解码前）仍不足："
                        f"{detail}；{delta}，余量 {memory_guard.gib_text(snapshot.headroom_bytes)} "
                        f"< 安全线 {memory_guard.mib_text(required)}（解码需 {memory_guard.mib_text(need)}）。"
                        "请立即关闭浏览器、本地 LLM 等占内存程序释放物理内存。"
                    )
                    warned = True
                continue

            headroom = snapshot.headroom_bytes
            if headroom >= pre_warn_line:
                prev_warned = warned
                warned = False
                pre_warned = False
                if prev_warned:
                    log(
                        "[mem] 内存余量已回到安全区间："
                        f"{memory_guard.gib_text(headroom)}，实时守护继续。"
                    )
                continue

            if headroom < required:
                notes = cleanup_notes(tier="danger")
                refreshed = memory_guard.host_memory_snapshot(budget)
                if refreshed is not None:
                    snapshot = refreshed
                if snapshot.headroom_bytes >= required:
                    if notes or not warned:
                        log(
                            "[mem] 实时清理（紧急）：已自动清理："
                            + ("；".join(notes) if notes else "无额外可清理项")
                            + f"；当前余量恢复至 {memory_guard.gib_text(snapshot.headroom_bytes)}，继续守护。"
                        )
                    warned = False
                    continue
                if warned:
                    continue
                warned = True
                suffix = ("已自动清理：" + "；".join(notes) + "。") if notes else ""
                log(
                    "[mem] 警告：渲染过程中主机内存余量降至 "
                    f"{memory_guard.gib_text(snapshot.headroom_bytes)}"
                    f"（可用物理 {memory_guard.gib_text(snapshot.physical_available_bytes)}），低于解码安全线 "
                    f"{memory_guard.mib_text(required)}（解码需 {memory_guard.mib_text(need)}）。"
                    f"{suffix}Tela 采样结束后可能在 VAE 解码阶段失败；"
                    "实时守护会继续整理，请立即关闭浏览器、本地 LLM 等占内存程序释放物理内存。"
                )
                continue

            # 预警区：required <= headroom < required + 1 GiB，提前轻量整理。
            notes = cleanup_notes(tier="pre")
            if notes:
                refreshed = memory_guard.host_memory_snapshot(budget)
                if refreshed is not None:
                    snapshot = refreshed
                if not pre_warned:
                    pre_warned = True
                    state = (
                        "，已低于安全线，继续守护"
                        if snapshot.headroom_bytes < required
                        else ""
                    )
                    log(
                        "[mem] 实时清理（预警）："
                        + "；".join(notes)
                        + f"；当前余量 {memory_guard.gib_text(snapshot.headroom_bytes)}{state}。"
                    )

    def _run_tela_stage(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        stage: dict[str, Any],
    ) -> tuple[int, str, bool]:
        """Run one Tela command stage and stream its HUD into the job."""
        if self._wait_for_host_memory(job, settings, stage):
            return 1, "", True
        command = list(stage["command"])
        prepared = prepare_tela_command(command)
        command = prepared.arguments
        if prepared.warnings:
            with self.lock:
                for warning in prepared.warnings:
                    self._append_log(job, f"[compat] {warning}")
        process = subprocess.Popen(
            command,
            cwd=str(APP_ROOT),
            env=tela_environment(settings),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        with self.lock:
            self.current_process = process
            self.current_id = job["id"]
            job["pid"] = process.pid
            self._persist()
        logged_hud_keys: set[str] = set()
        sampling_done = threading.Event()

        def mark_sampling_done(text: str) -> None:
            if not sampling_done.is_set() and _server_module()._hud_marks_sampling_done(text):
                sampling_done.set()

        def hud_log_key(text: str) -> str:
            match = re.search(r"\b(step|done)\s+\d+\s*/\s*\d+\b", text, re.IGNORECASE)
            if match:
                return match.group(0).lower()
            match = re.search(r"\b(encode|decode|calibrate|vram|compute)\b", text, re.IGNORECASE)
            if match:
                return match.group(1).lower()
            return text.split("(")[0].strip()[:80]

        def on_hud(rows: list[str]) -> None:
            pictures: list[str] = []
            texts: list[str] = []
            for row in rows:
                picture, text = split_hud_row(row)
                pictures.append(picture)
                plain = strip_ansi(text).replace("▀", "").strip()
                if plain:
                    texts.append(plain)
                    mark_sampling_done(plain)
            with self.lock:
                if should_replace_hud_frame(job.get("hud_lines"), pictures):
                    job["hud_lines"] = pictures
                self._update_hud_progress(job, texts)
                for text in texts:
                    key = hud_log_key(text)
                    if key not in logged_hud_keys and len(logged_hud_keys) < 200:
                        logged_hud_keys.add(key)
                        self._append_log(job, f"[hud] {text}")
                if pictures or texts:
                    self._emit_progress(job)

        def on_hud_status(raw: str) -> None:
            plain = strip_ansi(raw).strip()[:200]
            mark_sampling_done(plain)
            with self.lock:
                job["hud_status"] = plain
                if plain:
                    self._update_progress(job, plain)
                self._emit_progress(job)

        def on_hud_log(raw: str) -> None:
            line = strip_ansi(raw).strip()
            if not line:
                return
            mark_sampling_done(line)
            with self.lock:
                self._append_log(job, line)
                self._update_progress(job, line)
                self._emit_progress(job)

        hud_parser = TelaHudParser(
            on_frame=on_hud,
            on_status=on_hud_status,
            on_log=on_hud_log,
        )
        return_code = 1
        output_error = ""
        canceled = False
        memory_need = memory_guard.decode_need_bytes_for_job(job.get("params") or {})
        memory_stop = threading.Event()
        memory_thread: threading.Thread | None = None
        if memory_need > 0:
            memory_thread = threading.Thread(
                target=self._watch_render_host_memory,
                args=(job, settings, stage, memory_need, memory_stop),
                kwargs={"sampling_done": sampling_done},
                name="tela-host-memory-watch",
                daemon=True,
            )
            memory_thread.start()
        try:
            if process.stdout is not None:
                reader = process.stdout
                while True:
                    chunk = reader.read1(8192) if hasattr(reader, "read1") else reader.read(1)
                    if not chunk:
                        break
                    hud_parser.feed(chunk)
                hud_parser.flush()
            return_code = process.wait()
            with self.lock:
                canceled = bool(job.get("cancel_requested"))
            if return_code == 0:
                try:
                    prepared.finalize()
                except OSError as error:
                    output_error = str(error)
        finally:
            memory_stop.set()
            if memory_thread is not None:
                memory_thread.join(timeout=0.5)
            if memory_need > 0:
                # 渲染结束后顺手修整 WebUI 自身工作集，避免残留内存影响下一次任务。
                memory_guard.trim_process_working_set()
            try:
                if process.stdout is not None:
                    process.stdout.close()
            except OSError:
                pass
            prepared.cleanup()
            with self.lock:
                # 保留 current_id 直到整个流水线结束，避免阶段间隙被对账逻辑判为孤儿。
                if self.current_id == job["id"]:
                    self.current_process = None
        return return_code, output_error, canceled

    def _worker_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                job_id = self.queue.get(timeout=0.5)
            except queue.Empty:
                continue
            if job_id is None:
                break
            with self.lock:
                job = self.jobs.get(job_id)
                if not job or job.get("status") != "queued":
                    self.queue.task_done()
                    continue
                job["status"] = "running"
                job["started_at"] = utc_now()
                job["started_epoch"] = time.time()
                job["progress"] = 1.0
                job["hud_lines"] = []
                job["hud_status"] = ""
                job["peak_vram_mb"] = 0
                job["error_detail"] = ""
                job["stage_label"] = ""
                remove_completion_marker(job)
                # 从任务一开始就标记为当前任务，避免对账逻辑在分块/规划阶段误判为孤儿。
                self.current_id = job_id
                self.current_process = None
                settings = self.settings_store.snapshot()
                self._append_log(job, f"[start] {datetime.now().strftime('%H:%M:%S')} Tela 已启动")
                self._persist()
            # 「生成短剧成片」会把整集镜头一次性按序入队；依赖上一镜尾帧的镜头
            # 在这一刻才解析首帧，单 worker FIFO 保证上一镜此时已真正生成完毕。
            if job.get("drama_first_frame_job"):
                self._resolve_drama_first_frame(job, settings)
            vram_stop = threading.Event()
            vram_thread: threading.Thread | None = None
            stages: list[dict[str, Any]] = []
            stage_failure = ""
            stage_error_detail = ""
            canceled = False
            try:
                try:
                    stages = self._plan_initial_stages(job, settings)
                    self._assign_stage_spans(stages, 0, 1.0)
                except ApiError as error:
                    if job.get("cancel_requested"):
                        canceled = True
                    else:
                        stage_failure = error.message
                except Exception as error:
                    stage_failure = f"任务准备失败：{error}"

                def monitor_vram(
                    target_job: dict[str, Any],
                    stop_event: threading.Event,
                    device: Any,
                ) -> None:
                    while not stop_event.is_set():
                        used = _query_gpu_memory_used_mb(device)
                        if used > 0:
                            with self.lock:
                                target_job["peak_vram_mb"] = max(
                                    int(target_job.get("peak_vram_mb") or 0),
                                    used,
                                )
                        stop_event.wait(2.0)

                if shutil.which("nvidia-smi"):
                    vram_thread = threading.Thread(
                        target=monitor_vram,
                        args=(job, vram_stop, settings.get("device")),
                        name=f"vram-{job_id}",
                        daemon=True,
                    )
                    vram_thread.start()

                index = 0
                while not stage_failure and index < len(stages):
                    stage = stages[index]
                    if stage.get("kind") == "pending":
                        index += 1
                        continue
                    span = stage.get("span") or (1.0, 99.0)
                    with self.lock:
                        if job.get("cancel_requested"):
                            canceled = True
                            break
                        job["stage_label"] = str(stage.get("label") or "")
                        job["_stage_range"] = [span[0], span[1]]
                        job["progress"] = max(float(job.get("progress") or 0), span[0])
                        self._append_log(job, f"[stage] {stage.get('label')}")
                        self._emit_progress(job, force=True)
                    if stage["kind"] == "tela":
                        try:
                            return_code, output_error, canceled = self._run_tela_stage(
                                job, settings, stage
                            )
                        except OSError as error:
                            stage_failure = f"无法启动 Tela：{error}"
                            break
                        if canceled:
                            break
                        if output_error:
                            stage_failure = f"输出文件写入失败：{output_error}"
                            break
                        if return_code != 0:
                            stage_failure = f"{stage.get('label')}失败：Tela 退出码 {return_code}"
                            stage_error_detail = self._recent_log_tail(job)
                            break
                        if not Path(stage["output"]).is_file():
                            stage_failure = (
                                stage.get("missing_message")
                                or f"{stage.get('label')}结束，但未找到输出文件。"
                            )
                            stage_error_detail = self._recent_log_tail(job)
                            break
                        if stage.get("stage1"):
                            chained = (job.get("params") or {}).get("chained_upscale") or {}
                            try:
                                stage2_stages = self._plan_upscale_stages(
                                    job,
                                    settings,
                                    chained,
                                    Path(job["output_path"]),
                                    Path(stage["output"]),
                                    label_prefix="阶段 2/2 · ",
                                )
                                stages[index + 1 : index + 2] = stage2_stages
                                self._assign_stage_spans(
                                    stages, index + 1, float(span[1])
                                )
                            except Exception as error:
                                if job.get("cancel_requested"):
                                    canceled = True
                                else:
                                    stage_failure = f"第二阶段超分准备失败：{error}"
                                    stage_error_detail = self._recent_log_tail(job)
                                break
                    elif stage["kind"] == "concat":
                        try:
                            with self.lock:
                                job["progress"] = max(
                                    float(job.get("progress") or 0), span[0]
                                )
                                self._append_log(job, f"[concat] {stage.get('label')}…")
                                self._emit_progress(job, force=True)
                            _server_module().concat_video_chunks(
                                stage["chunks"],
                                stage["output"],
                                settings,
                                original_audio=stage.get("original"),
                                should_cancel=lambda _job=job: bool(_job.get("cancel_requested")),
                            )
                            source_duration = _server_module().probe_media_duration(
                                Path(stage["original"]), settings
                            ) if stage.get("original") else None
                            output_duration = _server_module().probe_media_duration(
                                Path(stage["output"]), settings
                            )
                            with self.lock:
                                chunking = (job.get("params") or {}).get("chunking")
                                if isinstance(chunking, dict):
                                    chunking["output_duration_s"] = (
                                        round(output_duration, 2)
                                        if output_duration is not None
                                        else None
                                    )
                                    if source_duration and output_duration:
                                        delta = round(output_duration - source_duration, 2)
                                        chunking["duration_delta_s"] = delta
                                        tolerance = max(1.0, source_duration * 0.02)
                                        if abs(delta) > tolerance:
                                            self._append_log(
                                                job,
                                                f"[warning] 拼接输出时长与源视频相差 {delta:+.2f}s"
                                                f"（源 {source_duration:.2f}s / 输出 {output_duration:.2f}s），"
                                                "可能是关键帧切分导致，请检查成片。",
                                            )
                        except ApiError as error:
                            if job.get("cancel_requested"):
                                canceled = True
                            else:
                                stage_failure = error.message
                                stage_error_detail = self._recent_log_tail(job)
                            break
                        except Exception as error:
                            stage_failure = f"拼接超分分段异常：{error}"
                            stage_error_detail = self._recent_log_tail(job)
                            break
                        if not Path(stage["output"]).is_file():
                            stage_failure = "超分分段拼接后未找到输出文件。"
                            stage_error_detail = self._recent_log_tail(job)
                            break
                    index += 1

                color_match_applied = False
                color_match_error = ""
                if not stage_failure and not canceled:
                    params = job.get("params") or {}
                    cm_mode = str(params.get("color_match") or "").strip().lower()
                    if cm_mode in {"reinhard", "mean"} and Path(job["output_path"]).is_file():
                        cm_source = _color_match_source(params)
                        if cm_source:
                            with self.lock:
                                self._append_log(job, f"[color] 正在按参考图做色彩匹配 ({cm_mode})…")
                            color_match_applied, color_match_error = color_match_image(
                                Path(job["output_path"]), Path(cm_source), cm_mode
                            )
                            with self.lock:
                                if color_match_applied:
                                    self._append_log(
                                        job, f"[color] 已应用色彩匹配：{Path(cm_source).name}"
                                    )
                                else:
                                    self._append_log(
                                        job, f"[warning] 色彩匹配已跳过：{color_match_error}"
                                    )
                        else:
                            with self.lock:
                                self._append_log(
                                    job, "[warning] 色彩匹配：未找到可用的参考图片，已跳过。"
                                )
                watermark_applied = False
                watermark_error = ""
                if not stage_failure and not canceled:
                    params = job.get("params") or {}
                    if isinstance(params.get("chunking"), dict):
                        params["chunking"]["applied"] = bool(
                            params["chunking"].get("segments")
                        )
                    watermark = (params.get("watermark") or {})
                    if watermark.get("applies"):
                        with self.lock:
                            job["progress"] = max(float(job.get("progress") or 0), 98.0)
                            position_label = WATERMARK_POSITION_LABELS.get(
                                str(watermark.get("position") or "bottom_right"), "右下角"
                            )
                            self._append_log(job, f"[watermark] 正在叠加{position_label}灰色水印…")
                        watermark_applied, watermark_error = _server_module().apply_watermark_to_file(
                            Path(job["output_path"]),
                            watermark,
                            settings,
                        )
                # 先清理分块目录再落最终状态，避免外部看到 completed 时临时目录还在。
                self._cleanup_chunk_dir(job_id, job)
                with self.lock:
                    output_exists = Path(job["output_path"]).is_file()
                    job["color_match_applied"] = color_match_applied
                    job["color_match_error"] = color_match_error
                    job["watermark_applied"] = watermark_applied
                    job["watermark_error"] = watermark_error
                    job["elapsed_s"] = round(
                        time.time() - float(job.get("started_epoch") or time.time()), 2
                    )
                    if canceled:
                        job["status"] = "canceled"
                        job["error"] = "任务已取消。"
                        self._append_log(job, "[canceled] Tela 进程已停止")
                        self._preserve_stage1(job)
                    elif not stage_failure and output_exists:
                        try:
                            write_completion_marker(job)
                        except OSError as error:
                            self._append_log(
                                job,
                                f"[warning] 无法写入完成标记，重启后将按未完成处理：{error}",
                            )
                        job["status"] = "completed"
                        job["progress"] = 100.0
                        job["finished_at"] = utc_now()
                        params = job.setdefault("params", {})
                        stage1_output = str(params.pop("stage1_output", "") or "")
                        params.pop("stage1_saved", None)
                        if stage1_output:
                            try:
                                Path(stage1_output).unlink(missing_ok=True)
                            except OSError:
                                pass
                        self._append_log(job, f"[done] 输出完成：{Path(job['output_path']).name}")
                        latent_path_str = str(params.get("latent_path") or "")
                        if latent_path_str and Path(latent_path_str).is_file():
                            self._append_log(
                                job,
                                f"[latent] 已保存最终视频潜变量：{Path(latent_path_str).name}"
                                "（可用于连续解码导出）",
                            )
                        if watermark_applied:
                            self._append_log(job, "[watermark] 已添加右下角灰色水印。")
                        elif watermark_error:
                            self._append_log(job, f"[warning] {watermark_error}")
                        if job.get("kind") == "refmod":
                            make_refmod_thumbnail(job)
                    else:
                        if not stage_failure:
                            stage_failure = "Tela 已结束，但未找到输出文件。"
                        job["status"] = "failed"
                        job["error"] = stage_failure
                        if stage_error_detail:
                            job["error_detail"] = stage_error_detail
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[error] {job['error']}")
                        self._preserve_stage1(job)
                    if job["status"] != "completed":
                        job["finished_at"] = job.get("finished_at") or utc_now()
                    job.pop("_stage_range", None)
                    self._write_sidecar(job)
                    self._persist()
                self._maybe_schedule_shutdown(job)
            except Exception as error:
                self._cleanup_chunk_dir(job_id, job)
                with self.lock:
                    job["status"] = "failed"
                    job["error"] = f"渲染任务异常：{error}"
                    job["finished_at"] = utc_now()
                    self._append_log(job, f"[error] {job['error']}")
                    job["error_detail"] = self._recent_log_tail(job)
                    self._write_sidecar(job)
                    self._persist()
            finally:
                vram_stop.set()
                if vram_thread is not None and vram_thread.is_alive():
                    vram_thread.join(timeout=2)
                with self.lock:
                    if self.current_id == job_id:
                        self.current_process = None
                        self.current_id = None
                    self.queue.task_done()
                self._cleanup_chunk_dir(job_id, job)
                self._cleanup_dual_pass_latent(job)

    def _maybe_schedule_shutdown(self, job: dict[str, Any]) -> None:
        """Schedule an OS shutdown after the queue drains, when enabled in settings."""
        settings = self.settings_store.snapshot()
        mode = str(settings.get("auto_shutdown") or "").strip().lower()
        if mode not in {"success", "always"}:
            return
        if job.get("status") == "failed" and mode == "success":
            # 「仅全部成功」：本批任务出现失败后，即使后续任务成功也不应关机。
            with self.lock:
                self.shutdown_batch_failed = True
            return
        if mode == "success" and job.get("status") != "completed":
            return
        with self.lock:
            if self.shutdown_info is not None:
                return
            if any(
                item is not job and item.get("status") in {"queued", "running"}
                for item in self.jobs.values()
            ):
                return
            if mode == "success" and getattr(self, "shutdown_batch_failed", False):
                self.shutdown_batch_failed = False
                return
            try:
                delay = max(10, min(3600, int(settings.get("shutdown_delay_s") or 60)))
            except (TypeError, ValueError):
                delay = 60
            info = {
                "scheduled_at": time.time() + delay,
                "delay_s": delay,
                "job_id": job.get("id", ""),
                "mode": mode,
            }
            self.shutdown_info = info
            self._append_log(
                job, f"[power] {delay} 秒后自动关机（可在界面取消）"
            )
            try:
                write_json_atomic(self.shutdown_file, info)
            except OSError:
                pass
        if os.name == "nt":
            command = ["shutdown", "/s", "/t", str(delay)]
        else:
            command = ["shutdown", "-h", f"+{max(1, math.ceil(delay / 60))}"]
        try:
            result = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=15,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            returncode = getattr(result, "returncode", 0)
            if isinstance(returncode, int) and returncode != 0:
                output = ""
                for stream in (getattr(result, "stderr", ""), getattr(result, "stdout", "")):
                    if isinstance(stream, str) and stream.strip():
                        output = stream.strip()
                        break
                with self.lock:
                    self.shutdown_info = None
                    try:
                        self.shutdown_file.unlink(missing_ok=True)
                    except OSError:
                        pass
                    self._append_log(
                        job,
                        f"[power] 自动关机命令执行失败（退出码 {returncode}）"
                        + (f"：{output}" if output else "")
                        + "；Linux/macOS 需要相应权限才能执行 shutdown。",
                    )
                return
        except (OSError, subprocess.SubprocessError) as error:
            with self.lock:
                self.shutdown_info = None
                try:
                    self.shutdown_file.unlink(missing_ok=True)
                except OSError:
                    pass
                self._append_log(job, f"[power] 自动关机命令执行失败：{error}")
            return
        with self.lock:
            self._emit_progress(job, force=True)
        self.events.publish("shutdown", info)

    def cancel_shutdown(self) -> dict[str, Any]:
        with self.lock:
            info = self.shutdown_info
            if not info:
                raise ApiError("当前没有待执行的自动关机。", 409)
            self.shutdown_info = None
            self.shutdown_batch_failed = False
            try:
                self.shutdown_file.unlink(missing_ok=True)
            except OSError:
                pass
        command = ["shutdown", "/a"] if os.name == "nt" else ["shutdown", "-c"]
        try:
            subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=15,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise ApiError(f"取消自动关机失败：{error}", 500) from error
        self.events.publish("shutdown_canceled", {"job_id": info.get("job_id", "")})
        return {"ok": True, "canceled": info}

    def shutdown(self) -> None:
        self.stop_event.set()
        with self.lock:
            job_id = self.current_id
            process = self.current_process
            if job_id and job_id in self.jobs:
                self.jobs[job_id]["cancel_requested"] = True
        if process is not None and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass
        self.queue.put(None)
        self.worker.join(timeout=4)
