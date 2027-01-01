from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    # Allow both `python webui/server.py` and `python -m webui.server`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "webui"

if __name__ == "__main__":
    # 直接执行 `python webui/server.py` 时，让 server_parts/* 的
    # `import webui.server as _server` 复用 __main__，避免二次加载导致循环导入。
    sys.modules.setdefault("webui.server", sys.modules["__main__"])

import argparse
import gc
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path
from typing import Any, Callable

from webui.base import instance_guard
from webui.base.core import (
    ALLOWED_EXTENSIONS,
    DATA_DIR,
    DEFAULT_HOST,
    DEFAULT_PORT,
    JOB_ORIGIN_DIRS,  # noqa: F401
    JOB_ORIGIN_DRAMA,  # noqa: F401
    JOB_ORIGIN_STUDIO,  # noqa: F401
    JOB_ORIGINS,  # noqa: F401
    JOBS_FILE,
    UPLOADS_DIR,
    ApiError,  # noqa: F401
    all_origin_output_dirs,
    origin_output_dir,  # noqa: F401
    read_json,
    settings_output_root,
)
from webui.base.events import EventBus
from webui.base.field_meta import payload_meta
from webui.base.payload_schema import normalize_payload, payload_kind  # noqa: F401
from webui.base.settings import (
    SettingsStore,
    _ai_settings_from_payload,  # noqa: F401
)
from webui.engine import latent_chain, memory_guard, tela_pull  # noqa: F401
from webui.engine.commands import (  # noqa: F401
    _upscale_output_extension,
    build_render_command,
    build_upscale_command,  # noqa: F401 - re-exported
    compile_render_plan,
    compile_upscale_plan,
    precheck_render_payload,
    precheck_upscale_payload,
    preview_render_command,
)
from webui.engine.deep_clean import deep_clean
from webui.engine.engine_upgrade import (
    check_latest,  # noqa: F401
    cleanup_stale_backups,
    compare,  # noqa: F401
    start_upgrade,  # noqa: F401
)
from webui.engine.engine_upgrade import status as upgrade_status  # noqa: F401
from webui.engine.llm_vram import (
    auto_unload_local_llms,
    status_local_llms,  # noqa: F401
    unload_local_llms,
)
from webui.engine.render_flags import (
    diagnose_job_error,  # noqa: F401 - re-exported
    parse_presets,
)
from webui.engine.serve_manager import (
    ServeManager,
    terminate_tela_pid,  # noqa: F401 - patched in tests / referenced by mixins
)
from webui.engine.tela_runtime import cleanup_stale_staging

