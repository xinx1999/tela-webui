from __future__ import annotations

import json
import os
import secrets
import shutil
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from webui.base.core import (
    JOB_ORIGIN_DRAMA,
    JOB_ORIGIN_STUDIO,
    UPSCALE_VIDEO_EXTENSIONS,
    ApiError,
    all_origin_output_dirs,
    origin_output_dir,
    settings_output_root,
    utc_now,
    write_json_atomic,
)
from webui.base.field_meta import (
    BATCH_COUNT_MAX,
    BATCH_COUNT_MIN,
)
from webui.base.payload_schema import normalize_payload
from webui.engine import latent_chain
from webui.engine.commands import (
    BATCH_SEED_MODES,
    _upscale_output_extension,
    _upscale_payload_from_params,
    build_upscale_command,
    compile_render_plan,
    compile_upscale_plan,
    expand_batch_seeds,
)
from webui.engine.render_flags import (
    _payload_bool,
    _resolve_file_payload,
    command_display,
)
from webui.models.model_files import checkpoint_mode_check
from webui.models.refmods import (
    _validate_refmod_name,
    build_refmod_command,
    refmods_directory,
)
from webui.server_parts.jobs.completion import completion_is_verified
from webui.workspaces.jobs_data import (
    _normalized_origin,
    public_job,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class JobPlannerMixin:
    """任务创建、重试、阶段规划与清理。"""

    @staticmethod
    def _cleanup_chunk_dir(job_id: str, job: dict[str, Any]) -> None:
        """Remove the temporary RelayVSR chunk folder once a job is finished."""
        try:
            shutil.rmtree(
                Path(job["output_path"]).with_name(f"{job_id}_chunks"),
                ignore_errors=True,
            )
        except (KeyError, OSError):
            pass

    def _cleanup_orphan_chunks(self) -> None:
        """Drop leftover ``*_chunks`` folders from previous runs.

        Startup interrupts leftover jobs, so their temp chunks are no longer
        needed; only chunks of a currently live running job are preserved.
        """
        try:
            output_dir = Path(self.settings_store.snapshot()["output_dir"])
        except (KeyError, TypeError, ValueError):
            return
        if not output_dir.is_dir():
            return
        with self.lock:
            active = {
                str(job.get("id"))
                for job in self.jobs.values()
                if job.get("status") == "running" and _server_module()._pid_alive(job.get("pid"))
            }
        for parent in [output_dir, *all_origin_output_dirs(output_dir)]:
            if not parent.is_dir():
                continue
            for path in parent.glob("*_chunks"):
                if not path.is_dir():
                    continue
                job_id = path.name[: -len("_chunks")]
                if job_id in active:
                    continue
                shutil.rmtree(path, ignore_errors=True)

    def _reconcile_orphans(self) -> None:
        """收尾服务重启后遗留的任务，只认可校验通过的完成标记。"""
        changed = False
        with self.lock:
            for job in self.jobs.values():
                if self.current_id and self.current_id == job.get("id"):
                    # 本进程正在执行的任务由 worker 收尾
                    continue
                status = job.get("status")
                if status not in {"running", "interrupted"}:
                    continue
                output_path = Path(job.get("output_path") or "")
                completed = completion_is_verified(job)
                if status == "running":
                    if not completed:
                        if job.get("pid"):
                            if _server_module()._pid_alive(job["pid"]):
                                continue
                        else:
                            started_epoch = job.get("started_epoch")
                            if started_epoch and time.time() - float(started_epoch) < 30:
                                continue
                    if completed:
                        job["status"] = "completed"
                        job["progress"] = 100.0
                        job["error"] = ""
                        job["finished_at"] = job.get("finished_at") or utc_now()
                        if job.get("started_epoch"):
                            job["elapsed_s"] = round(
                                max(0.0, time.time() - float(job["started_epoch"])), 2
                            )
                        self._append_log(job, f"[done] 输出完成：{output_path.name}")
                        self._write_sidecar(job)
                    else:
                        job["status"] = "interrupted"
                        job["error"] = job.get("error") or "渲染进程已退出，未生成输出。"
                        job["finished_at"] = job.get("finished_at") or utc_now()
                    changed = True
                elif status == "interrupted" and completed:
                    job["status"] = "completed"
                    job["progress"] = 100.0
                    job["error"] = ""
                    job["finished_at"] = job.get("finished_at") or utc_now()
                    if job.get("started_epoch"):
                        job["elapsed_s"] = round(
                            max(0.0, time.time() - float(job["started_epoch"])), 2
                        )
                    self._append_log(job, f"[done] 输出完成：{output_path.name}")
                    self._write_sidecar(job)
                    changed = True
        if changed:
            self._persist()

    def retry_job(
        self,
        job_id: str,
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self.lock:
            source = self.jobs.get(job_id)
            if not source:
                raise ApiError("任务不存在。", 404)
            if source.get("status") in {"queued", "running"}:
                raise ApiError("任务正在排队或运行中，无需重试。", 409)
            params = self._retry_payload(source)
            error_text = (
                f"{source.get('error') or ''} {source.get('error_detail') or ''}"
            ).lower()
        if not params:
            raise ApiError("该任务没有可复用的参数快照。", 409)
        # 主机内存不足发生在解码/写文件阶段，前面几分钟的采样全部白跑。
        # 复用参数时自动降载，让「一键重试」直接可用，不必手动改分辨率。
        if any(
            needle in error_text
            for needle in ("host ram", "headroom", "decoded video frames")
        ):
            width = max(64, int(params.get("width") or 0) * 3 // 4)
            height = max(64, int(params.get("height") or 0) * 3 // 4)
            params["width"] = width - width % 32
            params["height"] = height - height % 32
            params["frames"] = max(1, int(params.get("frames") or 1) * 3 // 4)
            # seed 保留原值，降载后的画面才可和原任务对照。
        return self.create_job(params, capabilities=capabilities)

    @staticmethod
    def _retry_payload(source: dict[str, Any]) -> dict[str, Any]:
        params = json.loads(
            json.dumps(source.get("params") or {}, ensure_ascii=False)
        )
        # 短剧镜头标识位于任务顶层的展示元数据，不在 params 快照里。
        # 通用重试不应携带旧的首帧依赖：上游镜头可能已重绘，交由短剧工作区
        # 按项目当前状态重新组链，其他调用方重试时则安全地独立生成。
        for payload_key, job_key in (
            ("drama_label", "drama_label"),
            ("drama_shot_index", "drama_shot_index"),
            ("drama_shot_total", "drama_shot_total"),
        ):
            value = source.get(job_key)
            if value not in (None, "", 0):
                params[payload_key] = value
        return params

    @staticmethod
    def _new_job_id() -> str:
        return datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)

    def _create_command_job(
        self,
        command: list[str],
        normalized: dict[str, Any],
        *,
        title: str,
        output_path: Path,
        output_extension: str,
        job_id: str | None = None,
        delete_output: bool = True,
        expose_output: bool = True,
        write_sidecar: bool = True,
    ) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        origin = str(normalized.get("origin") or JOB_ORIGIN_STUDIO)
        output_dir = origin_output_dir(settings_output_root(settings), origin)
        output_dir.mkdir(parents=True, exist_ok=True)
        job_id = job_id or self._new_job_id()
        log_path = output_dir / f"{job_id}.log"
        clean_title = str(title or "").replace("\n", " ").strip() or "Tela 任务"
        if len(clean_title) > 72:
            clean_title = clean_title[:71] + "…"
        job: dict[str, Any] = {
            "id": job_id,
            "kind": str(normalized.get("kind") or "render"),
            "origin": str(normalized.get("origin") or JOB_ORIGIN_STUDIO),
            "title": clean_title,
            "status": "queued",
            "progress": 0,
            "error": "",
            "created_at": utc_now(),
            "started_at": "",
            "finished_at": "",
            "elapsed_s": 0.0,
            "params": normalized,
            "command": command[1:],
            "command_display": command_display(command),
            "output_path": str(output_path),
            "output_extension": output_extension,
            "log_path": str(log_path),
            "hud_lines": [],
            "hud_status": "",
            "watermark": normalized.get("watermark") or {},
            "watermark_applied": False,
            "watermark_error": "",
            "delete_output": bool(delete_output),
            "expose_output": bool(expose_output),
            "write_sidecar": bool(write_sidecar),
        }
        log_lines = [
            f"[queued] {datetime.now().strftime('%H:%M:%S')} 任务已加入队列",
            f"[command] {job['command_display']}",
        ]
        log_lines.extend(f"[warning] {warning}" for warning in normalized.get("warnings", []))
        log_path.write_text("\n".join(log_lines) + "\n\n", encoding="utf-8")
        with self.lock:
            if not any(item.get("status") in {"queued", "running"} for item in self.jobs.values()):
                self.shutdown_batch_failed = False
            self.jobs[job_id] = job
        self._persist()
        self.queue.put(job_id)
        return public_job(job)

    def create_upscale_job(
        self,
        payload: dict[str, Any],
        capabilities: dict[str, Any] | None = None,
        *,
        extra_params: dict[str, Any] | None = None,
        title: str = "",
        origin: str = "",
    ) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        source = _resolve_file_payload(
            payload.get("source") or payload.get("input"),
            "超分源文件",
        )
        if not source:
            raise ApiError("请先选择要放大的图片或视频。")
        extension = _upscale_output_extension(Path(source))
        job_id = self._new_job_id()
        origin = origin or _normalized_origin(payload)
        output_dir = origin_output_dir(settings_output_root(settings), origin)
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"{job_id}{extension}"
        clean_payload, _ignored = normalize_payload("upscale", payload)
        compiled = compile_upscale_plan(
            clean_payload,
            settings,
            output_path,
            capabilities=capabilities,
        )
        if not compiled["ok"]:
            raise ApiError(compiled["errors"][0]["message"])
        command = compiled["command"]
        normalized = compiled["normalized"]
        assert command is not None and normalized is not None
        normalized["origin"] = origin
        if extra_params:
            normalized.update(extra_params)
        job_title = title or f"超分 · {normalized.get('source_name') or Path(source).name}"
        return self._create_command_job(
            command,
            normalized,
            title=job_title,
            output_path=output_path,
            output_extension=extension,
            job_id=job_id,
        )

    def retry_stage2(
        self,
        job_id: str,
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Start a stage-2-only upscale job from the preserved stage-1 video."""
        with self.lock:
            source = self.jobs.get(job_id)
            if not source:
                raise ApiError("任务不存在。", 404)
            if source.get("status") in {"queued", "running"}:
                raise ApiError("任务正在排队或运行中，无需重跑阶段 2。", 409)
            params = json.loads(
                json.dumps(source.get("params") or {}, ensure_ascii=False)
            )
            title = str(source.get("title") or "").strip()
            origin = str(source.get("origin") or "")
        chained = params.get("chained_upscale")
        if not isinstance(chained, dict) or not chained.get("enabled"):
            raise ApiError("该任务未开启两阶段超分，无法只重跑阶段 2。", 409)
        stage1_saved = str(params.get("stage1_saved") or "").strip()
        stage1_path = Path(stage1_saved) if stage1_saved else None
        if stage1_path is None or not stage1_path.is_file():
            raise ApiError(
                "没有找到可复用的第一阶段成片，无法只重跑阶段 2；请使用一键重试。",
                409,
            )
        chunking = chained.get("chunking") if isinstance(chained.get("chunking"), dict) else {}
        watermark = params.get("watermark") if isinstance(params.get("watermark"), dict) else {}
        payload: dict[str, Any] = {
            "source": str(stage1_path),
            "source_name": stage1_path.name,
            "upscaler": chained.get("upscaler") or "",
            "chunk_enabled": chunking.get("enabled", True),
            "chunk_seconds": chunking.get("seconds", 30),
            "chunk_threshold": chunking.get("threshold", 45),
            "watermark_enabled": bool(watermark.get("enabled", False)),
            "watermark_text": watermark.get("text", "xin"),
            "watermark_image": bool(watermark.get("image", True)),
            "watermark_video": bool(watermark.get("video", True)),
        }
        new_title = f"仅重跑阶段 2 · {title}" if title else "仅重跑阶段 2"
        return self.create_upscale_job(
            payload,
            capabilities=capabilities,
            extra_params={
                "stage2_only": True,
                "stage2_source_job_id": job_id,
            },
            title=new_title,
            origin=origin,
        )

    def create_refmod_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        models_dir = Path(settings["models_dir"])
        name = _validate_refmod_name(str(payload.get("name") or ""))
        directory = refmods_directory(models_dir)
        directory.mkdir(parents=True, exist_ok=True)
        output_path = (directory / f"{name}.safetensors").resolve()
        command, normalized = build_refmod_command(payload, settings, output_path)
        title = f"RefMod · {normalized.get('label') or name}"
        return self._create_command_job(
            command,
            normalized,
            title=title,
            output_path=output_path,
            output_extension=".safetensors",
            delete_output=False,
            expose_output=False,
            write_sidecar=False,
        )

    def create_job(
        self,
        payload: dict[str, Any],
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        kind = str(payload.get("kind") or "").strip().lower()
        if kind == "upscale":
            return self.create_upscale_job(payload, capabilities=capabilities)
        if kind == "refmod":
            return self.create_refmod_job(payload)
        batch_count_raw = payload.get("batch_count")
        try:
            batch_count = (
                int(str(batch_count_raw).strip())
                if batch_count_raw not in (None, "")
                else 1
            )
        except (TypeError, ValueError) as error:
            raise ApiError("批量出片数量必须是 1 到 10 的整数。") from error
        if batch_count < BATCH_COUNT_MIN or batch_count > BATCH_COUNT_MAX:
            raise ApiError(f"批量出片数量应在 {BATCH_COUNT_MIN} 到 {BATCH_COUNT_MAX} 之间。")
        seed_mode = str(payload.get("batch_seed_mode") or "random").strip().lower()
        if seed_mode not in BATCH_SEED_MODES:
            raise ApiError("批量种子模式仅支持 random、increment 或 same。")
        if batch_count <= 1:
            return self._create_render_job(
                {**payload, "batch_count": 1, "batch_seed_mode": seed_mode},
                capabilities,
            )
        if seed_mode == "increment":
            try:
                base_seed_value = int(
                    payload.get("seed") if payload.get("seed") is not None else -1
                )
            except (TypeError, ValueError):
                base_seed_value = -1
            if base_seed_value >= 0 and base_seed_value + batch_count - 1 > 4294967295:
                raise ApiError(
                    "批量递增种子超出上限（最大 4294967295），请降低起始种子或批量数量。"
                )
        seeds = expand_batch_seeds(payload.get("seed"), batch_count, seed_mode)
        group = secrets.token_hex(4)
        jobs: list[dict[str, Any]] = []
        for index, seed_value in enumerate(seeds, 1):
            item = {
                **payload,
                "seed": seed_value,
                "batch_count": 1,
                "batch_seed_mode": seed_mode,
                "batch_group": group,
                "batch_index": index,
                "batch_total": len(seeds),
            }
            jobs.append(self._create_render_job(item, capabilities))
        first = dict(jobs[0])
        first["batch_group"] = group
        first["batch_index"] = 1
        first["batch_total"] = len(seeds)
        first["batch_job_ids"] = [job["id"] for job in jobs]
        first["queued"] = len(jobs)
        return first

    def _create_render_job(
        self,
        payload: dict[str, Any],
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        job_id = self._new_job_id()
        origin = _normalized_origin(payload)
        extension = ".png" if payload.get("mode") == "image" else ".mp4"
        output_dir = origin_output_dir(settings_output_root(settings), origin)
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"{job_id}{extension}"
        log_path = output_dir / f"{job_id}.log"
        # 两阶段超分：阶段 1 先写到 _stage1 临时文件，阶段 2 超分完成后再落到正式输出；
        # 阶段 2 失败时保留 _stage1_saved，避免第一阶段的成片丢失。
        raw_chained = payload.get("chained_upscale")
        chained_enabled = isinstance(raw_chained, dict) and bool(
            _payload_bool(raw_chained.get("enabled"), default=False)
        )
        preview_dual = bool(_payload_bool(payload.get("dual_pass_preview"), default=False))
        # Preview dual pass writes the confirmation preview directly to output_path;
        # chained upscale is deferred to the refine job, so skip the _stage1 target.
        stage1_output = (
            output_dir / f"{job_id}_stage1{extension}"
            if chained_enabled and not preview_dual
            else None
        )
        clean_payload, _ignored = normalize_payload("render", payload)
        compiled = compile_render_plan(
            clean_payload,
            settings,
            stage1_output or output_path,
            capabilities=capabilities,
        )
        if not compiled["ok"]:
            raise ApiError(compiled["errors"][0]["message"])
        command = compiled["command"]
        normalized = compiled["normalized"]
        assert command is not None and normalized is not None
        if preview_dual and chained_enabled and not (normalized.get("dual_pass") or {}).get("preview"):
            # Preview degraded to a single pass: chained upscale still applies to this job.
            stage1_output = output_dir / f"{job_id}_stage1{extension}"
            compiled = compile_render_plan(
                clean_payload, settings, stage1_output, capabilities=capabilities
            )
            if not compiled["ok"]:
                raise ApiError(compiled["errors"][0]["message"])
            command = compiled["command"]
            normalized = compiled["normalized"]
            assert command is not None and normalized is not None
        latent_path: Path | None = None
        if settings.get("latent_chain_export") and latent_chain.supports_latent_chain(
            capabilities
        ):
            eligible, _reason = latent_chain.can_export_latent(payload, normalized)
            if eligible:
                latent_path = latent_chain.latent_path_for(output_path)
                command = latent_chain.render_latent_command(command, latent_path)
                normalized["latent_path"] = str(latent_path)
                normalized["latent_chain_export"] = True
        if normalized.get("chained_upscale") and stage1_output is not None:
            normalized["stage1_output"] = str(stage1_output)
        for batch_key in (
            "batch_count",
            "batch_seed_mode",
            "batch_group",
            "batch_index",
            "batch_total",
        ):
            if payload.get(batch_key) not in (None, ""):
                normalized[batch_key] = payload[batch_key]
        normalized["origin"] = origin
        drama_project_id = str(payload.get("drama_project_id") or "").strip()
        if origin == JOB_ORIGIN_DRAMA and drama_project_id:
            normalized["drama_project_id"] = drama_project_id[:120]
        if normalized["checkpoint"]:
            valid, message, _ = checkpoint_mode_check(
                Path(normalized["checkpoint"]),
                normalized["mode"],
            )
            if not valid:
                raise ApiError(message, 409)
            if message:
                normalized["warnings"].append(message)
        drama_label = str(payload.get("drama_label") or "").strip()[:120]
        try:
            drama_shot_index = max(0, int(payload.get("drama_shot_index") or 0))
        except (TypeError, ValueError):
            drama_shot_index = 0
        try:
            drama_shot_total = max(0, int(payload.get("drama_shot_total") or 0))
        except (TypeError, ValueError):
            drama_shot_total = 0
        first_frame_from_job = str(payload.get("first_frame_from_job") or "").strip()[:120]
        base_title = normalized["prompt"].replace("\n", " ").strip()
        if len(base_title) > 72:
            base_title = base_title[:71] + "…"
        batch_index = int(normalized.get("batch_index") or 1)
        batch_total = int(normalized.get("batch_total") or 1)
        seed_value = int(normalized.get("seed") if normalized.get("seed") is not None else -1)
        seed_tag = "随机" if seed_value < 0 else str(seed_value)
        title = base_title
        # 短剧整集一次性入队：用「剧名·第几集 · 第 N/M 镜」当作品库标题，
        # 排队时一眼能对上镜头顺序，而不是显示一长串提示词。
        if drama_label:
            title = (
                f"{drama_label} · 第 {drama_shot_index}/{drama_shot_total} 镜"
                if drama_shot_index > 0 and drama_shot_total > 0
                else drama_label
            )
            batch_title = title
        else:
            batch_title = base_title
        if batch_total > 1:
            title = f"{batch_title} [{batch_index}/{batch_total} · seed={seed_tag}]"
        dual_info = normalized.get("dual_pass") if isinstance(normalized.get("dual_pass"), dict) else {}
        job_display = dual_info.get("command_display") or command_display(command)
        if dual_info.get("preview") and dual_info.get("active"):
            normalized["dual_pass_source_payload"] = clean_payload
            normalized["preview_job_id"] = job_id
        job: dict[str, Any] = {
            "id": job_id,
            "kind": "render",
            "origin": origin,
            "title": title,
            "status": "queued",
            "progress": 0,
            "error": "",
            "created_at": utc_now(),
            "started_at": "",
            "finished_at": "",
            "elapsed_s": 0.0,
            "params": normalized,
            "command": command[1:],
            "command_display": job_display,
            "seed": seed_value,
            "batch_group": str(normalized.get("batch_group") or ""),
            "batch_index": batch_index,
            "batch_total": batch_total,
            "output_path": str(output_path),
            "output_extension": extension,
            "log_path": str(log_path),
            "hud_lines": [],
            "hud_status": "",
            "watermark": normalized.get("watermark") or {},
            "watermark_applied": False,
            "watermark_error": "",
            "drama_label": drama_label,
            "drama_shot_index": drama_shot_index,
            "drama_shot_total": drama_shot_total,
            "drama_first_frame_job": first_frame_from_job,
            "preview_state": "pending" if dual_info.get("preview") and dual_info.get("active") else "",
            "refined_from": str(clean_payload.get("refined_from") or "").strip(),
            "refined_job_id": "",
        }
        log_lines = [
            f"[queued] {datetime.now().strftime('%H:%M:%S')} 任务已加入队列",
            f"[command] {job['command_display']}",
        ]
        if drama_label:
            log_lines.append(
                f"[drama] {title}"
                + (f" · 衔接上一镜任务 {first_frame_from_job}" if first_frame_from_job else " · 独立生成")
            )
        log_lines.extend(f"[warning] {warning}" for warning in normalized["warnings"])
        if batch_total > 1:
            log_lines.append(
                f"[batch] 批量任务 {batch_index}/{batch_total} · seed={seed_tag} · 组 {normalized.get('batch_group')}"
            )
        if dual_info.get("active"):
            log_lines.append(
                "[stage] 同分辨率双采接力：一采 0→"
                f"{dual_info.get('split_step')}/{dual_info.get('total_steps')} 步 → 二采 "
                f"{dual_info.get('split_step')}→{dual_info.get('total_steps')} 步"
            )
        if normalized.get("chained_upscale"):
            log_lines.append(
                "[stage] 两阶段超分：阶段 1 生成 → 阶段 2 超分 "
                f"({normalized['chained_upscale'].get('upscaler_base')} · "
                f"x{normalized['chained_upscale'].get('scale')})"
            )
        if latent_path is not None:
            log_lines.append(
                "[stage] 最终潜变量链路：阶段 1 导出视频潜变量 → 阶段 2 连续解码导出 MP4"
            )
        log_path.write_text("\n".join(log_lines) + "\n\n", encoding="utf-8")
        with self.lock:
            if not any(item.get("status") in {"queued", "running"} for item in self.jobs.values()):
                self.shutdown_batch_failed = False
            self.jobs[job_id] = job
        self._persist()
        self.queue.put(job_id)
        return public_job(job)

    @staticmethod
    def _command_with_io(arguments: list[str], source: Path, output: Path) -> list[str]:
        """Return a copy of a Tela command with its -i / -o paths swapped."""
        result = list(arguments)
        for flag, value in (("-i", str(source)), ("-o", str(output))):
            if flag in result:
                position = result.index(flag)
                if position + 1 < len(result):
                    result[position + 1] = value
                else:
                    result.append(value)
            else:
                result.extend([flag, value])
        return result

    def _upscale_chunk_segments(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        config: dict[str, Any],
        source: Path,
        chunk_opts: dict[str, Any] | None,
    ) -> tuple[list[Path] | None, Path | None]:
        """Split a long RelayVSR video into lossless segments when needed."""
        if not source.is_file():
            return None, None
        if source.suffix.lower() not in UPSCALE_VIDEO_EXTENSIONS:
            return None, None
        options = chunk_opts or {}
        if not _payload_bool(options.get("enabled"), default=True):
            return None, None
        if "relayvsr" not in str(config.get("upscaler") or "").lower():
            return None, None
        threshold = float(options.get("threshold") or 45.0)
        seconds = float(options.get("seconds") or 30.0)
        duration = _server_module().probe_media_duration(source, settings)
        if duration is None or duration <= threshold:
            return None, None
        chunk_dir = Path(job["output_path"]).with_name(f"{job['id']}_chunks")
        chunking = config.get("chunking") if isinstance(config.get("chunking"), dict) else None
        with self.lock:
            self._append_log(
                job,
                f"[chunk] 视频约 {duration:.1f} 秒 > {threshold:g} 秒，RelayVSR 将按 "
                f"{seconds:g} 秒自动无损分块",
            )
            if chunking is not None:
                chunking["applied"] = True
                chunking["source_duration_s"] = round(duration, 2)
            self._emit_progress(job, force=True)
        chunks = _server_module().split_video_chunks(
            source,
            chunk_dir,
            seconds,
            settings,
            should_cancel=lambda: bool(job.get("cancel_requested")),
        )
        durations = [_server_module().probe_media_duration(chunk, settings) for chunk in chunks]
        with self.lock:
            if chunking is not None:
                chunking["segments"] = len(chunks)
                chunking["segment_durations_s"] = [
                    round(value, 2) if value is not None else None for value in durations
                ]
            self._append_log(
                job,
                f"[chunk] 已拆分为 {len(chunks)} 段"
                f"（{', '.join(f'{value:.1f}s' if value is not None else '?' for value in durations)}），"
                "逐段超分后无损拼接",
            )
        return chunks, chunk_dir

    def _plan_upscale_stages(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        config: dict[str, Any],
        final_output: Path,
        source: Path,
        *,
        use_job_command: bool = False,
        label_prefix: str = "",
    ) -> list[dict[str, Any]]:
        tela = str(settings.get("tela_path") or "")
        chunk_opts = config.get("chunking") or {}
        chunks, chunk_dir = self._upscale_chunk_segments(
            job, settings, config, source, chunk_opts
        )
        base_command: list[str] | None = None
        if use_job_command:
            base_command = [tela, *job["command"]]
        if not chunks:
            if base_command is None:
                base_command, _normalized = build_upscale_command(
                    _upscale_payload_from_params(config, source),
                    settings,
                    final_output,
                    None,
                )
            label = "独立超分" if use_job_command else "超分"
            return [
                {
                    "kind": "tela",
                    "role": "upscale",
                    "label": f"{label_prefix}{label}",
                    "command": base_command,
                    "output": final_output,
                    "weight": 1.0,
                }
            ]
        if base_command is None:
            base_command, _normalized = build_upscale_command(
                _upscale_payload_from_params(config, source),
                settings,
                final_output,
                None,
            )
        stages: list[dict[str, Any]] = []
        outputs: list[Path] = []
        for index, chunk in enumerate(chunks, 1):
            out = chunk_dir / f"chunk_{index:04d}_upscaled{final_output.suffix}"
            outputs.append(out)
            stages.append(
                {
                    "kind": "tela",
                    "role": "upscale",
                    "label": f"{label_prefix}长视频分块超分 {index}/{len(chunks)}",
                    "command": self._command_with_io(base_command, chunk, out),
                    "output": out,
                    "weight": 1.0,
                }
            )
        stages.append(
            {
                "kind": "concat",
                "label": f"{label_prefix}无损拼接超分分段",
                "chunks": outputs,
                "output": final_output,
                "original": source,
                "chunk_dir": chunk_dir,
                "weight": 0.2,
            }
        )
        return stages

    def _resolve_drama_first_frame(
        self, job: dict[str, Any], settings: dict[str, Any]
    ) -> None:
        """Resolve a chained drama shot's first frame right before it runs.

        All shots of an episode are submitted at once into the single-worker FIFO
        queue, so the upstream clip only exists by the time this job actually
        starts.  Patch the pre-generated storyboard.json in place (the command
        already points at it via ``@<path>``) instead of rebuilding the command.
        """
        dep_id = str(job.get("drama_first_frame_job") or "").strip()
        if not dep_id:
            return
        label = str(job.get("drama_label") or "短剧镜头")
        index = int(job.get("drama_shot_index") or 0)
        total = int(job.get("drama_shot_total") or 0)
        with self.lock:
            upstream = self.jobs.get(dep_id)
            upstream = dict(upstream) if upstream else None
        if not upstream or upstream.get("status") != "completed":
            self._append_log(job, f"[chain] 上一镜任务 {dep_id} 未完成，本镜改为独立生成。")
            return
        source = Path(str(upstream.get("output_path") or ""))
        if not source.is_file() or source.stat().st_size <= 0:
            self._append_log(job, "[chain] 上一镜成片缺失，本镜改为独立生成。")
            return
        # 与 adopt_job_frame 共用同一个尾帧文件，避免重复抽帧。
        target = source.parent / f"asset-{dep_id}-last.png"
        try:
            if not target.is_file() or target.stat().st_size <= 0:
                _server_module().extract_video_frame(source, target, "last", settings)
            if not target.is_file() or target.stat().st_size <= 0:
                raise ApiError("尾帧抽取未生成图片。")
            params = job.get("params") or {}
            raw_path = str(params.get("storyboard_path") or "")
            board_path = (
                Path(raw_path)
                if raw_path
                else Path(job["output_path"]).with_suffix(".storyboard.json")
            )
            data = _server_module().read_json(board_path, None)
            shots = data.get("shots") if isinstance(data, dict) else None
            if not isinstance(shots, list) or not shots or not isinstance(shots[0], dict):
                raise ApiError("找不到本镜的 storyboard.json。")
            frame_path = str(target.resolve())
            shots[0]["first_frame"] = frame_path
            write_json_atomic(board_path, {"shots": shots})
            memory_board = params.get("storyboard")
            if isinstance(memory_board, list) and memory_board and isinstance(memory_board[0], dict):
                memory_board[0]["first_frame"] = frame_path
            self._append_log(
                job,
                f"[chain] {label} · 第 {index}/{total} 镜已衔接上一镜（{dep_id}）尾帧 {target.name}",
            )
        except Exception as error:  # noqa: BLE001 - degrade to an independent shot
            self._append_log(job, f"[chain] 首帧衔接失败，本镜改为独立生成：{error}")

    def _plan_initial_stages(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
    ) -> list[dict[str, Any]]:
        params = job.get("params") or {}
        tela = str(settings.get("tela_path") or "")
        final_output = Path(job["output_path"])
        kind = str(params.get("kind") or "render")
        if kind == "upscale" or params.get("mode") == "upscale":
            source = Path(str(params.get("source") or ""))
            return self._plan_upscale_stages(
                job, settings, params, final_output, source, use_job_command=True
            )
        dual = params.get("dual_pass")
        dual_command = params.get("dual_pass_command")
        if (
            isinstance(dual, dict)
            and dual.get("active")
            and (dual.get("preview") or (isinstance(dual_command, list) and dual_command))
        ):
            latent_path = Path(
                str(params.get("dual_pass_latent_path") or "")
                or str(
                    final_output.with_name(f"{final_output.stem}_p1_latent.safetensors")
                )
            )
            chained = params.get("chained_upscale")
            chained_enabled = isinstance(chained, dict) and bool(
                _payload_bool(chained.get("enabled"), default=False)
            )
            generation_output = (
                Path(str(params.get("stage1_output")))
                if chained_enabled and params.get("stage1_output")
                else final_output
            )
            split_step = dual.get("split_step")
            total_steps = dual.get("total_steps")
            p1_stage = {
                "kind": "tela",
                "role": "dual_pass_p1",
                "label": (
                    f"一采预览（0→{split_step}/{total_steps} 步）"
                    if dual.get("preview") else
                    f"双采阶段 1/2 · 一采（0→{split_step}/{total_steps} 步）"
                ),
                "command": [tela, *job["command"]],
                "output": latent_path,
                "weight": 1.0,
                "dual_pass_p1": True,
                "missing_message": f"一采未生成潜空间文件：{latent_path.name}",
            }
            if dual.get("preview"):
                return [p1_stage]
            p2_stage: dict[str, Any] = {
                "kind": "tela",
                "role": "generate",
                "label": f"双采阶段 2/2 · 二采（{split_step}→{total_steps} 步）",
                "command": list(dual_command),
                "output": generation_output,
                "weight": 1.0,
            }
            if chained_enabled:
                p2_stage["stage1"] = True
            return [p1_stage, p2_stage]
        chained = params.get("chained_upscale")
        if isinstance(chained, dict) and chained.get("enabled"):
            raw_stage1 = str(params.get("stage1_output") or "")
            stage1_output = (
                Path(raw_stage1)
                if raw_stage1
                else final_output.with_name(f"{final_output.stem}_stage1{final_output.suffix}")
            )
            return [
                {
                    "kind": "tela",
                    "role": "generate",
                    "label": "阶段 1/2 · 生成",
                    "command": [tela, *job["command"]],
                    "output": stage1_output,
                    "weight": 1.0,
                    "stage1": True,
                },
                {"kind": "pending", "label": "阶段 2/2 · 超分", "weight": 1.0},
            ]
        latent_path_raw = (
            str(params.get("latent_path") or "")
            if params.get("latent_chain_export")
            else ""
        )
        if latent_path_raw:
            latent_path = Path(latent_path_raw)
            encode_flags = latent_chain.encoding_flags_from_command(job["command"])
            provider = getattr(self, "capabilities_provider", None)
            capabilities = provider() if callable(provider) else None
            return [
                {
                    "kind": "tela",
                    "role": "generate_latent",
                    "label": "阶段 1/2 · 生成最终视频潜变量",
                    "command": [tela, *job["command"]],
                    "output": latent_path,
                    "weight": 1.0,
                    "missing_message": f"未生成最终视频潜变量：{latent_path.name}",
                },
                {
                    "kind": "tela",
                    "role": "decode",
                    "label": "阶段 2/2 · 连续解码导出 MP4",
                    "command": latent_chain.build_decode_command(
                        tela,
                        settings,
                        [latent_path],
                        final_output,
                        encode_flags=encode_flags,
                        capabilities=capabilities,
                    ),
                    "output": final_output,
                    "weight": 0.12,
                    "missing_message": f"连续解码结束，但未找到输出文件：{final_output.name}",
                },
            ]
        return [
            {
                "kind": "tela",
                "role": "generate",
                "label": "生成",
                "command": [tela, *job["command"]],
                "output": final_output,
                "weight": 1.0,
            }
        ]

    @staticmethod
    def _assign_stage_spans(stages: list[dict[str, Any]], start_index: int, cursor: float) -> None:
        remaining = stages[start_index:]
        total = sum(max(0.05, float(stage.get("weight") or 1.0)) for stage in remaining) or 1.0
        current = cursor
        for stage in remaining:
            span = (99.0 - cursor) * max(0.05, float(stage.get("weight") or 1.0)) / total
            stage["span"] = (current, current + span)
            current += span

    def refine_preview_job(
        self,
        job_id: str,
        action: str = "refine",
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Confirm a preview pass-1 job to submit pass 2, or discard its latent."""
        normalized_action = str(action or "refine").strip().lower()
        if normalized_action not in {"refine", "discard"}:
            raise ApiError("操作仅支持 refine 或 discard。")
        with self.lock:
            job = self.jobs.get(str(job_id or ""))
            if job is None:
                raise ApiError("找不到该任务。", 404)
            params = job.get("params") or {}
            if not params.get("dual_pass_preview"):
                raise ApiError("该任务不是预览双采任务。", 409)
            if job.get("status") != "completed":
                raise ApiError("预览任务尚未完成，无法精修或丢弃。", 409)
            state = str(job.get("preview_state") or "pending")
            if state == "discarded":
                raise ApiError("该预览已丢弃，无法再次操作。", 409)
            latent_path = str(params.get("dual_pass_latent_path") or "")
            dual_info = params.get("dual_pass") or {}
            source = dict(params.get("dual_pass_source_payload") or {})
            if not latent_path or not Path(latent_path).is_file():
                if normalized_action == "discard":
                    job["preview_state"] = "discarded"
                    self._persist()
                    return {"status": "discarded", "id": str(job_id)}
                raise ApiError("一采潜变量已不存在，请重新生成预览。", 409)
            if normalized_action == "discard":
                job["preview_state"] = "discarded"
                self._persist()
            else:
                job["preview_state"] = "refined" if state == "refined" else "pending"

        if normalized_action == "discard":
            try:
                Path(latent_path).unlink(missing_ok=True)
            except OSError:
                pass
            return {"status": "discarded", "id": str(job_id)}

        refine_payload = dict(source)
        for key in (
            "dual_pass_preview",
            "dual_pass_enabled",
            "dual_pass_split_step",
            "dual_pass_sampler",
            "dual_pass_spark_mode",
            "dual_pass_lora",
            "dual_pass_lora_strength",
            "dual_pass_extra_loras",
            "stop_after_step",
            "stop_preview",
            "resume_step",
            "decode",
            "refined_from",
        ):
            refine_payload.pop(key, None)
        refine_payload.update(
            {
                "canvas": latent_path,
                "resume_step": str(dual_info.get("split_step") or ""),
                "refined_from": str(job_id),
            }
        )
        if dual_info.get("sampler"):
            refine_payload["sampler"] = dual_info["sampler"]
        if dual_info.get("spark_mode") in {"on", "off"}:
            refine_payload["spark"] = dual_info["spark_mode"] == "on"
        new_job = self.create_job(refine_payload, capabilities=capabilities)
        with self.lock:
            job["preview_state"] = "refined"
            job["refined_job_id"] = new_job["id"]
            new_record = self.jobs.get(new_job["id"])
            if new_record is not None:
                new_params = new_record.setdefault("params", {})
                new_params["preview_latent_path"] = latent_path
                new_params["preview_job_id"] = str(job_id)
            self._persist()
        return new_job

    def _cleanup_dual_pass_latent(self, job: dict[str, Any]) -> None:
        """Remove pass-1 latents only after a successful completion.

        Preview jobs keep their latent until the user confirms refinement (or
        discards it); failed jobs keep it so pass 2 can be retried without
        re-running pass 1.
        """
        if job.get("status") != "completed":
            return
        params = job.get("params") or {}
        if params.get("dual_pass_preview"):
            return
        candidates = [
            str(params.get("dual_pass_latent_path") or ""),
            str(params.get("preview_latent_path") or ""),
        ]
        for raw in candidates:
            if not raw:
                continue
            try:
                Path(raw).unlink(missing_ok=True)
            except OSError:
                pass

    def _preserve_stage1(self, job: dict[str, Any]) -> None:
        params = job.setdefault("params", {})
        raw = str(params.get("stage1_output") or "")
        if not raw:
            return
        path = Path(raw)
        if not path.is_file():
            return
        saved = path.with_name(path.name.replace("_stage1.", "_stage1_saved."))
        if saved == path:
            saved = path.with_name(f"{path.stem}_saved{path.suffix}")
        try:
            os.replace(path, saved)
        except OSError:
            try:
                shutil.copy2(path, saved)
                path.unlink(missing_ok=True)
            except OSError:
                return
        params["stage1_saved"] = str(saved)
        params.pop("stage1_output", None)
        with self.lock:
            self._append_log(job, f"[stage] 已保留第一阶段成片：{saved.name}")
