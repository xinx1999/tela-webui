from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    # Allow both `python webui/server.py` and `python -m webui.server`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "webui"

import argparse
import gc
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any, Callable

from webui.models.model_downloads import ModelDownloadManager
from webui.engine.engine_upgrade import (
    check_latest,
    compare,
    start_upgrade,
    status as upgrade_status,
)
from webui.engine import tela_pull, latent_chain
from webui.engine.tela_runtime import cleanup_stale_staging
from webui.base.events import EventBus
from webui.server_parts.drama_service import DramaService, _referenced_media_names
from webui.server_parts.jobs.store import JobStoreMixin
from webui.server_parts.jobs.planner import JobPlannerMixin
from webui.server_parts.jobs.runner import JobRunnerMixin
from webui.server_parts.http import (  # noqa: F401 - re-exported for tests
    GET_PATTERNS,
    GET_ROUTES,
    POST_PATTERNS,
    POST_ROUTES,
    TelaHTTPServer,
    WebUIHandler,
)
from webui.workspaces.ai_prompts import ai_prompt_section_names  # noqa: F401
from webui.engine.commands import (  # noqa: F401
    build_render_command,
    precheck_render_payload,
    precheck_upscale_payload,
)


# Core modules used by the server; tests import shared helpers from their own modules.
from webui.models import media as _media_module
from webui.engine.serve_manager import ServeManager
from webui.base import instance_guard
from webui.models import thumbnails
from webui.base.settings import (
    SettingsStore,
    _ai_settings_from_payload,
)
from webui.models.models import tela_environment, ModelInspector
from webui.workspaces.jobs_data import (
    _job_origin,
    collect_drama_job_ids,
    _pid_alive,
)
from webui.models.media import (
    _find_ffmpeg,
    _find_ffprobe,
    concat_video_chunks,
)
from webui.base.core import (
    DATA_DIR,
    UPLOADS_DIR,
    JOBS_FILE,
    DEFAULT_HOST,
    DEFAULT_PORT,
    ALLOWED_EXTENSIONS,
    ApiError,
    read_json,
    JOB_ORIGIN_STUDIO,
    JOB_ORIGIN_DRAMA,
    JOB_ORIGINS,
    JOB_ORIGIN_DIRS,
    origin_output_dir,
    all_origin_output_dirs,
    settings_output_root,
)
from webui.workspaces.ai_prompts import (
    call_ai_chat,
    fetch_ai_models,
    scan_ai_models,
    clean_ai_prompt,
    requested_ai_segment_count,
    ai_generate_allows_segments,
    ai_prompt_validation_issues,
    normalize_explicit_ai_segments,
    restore_canvas_mentions,
    build_ai_prompt_messages,
    build_ai_repair_message,
    build_ai_storyboard_messages,
    build_ai_drama_plan_messages,
    build_ai_drama_episode_messages,
    resolve_episode_pacing,
)
from webui.workspaces.prompt_skills import PromptContext, REGISTRY, USER_SKILLS_DIR
from webui.workspaces.brief_composer import brief_options, compose_brief
from webui.workspaces.skill_import import import_skill
from webui.engine.llm_vram import (
    auto_unload_local_llms,
    status_local_llms,
    unload_local_llms,
)
from webui.workspaces.canvas import CanvasProjectStore
from webui.workspaces.drama import (
    _drama_text,
    _extract_ai_storyboard_missing_assets,
    _extract_json_array,
    _extract_json_object,
    _normalize_ai_storyboard,
    _normalize_ai_drama_plan,
    _normalize_ai_drama_draft,
    DramaProjectStore,
    DramaSeriesStore,
)
from webui.engine.render_flags import (
    parse_presets,
)
from webui.models.refmods import (
    refmods_directory,
    inspect_refmod,
    rewrite_refmod_metadata,
    scan_refmods,
    _validate_refmod_name,
    _parse_retention,
)
from webui.engine.commands import (
    _upscale_output_extension,
    compile_render_plan,
    compile_upscale_plan,
    preview_render_command,
)
from webui.base.field_meta import payload_meta
from webui.base.payload_schema import normalize_payload, payload_kind
from webui.engine import memory_guard
from webui.engine.deep_clean import deep_clean
from webui.engine.commands import build_upscale_command  # noqa: F401 - re-exported
from webui.engine.render_flags import diagnose_job_error  # noqa: F401 - re-exported
from webui.models.media import probe_media_duration  # noqa: F401 - patched in tests / referenced by mixins
from webui.models.media import split_video_chunks  # noqa: F401 - patched in tests / referenced by mixins
from webui.engine.serve_manager import terminate_tela_pid  # noqa: F401 - patched in tests / referenced by mixins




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


