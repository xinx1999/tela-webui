from __future__ import annotations

import sys
import threading
import time
from typing import Any

from webui.engine import memory_guard


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")




class JobRunnerMemoryMixin:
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