# Core modules used by the server; tests import shared helpers from their own modules.
from webui.models import media as _media_module
from webui.models import thumbnails
from webui.models.media import (
    _find_ffmpeg,
    _find_ffprobe,
    concat_video_chunks,  # noqa: F401
    probe_media_duration,  # noqa: F401 - patched in tests / referenced by mixins
    split_video_chunks,  # noqa: F401 - patched in tests / referenced by mixins
)
from webui.models.model_downloads import ModelDownloadManager
from webui.models.models import ModelInspector, tela_environment  # noqa: F401
from webui.models.refmods import (
    _parse_retention,  # noqa: F401
    _validate_refmod_name,  # noqa: F401
    inspect_refmod,  # noqa: F401
    refmods_directory,  # noqa: F401
    rewrite_refmod_metadata,  # noqa: F401
    scan_refmods,  # noqa: F401
)
from webui.server_parts.ai_service import AiService
from webui.server_parts.app_ai_mixin import AppAiMixin
from webui.server_parts.app_commands_mixin import AppCommandsMixin
from webui.server_parts.app_jobs_mixin import AppJobsMixin
from webui.server_parts.app_models_mixin import AppModelsMixin
from webui.server_parts.app_refmods_mixin import AppRefmodsMixin
from webui.server_parts.app_uploads_mixin import AppUploadsMixin
from webui.server_parts.drama_service import DramaService, _referenced_media_names  # noqa: F401
from webui.server_parts.http import (  # noqa: F401 - re-exported for tests
    GET_PATTERNS,
    GET_ROUTES,
    POST_PATTERNS,
    POST_ROUTES,
    TelaHTTPServer,
    WebUIHandler,
)
from webui.server_parts.jobs.planner import JobPlannerMixin
from webui.server_parts.jobs.runner import JobRunnerMixin
from webui.server_parts.jobs.store import JobStoreMixin
from webui.workspaces.ai_prompts import (
    ai_generate_allows_segments,  # noqa: F401 - re-exported for tests
    ai_prompt_section_names,  # noqa: F401
    ai_prompt_validation_issues,  # noqa: F401 - re-exported for tests
    build_ai_prompt_messages,  # noqa: F401 - re-exported for tests
    call_ai_chat,  # noqa: F401 - patched in tests / referenced by AiService
    clean_ai_prompt,  # noqa: F401 - re-exported for tests
    fetch_ai_models,  # noqa: F401
    normalize_explicit_ai_segments,  # noqa: F401 - re-exported for tests
    requested_ai_segment_count,  # noqa: F401 - re-exported for tests
    scan_ai_models,  # noqa: F401
)
from webui.workspaces.brief_composer import brief_options, compose_brief  # noqa: F401
from webui.workspaces.canvas import CanvasProjectStore
from webui.workspaces.drama import (
    DramaProjectStore,
    DramaSeriesStore,
    _extract_ai_storyboard_missing_assets,  # noqa: F401 - re-exported for tests
    _extract_json_array,  # noqa: F401 - re-exported for tests
    _extract_json_object,  # noqa: F401 - re-exported for tests
    _normalize_ai_drama_draft,  # noqa: F401 - re-exported for tests
    _normalize_ai_storyboard,  # noqa: F401 - re-exported for tests
)
from webui.workspaces.jobs_data import (
    _job_origin,
    _pid_alive,
    collect_drama_job_ids,
)
from webui.workspaces.prompt_skills import REGISTRY, USER_SKILLS_DIR  # noqa: F401
from webui.workspaces.skill_import import import_skill  # noqa: F401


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
        # 由 App 注入：返回当前探测到的引擎能力，用于按版本门控 decode 参数。
        self.capabilities_provider: Any = None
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


class App(AppJobsMixin, AppUploadsMixin, AppModelsMixin, AppAiMixin, AppRefmodsMixin, AppCommandsMixin):
    def __init__(self) -> None:
        self.settings = SettingsStore()
        self.settings.snapshot()
        for directory in (UPLOADS_DIR, *all_origin_output_dirs(settings_output_root(self.settings.snapshot()))):
            directory.mkdir(parents=True, exist_ok=True)
        self.inspector = ModelInspector(self.settings)
        self.jobs = JobManager(self.settings)
        self.drama = DramaProjectStore()
        self.drama_series = DramaSeriesStore()
        self._ai_service = AiService(settings=self.settings, drama_series=self.drama_series)
        self.canvas = CanvasProjectStore()
        self.jobs.sync_canvas_display_titles(self.canvas.job_display_titles())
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
        self.jobs.capabilities_provider = self.capabilities
        self.downloads = ModelDownloadManager(
            self.settings,
            DATA_DIR / "model_downloads.json",
        )
        self.presets = parse_presets(self.settings.snapshot())
        self.serve = ServeManager(self.settings, capabilities_provider=self.capabilities)

    @property
    def ai_service(self) -> AiService:
        """AI 生成服务；手工装配的 App 替身按需惰性创建。"""
        service = self.__dict__.get("_ai_service")
        if service is None:
            service = AiService(settings=getattr(self, "settings", None), drama_series=getattr(self, "drama_series", None))
            self._ai_service = service
        else:
            service.settings = getattr(self, "settings", service.settings)
            service.drama_series = getattr(self, "drama_series", service.drama_series)
        return service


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

    def create_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.jobs.create_job(payload, capabilities=self.capabilities())

    def refine_preview_job(self, job_id: str, action: str = "refine") -> dict[str, Any]:
        return self.jobs.refine_preview_job(
            job_id, action, capabilities=self.capabilities()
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
        removed_backups = cleanup_stale_backups(str(app.settings.snapshot().get("tela_path") or ""))
        if removed_backups:
            print(f"已清理旧版引擎备份：{', '.join(removed_backups)}")
    except Exception as error:
        print(f"清理旧版引擎备份失败（不影响 WebUI 启动）：{error}")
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
                "远程设备可读取任务、日志、项目与预览，不能提交、修改或删除。"
            )
        print(
            "安全提示：局域网模式使用未加密的 HTTP，仅应在可信网络使用；"
            "跨网络访问请使用 VPN 或 SSH 隧道，不要直接暴露到公网。"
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