_SAMPLING_STEP_RE = re.compile(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", re.IGNORECASE)
_SAMPLING_DONE_RE = re.compile(r"\b(?:decode|done\s+\d+\s*/\s*\d+)\b", re.IGNORECASE)


def _hud_marks_sampling_done(text: str) -> bool:
    """Whether a HUD/log line means Tela finished sampling (final step / decode)."""
    if not text:
        return False
    match = _SAMPLING_STEP_RE.search(text)
    if match:
        return int(match.group(1)) >= int(match.group(2))
    return bool(_SAMPLING_DONE_RE.search(text))


class JobManager(JobStoreMixin, JobPlannerMixin, JobRunnerMixin):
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
        self._drama_service = DramaService(
            drama=self.drama,
            drama_series=self.drama_series,
            canvas=self.canvas,
            jobs=self.jobs,
            settings=self.settings,
            uploads_dir=UPLOADS_DIR,
        )
        self._drama_ids_cache: tuple[tuple[int, int], set[str]] | None = None
        self._refmods_cache: tuple[Any, dict[str, Any]] | None = None
        self.jobs.drama_job_ids_provider = self._drama_job_ids
        self.downloads = ModelDownloadManager(
            self.settings,
            DATA_DIR / "model_downloads.json",
        )
        self.presets = parse_presets(self.settings.snapshot())
        self.serve = ServeManager(self.settings)

    @property
    def drama_service(self) -> DramaService:
        """短剧删除/引用清理服务；手工装配的 App 替身按需惰性创建。"""
        service = self.__dict__.get("_drama_service")
        if service is None:
            service = DramaService(
                drama=self.drama,
                drama_series=self.drama_series,
                canvas=self.canvas,
                jobs=self.jobs,
                settings=self.settings,
                uploads_dir=UPLOADS_DIR,
            )
            self._drama_service = service
        return service

    def _drama_job_ids(self) -> set[str]:
        """Collect drama-owned job ids, re-reading stores only after a mutation."""
        key = (self.drama.revision, self.drama_series.revision)
        cached = self._drama_ids_cache
        if cached is not None and cached[0] == key:
            return set(cached[1])
        ids = collect_drama_job_ids(self.drama.list(), self.drama_series.list())
        self._drama_ids_cache = (key, set(ids))
        return set(ids)

    def sanitize_drama_assets(self, payload: Any) -> Any:
        return self.drama_service.sanitize_drama_assets(payload)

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

    def create_latent_chain_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Queue a ``tela decode`` job over validated final AV latent files."""
        if not latent_chain.supports_latent_chain(self.capabilities()):
            raise ApiError(
                "当前 Tela 引擎不支持连续解码导出，需要 Tela v0.6.0 或更高版本。",
                409,
            )
        settings = self.settings.snapshot()
        raw_latents = payload.get("latents")
        if isinstance(raw_latents, str):
            raw_latents = [raw_latents]
        if not isinstance(raw_latents, list) or not raw_latents:
            raise ApiError("请选择至少一个最终视频潜变量文件。")
        if len(raw_latents) > latent_chain.MAX_CHAIN_SEGMENTS:
            raise ApiError(
                f"一次最多连续解码 {latent_chain.MAX_CHAIN_SEGMENTS} 段潜变量。"
            )
        # Keep decode inputs inside known data/output locations so an API caller
        # cannot point ``tela decode`` at arbitrary files on disk.
        allowed_roots = [
            Path(settings_output_root(settings)).resolve(),
            DATA_DIR.resolve(),
        ]
        tela_path_setting = str(settings.get("tela_path") or "").strip()
        if tela_path_setting:
            tela_bin_dir = Path(tela_path_setting).resolve().parent
            if tela_bin_dir.name.lower() == "bin":
                allowed_roots.append((tela_bin_dir.parent / "tmp").resolve())
        resolved: list[str] = []
        for raw in raw_latents:
            text = str(raw or "").strip()
            if not text:
                continue
            # Accept either a latent path or a job ID whose sidecar
            # latent we stored during render.
            if not Path(text).is_file() and "/" not in text and "\\" not in text:
                with self.jobs.lock:
                    source = self.jobs.jobs.get(text)
                if source:
                    text = str((source.get("params") or {}).get("latent_path") or "")
            if not text:
                raise ApiError("找不到对应的潜变量文件，请确认任务已开启「最终潜变量留存」。")
            path = Path(text)
            try:
                resolved_path = path.resolve()
            except OSError as error:
                raise ApiError(f"无法解析潜变量路径：{path.name}") from error
            if not any(resolved_path.is_relative_to(root) for root in allowed_roots):
                raise ApiError(
                    "潜变量路径不在允许的输出或数据目录内，请改用作品库任务或输出目录中的文件。"
                )
            if not resolved_path.is_file():
                raise ApiError(f"潜变量文件不存在：{path.name}")
            try:
                latent_chain.inspect_latent(resolved_path)
            except ValueError as error:
                raise ApiError(str(error)) from error
            resolved.append(str(resolved_path))
        if not resolved:
            raise ApiError("请选择至少一个最终视频潜变量文件。")
        overlap = payload.get("overlap") or "auto"
        try:
            latent_chain.normalize_overlap(overlap)
        except ValueError as error:
            raise ApiError(str(error)) from error
        origin = str(payload.get("origin") or JOB_ORIGIN_STUDIO)
        if origin not in JOB_ORIGINS:
            origin = JOB_ORIGIN_STUDIO
        output_dir = origin_output_dir(settings_output_root(settings), origin)
        output_dir.mkdir(parents=True, exist_ok=True)
        job_id = self.jobs._new_job_id()
        tag = latent_chain.safe_output_name(
            payload.get("name") or f"{job_id}-chain", default="latent-chain"
        )
        output_path = output_dir / f"{job_id}-{tag}.mp4"
        command = latent_chain.build_decode_command(
            settings["tela_path"],
            settings,
            resolved,
            output_path,
            overlap=overlap,
        )
        normalized = {
            "kind": "latent_chain",
            "mode": "latent_chain",
            "origin": origin,
            "latents": resolved,
            "overlap": overlap,
            "warnings": [],
        }
        title = (
            f"连续解码导出 · {len(resolved)} 段潜变量"
            if len(resolved) > 1
            else f"潜变量解码 · {Path(resolved[0]).stem}"
        )
        return self.jobs._create_command_job(
            command,
            normalized,
            title=title,
            output_path=output_path,
            output_extension=".mp4",
            job_id=job_id,
        )

    def _origin_media_dirs(self) -> list[Path]:
        return self.drama_service.origin_media_dirs()

    def _unlink_job_derived_files(self, job_id: str) -> list[str]:
        return self.drama_service.unlink_job_derived_files(job_id)

    @staticmethod
    def _detach_asset_refs(assets: Any, job_id: str, marker: str) -> tuple[list[dict[str, Any]], bool]:
        return DramaService.detach_asset_refs(assets, job_id, marker)

    def _detach_job_references(self, job_id: str) -> list[str]:
        return self.drama_service.detach_job_references(job_id)

    def delete_job_with_links(self, job_id: str) -> dict[str, Any]:
        return self.drama_service.delete_job_with_links(job_id)

    @staticmethod
    def _drama_record_job_ids(record: Any) -> set[str]:
        return DramaService.drama_record_job_ids(record)

    @staticmethod
    def _drama_referenced_job_ids(
        projects: Any,
        series_list: Any,
        canvas_projects: Any = None,
    ) -> set[str]:
        return DramaService.drama_referenced_job_ids(projects, series_list, canvas_projects)

    def _media_path_from_url(self, url: Any) -> Path | None:
        return self.drama_service.media_path_from_url(url)

    def _drama_media_paths(self, record: Any) -> set[str]:
        return self.drama_service.drama_media_paths(record)

    def _unlink_managed_media(self, raw: Any, keep_names: set[str]) -> str:
        return self.drama_service.unlink_managed_media(raw, keep_names)

    def _delete_drama_records(self, project_ids: set[str], series_ids: set[str]) -> dict[str, Any]:
        return self.drama_service.delete_drama_records(project_ids, series_ids)

    def delete_drama_project(self, project_id: str) -> dict[str, Any]:
        return self.drama_service.delete_drama_project(project_id)

    def delete_drama_series(self, series_id: str) -> dict[str, Any]:
        return self.drama_service.delete_drama_series(series_id)

    def retry_job(self, job_id: str) -> dict[str, Any]:
        return self.jobs.retry_job(job_id, capabilities=self.capabilities())

    def retry_stage2(self, job_id: str) -> dict[str, Any]:
        return self.jobs.retry_stage2(job_id, capabilities=self.capabilities())

    def start_model_download(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.downloads.start(payload)
        except ValueError as error:
            raise ApiError(str(error)) from error

    def model_requirements_info(self) -> dict[str, Any]:
        return tela_pull.required_files_status(self.settings.snapshot(), self.downloads)

    def start_required_models(self, keys: list[str] | None = None) -> dict[str, Any]:
        wanted = set(keys) if keys is not None else None
        status = self.model_requirements_info()
        # 「一键下载全部缺失」只针对必需清单；可选扩展模型按需单行点下载（显式给 key 也支持）。
        candidates = list(status["items"])
        if wanted is not None:
            candidates += list(status.get("optional") or [])
        known_keys = {item["key"] for item in status["items"]} | {
            item["key"] for item in status.get("optional") or []
        }
        if wanted is not None and not (wanted <= known_keys):
            raise ApiError("存在未知的模型标识 key。")
        started: list[dict[str, Any]] = []
        errors: list[str] = []
        for item in candidates:
            if wanted is not None and item["key"] not in wanted:
                continue
            if item["installed"] or item["state"] in tela_pull.ACTIVE_DOWNLOAD_STATES:
                continue
            payload = {
                "category": item["category"],
                "url": item["url"],
                "filename": item["filename"],
                "expected_bytes": item["size"],
                "sha256": item.get("sha256") or "",
                "resume_existing": True,
            }
            try:
                started.append(self.downloads.start(payload))
            except ValueError as error:
                errors.append(f"{item['name']}：{error}")
        if not started and not errors and wanted is not None:
            raise ApiError("所选模型均已安装或已在下载队列中。")
        return {"started": started, "errors": errors, "count": len(started)}

    def delete_extra_model(self, relative: str) -> dict[str, Any]:
        settings = self.settings.snapshot()
        root = Path(str(settings.get("models_dir") or "")).resolve()
        target = (root / str(relative or "")).resolve()
        if root in target.parents:
            for job in self.downloads.list().get("downloads", []):
                if (
                    job.get("status") in tela_pull.ACTIVE_DOWNLOAD_STATES
                    and Path(str(job.get("target_path") or "")).resolve() == target
                ):
                    raise ApiError("该文件正在下载中，请先取消下载再删除。", 409)
        try:
            return tela_pull.delete_extra_model(str(root), relative)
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
        info["hf_endpoint"] = str(settings.get("hf_endpoint") or "")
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

    def scan_ai_models(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError:
            candidate = fallback
        return scan_ai_models(candidate)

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

    def prompt_skills(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "ok": True,
            "skills": [skill.public_dict() for skill in REGISTRY.list_skills()],
            "skill_version": REGISTRY.version(),
            "user_dir": str(USER_SKILLS_DIR),
        }

    def save_prompt_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        skill = REGISTRY.save_user_skill(payload)
        return {
            "ok": True,
            "skill": skill.public_dict(),
            **self.prompt_skills(),
        }

    def delete_prompt_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        removed = REGISTRY.delete_user_skill(str(payload.get("id") or ""))
        return {
            "ok": True,
            "removed": removed,
            **self.prompt_skills(),
        }

    def reload_prompt_skills(self) -> dict[str, Any]:
        REGISTRY.refresh(force=True)
        return self.prompt_skills()

    def import_prompt_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        result = import_skill(
            str(payload.get("source") or ""),
            registry=REGISTRY,
            id_override=str(payload.get("id") or ""),
            layer=str(payload.get("layer") or ""),
            priority=payload.get("priority"),
            when_all=payload.get("when_all"),
            auto_apply=payload.get("auto_apply"),
        )
        return {"ok": True, **result, **self.prompt_skills()}

    def brief_options(self) -> dict[str, Any]:
        return brief_options()

    def compose_brief(self, payload: dict[str, Any]) -> dict[str, Any]:
        return compose_brief(payload)

    def ai_prompt(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        raw_skill_ids = payload.get("skill_ids")
        if raw_skill_ids is None:
            skill_ids = None
        elif isinstance(raw_skill_ids, list):
            skill_ids = [str(item).strip() for item in raw_skill_ids if str(item).strip()]
        else:
            raise ApiError("skill_ids 必须是技能 ID 数组。")
        exclusive = bool(payload.get("skill_exclusive", False))
        ctx = PromptContext.from_payload(payload)
        if ctx.mode not in {"optimize", "generate"}:
            raise ApiError("AI 提示词模式无效。")
        selected_skills = REGISTRY.select(ctx, skill_ids, exclusive=exclusive)
        system_skills = [skill for skill in selected_skills if skill.layer != "repair"]
        guard_constraints = REGISTRY.constraints(system_skills)
        issue_messages = REGISTRY.issue_messages(system_skills)
        messages = build_ai_prompt_messages(payload, skill_ids, exclusive=exclusive)
        mode = ctx.mode
        language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
        instruction = str(payload.get("instruction") or "")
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
        canvas_mention_tokens = [
            str(item.get("token") or "") if isinstance(item, dict) else str(item)
            for item in (ctx.context.get("canvas_mentions") or [])
            if isinstance(item, (dict, str))
        ]
        canvas_mention_tokens = [
            token for token in dict.fromkeys(canvas_mention_tokens) if token
        ][:16]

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
            if canvas_mention_tokens:
                candidate = restore_canvas_mentions(
                    candidate,
                    canvas_mention_tokens,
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
                constraints=guard_constraints,
                issue_messages=issue_messages,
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
            retry_content = build_ai_repair_message(payload, corrections, skill_ids, exclusive=exclusive)
            retry_messages = [
                *messages,
                {"role": "assistant", "content": content},
                {"role": "user", "content": retry_content},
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
                language_prefix = issue_messages.get("output_language_wrong", "").split("{", 1)[0]
                segments_prefix = issue_messages.get("explicit_segments_mismatch", "").split("{", 1)[0]
                if (
                    len(remaining_issues) == 1
                    and language_prefix
                    and remaining_issues[0].startswith(language_prefix)
                ):
                    message = (
                        "AI 连续两次未按要求输出目标语言，请重试或更换模型。"
                    )
                elif (
                    len(remaining_issues) == 1
                    and segments_prefix
                    and remaining_issues[0].startswith(segments_prefix)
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
            "skills": [skill.id for skill in system_skills],
            "skill_version": REGISTRY.version(),
        }

    def ai_drama_draft(self, payload: dict[str, Any]) -> dict[str, Any]:
        idea = _drama_text(payload.get("idea"), 2000)
        if not idea:
            raise ApiError("请先写一句故事创意。", 400)
        try:
            episode_count = int(payload.get("episode_count") or 1)
        except (TypeError, ValueError):
            episode_count = 1
        episode_count = min(30, max(1, episode_count))
        pacing = resolve_episode_pacing(
            payload.get("episode_seconds"),
            payload.get("shots_per_episode") or payload.get("shot_count"),
        )
        shot_count = pacing["shot_count"]
        episode_seconds = pacing["episode_seconds"]
        style = _drama_text(payload.get("style"), 600)
        genre = _drama_text(payload.get("genre"), 400)
        aspect = _drama_text(payload.get("aspect"), 20) or "9:16"
        plan_messages = build_ai_drama_plan_messages(
            {
                "idea": idea,
                "episode_count": episode_count,
                "shot_count": shot_count,
                "shots_per_episode": shot_count,
                "episode_seconds": episode_seconds,
                "style": style,
                "genre": genre,
                "aspect": aspect,
            }
        )
        settings = self.settings.snapshot()
        plan_content, plan_usage, plan_finish_reason = call_ai_chat(
            settings,
            plan_messages,
            temperature=0.55,
            max_tokens=5000,
            timeout=240,
        )
        if plan_finish_reason == "length":
            raise ApiError("AI 分集规划达到长度上限，请减少集数后重试。", 502)
        raw_plan = _extract_json_object(plan_content)
        plan = _normalize_ai_drama_plan(
            raw_plan,
            fallback_idea=idea,
            max_shots=shot_count,
            episode_count=episode_count,
            fallback_style=style,
            fallback_genre=genre,
            fallback_aspect=aspect,
            episode_seconds=episode_seconds,
        )
        episode_messages = build_ai_drama_episode_messages(
            {
                "idea": idea,
                "plan": plan,
                "shot_count": shot_count,
                "episode_seconds": episode_seconds,
            }
        )
        episode_content, episode_usage, episode_finish_reason = call_ai_chat(
            settings,
            episode_messages,
            temperature=0.55,
            max_tokens=5000,
            timeout=240,
        )
        if episode_finish_reason == "length":
            raise ApiError("AI 第一集分镜达到长度上限，请减少每集镜头数后重试。", 502)
        raw_episode = _extract_json_object(episode_content)
        draft = _normalize_ai_drama_draft(
            {
                **plan,
                "script": raw_episode.get("script"),
                "shots": raw_episode.get("shots"),
            },
            fallback_idea=idea,
            max_shots=shot_count,
            episode_count=episode_count,
            fallback_style=style,
            fallback_genre=genre,
            fallback_aspect=aspect,
            episode_seconds=episode_seconds,
        )
        return {
            "draft": draft,
            "model": str(settings.get("ai_model") or ""),
            "usage": {
                "plan": plan_usage,
                "episode": episode_usage,
                "total_tokens": (
                    int(plan_usage.get("total_tokens") or 0)
                    + int(episode_usage.get("total_tokens") or 0)
                ),
            },
        }

    def ai_drama_episode(self, payload: dict[str, Any]) -> dict[str, Any]:
        series_id = _drama_text(payload.get("series_id"), 120)
        if not series_id:
            raise ApiError("缺少短剧系列 ID，无法扩写本集。", 400)
        series = self.drama_series.get(series_id)
        episodes = series.get("episodes") if isinstance(series.get("episodes"), list) else []
        if not episodes:
            raise ApiError("当前短剧缺少分集规划，请先使用 AI 帮我起稿。", 409)
        try:
            episode_number = int(payload.get("episode_number") or 1)
        except (TypeError, ValueError):
            episode_number = 1
        if episode_number < 1 or episode_number > len(episodes):
            raise ApiError("当前集数不在短剧规划范围内。", 400)
        pacing = resolve_episode_pacing(
            payload.get("episode_seconds") or series.get("episode_seconds"),
            payload.get("shot_count") or series.get("shots_per_episode"),
        )
        shot_count = pacing["shot_count"]
        episode_seconds = pacing["episode_seconds"]
        episode = episodes[episode_number - 1]
        previous_episode = episodes[episode_number - 2] if episode_number > 1 else {}
        messages = build_ai_drama_episode_messages(
            {
                "idea": _drama_text(series.get("logline"), 2000),
                "plan": series,
                "episode": episode,
                "episode_number": episode_number,
                "previous_episode": previous_episode,
                "state_carry": _drama_text(
                    payload.get("state_carry") or series.get("state_carry"),
                    4000,
                ),
                "current_script": _drama_text(payload.get("script"), 12000),
                "shot_count": shot_count,
                "episode_seconds": episode_seconds,
            }
        )
        settings = self.settings.snapshot()
        content, usage, finish_reason = call_ai_chat(
            settings,
            messages,
            temperature=0.55,
            max_tokens=6000,
            timeout=240,
        )
        if finish_reason == "length":
            raise ApiError("AI 本集扩写达到长度上限，请减少镜头数后重试。", 502)
        raw_episode = _extract_json_object(content)
        script = _drama_text(raw_episode.get("script"), 12000)
        if not script:
            raise ApiError("AI 没有返回可用的本集剧本，请重试或换模型。", 502)
        raw_shots = raw_episode.get("shots") if isinstance(raw_episode.get("shots"), list) else []
        shots = _normalize_ai_storyboard(
            raw_shots,
            series.get("characters") if isinstance(series.get("characters"), list) else [],
            series.get("scenes") if isinstance(series.get("scenes"), list) else [],
            max_shots=shot_count,
        )
        if not shots:
            raise ApiError("AI 没有返回可用的本集分镜，请重试或换模型。", 502)
        return {
            "episode_number": episode_number,
            "title": _drama_text(episode.get("title"), 80),
            "script": script,
            "shots": shots,
            "missing_assets": _extract_ai_storyboard_missing_assets(
                raw_shots,
                series.get("characters") if isinstance(series.get("characters"), list) else [],
                series.get("scenes") if isinstance(series.get("scenes"), list) else [],
            ),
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
        raw_skill_ids = payload.get("skill_ids")
        if raw_skill_ids is None:
            skill_ids = ["task.storyboard-split"]
        elif isinstance(raw_skill_ids, list):
            skill_ids = [str(item).strip() for item in raw_skill_ids if str(item).strip()]
        else:
            raise ApiError("skill_ids 必须是技能 ID 数组。")
        exclusive = bool(payload.get("skill_exclusive", False))
        split_payload = {
            "mode": "storyboard-split",
            "script": script,
            "context": {
                "shot_count": shot_count,
                "style": style,
                "character_names": char_names,
                "scene_names": scene_names,
            },
        }
        messages = build_ai_storyboard_messages(split_payload, skill_ids, exclusive=exclusive)
        selected = REGISTRY.select(
            PromptContext.from_payload(split_payload), skill_ids, exclusive=exclusive
        )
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
            "missing_assets": _extract_ai_storyboard_missing_assets(raw_shots, characters, scenes),
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
            "skills": [skill.id for skill in selected],
            "skill_version": REGISTRY.version(),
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
            "model_downloads": self.downloads.list(),
            # bootstrap 是首屏关键路径：不在这里同步探测 serve /health 与 /metrics，
            # 设置面板打开时会自己请求 /api/serve/status。
            "serve": self.serve.status(probe=False),
            "upload_url": "/api/upload",
            **self.refmods_info(),
        }




_SPILL_RUN_RE = re.compile(r"^run_(\d+)_")


def auto_cleanup_for_memory(
    settings: dict[str, Any],
    *,
    exclude_pids: set[int] | None = None,
    include_diagnostics: bool = False,
    deep_emergency: bool = False,
) -> list[str]:
    """Best-effort, reversible cleanup when host headroom is below the line.

    Order matters: first release real *commit* (unload local LLM models, close
    whitelisted background apps if any, delete stale spill folders), then trim
    this process, then run a PC-manager style tidy of other processes' working
    sets, then (when WebUI runs elevated) the kernel-level deep tidy.  When
    ``deep_emergency`` is set, the deep pass also issues ``MemoryEmptyWorkingSets``
    and a full standby-list purge -- the same weight as clicking a PC manager's
    cleanup button -- which is what saves a tight 16 GiB machine at decode.

    Never kills processes outside the explicit user whitelist and never deletes
    outputs.  Never touches ``tela serve`` warm weights.  Set
    ``TELA_WEBUI_RAM_AUTO_CLEAN=0`` to disable.
    """
    notes: list[str] = []
    if not memory_guard.auto_cleanup_enabled(settings.get("ram_auto_clean", True)):
        return notes
    before = memory_guard.host_memory_snapshot() if include_diagnostics else None
    try:
        result = unload_local_llms(settings)
    except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
        notes.append(f"卸载本地 LLM 失败：{error}")
    else:
        unloaded = int(result.get("unloaded_count") or 0)
        if unloaded:
            notes.append(f"卸载本地 LLM 模型 {unloaded} 个")
    kill_list = memory_guard.parse_kill_list(settings.get("ram_clean_kill_list"))
    if kill_list and bool(settings.get("ram_clean_kill_enabled", False)):
        try:
            killed = memory_guard.terminate_whitelisted_processes(
                kill_list, exclude_pids=exclude_pids
            )
        except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
            notes.append(f"按白名单结束后台进程失败：{error}")
        else:
            if killed:
                names = sorted({item.split("(")[0] for item in killed})
                notes.append(
                    f"已按白名单结束后台进程 {len(killed)} 个（{'、'.join(names)}）"
                )
    try:
        removed = cleanup_orphan_spill_dirs(settings)
    except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
        notes.append(f"清理残留溢出目录失败：{error}")
    else:
        if removed:
            notes.append(f"清理残留溢出目录 {len(removed)} 个")
    gc.collect()
    if memory_guard.trim_process_working_set():
        notes.append("已修整 WebUI 工作集")
    try:
        report = memory_guard.trim_other_processes_working_set_report(exclude_pids)
    except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
        notes.append(f"整理其它程序内存失败：{error}")
    else:
        if report.trimmed > 0:
            notes.append(
                f"已整理其它程序内存：{report.trimmed} 个进程，释放约 {memory_guard.mib_text(report.freed_bytes)}"
            )
        if include_diagnostics:
            if report.denied and not report.privileged:
                notes.append(
                    f"{report.denied} 个进程无权限整理（以管理员身份启动 WebUI 可覆盖更多进程）"
                )
            elif report.denied:
                notes.append(f"另有 {report.denied} 个受保护进程跳过")
            if report.skipped_foreground:
                notes.append(f"已跳过前台窗口进程 {report.skipped_foreground} 个")
    if deep_clean.is_elevated():
        try:
            deep = deep_clean.clean(exclude_pids, emergency=deep_emergency)
        except Exception as error:  # noqa: BLE001 - cleanup must never fail the job
            notes.append(f"管理员深度整理失败：{error}")
        else:
            if deep.get("ok"):
                parts: list[str] = []
                if deep.get("trimmed"):
                    parts.append(
                        f"{deep['trimmed']} 个进程，释放约 "
                        f"{memory_guard.mib_text(int(deep.get('freed_bytes') or 0))}"
                    )
                if deep.get("standby_purged"):
                    parts.append("已清低优先缓存")
                if deep.get("kernel_empty_working_sets"):
                    parts.append("已内核清空全部工作集")
                if deep.get("standby_full_purged"):
                    parts.append("已清系统缓存列表")
                if (
                    deep.get("emergency")
                    and not deep.get("kernel_empty_working_sets")
                    and deep.get("kernel_empty_status")
                ):
                    parts.append(
                        f"内核清空工作集未成功（0x{int(deep['kernel_empty_status']) & 0xFFFFFFFF:08X}）"
                    )
                notes.append("内核级整理：" + ("；".join(parts) or "无可清理项"))
    if include_diagnostics:
        after = memory_guard.host_memory_snapshot()
        if before is not None and after is not None:
            bottleneck = memory_guard.headroom_bottleneck(after)
            if bottleneck == "commit":
                notes.append(
                    "当前瓶颈是提交内存（页面文件余量），工作集整理不减少提交量；"
                    "请关闭占内存程序或调大 Windows 虚拟内存"
                )
            delta_phys = after.physical_available_bytes - before.physical_available_bytes
            if abs(delta_phys) >= 16 * memory_guard.MIB:
                notes.append(
                    f"可用物理 {memory_guard.gib_text(before.physical_available_bytes)} → "
                    f"{memory_guard.gib_text(after.physical_available_bytes)}"
                )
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
    if deep_clean.is_elevated():
        print("[mem] 已以管理员权限运行：低内存实时清理将启用内核级整理。")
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
        removed_staging = cleanup_stale_staging()
        if removed_staging:
            print(f"已清理残留临时映射目录 {len(removed_staging)} 个。")
    except Exception as error:
        print(f"清理残留临时映射目录失败（不影响 WebUI 启动）：{error}")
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
        if str(os.environ.get("TELA_WEBUI_TOKEN") or "").strip():
            print(
                "局域网访问已启用令牌认证：请将 TELA_WEBUI_TOKEN 的值作为 "
                "?token=... 参数首次打开页面。"
            )
        else:
            print(
                "警告：当前监听地址可被其他设备访问，且未设置 TELA_WEBUI_TOKEN；"
                "远程设备默认仅可预览，不能提交、修改或删除。"
            )
    if args.open:
        browser_timer = threading.Timer(0.6, lambda: webbrowser.open(url))
        browser_timer.daemon = True
        browser_timer.start()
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
