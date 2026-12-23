from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    # Allow both `python webui/server.py` and `python -m webui.server`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "webui"

import argparse
import gc
import ipaddress
import json
import math
import mimetypes
import os
import queue
import re
import secrets
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

try:
    from .model_files import (
        checkpoint_mode_check,
        compute_model_readiness,
        inspect_model_entry,
    )
    from .model_downloads import ModelDownloadManager
    from .engine_upgrade import check_latest, compare, start_upgrade, status as upgrade_status
    from . import tela_pull
    from .tela_caps import (
        derive_capabilities,
        probe_tela_capabilities,
        supports_flag,
    )
    from .tela_hud import TelaHudParser, should_replace_hud_frame, split_hud_row
    from .tela_runtime import prepare_tela_command
    from .events import EventBus, format_sse
except ImportError:
    from model_files import (
        checkpoint_mode_check,
        compute_model_readiness,
        inspect_model_entry,
    )
    from model_downloads import ModelDownloadManager
    from engine_upgrade import check_latest, compare, start_upgrade, status as upgrade_status
    import tela_pull
    from tela_caps import (
        derive_capabilities,
        probe_tela_capabilities,
        supports_flag,
    )
    from tela_hud import TelaHudParser, should_replace_hud_frame, split_hud_row
    from tela_runtime import prepare_tela_command
    from events import EventBus, format_sse


# Core modules used by the server; tests import shared helpers from their own modules.
from . import media as _media_module
from .serve_manager import ServeManager, terminate_tela_pid
from . import instance_guard
from . import thumbnails
from .settings import (
    browse_paths,
    SettingsStore,
    _ai_settings_from_payload,
)
from .models import tela_environment, ModelInspector
from .jobs_data import (
    public_job,
    _job_basename,
    _job_workflow_id,
    _job_is_image,
    _job_lora_names,
    _normalized_origin,
    _job_origin,
    collect_drama_job_ids,
    _query_int,
    _pid_alive,
    _query_gpu_memory_used_mb,
)
from .media import (
    _find_ffmpeg,
    _find_ffprobe,
    color_match_image,
    probe_media_duration,
    split_video_chunks,
    concat_video_chunks,
)
from .core import (
    APP_ROOT,
    STATIC_DIR,
    DATA_DIR,
    UPLOADS_DIR,
    JOBS_FILE,
    DEFAULT_HOST,
    DEFAULT_PORT,
    MAX_JSON_BYTES,
    MAX_UPLOAD_BYTES,
    ALLOWED_EXTENSIONS,
    UPSCALE_VIDEO_EXTENSIONS,
    ApiError,
    utc_now,
    read_json,
    write_json_atomic,
    strip_ansi,
    json_dumps,
    JOB_WORKFLOW_LABELS,
    JOB_ORIGIN_STUDIO,
    JOB_ORIGIN_DRAMA,
    JOB_ORIGINS,
    JOB_ORIGIN_DIRS,
    JOB_ORIGIN_CANVAS,
    origin_output_dir,
    all_origin_output_dirs,
    settings_output_root,
)
from .ai_prompts import (
    call_ai_chat,
    fetch_ai_models,
    clean_ai_prompt,
    ai_prompt_section_names,
    requested_ai_segment_count,
    ai_generate_allows_segments,
    ai_prompt_validation_issues,
    normalize_explicit_ai_segments,
    build_ai_prompt_messages,
)
from .llm_vram import (
    auto_unload_local_llms,
    status_local_llms,
    unload_local_llms,
)
from .canvas import CanvasProjectStore
from .drama import (
    _drama_text,
    _extract_json_array,
    _normalize_ai_storyboard,
    DramaProjectStore,
    DramaSeriesStore,
)
from .render_flags import (
    parse_presets,
    _payload_bool,
    diagnose_job_error,
    command_display,
    _resolve_file_payload,
)
from .refmods import (
    refmods_directory,
    inspect_refmod,
    rewrite_refmod_metadata,
    make_refmod_thumbnail,
    scan_refmods,
    _validate_refmod_name,
    _parse_retention,
    build_refmod_command,
)
from .commands import (
    BATCH_SEED_MODES,
    expand_batch_seeds,
    _color_match_source,
    _effective_ram_budget,
    resolve_ram_budget,
    _upscale_output_extension,
    build_upscale_command,
    build_render_command,
    compile_render_plan,
    compile_upscale_plan,
    precheck_render_payload,
    precheck_upscale_payload,
    preview_render_command,
    _upscale_payload_from_params,
)
from .field_meta import BATCH_COUNT_MAX, BATCH_COUNT_MIN, payload_meta
from .payload_schema import normalize_payload, payload_kind
from . import memory_guard
from . import vram_guard


# 「清理素材缓存」只在素材类文件里挑选候选，绝不触碰任务输出本体、
# 日志、.meta.json 参数快照、storyboard.json 与 _stage1/_chunks 中间产物。
_MEDIA_NAME_RE = re.compile(
    r"[A-Za-z0-9._%\-]+\.(?:png|jpg|jpeg|webp|bmp|mp4|mov|webm|mkv|wav|mp3|flac|ogg|m4a)\b",
    re.IGNORECASE,
)


def _referenced_media_names(value: Any) -> set[str]:
    """Collect media filenames referenced anywhere in a JSON-like value.

    Handles ``/api/uploads/x``, ``/api/output/<category>/x`` (URL encoded),
    absolute Windows paths, plain filename fields and ``path:strength`` refs.
    Over-collecting is harmless: it only makes the cleanup more conservative.
    """
    names: set[str] = set()

    def visit(node: Any) -> None:
        if isinstance(node, str):
            normalized = node.replace("\\", "/")
            for match in _MEDIA_NAME_RE.finditer(normalized):
                name = urllib.parse.unquote(match.group(0))
                name = Path(name).name
                if name:
                    names.add(name)
        elif isinstance(node, dict):
            for item in node.values():
                visit(item)
        elif isinstance(node, (list, tuple, set)):
            for item in node:
                visit(item)

    visit(value)
    return names


def _is_material_file(category: str, name: str) -> bool:
    """Whether a file in a media directory is an adoptable/uploaded material."""
    if Path(name).suffix.lower() not in ALLOWED_EXTENSIONS:
        return False
    return category == "uploads" or name.startswith("asset-")


# Wrappers preserve monkeypatching of ``webui.server._find_ffmpeg`` in tests
# while delegating the actual ffmpeg work to the ``media`` module.
def apply_watermark_to_file(
    output_path: Path,
    watermark: dict[str, Any],
    settings: dict[str, Any],
) -> tuple[bool, str]:
    return _media_module.apply_watermark_to_file(
        output_path, watermark, settings, find_ffmpeg=_find_ffmpeg
    )


def extract_video_frame(
    source: Path,
    target: Path,
    position: str,
    settings: dict[str, Any],
) -> None:
    _media_module.extract_video_frame(
        source,
        target,
        position,
        settings,
        find_ffmpeg=_find_ffmpeg,
        find_ffprobe=_find_ffprobe,
    )


# W4A8/INT4 trades VRAM for speed: measured on sm_89 (RTX 4060 Laptop) it is
# ~15% slower overall than INT8 (DiT ~22% slower, partly offset by a faster
# 4-bit text encoder). The old 0.65 factor predicted the opposite.


# Ordered declaration of the render flags that simply mirror a normalized field.
# Special cases (preset ordering, --steps/--knots mutex, --ref/--lora loops,
# first/last frame, storyboard, extend, audio) stay explicit in build_render_command.


# Core flags owned by the WebUI contract; extra_args must not override them.


# Payload field -> (flag, fix value, fix label) for capabilities that
# build_render_command treats as critical (an unsupported flag aborts the render).


# 与前端 workflows.js 的 workflowLabel(shortTitle) 保持一致，供作品库服务端筛选。


