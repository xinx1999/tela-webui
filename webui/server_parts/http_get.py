"""GET route dispatch and handlers."""
from __future__ import annotations

import re
import urllib.request
from pathlib import Path

from webui.base import instance_guard
from webui.base.core import JOB_ORIGIN_DIRS, ApiError, all_origin_output_dirs, origin_output_dir, settings_output_root
from webui.base.field_meta import payload_meta
from webui.engine import memory_guard, vram_guard
from webui.engine.commands import resolve_ram_budget
from webui.models.refmods import refmods_directory
from webui.server_parts.http_base import GET_PATTERNS, GET_ROUTES, _RequestContext, _uploads_dir
from webui.workspaces.jobs_data import _query_int


class HttpGetMixin:
    """GET route dispatch and handlers."""

    def _dispatch_route(
        self,
        routes: dict[str, str],
        patterns: tuple[tuple[str, str], ...],
        ctx: _RequestContext,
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

    def do_GET(self) -> None:
        try:
            if self._bootstrap_remote_access():
                return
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

    def _get_bootstrap(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.bootstrap(bool(ctx.query.get("refresh"))))

    def _get_canvas_project(self, ctx: _RequestContext) -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.canvas.get(project_id))

    def _get_canvas_projects(self, ctx: _RequestContext) -> None:
        self._send_json(200, {"projects": self.app.canvas.list()})

    def _get_capabilities(self, ctx: _RequestContext) -> None:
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

    def _get_doctor(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.bootstrap(True))

    def _get_drama_project(self, ctx: _RequestContext) -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.sanitize_drama_assets(self.app.drama.get(project_id)))

    def _get_drama_projects(self, ctx: _RequestContext) -> None:
        self._send_json(200, {
            "projects": [self.app.sanitize_drama_assets(item) for item in self.app.drama.list()],
        })

    def _get_drama_series(self, ctx: _RequestContext) -> None:
        self._send_json(200, {
            "series": [self.app.sanitize_drama_assets(item) for item in self.app.drama_series.list()],
        })

    def _get_drama_series_item(self, ctx: _RequestContext) -> None:
        series_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.sanitize_drama_assets(
            self.app.drama_series.get(series_id)
        ))

    def _get_engine_upgrade(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.engine_upgrade_info(bool(ctx.query.get("refresh"))))

    def _get_events(self, ctx: _RequestContext) -> None:
        if ctx.head_only:
            raise ApiError("SSE 流不支持 HEAD 请求。", 405)
        self._handle_events()

    def _get_favicon(self, ctx: _RequestContext) -> None:
        self._send_bytes(204, b"", "image/x-icon", head_only=ctx.head_only)

    def _get_identity(self, ctx: _RequestContext) -> None:
        self._send_json(200, instance_guard.webui_identity(self._request_port()))

    def _get_index(self, ctx: _RequestContext) -> None:
        self._serve_static("index.html", ctx.head_only)

    def _get_job(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.jobs.get_job(ctx.match.group(1)))

    def _get_job_latent(self, ctx: _RequestContext) -> None:
        job_id = urllib.parse.unquote(ctx.match.group(1))
        with self.app.jobs.lock:
            job = self.app.jobs.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if not job.get("expose_output", True):
                raise ApiError("该任务没有可下载的输出。", 404)
            latent_raw = str((job.get("params") or {}).get("latent_path") or "")
            latent_path = Path(latent_raw) if latent_raw else None
            if latent_path is None or not latent_path.is_file():
                raise ApiError("该任务没有可下载的最终视频潜变量。", 404)
        self._serve_path(
            latent_path, cache_control="no-cache", head_only=ctx.head_only
        )

    def _get_job_logs(self, ctx: _RequestContext) -> None:
        try:
            tail = int((ctx.query.get("tail") or ["320"])[0])
        except ValueError:
            tail = 320
        self._send_json(200, self.app.jobs.read_logs(ctx.match.group(1), tail))

    def _get_job_output(self, ctx: _RequestContext) -> None:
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
            output_path, cache_control="no-cache", head_only=ctx.head_only
        )

    def _get_jobs(self, ctx: _RequestContext) -> None:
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

    def _get_llm_status(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.llm_vram_status())

    def _get_model_downloads(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.downloads.list())

    def _get_model_requirements(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.model_requirements_info())

    def _get_output_file(self, ctx: _RequestContext) -> None:
        category = ctx.match.group(1)
        if category not in JOB_ORIGIN_DIRS.values():
            raise ApiError("未知的输出分类。", 404)
        name = Path(ctx.match.group(2)).name
        directory = origin_output_dir(settings_output_root(self.app.settings.snapshot()), category)
        self._serve_path(
            directory / name,
            cache_control="no-cache",
            head_only=ctx.head_only,
        )

    def _get_prompt_brief_options(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.brief_options())

    def _get_prompt_skills(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.prompt_skills())

    def _get_refmod_thumb(self, ctx: _RequestContext) -> None:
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

    def _get_refmods(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.refmods_info())

    def _get_serve_proxy(self, ctx: _RequestContext) -> None:
        target = str((ctx.query.get("path") or [""])[0] or "").strip()
        if not target.startswith("/"):
            raise ApiError("缺少要转发的路径。")
        status, payload, served_type = self.app.serve.proxy(
            target, "GET", None, ""
        )
        self._send_bytes(
            status, payload, served_type or "application/json", ctx.head_only
        )

    def _get_serve_status(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.serve_status())

    def _get_system_memory(self, ctx: _RequestContext) -> None:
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

    def _get_system_power(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.power_status())

    def _get_tela_pull(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.tela_pull_info())

    def _get_thumb(self, ctx: _RequestContext) -> None:
        job_id = str((ctx.query.get("job") or [""])[0] or "").strip()
        width = _query_int(ctx.query, "w", 360, minimum=96, maximum=960)
        self._serve_job_thumb(job_id, width, ctx.head_only)

    def _get_upload(self, ctx: _RequestContext) -> None:
        name = Path(ctx.path[len("/api/uploads/") :]).name
        target = _uploads_dir() / name
        if not target.is_file():
            # 兼容迁移前保存的 /api/uploads/asset-* 引用（素材已按来源分类存放）。
            for directory in all_origin_output_dirs(settings_output_root(self.app.settings.snapshot())):
                candidate = directory / name
                if candidate.is_file():
                    target = candidate
                    break
        self._serve_path(
            target,
            cache_control="no-cache",
            head_only=ctx.head_only,
        )

    def _get_uploads_stats(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.uploads_stats())