class JobManager:
    def __init__(
        self,
        settings_store: SettingsStore,
        jobs_file: Path | None = None,
    ) -> None:
        self.settings_store = settings_store
        self.jobs_file = jobs_file or JOBS_FILE
        self.lock = threading.RLock()
        self.jobs: dict[str, dict[str, Any]] = {}
        self.queue: queue.Queue[str | None] = queue.Queue()
        self.current_process: subprocess.Popen[str] | None = None
        self.current_id: str | None = None
        self.stop_event = threading.Event()
        self.events = EventBus()
        self._last_progress_emit = 0.0
        self.shutdown_file = self.jobs_file.with_name("shutdown.json")
        self.shutdown_info: dict[str, Any] | None = None
        self.shutdown_batch_failed = False
        pending = read_json(self.shutdown_file, None)
        if isinstance(pending, dict) and float(pending.get("scheduled_at") or 0) > time.time():
            self.shutdown_info = pending
        # 由 App 注入：返回所有被短剧项目/系列引用的生成任务 id，用于归类旧任务。
        self.drama_job_ids_provider: Any = None
        self._load()
        self._cleanup_orphan_chunks()
        self.worker = threading.Thread(target=self._worker_loop, name="tela-worker", daemon=True)
        self.worker.start()

    def _load(self) -> None:
        loaded = read_json(self.jobs_file, [])
        if not isinstance(loaded, list):
            return
        changed = False
        for job in loaded:
            if not isinstance(job, dict) or not job.get("id"):
                continue
            if job.get("status") in {"queued", "running"}:
                output_path = Path(job.get("output_path") or "")
                output_ready = output_path.is_file() and output_path.stat().st_size > 0
                if (
                    job.get("status") == "running"
                    and _pid_alive(job.get("pid"))
                    and not output_ready
                ):
                    # WebUI 重启时直接中断上次残留的渲染进程，避免孤儿进程继续占显存。
                    terminate_tela_pid(job.get("pid"))
                if output_ready:
                    job["status"] = "completed"
                    job["progress"] = 100.0
                    job["error"] = ""
                    job["finished_at"] = job.get("finished_at") or utc_now()
                    if job.get("started_epoch"):
                        job["elapsed_s"] = round(
                            max(0.0, time.time() - float(job["started_epoch"])), 2
                        )
                    changed = True
                else:
                    job["status"] = "interrupted"
                    job["error"] = "WebUI 上次关闭时任务尚未完成。"
                    job["finished_at"] = utc_now()
                    changed = True
            self.jobs[str(job["id"])] = job
        if changed:
            self._persist()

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
                if job.get("status") == "running" and _pid_alive(job.get("pid"))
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
        """收尾服务重启后遗留的任务：进程已退出或输出文件已生成时更新状态。"""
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
                output_ready = output_path.is_file() and output_path.stat().st_size > 0
                if status == "running":
                    if job.get("pid"):
                        if _pid_alive(job["pid"]):
                            continue
                    else:
                        started_epoch = job.get("started_epoch")
                        if started_epoch and time.time() - float(started_epoch) < 30:
                            continue
                    if output_ready:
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
                elif status == "interrupted" and output_ready:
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

    def _jobs_snapshot_locked(self) -> dict[str, Any]:
        """Build the same payload shape as ``/api/jobs`` (caller holds self.lock)."""
        ordered = sorted(
            (
                job
                for job in self.jobs.values()
                if job.get("kind") != "refmod"
            ),
            key=lambda job: job.get("created_at") or "",
            reverse=True,
        )
        jobs = [public_job(job) for job in ordered[:200]]
        return {"jobs": jobs, "total": len(ordered), "offset": 0, "limit": 200}

    def _persist(self) -> None:
        with self.lock:
            ordered = sorted(
                self.jobs.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            persisted = [
                {
                    key: value
                    for key, value in job.items()
                    if key not in {"hud_lines", "hud_status"}
                }
                for job in ordered
            ]
            write_json_atomic(self.jobs_file, persisted)
            if self.events.subscriber_count:
                self.events.publish("jobs", self._jobs_snapshot_locked())

    def _emit_progress(self, job: dict[str, Any], force: bool = False) -> None:
        """Throttled progress/HUD push for SSE clients."""
        if not self.events.subscriber_count:
            return
        now = time.monotonic()
        if not force and now - self._last_progress_emit < 0.35:
            return
        self._last_progress_emit = now
        self.events.publish(
            "progress",
            {
                "id": job["id"],
                "status": job.get("status"),
                "progress": float(job.get("progress") or 0),
                "hud_lines": list(job.get("hud_lines") or []),
                "hud_status": str(job.get("hud_status") or ""),
                "stage_label": str(job.get("stage_label") or ""),
                "peak_vram_mb": int(job.get("peak_vram_mb") or 0),
                "elapsed_s": round(
                    max(0.0, time.time() - float(job["started_epoch"])), 2
                ) if job.get("started_epoch") else 0.0,
            },
        )

    def list_jobs(self, include_internal: bool = False) -> list[dict[str, Any]]:
        return self.list_jobs_page(include_internal=include_internal)["jobs"]

    def list_jobs_page(
        self,
        include_internal: bool = False,
        offset: int = 0,
        limit: int = 200,
        category: str = "",
        workflow: str = "",
        checkpoint: str = "",
        lora: str = "",
        status: str = "",
        origin: str = "",
        q: str = "",
        sort: str = "newest",
    ) -> dict[str, Any]:
        """分页返回任务列表，并附带分类计数与筛选项。

        不带参数调用时等价于旧的 ``list_jobs()``（按创建时间倒序的前 200 条），
        作品库通过 offset/limit 与筛选参数逐页读取，不再受 200 条上限限制。

        计数与筛选项按「除自身维度外」的其他条件动态收敛：选中「短剧」后，
        视频/图片计数和工作流、主模型、LoRA 选项只反映短剧作品，避免出现
        顶部计数与筛选结果互相矛盾。
        """
        self._reconcile_orphans()
        with self.lock:
            jobs = sorted(
                (
                    job
                    for job in self.jobs.values()
                    if include_internal or job.get("kind") != "refmod"
                ),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )

        provider = self.drama_job_ids_provider
        drama_ids = set(provider() or ()) if callable(provider) else set()
        query_tokens = [token for token in str(q or "").strip().lower().split() if token]
        status_filter = str(status or "").strip().lower()

        # 每个任务只解析一次字段，计数与分面共用，避免多次遍历重复取参。
        records: list[dict[str, Any]] = []
        for job in jobs:
            params = job.get("params")
            params = params if isinstance(params, dict) else {}
            job_origin = _job_origin(job, drama_ids)
            records.append(
                {
                    "job": job,
                    "origin": job_origin,
                    # 作品库只分「创作台/短剧」两类，画布作品归入创作台展示，
                    # 但落盘仍用 canvas 分类目录。
                    "display_origin": (
                        job_origin
                        if job_origin in {JOB_ORIGIN_STUDIO, JOB_ORIGIN_DRAMA}
                        else JOB_ORIGIN_STUDIO
                    ),
                    "image": _job_is_image(job),
                    "workflow": JOB_WORKFLOW_LABELS.get(_job_workflow_id(params), ""),
                    "checkpoint": _job_basename(params.get("checkpoint")),
                    "loras": _job_lora_names(params),
                    "search": " ".join(
                        (
                            str(job.get("title") or ""),
                            str(job.get("id") or ""),
                            str(params.get("prompt") or ""),
                            str(params.get("negative_prompt") or ""),
                            str(params.get("name") or ""),
                        )
                    ).lower(),
                }
            )

        def match(record: dict[str, Any], skip: tuple[str, ...] = ()) -> bool:
            if "origin" not in skip and origin in {JOB_ORIGIN_STUDIO, JOB_ORIGIN_DRAMA}:
                if record["display_origin"] != origin:
                    return False
            if "category" not in skip:
                if category == "image" and not record["image"]:
                    return False
                if category == "video" and record["image"]:
                    return False
            if "workflow" not in skip and workflow and record["workflow"] != workflow:
                return False
            if "checkpoint" not in skip and checkpoint and record["checkpoint"] != checkpoint:
                return False
            if "lora" not in skip and lora and lora not in record["loras"]:
                return False
            if "status" not in skip and status_filter:
                job_status = record["job"].get("status")
                if status_filter == "success" and job_status != "completed":
                    return False
                if status_filter == "failed" and job_status != "failed":
                    return False
                if status_filter == "active" and job_status not in {"queued", "running"}:
                    return False
                if status_filter == "canceled" and job_status not in {"canceled", "interrupted"}:
                    return False
            if "q" not in skip and query_tokens:
                if not all(token in record["search"] for token in query_tokens):
                    return False
            return True

        # 分类计数与筛选项基于全部任务，但会按其他已选条件收敛。
        counts = {"all": 0, "video": 0, "image": 0}
        origin_counts = {"all": 0, JOB_ORIGIN_STUDIO: 0, JOB_ORIGIN_DRAMA: 0}
        workflows: set[str] = set()
        checkpoints: set[str] = set()
        loras: set[str] = set()
        for record in records:
            if match(record, skip=("category",)):
                counts["all"] += 1
                counts["image" if record["image"] else "video"] += 1
            if match(record, skip=("origin",)):
                origin_counts["all"] += 1
                origin_counts[record["display_origin"]] += 1
            if match(record, skip=("workflow",)):
                if record["workflow"]:
                    workflows.add(record["workflow"])
            if match(record, skip=("checkpoint",)):
                if record["checkpoint"]:
                    checkpoints.add(record["checkpoint"])
            if match(record, skip=("lora",)):
                loras.update(record["loras"])

        # 已选中的值即使暂时没有匹配项也保留在选项里，避免下拉框显示为空。
        if workflow:
            workflows.add(workflow)
        if checkpoint:
            checkpoints.add(checkpoint)
        if lora:
            loras.add(lora)

        filtered = [record for record in records if match(record)]
        sort_key = str(sort or "newest").strip().lower()
        if sort_key == "oldest":
            filtered = sorted(
                filtered,
                key=lambda record: record["job"].get("created_at") or "",
            )
        elif sort_key == "elapsed":
            def elapsed_value(record: dict[str, Any]) -> float:
                job = record["job"]
                if job.get("status") == "running" and job.get("started_epoch"):
                    return max(0.0, time.time() - float(job["started_epoch"]))
                return float(job.get("elapsed_s") or 0)

            filtered = sorted(
                filtered,
                key=lambda record: (
                    elapsed_value(record),
                    record["job"].get("created_at") or "",
                ),
                reverse=True,
            )
        total = len(filtered)
        offset = max(0, offset)
        limit = max(1, limit)
        page = filtered[offset : offset + limit]
        return {
            "jobs": [
                public_job(record["job"], origin=record["display_origin"])
                for record in page
            ],
            "total": total,
            "total_all": len(jobs),
            "offset": offset,
            "limit": limit,
            "has_more": offset + len(page) < total,
            "counts": counts,
            "origin_counts": origin_counts,
            "facets": {
                "workflows": sorted(workflows),
                "checkpoints": sorted(checkpoints),
                "loras": sorted(loras),
            },
        }

    def get_job(self, job_id: str) -> dict[str, Any]:
        self._reconcile_orphans()
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            return public_job(job)

    def history_stats(self, mode: str) -> dict[str, Any]:
        """Summarize recent jobs of the same mode for the pre-flight panel."""
        with self.lock:
            jobs = [
                job
                for job in self.jobs.values()
                if job.get("kind") != "refmod"
                and str((job.get("params") or {}).get("mode") or "") == mode
            ]
        jobs.sort(key=lambda job: job.get("created_at") or "", reverse=True)
        recent = jobs[:20]
        completed = [job for job in recent if job.get("status") == "completed"]
        failed = [
            job
            for job in recent
            if job.get("status") in {"failed", "interrupted"}
        ]
        durations = [
            float(job.get("elapsed_s") or 0)
            for job in completed
            if float(job.get("elapsed_s") or 0) > 0
        ]
        last_failure = failed[0] if failed else None
        return {
            "total": len(recent),
            "completed": len(completed),
            "failed": len(failed),
            "average_elapsed_s": round(sum(durations) / len(durations), 1)
            if durations
            else 0.0,
            "last_error": str((last_failure or {}).get("error") or ""),
        }

    def _recent_log_tail(self, job: dict[str, Any], limit: int = 30) -> str:
        try:
            lines = Path(job["log_path"]).read_text(
                encoding="utf-8", errors="replace"
            ).splitlines()
        except OSError:
            return ""
        return "\n".join(lines[-limit:])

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
            params = json.loads(
                json.dumps(source.get("params") or {}, ensure_ascii=False)
            )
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
        stage1_output = (
            output_dir / f"{job_id}_stage1{extension}" if chained_enabled else None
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
        log_path.write_text("\n".join(log_lines) + "\n\n", encoding="utf-8")
        with self.lock:
            if not any(item.get("status") in {"queued", "running"} for item in self.jobs.values()):
                self.shutdown_batch_failed = False
            self.jobs[job_id] = job
        self._persist()
        self.queue.put(job_id)
        return public_job(job)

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
            threading.Timer(3.0, self._force_kill, args=(process,)).start()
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
                candidates.append(
                    str(Path(output_path).with_name(f"{Path(output_path).stem}.storyboard.json"))
                )
            storyboard_path = (job.get("params") or {}).get("storyboard_path")
            if storyboard_path:
                candidates.append(str(storyboard_path))
            stage1_saved = (job.get("params") or {}).get("stage1_saved")
            if stage1_saved:
                candidates.append(str(stage1_saved))
            removed: list[str] = []
            for raw in candidates:
                if not raw:
                    continue
                path = Path(raw)
                try:
                    if path.is_file():
                        path.unlink()
                        removed.append(str(path))
                except OSError:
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

    def _append_log(self, job: dict[str, Any], line: str) -> None:
        clean = line.rstrip("\n")
        log_path = Path(job["log_path"])
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8", errors="replace") as handle:
                handle.write(clean + "\n")
        except OSError:
            pass
        if self.events.subscriber_count:
            self.events.publish("log", {"id": job["id"], "line": clean})

    @staticmethod
    def _write_sidecar(job: dict[str, Any]) -> None:
        """在输出文件旁写入参数快照，便于脱离 jobs.json 复现。"""
        if not job.get("write_sidecar", True):
            return
        output_path = Path(job["output_path"])
        sidecar = output_path.with_suffix(".meta.json")
        payload = {
            "id": job["id"],
            "title": job["title"],
            "status": job["status"],
            "created_at": job.get("created_at", ""),
            "started_at": job.get("started_at", ""),
            "finished_at": job.get("finished_at", ""),
            "elapsed_s": job.get("elapsed_s", 0.0),
            "peak_vram_mb": job.get("peak_vram_mb", 0),
            "diagnosis": diagnose_job_error(job),
            "output": output_path.name,
            "params": job.get("params", {}),
            "command": job.get("command", []),
        }
        try:
            write_json_atomic(sidecar, payload)
        except OSError:
            pass

    def read_logs(self, job_id: str, tail: int = 300) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            log_path = Path(job["log_path"])
            status = job["status"]
            hud_lines = list(job.get("hud_lines") or [])
            hud_status = str(job.get("hud_status") or "")
        try:
            lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            lines = []
        tail = max(20, min(2000, tail))
        return {
            "id": job_id,
            "status": status,
            "text": "\n".join(lines[-tail:]),
            "line_count": len(lines),
            "hud_lines": hud_lines,
            "hud_status": hud_status,
        }

    _SHOT_POSITION_RE = re.compile(
        r"(?:→\s*shot_(\d+)_(\d+)\b|\bshot\s+i=(\d+)/(\d+)\b)",
        re.IGNORECASE,
    )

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

    def _update_progress(self, job: dict[str, Any], line: str) -> None:
        if self._track_shot_position(job, line):
            self._apply_progress(job, 0.0)
        new_progress: float | None = None
        percent_match = re.search(r"(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%", line)
        if percent_match:
            try:
                candidate = float(percent_match.group(1))
                if 0 <= candidate <= 100:
                    new_progress = candidate
            except ValueError:
                pass
        if new_progress is None:
            step_match = re.search(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", line, re.IGNORECASE)
            if step_match:
                current = int(step_match.group(1))
                total = max(1, int(step_match.group(2)))
                new_progress = min(96.0, current / total * 96.0)
        if new_progress is not None:
            self._apply_progress(job, new_progress)

    @staticmethod
    def _apply_progress(job: dict[str, Any], candidate: float) -> None:
        current_progress = float(job.get("progress") or 0)
        candidate = max(0.0, min(100.0, float(candidate)))
        shot_total = int(job.get("_shot_total") or 0)
        if shot_total > 1:
            shot_index = max(1, min(shot_total, int(job.get("_shot_index") or 1)))
            candidate = ((shot_index - 1) + candidate / 100.0) / shot_total * 100.0
            running_cap = 99.5
        else:
            running_cap = 96.0
        span = job.get("_stage_range")
        if isinstance(span, (list, tuple)) and len(span) == 2:
            start, end = float(span[0]), float(span[1])
            ratio = candidate / 100.0
            mapped = start + (end - start) * ratio
            ceiling = max(start, end - 0.05)
            job["progress"] = max(current_progress, min(ceiling, mapped))
            return
        job["progress"] = max(current_progress, min(running_cap, candidate))

    def _update_hud_progress(self, job: dict[str, Any], rows: list[str]) -> None:
        """Tela HUD reports `step N/M` plus a bar; it has no numeric percent.

        Spark percentages and VRAM numbers also appear in the same frame, so a
        generic `N%` scan would produce bogus values.  Only the stage label and
        step counter are trustworthy here.  Storyboard runs report
        `→ shot_i/N` markers, which spread progress across all shots instead of
        jumping to ~96% after the first shot finishes.
        """
        for row in rows:
            plain = strip_ansi(row).replace("▀", "")
            if self._track_shot_position(job, plain):
                self._apply_progress(job, 0.0)
                continue
            step_match = re.search(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", plain, re.IGNORECASE)
            if step_match:
                current = int(step_match.group(1))
                total = max(1, int(step_match.group(2)))
                self._apply_progress(job, min(96.0, current / total * 96.0))
                continue
            if re.search(r"\bdone\s+\d+\s*/\s*\d+\b", plain, re.IGNORECASE):
                self._apply_progress(job, 96.0)
            elif re.search(r"\bdecode\b", plain, re.IGNORECASE):
                self._apply_progress(job, 92.0)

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
        duration = probe_media_duration(source, settings)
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
        chunks = split_video_chunks(
            source,
            chunk_dir,
            seconds,
            settings,
            should_cancel=lambda: bool(job.get("cancel_requested")),
        )
        durations = [probe_media_duration(chunk, settings) for chunk in chunks]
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
            self._append_log(job, f"[chain] 上一镜成片缺失，本镜改为独立生成。")
            return
        # 与 adopt_job_frame 共用同一个尾帧文件，避免重复抽帧。
        target = source.parent / f"asset-{dep_id}-last.png"
        try:
            if not target.is_file() or target.stat().st_size <= 0:
                extract_video_frame(source, target, "last", settings)
            if not target.is_file() or target.stat().st_size <= 0:
                raise ApiError("尾帧抽取未生成图片。")
            params = job.get("params") or {}
            raw_path = str(params.get("storyboard_path") or "")
            board_path = (
                Path(raw_path)
                if raw_path
                else Path(job["output_path"]).with_suffix(".storyboard.json")
            )
            data = read_json(board_path, None)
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
            and isinstance(dual_command, list)
            and dual_command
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
            return [
                {
                    "kind": "tela",
                    "role": "dual_pass_p1",
                    "label": f"双采阶段 1/2 · 一采（0→{split_step}/{total_steps} 步）",
                    "command": [tela, *job["command"]],
                    "output": latent_path,
                    "weight": 1.0,
                    "dual_pass_p1": True,
                    "missing_message": f"双采阶段 1/2 未生成潜空间文件：{latent_path.name}",
                },
                p2_stage,
            ]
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

    def _cleanup_dual_pass_latent(self, job: dict[str, Any]) -> None:
        """Remove the intermediate pass-1 latent after a dual-pass job ends."""
        raw = str((job.get("params") or {}).get("dual_pass_latent_path") or "")
        if not raw:
            return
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
                    notes = auto_cleanup_for_memory(settings)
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
            with self.lock:
                job["hud_status"] = plain
                if plain:
                    self._update_progress(job, plain)
                self._emit_progress(job)

        def on_hud_log(raw: str) -> None:
            line = strip_ansi(raw).strip()
            if not line:
                return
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

                def monitor_vram() -> None:
                    while not vram_stop.is_set():
                        used = _query_gpu_memory_used_mb(settings.get("device"))
                        if used > 0:
                            with self.lock:
                                job["peak_vram_mb"] = max(
                                    int(job.get("peak_vram_mb") or 0),
                                    used,
                                )
                        vram_stop.wait(2.0)

                if shutil.which("nvidia-smi"):
                    vram_thread = threading.Thread(
                        target=monitor_vram,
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
                            concat_video_chunks(
                                stage["chunks"],
                                stage["output"],
                                settings,
                                original_audio=stage.get("original"),
                                should_cancel=lambda: bool(job.get("cancel_requested")),
                            )
                            source_duration = probe_media_duration(
                                Path(stage["original"]), settings
                            ) if stage.get("original") else None
                            output_duration = probe_media_duration(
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
                            self._append_log(job, "[watermark] 正在叠加右下角灰色水印…")
                        watermark_applied, watermark_error = apply_watermark_to_file(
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


def _run_ai_request(
    handler: Callable[[dict[str, Any]], dict[str, Any]],
    payload: dict[str, Any],
    settings: dict[str, Any],
) -> dict[str, Any]:
    """Run a full AI request (including validation retries) and release local
    LLM VRAM afterwards when the ``ai_auto_unload`` setting is enabled."""
    try:
        return handler(payload)
    finally:
        auto_unload_local_llms(settings)


class App:
    def __init__(self) -> None:
        self.settings = SettingsStore()
        self.settings.snapshot()
        for directory in (UPLOADS_DIR, *all_origin_output_dirs(settings_output_root(self.settings.snapshot()))):
            directory.mkdir(parents=True, exist_ok=True)
        self.inspector = ModelInspector(self.settings)
        self.jobs = JobManager(self.settings)
        self.drama = DramaProjectStore()
        self.drama_series = DramaSeriesStore()
        self.canvas = CanvasProjectStore()
        self._drama_ids_cache: tuple[tuple[int, int], set[str]] | None = None
        self._refmods_cache: tuple[Any, dict[str, Any]] | None = None
        self.jobs.drama_job_ids_provider = self._drama_job_ids
        self.downloads = ModelDownloadManager(
            self.settings,
            DATA_DIR / "model_downloads.json",
        )
        self.presets = parse_presets(self.settings.snapshot())
        self.serve = ServeManager(self.settings)

    def _drama_job_ids(self) -> set[str]:
        """Collect drama-owned job ids, re-reading stores only after a mutation."""
        key = (self.drama.revision, self.drama_series.revision)
        cached = self._drama_ids_cache
        if cached is not None and cached[0] == key:
            return set(cached[1])
        ids = collect_drama_job_ids(self.drama.list(), self.drama_series.list())
        self._drama_ids_cache = (key, set(ids))
        return set(ids)

    def _job_origin_for_output(self, job: dict[str, Any]) -> str:
        """Origin lookup that also works on minimal App stand-ins used in tests."""
        provider = self._drama_job_ids if hasattr(self, "drama") else None
        return _job_origin(job, provider() if provider else None)

    def capabilities(self) -> dict[str, Any]:
        inspection = self.inspector.get()
        capabilities = inspection.get("system", {}).get("capabilities")
        return capabilities if isinstance(capabilities, dict) else {}

    def serve_status(self) -> dict[str, Any]:
        return self.serve.status()

    def serve_start(self) -> dict[str, Any]:
        return self.serve.start()

    def serve_stop(self) -> dict[str, Any]:
        return self.serve.stop()

    def serve_free(self) -> dict[str, Any]:
        result = self.serve.free()
        status = self.serve.status()
        status["free"] = result
        return status

    def free_all_vram(self) -> dict[str, Any]:
        """Release all reclaimable VRAM: warm serve weights + local LLM runtimes.

        Works whether or not `tela serve` is running.  Always returns the serve
        status shape so any UI consuming it cannot misread a stopped engine.
        """
        serve_result: dict[str, Any] | None = None
        if self.serve.status().get("running"):
            try:
                serve_result = self.serve.free()
            except ApiError as error:
                serve_result = {"ok": False, "error": error.message}
        else:
            # WebUI 重启后可能丢失子进程句柄，但端口上仍有活着的 tela serve
            serve_result = self.serve.free_if_listening()
        llm_result = self.unload_llm_vram()
        status = self.serve.status()
        status["serve_free"] = serve_result
        status["llm_free"] = llm_result
        return status

    def create_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.jobs.create_job(payload, capabilities=self.capabilities())

    def _origin_media_dirs(self) -> list[Path]:
        """All directories that may hold generated media (classified outputs + uploads)."""
        return [
            *all_origin_output_dirs(settings_output_root(self.settings.snapshot())),
            UPLOADS_DIR,
        ]

    def _unlink_job_derived_files(self, job_id: str) -> list[str]:
        """Delete adopted clips/frames derived from a job (``asset-<job_id>*``)."""
        removed: list[str] = []
        marker = f"asset-{job_id}"
        for directory in self._origin_media_dirs():
            if not directory.is_dir():
                continue
            for path in directory.glob(f"{marker}*"):
                if not path.is_file():
                    continue
                try:
                    path.unlink()
                    removed.append(str(path))
                except OSError:
                    pass
        return removed

    @staticmethod
    def _detach_asset_refs(assets: Any, job_id: str, marker: str) -> tuple[list[dict[str, Any]], bool]:
        """Clear generated reference images from character/scene assets derived from a job.

        Keeps the creative definition (name, description, style, appearance, voice,
        refmod) intact -- only the job-produced reference image and its status go away.
        """
        cleaned: list[dict[str, Any]] = []
        changed = False
        for raw in assets or []:
            item = dict(raw) if isinstance(raw, dict) else {}
            refs = " ".join(
                str(item.get(key) or "")
                for key in ("ref_path", "ref_url", "generation_job_id", "source_job_id")
            )
            if (
                job_id == str(item.get("generation_job_id") or "")
                or job_id == str(item.get("source_job_id") or "")
                or marker in refs
            ):
                changed = True
                for key in ("ref_path", "ref_url", "generation_job_id", "source_job_id"):
                    if key in item:
                        item[key] = ""
                item["status"] = "draft"
            cleaned.append(item)
        return cleaned, changed

    def _detach_job_references(self, job_id: str) -> list[str]:
        """Clear drama/canvas project references to a deleted job and its final film."""
        removed: list[str] = []
        marker = f"asset-{job_id}"
        # 系列共享资产库：角色/场景的参考图由作品库任务生成，任务删除后必须一并失效，
        # 否则「角色库/场景/分镜」会继续显示已就绪的空图与 ready 状态。
        for series in self.drama_series.list():
            series_id = str(series.get("id") or "")
            if not series_id:
                continue
            patch: dict[str, Any] = {}
            for key in ("characters", "scenes"):
                cleaned, changed = self._detach_asset_refs(series.get(key), job_id, marker)
                if changed:
                    patch[key] = cleaned
            if patch:
                self.drama_series.update(series_id, patch)
        for project in self.drama.list():
            project_id = str(project.get("id") or "")
            if not project_id:
                continue
            render_affected = str(project.get("render_job_id") or "") == job_id
            patch: dict[str, Any] = {}
            for key in ("characters", "scenes"):
                cleaned, changed = self._detach_asset_refs(project.get(key), job_id, marker)
                if changed:
                    patch[key] = cleaned
            shots: list[dict[str, Any]] = []
            for shot in project.get("shots") or []:
                item = dict(shot)
                refs = " ".join(
                    str(item.get(key) or "")
                    for key in (
                        "job_id", "source_job_id", "keyframe_job_id",
                        "output_url", "output_path", "keyframe_url", "keyframe_path",
                    )
                )
                if job_id == str(item.get("job_id") or "") or marker in refs:
                    render_affected = True
                    for key in (
                        "output_url", "output_path", "output_name", "output_fingerprint",
                        "source_job_id", "keyframe_url", "keyframe_path",
                        "keyframe_job_id", "keyframe_status", "job_id",
                    ):
                        if key in item:
                            item[key] = ""
                    item["status"] = "draft"
                shots.append(item)
            if not render_affected and not patch:
                continue
            update: dict[str, Any] = {**patch}
            if render_affected:
                update.update({
                    "shots": shots,
                    "render_output_url": "",
                    "render_job_id": "",
                    "render_status": "",
                    "render_queue": [],
                })
                safe_id = re.sub(r"[^A-Za-z0-9_-]+", "_", project_id)[:80] or "project"
                for directory in self._origin_media_dirs():
                    final = directory / f"asset-drama-{safe_id}-final.mp4"
                    if final.is_file():
                        try:
                            final.unlink()
                            removed.append(str(final))
                        except OSError:
                            pass
            self.drama.update(project_id, update)
        for project in self.canvas.list():
            canvas_id = str(project.get("id") or "")
            if not canvas_id:
                continue
            changed = False
            nodes: list[dict[str, Any]] = []
            for node in project.get("nodes") or []:
                item = dict(node)
                asset = dict(item.get("asset") or {})
                refs = " ".join(
                    str(value or "")
                    for value in (
                        item.get("job_id"), asset.get("source_job_id"),
                        asset.get("url"), asset.get("path"), asset.get("name"),
                    )
                )
                if (
                    job_id == str(item.get("job_id") or "")
                    or job_id == str(asset.get("source_job_id") or "")
                    or marker in refs
                ):
                    changed = True
                    item["job_id"] = ""
                    item["job_status"] = ""
                    item["error"] = ""
                    if item.get("type") in {"image", "video"}:
                        item["asset"] = {}
                nodes.append(item)
            if changed:
                self.canvas.update(canvas_id, {"nodes": nodes})
        return removed

    def delete_job_with_links(self, job_id: str) -> dict[str, Any]:
        """Delete a library job together with every linked media file/reference."""
        with self.jobs.lock:
            job = dict(self.jobs.jobs.get(job_id) or {})
        if not job:
            raise ApiError("任务不存在。", 404)
        result = self.jobs.delete_job(job_id)
        base_count = len(result.get("removed") or [])
        removed = list(result.get("removed") or [])
        removed += self._unlink_job_derived_files(job_id)
        removed += self._detach_job_references(job_id)
        result["removed"] = removed
        result["linked_removed"] = len(removed) - base_count
        return result

    def retry_job(self, job_id: str) -> dict[str, Any]:
        return self.jobs.retry_job(job_id, capabilities=self.capabilities())

    def retry_stage2(self, job_id: str) -> dict[str, Any]:
        return self.jobs.retry_stage2(job_id, capabilities=self.capabilities())

    def start_model_download(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.downloads.start(payload)
        except ValueError as error:
            raise ApiError(str(error)) from error

    def _media_cache_dirs(self) -> list[tuple[str, Path]]:
        """All directories holding adoptable material: uploads + per-origin output."""
        dirs: list[tuple[str, Path]] = [("uploads", UPLOADS_DIR)]
        settings = getattr(self, "settings", None)
        if settings is None:
            return dirs
        root = settings_output_root(settings.snapshot())
        dirs.extend(
            (category, origin_output_dir(root, category)) for category in JOB_ORIGIN_DIRS.values()
        )
        return dirs

    def _referenced_uploads(self) -> set[str]:
        names: set[str] = set()
        with self.jobs.lock:
            jobs = list(self.jobs.jobs.values())
        for source in (jobs, self.drama.list(), self.drama_series.list(), self.canvas.list()):
            names.update(_referenced_media_names(source))
        return names

    def _upload_cache_candidates(self) -> list[dict[str, Any]]:
        used = self._referenced_uploads()
        files: list[dict[str, Any]] = []
        for category, directory in self._media_cache_dirs():
            if not directory.is_dir():
                continue
            for path in sorted(directory.glob("*")):
                if not path.is_file() or not _is_material_file(category, path.name):
                    continue
                files.append(
                    {
                        "name": path.name,
                        "category": category,
                        "size": path.stat().st_size,
                        "used": path.name in used,
                    }
                )
        return files

    def uploads_stats(self) -> dict[str, Any]:
        files = self._upload_cache_candidates()
        unused = [item for item in files if not item["used"]]
        categories: dict[str, dict[str, int]] = {}
        for item in unused:
            bucket = categories.setdefault(item["category"], {"count": 0, "bytes": 0})
            bucket["count"] += 1
            bucket["bytes"] += item["size"]
        return {
            "count": len(files),
            "bytes": sum(item["size"] for item in files),
            "used_count": len(files) - len(unused),
            "unused_count": len(unused),
            "unused_bytes": sum(item["size"] for item in unused),
            "unused": unused[:200],
            "categories": categories,
        }

    def cleanup_uploads(self, payload: dict[str, Any]) -> dict[str, Any]:
        candidates = self._upload_cache_candidates()
        # 删除前重新算一次引用：确认弹窗打开期间新产生的引用不能被误删。
        used = self._referenced_uploads()
        allowed = {item["name"] for item in candidates if not item["used"]}
        requested = payload.get("names")
        if requested is None:
            targets = allowed
        elif isinstance(requested, list):
            targets = allowed.intersection({str(name) for name in requested})
        else:
            raise ApiError("文件列表格式无效。")
        dirs = dict(self._media_cache_dirs())
        removed: list[str] = []
        freed = 0
        for item in candidates:
            name = item["name"]
            if name not in targets or name in used:
                continue
            directory = dirs.get(item["category"])
            if directory is None or not _is_material_file(item["category"], name):
                continue
            path = (directory / name).resolve()
            # 双重确认目录白名单，拒绝任何越界路径。
            if directory.resolve() not in path.parents or not path.is_file():
                continue
            size = path.stat().st_size
            try:
                path.unlink()
            except OSError:
                continue
            removed.append(name)
            freed += size
        return {"removed": removed, "bytes": freed}

    def engine_upgrade_info(self, force: bool = False) -> dict[str, Any]:
        # 根据显卡驱动版本选 cu134 / cu128 安装包（CUDA 13.0+ 才可用 cu134）。
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            driver_version = int(gpu.get("driver_version") or 0)
        except (TypeError, ValueError):
            driver_version = 0
        info = check_latest(force, driver_version)
        current = str(self.capabilities().get("version") or "").lstrip("v")
        info.update(
            {
                "current_version": current,
                "tela_path": self.settings.snapshot()["tela_path"],
                "update_available": bool(info.get("ok") and compare(current, str(info.get("version") or ""))),
                "busy": bool(self.jobs.current_process and self.jobs.current_process.poll() is None),
                "progress": upgrade_status(),
            }
        )
        return info

    def start_engine_upgrade(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.jobs.lock:
            active = any(job.get("status") in {"queued", "running"} for job in self.jobs.jobs.values())
            process_running = bool(self.jobs.current_process and self.jobs.current_process.poll() is None)
        if active or process_running:
            raise ApiError("请先停止正在生成或排队中的任务，再升级引擎。", 409)
        try:
            return start_upgrade(payload, str(self.settings.snapshot()["tela_path"]))
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def tela_pull_info(self) -> dict[str, Any]:
        settings = self.settings.snapshot()
        models_dir = str(settings.get("models_dir") or "")
        info = tela_pull.list_recipes(str(settings["tela_path"]), models_dir=models_dir)
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            cc = int(gpu.get("cc") or 0)
        except (TypeError, ValueError):
            cc = 0
        info["arch"] = tela_pull.arch_class(cc)
        info["status"] = tela_pull.status()
        local = tela_pull.scan_local_models(models_dir)
        info["local_models"] = local
        info["project_models"] = tela_pull.project_model_status(local)
        info["serve_use_local_models"] = bool(settings.get("serve_use_local_models", True))
        return info

    def start_tela_pull(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            cc = int(gpu.get("cc") or 0)
        except (TypeError, ValueError):
            cc = 0
        try:
            environment = tela_environment(settings)
            # 配方下载本身就是显式联网操作，不受离线模式限制。
            environment.pop("TELA_OFFLINE", None)
            return tela_pull.start_pull(
                payload,
                str(settings["tela_path"]),
                str(settings["models_dir"]),
                env=environment,
                cc=cc,
            )
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def cancel_tela_pull(self) -> dict[str, Any]:
        try:
            return tela_pull.cancel()
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def precheck_command(self, payload: dict[str, Any]) -> dict[str, Any]:
        kind = payload_kind(payload)
        settings = self.settings.snapshot()
        capabilities = self.capabilities()
        output_dir = origin_output_dir(settings_output_root(settings), JOB_ORIGIN_STUDIO)
        if kind == "upscale":
            clean, _ignored = normalize_payload("upscale", payload)
            source = str(clean.get("source") or clean.get("input") or "").strip()
            extension = _upscale_output_extension(Path(source)) if source else ".mp4"
            output_path = output_dir / f"tela-upscale-precheck{extension}"
            compiled = compile_upscale_plan(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                dry_run=True,
            )
        else:
            clean, _ignored = normalize_payload("render", payload)
            extension = ".png" if str(clean.get("mode") or "").lower() == "image" else ".mp4"
            output_path = output_dir / f"tela-precheck{extension}"
            compiled = compile_render_plan(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                dry_run=True,
            )
        return {
            "ok": compiled["ok"],
            "errors": compiled["errors"],
            "warnings": compiled["warnings"],
            "conflicts": compiled["conflicts"],
            "ignored_fields": compiled["ignored_fields"],
            "effective": compiled["effective"],
            "readiness": compiled["readiness"],
        }

    def preview_command(self, payload: dict[str, Any]) -> dict[str, Any]:
        result = preview_render_command(
            payload,
            self.settings.snapshot(),
            self.capabilities(),
        )
        mode = (
            "upscale"
            if str(payload.get("kind") or "").strip().lower() == "upscale"
            else str(payload.get("mode") or "t2va")
        )
        history = self.jobs.history_stats(mode)
        result["history"] = history
        estimate = result.get("estimate")
        if isinstance(estimate, dict):
            average = float(history.get("average_elapsed_s") or 0)
            if average > 0:
                estimate["estimated_seconds"] = max(1, int(round(average)))
                estimate["estimate_source"] = "history"
            else:
                estimate["estimate_source"] = "theoretical"
        return result

    def drama_preflight(
        self,
        project_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self.drama.preflight(project_id, payload)

    def assemble_drama_video(self, project_id: str) -> dict[str, Any]:
        """B 方案收尾：把所有已完成的单镜片段无损拼成整集成片。

        单镜片段由 /api/jobs/<id>/adopt 收进 uploads 目录，编码参数一致，
        因此可用 concat demuxer 直接 -c copy 拼接，不再二次编码损失画质。
        """
        project = self.drama.get(project_id)
        if not project:
            raise ApiError("短剧项目不存在。", 404)
        shots = project.get("shots") or []
        if not shots:
            raise ApiError("项目没有可拼接的分镜。", 409)
        drama_root = origin_output_dir(settings_output_root(self.settings.snapshot()), JOB_ORIGIN_DRAMA)
        chunks: list[Path] = []
        missing: list[str] = []
        missing_ids: list[str] = []
        for index, shot in enumerate(shots, 1):
            raw = str(shot.get("output_path") or "").strip()
            path = Path(raw).resolve() if raw else None
            if not path or not path.is_file() or path.stat().st_size <= 0:
                missing.append(f"第 {index} 镜")
                missing_ids.append(str(shot.get("id") or ""))
                continue
            if drama_root.resolve() not in path.parents:
                raise ApiError(f"第 {index} 镜成片不在短剧输出目录内，无法拼接。", 409)
            if path.suffix.lower() not in {".mp4", ".mov", ".mkv", ".webm"}:
                raise ApiError(f"第 {index} 镜不是可拼接的视频文件。", 409)
            chunks.append(path)
        if missing:
            # 可恢复情况：返回缺失镜头 id，前端会自动把它们重新入队补跑。
            return {
                "status": "missing",
                "missing": [item for item in missing_ids if item],
                "detail": "以下镜头的单镜成片缺失，将自动补齐：" + "、".join(missing[:8]),
            }
        drama_root.mkdir(parents=True, exist_ok=True)
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "_", project_id)[:80] or "project"
        target = drama_root / f"asset-drama-{safe_id}-final.mp4"
        concat_video_chunks(chunks, target, self.settings.snapshot(), label="短剧镜头")
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("短剧镜头拼接未生成输出文件。", 500)
        return {
            "status": "completed",
            "name": target.name,
            "path": str(target.resolve()),
            "url": f"/api/output/{drama_root.name}/" + urllib.parse.quote(target.name),
            "kind": "video",
            "size": target.stat().st_size,
            "shots": len(chunks),
        }

    def update_ai_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        return {"settings": self.settings.update_ai(payload)}

    def llm_vram_status(self) -> dict[str, Any]:
        return status_local_llms(self.settings.snapshot())

    def unload_llm_vram(self) -> dict[str, Any]:
        return unload_local_llms(self.settings.snapshot())

    def test_ai_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError as error:
            return {
                "ok": False,
                "error": error.message,
                "model": str(fallback.get("ai_model") or ""),
                "latency_ms": 0,
            }
        started = time.monotonic()
        try:
            content, _usage, _finish_reason = call_ai_chat(
                candidate,
                [{"role": "user", "content": "只回复 OK"}],
                temperature=0,
                max_tokens=32,
                timeout=60,
            )
            latency = int(round((time.monotonic() - started) * 1000))
            return {
                "ok": True,
                "message": content or "接口已响应（模型返回了空内容）",
                "model": candidate["ai_model"],
                "latency_ms": latency,
            }
        except ApiError as error:
            latency = int(round((time.monotonic() - started) * 1000))
            return {
                "ok": False,
                "error": error.message,
                "model": candidate["ai_model"],
                "latency_ms": latency,
            }

    def list_ai_models(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError as error:
            return {"ok": False, "error": error.message, "models": []}
        started = time.monotonic()
        try:
            models = fetch_ai_models(candidate)
            return {
                "ok": True,
                "models": models,
                "count": len(models),
                "latency_ms": int(round((time.monotonic() - started) * 1000)),
            }
        except ApiError as error:
            return {
                "ok": False,
                "error": error.message,
                "models": [],
                "latency_ms": int(round((time.monotonic() - started) * 1000)),
            }

    def ai_prompt(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        messages = build_ai_prompt_messages(payload)
        mode = str(payload.get("mode") or "optimize").strip().lower()
        language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
        instruction = str(payload.get("instruction") or "")
        workflow = str(payload.get("workflow") or "text").strip().lower()
        source_prompt = (
            str(payload.get("prompt") or "") if mode == "optimize" else ""
        )
        explicit_segments = (
            requested_ai_segment_count(instruction)
            if mode == "generate"
            else None
        )
        allows_segments = (
            explicit_segments is not None
            or ai_generate_allows_segments(instruction)
        )
        source_section_names = ai_prompt_section_names(source_prompt)
        requires_sections = (
            workflow not in {"image", "upscale", "storyboard"}
            or bool(source_section_names)
        )
        required_schema = (
            "reference"
            if workflow in {"character", "reference"}
            else ""
        )
        require_frame_alignment = workflow == "frames"
        forbid_sections = (
            workflow in {"image", "upscale", "storyboard"}
            and not source_section_names
        )
        require_nondiegetic_na = workflow == "edit"
        forbid_reference_tags = workflow == "frames"

        def prepare(
            raw_content: str,
            finish_reason: str,
            *,
            retry: bool = False,
        ) -> tuple[str, list[str]]:
            if finish_reason == "length":
                raise ApiError(
                    "AI 修正输出达到长度上限，提示词可能不完整。请重试，"
                    "或在「AI 模型」中更换支持更长输出的模型。"
                    if retry
                    else "AI 输出达到长度上限，提示词可能不完整。请重试，"
                    "或在「AI 模型」中更换支持更长输出的模型。",
                    502,
                )
            candidate = clean_ai_prompt(raw_content)
            if not candidate:
                raise ApiError(
                    "AI 修正后返回了空提示词，请重试或更换模型。"
                    if retry
                    else "AI 模型返回了空提示词，请重试，或在「AI 模型」中更换模型。",
                    502,
                )
            if mode == "generate":
                if explicit_segments:
                    candidate = normalize_explicit_ai_segments(
                        candidate,
                        explicit_segments,
                    )
                elif not allows_segments and "||" in candidate:
                    candidate = re.sub(
                        r"\s*\|\|\s*",
                        "\n\n",
                        candidate,
                    ).strip()
            issues = ai_prompt_validation_issues(
                candidate,
                language=language,
                source_prompt=source_prompt,
                mode=mode,
                explicit_segments=explicit_segments,
                require_sections=requires_sections,
                required_schema=required_schema,
                require_frame_alignment=require_frame_alignment,
                forbid_sections=forbid_sections,
                require_nondiegetic_na=require_nondiegetic_na,
                forbid_reference_tags=forbid_reference_tags,
            )
            return candidate, issues

        content, usage, finish_reason = call_ai_chat(
            settings,
            messages,
            temperature=0.55,
            max_tokens=4096,
            timeout=180,
        )
        prompt, issues = prepare(content, finish_reason)
        if issues:
            corrections = issues[:8]
            if workflow in {"character", "reference"} or (
                {"subject_definitions", "retention_analysis"}
                & set(source_section_names)
            ):
                schema_retry_rule = "参考/换人工作流必须写参考六段式；"
            elif workflow in {"image", "upscale", "storyboard"} and not source_section_names:
                schema_retry_rule = (
                    "图片/风格提示词只输出纯自然语言，不要任何 H3 字段；"
                )
            else:
                schema_retry_rule = "视频工作流写基础三段式；"
            retry_rules = (
                schema_retry_rule
                + "每个 || 分段内的 [Shot N] 各自从 [Shot 1] 重新编号；"
                + "对白写成 (S1) 加 <d>[语种]台词</d>，不要写成 <S1> 或省略 <d>；"
                + (
                    "首尾帧工作流最上方必须有「关键帧对齐」指令行；"
                    if workflow == "frames"
                    else ""
                )
                + (
                    "时间码区间必须从 00:00.000 起首尾相接、不重叠，"
                    "零散动作节点改用 At 00:02.500 写法；"
                    if workflow not in {"image", "upscale", "storyboard"}
                    else ""
                )
            )
            retry_messages = [
                *messages,
                {"role": "assistant", "content": content},
                {
                    "role": "user",
                    "content": (
                        "上一次输出不符合要求："
                        + "；".join(corrections)
                        + "。请只重新输出修正后的完整提示词，"
                        "保留参考语法、字段名、用户原意和已有分段内容；"
                        "每个分段字段顺序固定、不缺失、不重复、不留空；"
                        + retry_rules
                        + "不要解释，不要输出前言。"
                    ),
                },
            ]
            content, usage, finish_reason = call_ai_chat(
                settings,
                retry_messages,
                temperature=0.35,
                max_tokens=4096,
                timeout=180,
            )
            prompt, remaining_issues = prepare(
                content,
                finish_reason,
                retry=True,
            )
            if remaining_issues:
                detail = "；".join(remaining_issues[:8])
                if len(remaining_issues) == 1 and remaining_issues[0].startswith(
                    "输出语言错误"
                ):
                    message = (
                        "AI 连续两次未按要求输出目标语言，请重试或更换模型。"
                    )
                elif len(remaining_issues) == 1 and remaining_issues[0].startswith(
                    "没有按要求输出"
                ):
                    message = (
                        f"AI 连续两次未按请求生成 {explicit_segments} 个 || 分段，"
                        "请重试或更换模型。"
                    )
                else:
                    message = (
                        f"AI 连续两次未按要求输出（{detail}），"
                        "请重试或更换模型。"
                    )
                raise ApiError(message, 502)
        return {
            "prompt": prompt,
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
        }

    def ai_storyboard(self, payload: dict[str, Any]) -> dict[str, Any]:
        script = _drama_text(payload.get("script"), 12000)
        if not script:
            raise ApiError("剧本内容为空，无法拆解。", 400)
        try:
            shot_count = int(payload.get("shot_count") or 8)
        except (TypeError, ValueError):
            shot_count = 8
        shot_count = min(24, max(1, shot_count))
        characters = payload.get("characters") if isinstance(payload.get("characters"), list) else []
        scenes = payload.get("scenes") if isinstance(payload.get("scenes"), list) else []
        char_names = [
            str(item.get("name", "")).strip()
            for item in characters if isinstance(item, dict) and item.get("name")
        ]
        scene_names = [
            str(item.get("name", "")).strip()
            for item in scenes if isinstance(item, dict) and item.get("name")
        ]
        style = _drama_text(payload.get("style"), 2000)
        system = (
            "你是短剧分镜师。把剧本拆成可生成的镜头列表，只输出 JSON 数组，不要任何解释文字。"
            "每个元素字段：prompt（画面描述，含动作/景别/光线/氛围，不含角色外貌，因为外貌由参考图提供）、"
            "dialogue（该镜台词，没有则空字符串）、characters（出场角色名数组，只能从给定角色名单里选）、"
            "scene（场景名，只能从给定场景名单里选，没有则空字符串）、seconds（镜头时长，数字，2-8）。"
            "镜头之间要能连成连贯剧情，节奏紧凑。"
        )
        context_lines = [f"目标镜头数：{shot_count} 个。"]
        if style:
            context_lines.append(f"统一影像风格：{style}")
        if char_names:
            context_lines.append("可用角色名单：" + "、".join(char_names))
        if scene_names:
            context_lines.append("可用场景名单：" + "、".join(scene_names))
        context_lines.append("只使用上面名单里的角色名和场景名，不要自造新名字。")
        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": "\n".join(context_lines) + "\n\n剧本：\n" + script},
        ]
        settings = self.settings.snapshot()
        content, usage, finish_reason = call_ai_chat(
            settings, messages, temperature=0.4, max_tokens=6000, timeout=240,
        )
        if finish_reason == "length":
            raise ApiError("AI 输出达到长度上限，请减少镜头数后重试。", 502)
        raw_shots = _extract_json_array(content)
        shots = _normalize_ai_storyboard(raw_shots, characters, scenes, max_shots=shot_count)
        if not shots:
            raise ApiError("AI 没有返回可用的分镜，请重试或换模型。", 502)
        return {
            "shots": shots,
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
        }

    def refmods_info(self) -> dict[str, Any]:
        settings = self.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"]))
        try:
            listing: Any = tuple(
                sorted(
                    (entry.name, entry.stat().st_size, entry.stat().st_mtime_ns)
                    for entry in directory.iterdir()
                )
            ) if directory.is_dir() else ()
        except OSError:
            listing = None
        key = (str(directory), listing)
        cached = getattr(self, "_refmods_cache", None)
        if listing is not None and cached is not None and cached[0] == key:
            return {**cached[1], "refmods": list(cached[1].get("refmods") or [])}
        value = scan_refmods(Path(settings["models_dir"]))
        if listing is not None:
            self._refmods_cache = (key, value)
        return value

    def _adoptable_job_output(
        self, job_id: str
    ) -> tuple[dict[str, Any], Path, str, str]:
        with self.jobs.lock:
            job = self.jobs.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if job.get("status") != "completed":
                raise ApiError("任务尚未完成，暂时不能采用为素材。", 409)
            if not job.get("expose_output", True):
                raise ApiError("该任务没有可复用的输出。", 409)
            source = Path(job.get("output_path") or "")
            extension = str(job.get("output_extension") or source.suffix).lower()
            delete_output = bool(job.get("delete_output", True))
        if not source.is_file() or source.stat().st_size <= 0:
            raise ApiError("任务输出文件不存在。", 404)
        if not delete_output:
            raise ApiError("该任务输出不是可复用的媒体素材。", 409)
        if not extension.startswith("."):
            extension = f".{extension}"
        kind = ALLOWED_EXTENSIONS.get(extension, "")
        if not kind:
            raise ApiError("该任务输出类型不能作为参考素材。", 409)
        return job, source, extension, kind

    def adopt_job_output(self, job_id: str) -> dict[str, Any]:
        job, source, extension, kind = self._adoptable_job_output(job_id)
        output_dir = origin_output_dir(
            settings_output_root(self.settings.snapshot()),
            self._job_origin_for_output(job),
        )
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"asset-{job_id}{extension}"
        if not target.is_file() or target.stat().st_size <= 0:
            if target.is_file():
                try:
                    target.unlink()
                except OSError:
                    pass
            try:
                os.link(source, target)
            except FileExistsError:
                pass
            except OSError:
                temporary = UPLOADS_DIR / (
                    f".{target.name}.{secrets.token_hex(4)}.tmp"
                )
                try:
                    shutil.copy2(source, temporary)
                    os.replace(temporary, target)
                finally:
                    try:
                        temporary.unlink(missing_ok=True)
                    except OSError:
                        pass
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("无法把作品输出保存为参考素材。", 500)
        return {
            "name": target.name,
            "path": str(target.resolve()),
            "url": f"/api/output/{output_dir.name}/" + urllib.parse.quote(target.name),
            "kind": kind,
            "size": target.stat().st_size,
            "source_job_id": job_id,
        }

    def adopt_job_frame(self, job_id: str, position: str) -> dict[str, Any]:
        normalized = str(position or "first").strip().lower()
        if normalized not in {"first", "last"}:
            raise ApiError("帧位置必须是 first 或 last。")
        job, source, _extension, kind = self._adoptable_job_output(job_id)
        if kind == "image":
            value = self.adopt_job_output(job_id)
            value["source_kind"] = "image"
            value["frame_position"] = normalized
            return value
        if kind != "video":
            raise ApiError("只有图片或视频作品可以作为首尾帧。", 409)
        output_dir = origin_output_dir(
            settings_output_root(self.settings.snapshot()),
            self._job_origin_for_output(job),
        )
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"asset-{job_id}-{normalized}.png"
        if not target.is_file() or target.stat().st_size <= 0:
            if target.is_file():
                try:
                    target.unlink()
                except OSError:
                    pass
            extract_video_frame(source, target, normalized, self.settings.snapshot())
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("无法从视频作品保存首尾帧。", 500)
        return {
            "name": target.name,
            "path": str(target.resolve()),
            "url": f"/api/output/{output_dir.name}/" + urllib.parse.quote(target.name),
            "kind": "image",
            "size": target.stat().st_size,
            "source_job_id": job_id,
            "source_kind": "video",
            "frame_position": normalized,
        }

    def delete_refmod(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"])).resolve()
        requested = str(payload.get("file") or payload.get("name") or "").strip()
        if not requested:
            raise ApiError("缺少要删除的 RefMod 名称。")
        if requested.lower().endswith(".safetensors"):
            filename = Path(requested).name
        else:
            filename = _validate_refmod_name(requested) + ".safetensors"
        target = (directory / filename).resolve()
        if target.parent != directory or target.suffix.lower() != ".safetensors":
            raise ApiError("只能删除 refmods 目录内的 RefMod 文件。", 403)
        if not target.is_file():
            raise ApiError("RefMod 文件不存在。", 404)
        # 缩略图与模型同名、后缀 .thumb.png，随 RefMod 一并清理，避免遗留孤儿图片。
        thumb = target.with_name(target.stem + ".thumb.png")
        thumb_removed = ""
        try:
            target.unlink()
            if thumb.is_file() and thumb.parent == directory:
                thumb.unlink()
                thumb_removed = thumb.name
        except OSError as error:
            raise ApiError(f"无法删除 RefMod：{error}") from error
        return {
            "ok": True,
            "file": target.name,
            "name": target.stem,
            "thumb_removed": thumb_removed,
        }

    def update_refmod(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"])).resolve()
        requested = str(payload.get("file") or payload.get("name") or "").strip()
        if not requested:
            raise ApiError("缺少要修改的 RefMod 名称。")
        if requested.lower().endswith(".safetensors"):
            filename = Path(requested).name
        else:
            filename = _validate_refmod_name(requested) + ".safetensors"
        target = (directory / filename).resolve()
        if target.parent != directory or target.suffix.lower() != ".safetensors":
            raise ApiError("只能修改 refmods 目录内的 RefMod 文件。", 403)
        if not target.is_file():
            raise ApiError("RefMod 文件不存在。", 404)

        before = inspect_refmod(target, Path(settings["models_dir"]))
        if not before.get("valid"):
            raise ApiError("该 RefMod 文件无效或已损坏，无法修改元数据。", 409)

        updates: dict[str, Any] = {}
        if "label" in payload:
            label = str(payload.get("label") or "").strip()
            if len(label) > 160:
                raise ApiError("显示名称过长（最多 160 字）。")
            updates["name"] = label
        if "description" in payload:
            description = str(payload.get("description") or "").strip()
            if len(description) > 1000:
                raise ApiError("描述过长（最多 1000 字）。")
            updates["description"] = description
        if "concept" in payload:
            concept = str(payload.get("concept") or "").strip()
            if len(concept) > 40:
                raise ApiError("概念类型过长（最多 40 字）。")
            updates["concept_type"] = concept
        if "retention" in payload:
            updates["retention"] = _parse_retention(payload.get("retention"))
        if not updates:
            raise ApiError("没有需要修改的字段。")

        updated = rewrite_refmod_metadata(target, updates)
        return {"ok": True, "refmod": updated}

    def power_status(self) -> dict[str, Any]:
        with self.jobs.lock:
            info = dict(self.jobs.shutdown_info) if self.jobs.shutdown_info else None
        return {"shutdown": info}

    def cancel_shutdown(self) -> dict[str, Any]:
        return self.jobs.cancel_shutdown()

    def bootstrap(self, force_scan: bool = False) -> dict[str, Any]:
        inspection = self.inspector.get(force=force_scan)
        return {
            "version": 1,
            "settings": self.settings.public_snapshot(),
            "system": inspection["system"],
            "models": inspection["models"],
            "invalid_models": inspection.get("invalid_models", []),
            "model_readiness": inspection.get("model_readiness", {}),
            "checked_at": inspection["checked_at"],
            "presets": self.presets,
            "field_meta": payload_meta(),
            "jobs": self.jobs.list_jobs(),
            "model_downloads": self.downloads.list(),
            # bootstrap 是首屏关键路径：不在这里同步探测 serve /health 与 /metrics，
            # 设置面板打开时会自己请求 /api/serve/status。
            "serve": self.serve.status(probe=False),
            "upload_url": "/api/upload",
            **self.refmods_info(),
        }


_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_WILDCARD_BIND_HOSTS = frozenset({"", "0.0.0.0", "::"})


def _split_host_header(value: str) -> tuple[str, int | None]:
    """Parse an HTTP Host header into (hostname, port); port defaults to 80."""
    text = str(value or "").strip()
    if not text:
        return "", None
    if text.startswith("["):
        end = text.find("]")
        if end < 0:
            return "", None
        host = text[1:end].strip().lower()
        rest = text[end + 1 :]
        if not rest:
            return host, 80
        if not rest.startswith(":"):
            return "", None
        port_text = rest[1:]
    elif text.count(":") == 1:
        host, port_text = text.rsplit(":", 1)
        host = host.strip().lower()
    else:
        host = text.lower()
        port_text = ""
    if not host:
        return "", None
    if not port_text:
        return host, 80
    if not port_text.isdigit():
        return "", None
    port = int(port_text)
    if port < 1 or port > 65535:
        return "", None
    return host, port


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


class _RequestContext:
    """Parsed request context passed to route handlers."""

    __slots__ = ("path", "query", "head_only", "match")

    def __init__(
        self,
        path: str,
        query: dict[str, list[str]],
        *,
        head_only: bool = False,
        match: re.Match[str] | None = None,
    ) -> None:
        self.path = path
        self.query = query
        self.head_only = head_only
        self.match = match


# Declarative route tables: exact paths first, then ordered regex patterns.
GET_ROUTES: dict[str, str] = {
    "/api/events": "_get_events",
    "": "_get_index",
    "/": "_get_index",
    "/index.html": "_get_index",
    "/api/identity": "_get_identity",
    "/api/thumb": "_get_thumb",
    "/api/bootstrap": "_get_bootstrap",
    "/api/capabilities": "_get_capabilities",
    "/api/doctor": "_get_doctor",
    "/api/system/memory": "_get_system_memory",
    "/api/serve/status": "_get_serve_status",
    "/api/serve/proxy": "_get_serve_proxy",
    "/api/jobs": "_get_jobs",
    "/api/canvas/projects": "_get_canvas_projects",
    "/api/drama/projects": "_get_drama_projects",
    "/api/drama/series": "_get_drama_series",
    "/api/model-downloads": "_get_model_downloads",
    "/api/refmods": "_get_refmods",
    "/api/engine/upgrade": "_get_engine_upgrade",
    "/api/tela-pull": "_get_tela_pull",
    "/api/system/power": "_get_system_power",
    "/api/llm/status": "_get_llm_status",
    "/api/uploads/stats": "_get_uploads_stats",
    "/favicon.ico": "_get_favicon",
}

GET_PATTERNS: tuple[tuple[str, str], ...] = (
    (r"/api/canvas/projects/([^/]+)", "_get_canvas_project"),
    (r"/api/drama/series/([^/]+)", "_get_drama_series_item"),
    (r"/api/drama/projects/([^/]+)", "_get_drama_project"),
    (r"/api/refmods/thumb/([^/]+)", "_get_refmod_thumb"),
    (r"/api/jobs/([^/]+)/logs", "_get_job_logs"),
    (r"/api/jobs/([^/]+)/output", "_get_job_output"),
    (r"/api/jobs/([^/]+)", "_get_job"),
    (r"/api/output/(studio|drama|canvas)/([^/]+)", "_get_output_file"),
    (r"/api/uploads/([^/]+)", "_get_upload"),
)

POST_ROUTES: dict[str, str] = {
    "/api/upload": "_post_upload",
    "/api/serve/start": "_post_serve_start",
    "/api/serve/stop": "_post_serve_stop",
    "/api/serve/free": "_post_serve_free",
    "/api/free-vram": "_post_free_vram",
    "/api/serve/proxy": "_post_serve_proxy",
    "/api/precheck": "_post_precheck",
    "/api/preview": "_post_preview",
    "/api/upscale/preview": "_post_upscale_preview",
    "/api/upscale": "_post_upscale",
    "/api/refmods/bake": "_post_refmod_bake",
    "/api/refmods/delete": "_post_refmod_delete",
    "/api/refmods/update": "_post_refmod_update",
    "/api/jobs": "_post_jobs",
    "/api/canvas/projects": "_post_canvas_create",
    "/api/drama/projects": "_post_drama_project_create",
    "/api/drama/series": "_post_drama_series_create",
    "/api/model-downloads": "_post_model_download",
    "/api/engine/upgrade": "_post_engine_upgrade",
    "/api/tela-pull/cancel": "_post_tela_pull_cancel",
    "/api/tela-pull": "_post_tela_pull",
    "/api/uploads/cleanup": "_post_uploads_cleanup",
    "/api/system/shutdown/cancel": "_post_shutdown_cancel",
    "/api/llm/unload": "_post_llm_unload",
    "/api/ai/config": "_post_ai_config",
    "/api/ai/test": "_post_ai_test",
    "/api/ai/models": "_post_ai_models",
    "/api/prompt/assistant": "_post_prompt_assistant",
    "/api/drama/ai-storyboard": "_post_drama_ai_storyboard",
    "/api/settings": "_post_settings",
    "/api/browse-paths": "_post_browse_paths",
    "/api/open-output": "_post_open_output",
    "/api/open-spill": "_post_open_spill",
}

POST_PATTERNS: tuple[tuple[str, str], ...] = (
    (r"/api/jobs/([^/]+)/adopt", "_post_job_adopt"),
    (r"/api/jobs/([^/]+)/frame", "_post_job_frame"),
    (r"/api/canvas/projects/([^/]+)", "_post_canvas_update"),
    (r"/api/drama/series/([^/]+)", "_post_drama_series_update"),
    (r"/api/drama/projects/([^/]+)/preflight", "_post_drama_preflight"),
    (r"/api/drama/projects/([^/]+)/assemble", "_post_drama_assemble"),
    (r"/api/drama/projects/([^/]+)", "_post_drama_project_update"),
    (r"/api/jobs/([^/]+)/cancel", "_post_job_cancel"),
    (r"/api/jobs/([^/]+)/retry-stage2", "_post_job_retry_stage2"),
    (r"/api/jobs/([^/]+)/retry", "_post_job_retry"),
    (r"/api/model-downloads/([^/]+)/cancel", "_post_download_cancel"),
    (r"/api/jobs/([^/]+)/delete", "_post_job_delete"),
)


class WebUIHandler(BaseHTTPRequestHandler):
    server_version = "TelaWebUI/1.0"
    protocol_version = "HTTP/1.1"

    @property
    def app(self) -> App:
        return self.server.app

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _request_port(self) -> int:
        try:
            return int(self.server.server_address[1])
        except (AttributeError, IndexError, TypeError, ValueError):
            return 0

    def _host_header_allowed(self) -> bool:
        """Reject DNS-rebinding style Host headers while keeping LAN IP access."""
        raw = str(self.headers.get("Host") or "").strip()
        host, port = _split_host_header(raw)
        if not host or port != self._request_port():
            return False
        if host in _LOOPBACK_HOSTS:
            return True
        try:
            bind_host = str(self.server.server_address[0]).strip("[]").lower()
        except (AttributeError, IndexError, TypeError):
            bind_host = ""
        if bind_host in _WILDCARD_BIND_HOSTS:
            return _is_ip_literal(host)
        return host == bind_host

    def _origin_allowed(self) -> bool:
        """Block cross-site browser writes; non-browser clients send no Origin."""
        origin = str(self.headers.get("Origin") or "").strip()
        host_header = str(self.headers.get("Host") or "").strip().lower()
        if origin:
            if origin.lower() == "null":
                return False
            parsed = urllib.parse.urlsplit(origin)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                return False
            return parsed.netloc.lower() == host_header
        site = str(self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if site and site not in {"same-origin", "none"}:
            return False
        return True

    def _guard_request(self, unsafe: bool) -> None:
        if not self._host_header_allowed():
            raise ApiError("拒绝访问：Host 不受信任。", 403)
        if unsafe and not self._origin_allowed():
            raise ApiError("拒绝访问：请求来源不受信任。", 403)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        headers: dict[str, str] | None = None,
        head_only: bool = False,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if headers:
            for key, value in headers.items():
                self.send_header(key, value)
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def _send_json(self, status: int, value: Any) -> None:
        self._send_bytes(
            status,
            json_dumps(value),
            "application/json; charset=utf-8",
            {"Cache-Control": "no-store"},
        )

    def _read_json(self) -> dict[str, Any]:
        media_type = (
            str(self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        )
        if media_type != "application/json":
            # 跨站页面无法在不触发 CORS 预检的情况下发送 application/json。
            raise ApiError("请求体必须使用 application/json。", 415)
        length = self._content_length()
        if length > MAX_JSON_BYTES:
            raise ApiError("请求体过大。", 413)
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as error:
            raise ApiError("JSON 格式无效。") from error
        if not isinstance(parsed, dict):
            raise ApiError("JSON 顶层必须是对象。")
        return parsed

    def _drain_body(self) -> None:
        """消费未读取的请求体，避免污染 HTTP/1.1 长连接。"""
        length = self._content_length()
        if length <= 0:
            return
        if length > MAX_JSON_BYTES:
            self.close_connection = True
            return
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(65536, remaining))
            if not chunk:
                break
            remaining -= len(chunk)

    def _content_length(self) -> int:
        try:
            return int(self.headers.get("Content-Length") or 0)
        except ValueError as error:
            raise ApiError("Content-Length 无效。") from error

    def _serve_path(
        self,
        path: Path,
        content_type: str | None = None,
        cache_control: str = "no-store",
        head_only: bool = False,
    ) -> None:
        if not path.is_file():
            raise ApiError("文件不存在。", 404)
        size = path.stat().st_size
        mime = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        start = 0
        end = size - 1
        status = 200
        range_header = self.headers.get("Range")
        if range_header and size > 0:
            match = re.match(r"bytes=(\d*)-(\d*)", range_header)
            if match:
                start_text, end_text = match.groups()
                if start_text:
                    start = int(start_text)
                    end = int(end_text) if end_text else size - 1
                elif end_text:
                    suffix = int(end_text)
                    start = max(0, size - suffix)
                if start < 0 or end < start or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, size - 1)
                status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head_only:
            return
        with path.open("rb") as handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def _serve_static(self, relative: str, head_only: bool = False) -> None:
        candidate = (STATIC_DIR / relative).resolve()
        if candidate != STATIC_DIR and STATIC_DIR not in candidate.parents:
            raise ApiError("禁止访问该路径。", 403)
        self._serve_path(candidate, cache_control="no-cache", head_only=head_only)

    def _serve_job_thumb(self, job_id: str, width: int, head_only: bool) -> None:
        """Serve a cached JPEG thumbnail for a completed job's output."""
        if not job_id:
            raise ApiError("缺少任务编号。", 400)
        manager = getattr(self.app, "jobs", None)
        job = None
        if manager is not None:
            with manager.lock:
                job = manager.jobs.get(job_id)
        if not job:
            raise ApiError("任务不存在。", 404)
        output = Path(str(job.get("output_path") or ""))
        if not output.is_file():
            raise ApiError("任务暂无可用输出。", 404)
        cached = thumbnails.thumbnail_for(output, width)
        self._serve_path(
            cached,
            "image/jpeg",
            cache_control="private, max-age=600",
            head_only=head_only,
        )

    def _handle_events(self) -> None:
        """Stream job snapshots, progress and log lines over Server-Sent Events."""
        events = self.app.jobs.events
        subscriber = events.subscribe()
        # No Content-Length: HTTP/1.1 requires an explicit close to delimit the stream.
        self.close_connection = True
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "close")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            with self.app.jobs.lock:
                snapshot = self.app.jobs._jobs_snapshot_locked()
            self.wfile.write(format_sse("snapshot", snapshot))
            self.wfile.flush()
            while not self.app.jobs.stop_event.is_set():
                try:
                    message = subscriber.get(timeout=15.0)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                self.wfile.write(format_sse(message["event"], message["data"]))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            events.unsubscribe(subscriber)

    def _dispatch_route(
        self,
        routes: dict[str, str],
        patterns: tuple[tuple[str, str], ...],
        ctx: "_RequestContext",
    ) -> bool:
        """Dispatch a request through the declared route tables."""
        handler_name = routes.get(ctx.path)
        if handler_name:
            getattr(self, handler_name)(ctx)
            return True
        for pattern, name in patterns:
            match = re.fullmatch(pattern, ctx.path)
            if match:
                ctx.match = match
                getattr(self, name)(ctx)
                return True
        return False

    def _handle_get(self, head_only: bool = False) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        query = urllib.parse.parse_qs(parsed.query)
        ctx = _RequestContext(path, query, head_only=head_only)
        if path.startswith("/static/"):
            self._serve_static(path[len("/static/") :], head_only)
            return
        if self._dispatch_route(GET_ROUTES, GET_PATTERNS, ctx):
            return
        raise ApiError("未找到该页面。", 404)

    # --- GET route handlers -------------------------------------------------
    def _get_events(self, ctx: "_RequestContext") -> None:
        if ctx.head_only:
            raise ApiError("SSE 流不支持 HEAD 请求。", 405)
        self._handle_events()

    def _get_index(self, ctx: "_RequestContext") -> None:
        self._serve_static("index.html", ctx.head_only)

    def _get_identity(self, ctx: "_RequestContext") -> None:
        self._send_json(200, instance_guard.webui_identity(self._request_port()))

    def _get_thumb(self, ctx: "_RequestContext") -> None:
        job_id = str((ctx.query.get("job") or [""])[0] or "").strip()
        width = _query_int(ctx.query, "w", 360, minimum=96, maximum=960)
        self._serve_job_thumb(job_id, width, ctx.head_only)

    def _get_bootstrap(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.bootstrap(bool(ctx.query.get("refresh"))))

    def _get_capabilities(self, ctx: "_RequestContext") -> None:
        capabilities = self.app.capabilities()
        self._send_json(
            200,
            {
                "version": 1,
                "capabilities": capabilities,
                "features": capabilities.get("features") or {},
                "field_meta": payload_meta(),
            },
        )

    def _get_doctor(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.bootstrap(True))

    def _get_system_memory(self, ctx: "_RequestContext") -> None:
        query = ctx.query
        settings = self.app.settings.snapshot()
        preview = query.get("ram_budget")
        raw_budget = preview[0] if preview else settings.get("ram_budget") or ""
        mode = str((query.get("mode") or [""])[0] or "").strip().lower()
        frames = _query_int(query, "frames", 0, minimum=0, maximum=1000000)
        width = _query_int(query, "width", 0, minimum=0, maximum=65536)
        height = _query_int(query, "height", 0, minimum=0, maximum=65536)
        need = (
            0
            if mode == "image"
            else memory_guard.decode_need_bytes(frames, width, height)
        )
        resolved, source = resolve_ram_budget(raw_budget, need)
        snapshot = memory_guard.host_memory_snapshot(resolved)
        report = memory_guard.report(snapshot, resolved, budget_source=source)
        requested_vram = (query.get("vram_budget") or [""])[0]
        vram_budget = (
            requested_vram
            if "vram_budget" in query
            else settings.get("vram_budget") or ""
        )
        preload = str(
            (query.get("preload_codecs") or [""])[0]
            or settings.get("preload_codecs")
            or ""
        ).strip()
        qkv_chunk = str(
            (query.get("qkv_chunk") or [""])[0]
            or settings.get("qkv_chunk")
            or ""
        ).strip()
        quant_text = str((query.get("quant") or [""])[0] or "")
        device = str(
            (query.get("device") or [""])[0]
            or settings.get("device")
            or ""
        )
        vram_plan = vram_guard.resolve_vram_plan(vram_budget, device)
        low_vram = bool(vram_plan.get("low_vram"))
        report["vram"] = vram_plan
        report["effective"] = {
            "vram_budget": vram_plan.get("budget") or "auto",
            "vram_budget_setting": str(vram_budget or "").strip() or "auto",
            "vram_budget_source": vram_plan.get("source") or "auto",
            "ram_budget": resolved or "auto",
            "ram_budget_source": source,
            "preload_codecs": preload or ("off" if low_vram else "auto"),
            "qkv_chunk": qkv_chunk or "auto",
            "quant": [part for part in quant_text.split() if part],
        }
        if snapshot is not None:
            required = memory_guard.required_headroom_bytes(need)
            report["decode_need_gib"] = round(need / memory_guard.GIB, 3)
            report["required_headroom_gib"] = round(required / memory_guard.GIB, 3)
            report["safe"] = (
                snapshot.headroom_bytes >= required if need > 0 else None
            )
        report["traffic_light"] = memory_guard.traffic_light(
            snapshot,
            need,
            pagefiles=report.get("pagefiles") or [],
        )
        self._send_json(200, report)

    def _get_serve_status(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.serve_status())

    def _get_serve_proxy(self, ctx: "_RequestContext") -> None:
        target = str((ctx.query.get("path") or [""])[0] or "").strip()
        if not target.startswith("/"):
            raise ApiError("缺少要转发的路径。")
        status, payload, served_type = self.app.serve.proxy(
            target, "GET", None, ""
        )
        self._send_bytes(
            status, payload, served_type or "application/json", ctx.head_only
        )

    def _get_jobs(self, ctx: "_RequestContext") -> None:
        query = ctx.query
        self._send_json(
            200,
            self.app.jobs.list_jobs_page(
                offset=_query_int(query, "offset", 0),
                limit=_query_int(query, "limit", 200, minimum=1, maximum=200),
                category=(query.get("category") or [""])[0].strip().lower(),
                workflow=(query.get("workflow") or [""])[0].strip(),
                checkpoint=(query.get("checkpoint") or [""])[0].strip(),
                lora=(query.get("lora") or [""])[0].strip(),
                status=(query.get("status") or [""])[0].strip().lower(),
                origin=(query.get("origin") or [""])[0].strip().lower(),
                q=(query.get("q") or [""])[0].strip()[:200],
                sort=(query.get("sort") or ["newest"])[0].strip().lower(),
            ),
        )

    def _get_canvas_projects(self, ctx: "_RequestContext") -> None:
        self._send_json(200, {"projects": self.app.canvas.list()})

    def _get_canvas_project(self, ctx: "_RequestContext") -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.canvas.get(project_id))

    def _get_drama_projects(self, ctx: "_RequestContext") -> None:
        self._send_json(200, {"projects": self.app.drama.list()})

    def _get_drama_series(self, ctx: "_RequestContext") -> None:
        self._send_json(200, {"series": self.app.drama_series.list()})

    def _get_drama_series_item(self, ctx: "_RequestContext") -> None:
        series_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama_series.get(series_id))

    def _get_drama_project(self, ctx: "_RequestContext") -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama.get(project_id))

    def _get_model_downloads(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.downloads.list())

    def _get_refmods(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.refmods_info())

    def _get_refmod_thumb(self, ctx: "_RequestContext") -> None:
        name = Path(urllib.parse.unquote(ctx.match.group(1))).name
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*\.thumb\.png", name):
            raise ApiError("无效的缩略图名称。", 400)
        settings = self.app.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"])).resolve()
        target = (directory / name).resolve()
        if target.parent != directory or not target.is_file():
            raise ApiError("缩略图不存在。", 404)
        self._serve_path(
            target, cache_control="public, max-age=3600", head_only=ctx.head_only
        )

    def _get_engine_upgrade(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.engine_upgrade_info(bool(ctx.query.get("refresh"))))

    def _get_tela_pull(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.tela_pull_info())

    def _get_system_power(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.power_status())

    def _get_llm_status(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.llm_vram_status())

    def _get_uploads_stats(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.uploads_stats())

    def _get_job(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.jobs.get_job(ctx.match.group(1)))

    def _get_job_logs(self, ctx: "_RequestContext") -> None:
        try:
            tail = int((ctx.query.get("tail") or ["320"])[0])
        except ValueError:
            tail = 320
        self._send_json(200, self.app.jobs.read_logs(ctx.match.group(1), tail))

    def _get_job_output(self, ctx: "_RequestContext") -> None:
        job_id = ctx.match.group(1)
        want_stage1 = str((ctx.query.get("stage") or [""])[0]).strip() == "1"
        with self.app.jobs.lock:
            job = self.app.jobs.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if want_stage1:
                stage1_raw = str((job.get("params") or {}).get("stage1_saved") or "")
                output_path = Path(stage1_raw)
                if not stage1_raw or not output_path.is_file():
                    raise ApiError("没有可用的第一阶段成片。", 404)
                if not job.get("expose_output", True):
                    raise ApiError("该任务没有可下载的输出。", 404)
            else:
                if job.get("status") != "completed":
                    raise ApiError("任务尚未完成。", 409)
                if not job.get("expose_output", True):
                    raise ApiError("该任务没有可下载的输出。", 404)
                output_path = Path(job["output_path"])
        self._serve_path(
            output_path, cache_control="private, max-age=3600", head_only=ctx.head_only
        )

    def _get_output_file(self, ctx: "_RequestContext") -> None:
        category = ctx.match.group(1)
        if category not in JOB_ORIGIN_DIRS.values():
            raise ApiError("未知的输出分类。", 404)
        name = Path(ctx.match.group(2)).name
        directory = origin_output_dir(settings_output_root(self.app.settings.snapshot()), category)
        self._serve_path(
            directory / name,
            cache_control="private, max-age=3600",
            head_only=ctx.head_only,
        )

    def _get_upload(self, ctx: "_RequestContext") -> None:
        name = Path(ctx.path[len("/api/uploads/") :]).name
        target = UPLOADS_DIR / name
        if not target.is_file():
            # 兼容迁移前保存的 /api/uploads/asset-* 引用（素材已按来源分类存放）。
            for directory in all_origin_output_dirs(settings_output_root(self.app.settings.snapshot())):
                candidate = directory / name
                if candidate.is_file():
                    target = candidate
                    break
        self._serve_path(
            target,
            cache_control="private, max-age=3600",
            head_only=ctx.head_only,
        )

    def _get_favicon(self, ctx: "_RequestContext") -> None:
        self._send_bytes(204, b"", "image/x-icon", head_only=ctx.head_only)

    def do_GET(self) -> None:
        try:
            self._guard_request(unsafe=False)
            self._handle_get(False)
        except ApiError as error:
            if urllib.parse.urlsplit(self.path).path.startswith("/api/"):
                self._send_json(error.status, {"error": error.message})
            else:
                self._send_bytes(error.status, error.message.encode("utf-8"), "text/plain; charset=utf-8")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self._send_json(500, {"error": f"服务器内部错误：{error}"})

    def do_HEAD(self) -> None:
        try:
            self._guard_request(unsafe=False)
            self._handle_get(True)
        except ApiError as error:
            self._send_bytes(error.status, b"", "text/plain; charset=utf-8", head_only=True)
        except Exception:
            self._send_bytes(500, b"", "text/plain; charset=utf-8", head_only=True)

    def _upload(self) -> dict[str, Any]:
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        original_name = (query.get("filename") or [""])[0]
        original_name = original_name.replace("\\", "/").split("/")[-1].strip()
        if not original_name:
            raise ApiError("缺少文件名。")
        extension = Path(original_name).suffix.lower()
        kind = ALLOWED_EXTENSIONS.get(extension)
        if not kind:
            raise ApiError("仅支持常见图片、视频与音频格式。")
        length = self._content_length()
        if length <= 0:
            raise ApiError("上传文件为空。")
        if length > MAX_UPLOAD_BYTES:
            raise ApiError("单个素材不能超过 2 GB。", 413)
        cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", original_name)
        cleaned = cleaned.strip(" .")[:100] or f"upload{extension}"
        if not cleaned.lower().endswith(extension):
            cleaned = Path(cleaned).stem[:80] + extension
        stored_name = datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(4) + "-" + cleaned
        destination = UPLOADS_DIR / stored_name
        remaining = length
        try:
            with destination.open("wb") as handle:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ApiError("上传中断，收到的数据不完整。")
                    handle.write(chunk)
                    remaining -= len(chunk)
        except Exception:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        return {
            "name": original_name,
            "stored_name": stored_name,
            "path": str(destination.resolve()),
            "url": "/api/uploads/" + urllib.parse.quote(stored_name),
            "kind": kind,
            "size": length,
        }

    def _handle_post(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        ctx = _RequestContext(path, query)
        if not self._dispatch_route(POST_ROUTES, POST_PATTERNS, ctx):
            raise ApiError("接口不存在。", 404)

    # --- POST route handlers ------------------------------------------------
    def _post_upload(self, ctx: "_RequestContext") -> None:
        self._send_json(201, self._upload())

    def _post_serve_start(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(200, self.app.serve_start())

    def _post_serve_stop(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(200, self.app.serve_stop())

    def _post_serve_free(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(200, self.app.serve_free())

    def _post_free_vram(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(200, self.app.free_all_vram())

    def _post_serve_proxy(self, ctx: "_RequestContext") -> None:
        target = str((ctx.query.get("path") or [""])[0] or "").strip()
        if not target.startswith("/"):
            raise ApiError("缺少要转发的路径。")
        body = None
        content_type = ""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > 0:
            body = self.rfile.read(length)
            content_type = str(self.headers.get("Content-Type") or "")
        status, payload, served_type = self.app.serve.proxy(
            target, "POST", body, content_type
        )
        self._send_bytes(status, payload, served_type or "application/json")

    def _post_precheck(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.precheck_command(self._read_json()))

    def _post_preview(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.preview_command(self._read_json()))

    def _post_upscale_preview(self, ctx: "_RequestContext") -> None:
        payload = self._read_json()
        payload["kind"] = "upscale"
        self._send_json(200, self.app.preview_command(payload))

    def _post_upscale(self, ctx: "_RequestContext") -> None:
        payload = self._read_json()
        payload["kind"] = "upscale"
        job = self.app.jobs.create_job(payload, capabilities=self.app.capabilities())
        self._send_json(202, job)

    def _post_refmod_bake(self, ctx: "_RequestContext") -> None:
        payload = self._read_json()
        payload["kind"] = "refmod"
        self._send_json(202, self.app.jobs.create_job(payload))

    def _post_refmod_delete(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.delete_refmod(self._read_json()))

    def _post_refmod_update(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.update_refmod(self._read_json()))

    def _post_jobs(self, ctx: "_RequestContext") -> None:
        self._send_json(202, self.app.create_job(self._read_json()))

    def _post_job_adopt(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(201, self.app.adopt_job_output(job_id))

    def _post_job_frame(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        position = (ctx.query.get("position") or ["first"])[0]
        self._send_json(201, self.app.adopt_job_frame(job_id, position))

    def _post_canvas_create(self, ctx: "_RequestContext") -> None:
        self._send_json(201, self.app.canvas.create(self._read_json()))

    def _post_canvas_update(self, ctx: "_RequestContext") -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.canvas.update(project_id, self._read_json()))

    def _post_drama_project_create(self, ctx: "_RequestContext") -> None:
        self._send_json(201, self.app.drama.create(self._read_json()))

    def _post_drama_series_create(self, ctx: "_RequestContext") -> None:
        self._send_json(201, self.app.drama_series.create(self._read_json()))

    def _post_drama_series_update(self, ctx: "_RequestContext") -> None:
        series_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama_series.update(series_id, self._read_json()))

    def _post_drama_project_update(self, ctx: "_RequestContext") -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama.update(project_id, self._read_json()))

    def _post_job_cancel(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.jobs.cancel_job(job_id))

    def _post_job_retry(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(202, self.app.retry_job(job_id))

    def _post_job_retry_stage2(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(202, self.app.retry_stage2(job_id))

    def _post_download_cancel(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        download_id = urllib.parse.unquote(ctx.match.group(1))
        try:
            self._send_json(200, self.app.downloads.cancel(download_id))
        except ValueError as error:
            raise ApiError(str(error), 409) from error

    def _post_model_download(self, ctx: "_RequestContext") -> None:
        self._send_json(202, self.app.start_model_download(self._read_json()))

    def _post_engine_upgrade(self, ctx: "_RequestContext") -> None:
        self._send_json(202, self.app.start_engine_upgrade(self._read_json()))

    def _post_tela_pull_cancel(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(200, self.app.cancel_tela_pull())

    def _post_tela_pull(self, ctx: "_RequestContext") -> None:
        self._send_json(202, self.app.start_tela_pull(self._read_json()))

    def _post_uploads_cleanup(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.cleanup_uploads(self._read_json()))

    def _post_shutdown_cancel(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.cancel_shutdown())

    def _post_llm_unload(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(200, self.app.unload_llm_vram())

    def _post_ai_config(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.update_ai_config(self._read_json()))

    def _post_ai_test(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.test_ai_config(self._read_json()))

    def _post_ai_models(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.list_ai_models(self._read_json()))

    def _post_prompt_assistant(self, ctx: "_RequestContext") -> None:
        self._send_json(
            200,
            _run_ai_request(
                self.app.ai_prompt,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_ai_storyboard(self, ctx: "_RequestContext") -> None:
        self._send_json(
            200,
            _run_ai_request(
                self.app.ai_storyboard,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_job_delete(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.delete_job_with_links(job_id))

    def _post_settings(self, ctx: "_RequestContext") -> None:
        incoming = self._read_json()
        updated = self.app.settings.update(incoming)
        self.app.presets = parse_presets(updated)
        self.app.inspector.get(force=True)
        self._send_json(200, self.app.bootstrap())

    def _post_drama_preflight(self, ctx: "_RequestContext") -> None:
        incoming = self._read_json() if self._content_length() > 0 else {}
        project_id = urllib.parse.unquote(ctx.match.group(1))
        payload = incoming.get("project") if isinstance(incoming.get("project"), dict) else None
        self._send_json(200, self.app.drama_preflight(project_id, payload))

    def _post_drama_assemble(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(201, self.app.assemble_drama_video(project_id))

    def _post_browse_paths(self, ctx: "_RequestContext") -> None:
        incoming = self._read_json()
        listing = browse_paths(
            str(incoming.get("path") or ""),
            str(incoming.get("kind") or "directory"),
            incoming.get("extensions"),
        )
        self._send_json(200, listing)

    def _open_directory(self, directory: Path, label: str) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        try:
            if os.name == "nt":
                os.startfile(str(directory))
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(directory)])
            else:
                subprocess.Popen(["xdg-open", str(directory)])
        except OSError as error:
            raise ApiError(f"无法打开{label}：{error}") from error
        self._send_json(200, {"ok": True, "path": str(directory)})

    def _post_open_output(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        directory = Path(settings_output_root(self.app.settings.snapshot()))
        self._open_directory(directory, "输出目录")

    def _post_open_spill(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        snapshot = self.app.settings.snapshot()
        directory = Path(memory_guard.resolve_spill_dir(snapshot))
        self._open_directory(directory, "溢出目录")

    def do_POST(self) -> None:
        try:
            self._guard_request(unsafe=True)
            self._handle_post()
        except ApiError as error:
            self.close_connection = True
            self._send_json(error.status, {"error": error.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.close_connection = True
            self._send_json(500, {"error": f"服务器内部错误：{error}"})

    def do_DELETE(self) -> None:
        try:
            self._guard_request(unsafe=True)
            path = urllib.parse.urlsplit(self.path).path
            canvas_match = re.fullmatch(r"/api/canvas/projects/([^/]+)", path)
            if canvas_match:
                self._drain_body()
                project_id = urllib.parse.unquote(canvas_match.group(1))
                self._send_json(200, self.app.canvas.delete(project_id))
                return
            drama_match = re.fullmatch(r"/api/drama/projects/([^/]+)", path)
            if drama_match:
                self._drain_body()
                project_id = urllib.parse.unquote(drama_match.group(1))
                self._send_json(200, self.app.drama.delete(project_id))
                return
            series_match = re.fullmatch(r"/api/drama/series/([^/]+)", path)
            if series_match:
                self._drain_body()
                series_id = urllib.parse.unquote(series_match.group(1))
                self._send_json(200, self.app.drama_series.delete(series_id))
                return
            delete_match = re.fullmatch(r"/api/jobs/([^/]+)(?:/delete)?", path)
            if not delete_match:
                raise ApiError("接口不存在。", 404)
            self._drain_body()
            job_id = urllib.parse.unquote(delete_match.group(1))
            self._send_json(200, self.app.delete_job_with_links(job_id))
        except ApiError as error:
            self.close_connection = True
            self._send_json(error.status, {"error": error.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.close_connection = True
            self._send_json(500, {"error": f"服务器内部错误：{error}"})


class TelaHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows lets two sockets bind the same port when both use SO_REUSEADDR,
    # which used to leave the previous WebUI listening beside a new one.  Use
    # exclusive binding on Windows; on POSIX SO_REUSEADDR only skips TIME_WAIT
    # and never allows two simultaneous listeners.
    allow_reuse_address = os.name != "nt"

    def __init__(self, address: tuple[str, int], app: App) -> None:
        self.app = app
        super().__init__(address, WebUIHandler)

    def server_bind(self) -> None:
        if os.name == "nt":
            exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
            if exclusive is not None:
                try:
                    self.socket.setsockopt(socket.SOL_SOCKET, exclusive, 1)
                except OSError:
                    pass
        super().server_bind()

    def handle_error(self, request: Any, client_address: Any) -> None:
        error_type = sys.exc_info()[0]
        if error_type and issubclass(
            error_type,
            (ConnectionResetError, BrokenPipeError, ConnectionAbortedError),
        ):
            return
        super().handle_error(request, client_address)


_SPILL_RUN_RE = re.compile(r"^run_(\d+)_")


def auto_cleanup_for_memory(settings: dict[str, Any]) -> list[str]:
    """Best-effort, reversible cleanup when host headroom is below the line.

    Never kills user processes or deletes outputs.  It only releases what
    the WebUI and its helper runtimes hold: Python garbage and own working
    set, stale spill folders left by dead renders, and models loaded inside
    local LLM servers (Ollama / LM Studio), which reload on next use.
    Set ``TELA_WEBUI_RAM_AUTO_CLEAN=0`` to disable.
    """
    notes: list[str] = []
    if not memory_guard.auto_cleanup_enabled(settings.get("ram_auto_clean", True)):
        return notes
    gc.collect()
    if memory_guard.trim_process_working_set():
        notes.append("已修整 WebUI 工作集")
    try:
        removed = cleanup_orphan_spill_dirs(settings)
    except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
        notes.append(f"清理残留溢出目录失败：{error}")
    else:
        if removed:
            notes.append(f"清理残留溢出目录 {len(removed)} 个")
    try:
        result = unload_local_llms(settings)
    except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
        notes.append(f"卸载本地 LLM 失败：{error}")
    else:
        unloaded = int(result.get("unloaded_count") or 0)
        if unloaded:
            notes.append(f"卸载本地 LLM 模型 {unloaded} 个")
    return notes


def cleanup_orphan_spill_dirs(settings: dict[str, Any]) -> list[str]:
    """Delete ``run_<pid>_*`` spill folders whose owning process is gone.

    Tela writes shard spill files under ``~/.cache/tela/spill/run_<pid>_...``
    during render.  A killed or interrupted render can leave those folders
    behind (many GB).  Only folders whose PID is no longer alive are removed;
    a live PID is always kept so running renders are never disturbed.
    """
    spill = Path(memory_guard.resolve_spill_dir(settings))
    if not spill.is_dir():
        return []
    removed: list[str] = []
    for path in spill.glob("run_*"):
        if not path.is_dir() or path.is_symlink():
            continue
        match = _SPILL_RUN_RE.match(path.name)
        if not match:
            continue
        if _pid_alive(int(match.group(1))):
            continue
        shutil.rmtree(path, ignore_errors=True)
        if not path.exists():
            removed.append(path.name)
    return removed


def main() -> int:
    parser = argparse.ArgumentParser(description="Tela 本地 WebUI")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--open", action="store_true", help="启动后打开默认浏览器")
    args = parser.parse_args()
    if args.port < 1 or args.port > 65535:
        parser.error("端口必须在 1 到 65535 之间")

    # 启动前关闭旧的本项目 WebUI 实例与它的黑色控制台窗口，只保留当前这个。
    try:
        guard = instance_guard.stop_previous_webui(args.port)
    except Exception as error:  # noqa: BLE001 - cleanup must never crash startup
        print(f"检查旧 WebUI 实例失败（不影响启动）：{error}")
    else:
        for line in guard.get("messages") or []:
            print(line)
        if guard.get("blocked"):
            print(f"[错误] {guard.get('error')}")
            return 1

    app = App()
    try:
        cleanup = app.serve.cleanup_orphan()
        if cleanup.get("stopped"):
            print(f"已结束上次会话残留的 tela serve（PID {cleanup['pid']}）。")
    except Exception as error:
        print(f"清理残留 tela serve 失败（不影响 WebUI 启动）：{error}")
    try:
        removed_spill = cleanup_orphan_spill_dirs(app.settings.snapshot())
        for name in removed_spill:
            print(f"已清理残留溢出目录：{name}")
    except Exception as error:
        print(f"清理残留溢出目录失败（不影响 WebUI 启动）：{error}")
    try:
        thumb_cleanup = thumbnails.cleanup_cache_on_startup()
        if thumb_cleanup.get("removed"):
            print(
                f"已清理缩略图缓存 {thumb_cleanup['removed']} 个"
                f"（过期 {thumb_cleanup['expired']}、孤儿 {thumb_cleanup['orphans']}）。"
            )
    except Exception as error:
        print(f"清理缩略图缓存失败（不影响 WebUI 启动）：{error}")
    try:
        server = TelaHTTPServer((args.host, args.port), app)
    except OSError as error:
        print(f"[错误] 无法监听 {args.host}:{args.port}：{error}")
        print(
            f"端口 {args.port} 可能仍被旧 Tela WebUI 或其他程序占用。"
            "请关闭旧的 Tela WebUI 控制台窗口，或以管理员身份运行 启动Tela-WebUI.bat 后重试。"
        )
        app.jobs.shutdown()
        app.downloads.shutdown()
        try:
            app.serve.stop()
        except Exception:
            pass
        return 1
    shown_host = "127.0.0.1" if args.host in {"0.0.0.0", "::"} else args.host
    url = f"http://{shown_host}:{args.port}/"
    print(f"Tela WebUI 已启动：{url}")
    print("按 Ctrl+C 关闭服务。")
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        print("警告：当前监听地址可被其他设备访问，请仅在可信网络中使用。")
    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        print("\n正在关闭 Tela WebUI…")
    finally:
        server.shutdown()
        server.server_close()
        app.jobs.shutdown()
        app.downloads.shutdown()
        try:
            app.serve.stop()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
