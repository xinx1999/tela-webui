"""POST route dispatch, handlers and DELETE."""
from __future__ import annotations

import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

from webui.base.core import ApiError, settings_output_root
from webui.base.settings import browse_paths
from webui.engine import memory_guard
from webui.engine.render_flags import parse_presets
from webui.server_parts.http_base import POST_PATTERNS, POST_ROUTES, _RequestContext, _run_ai_request_local


class HttpPostMixin:
    """POST route dispatch, handlers and DELETE."""

    def do_POST(self) -> None:
        try:
            self._guard_request(unsafe=True)
        except ApiError as error:
            self._reject_request(error)
            return
        try:
            self._handle_post()
        except ApiError as error:
            self.close_connection = True
            self._send_json(error.status, {"error": error.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.close_connection = True
            self._send_json(500, {"error": f"服务器内部错误：{error}"})

    def _handle_post(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        ctx = _RequestContext(path, query)
        if not self._dispatch_route(POST_ROUTES, POST_PATTERNS, ctx):
            raise ApiError("接口不存在。", 404)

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

    def do_DELETE(self) -> None:
        try:
            self._guard_request(unsafe=True)
        except ApiError as error:
            self._reject_request(error)
            return
        try:
            path = urllib.parse.urlsplit(self.path).path
            if path == "/api/serve/proxy":
                self._drain_body()
                self._serve_proxy("DELETE")
                return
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
                self._send_json(200, self.app.delete_drama_project(project_id))
                return
            series_match = re.fullmatch(r"/api/drama/series/([^/]+)", path)
            if series_match:
                self._drain_body()
                series_id = urllib.parse.unquote(series_match.group(1))
                self._send_json(200, self.app.delete_drama_series(series_id))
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

    def _post_ai_config(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.update_ai_config(self._read_json()))

    def _post_ai_models(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.list_ai_models(self._read_json()))

    def _post_ai_scan(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.scan_ai_models(self._read_json()))

    def _post_ai_test(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.test_ai_config(self._read_json()))

    def _post_browse_paths(self, ctx: _RequestContext) -> None:
        incoming = self._read_json()
        listing = browse_paths(
            str(incoming.get("path") or ""),
            str(incoming.get("kind") or "directory"),
            incoming.get("extensions"),
        )
        self._send_json(200, listing)

    def _post_canvas_create(self, ctx: _RequestContext) -> None:
        self._send_json(201, self.app.canvas.create(self._read_json()))

    def _post_canvas_update(self, ctx: _RequestContext) -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        project = self.app.canvas.update(project_id, self._read_json())
        # 卡片 / 项目改名后立即同步关联画布任务的作品库标题。
        self.app.jobs.sync_canvas_display_titles(self.app.canvas.job_display_titles(project))
        self._send_json(200, project)

    def _post_download_cancel(self, ctx: _RequestContext) -> None:
        self._drain_body()
        download_id = urllib.parse.unquote(ctx.match.group(1))
        try:
            self._send_json(200, self.app.downloads.cancel(download_id))
        except ValueError as error:
            raise ApiError(str(error), 409) from error

    def _post_drama_ai_draft(self, ctx: _RequestContext) -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_drama_draft,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_ai_episode(self, ctx: _RequestContext) -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_drama_episode,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_ai_storyboard(self, ctx: _RequestContext) -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_storyboard,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_assemble(self, ctx: _RequestContext) -> None:
        incoming = self._read_json() if self._content_length() > 0 else {}
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(201, self.app.assemble_drama_video(project_id, incoming))

    def _post_drama_preflight(self, ctx: _RequestContext) -> None:
        incoming = self._read_json() if self._content_length() > 0 else {}
        project_id = urllib.parse.unquote(ctx.match.group(1))
        payload = incoming.get("project") if isinstance(incoming.get("project"), dict) else None
        self._send_json(200, self.app.drama_preflight(project_id, payload))

    def _post_drama_project_create(self, ctx: _RequestContext) -> None:
        self._send_json(201, self.app.drama.create(
            self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_drama_project_update(self, ctx: _RequestContext) -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama.update(
            project_id, self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_drama_series_create(self, ctx: _RequestContext) -> None:
        self._send_json(201, self.app.drama_series.create(
            self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_drama_series_update(self, ctx: _RequestContext) -> None:
        series_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama_series.update(
            series_id, self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_engine_upgrade(self, ctx: _RequestContext) -> None:
        self._send_json(202, self.app.start_engine_upgrade(self._read_json()))

    def _post_free_vram(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(200, self.app.free_all_vram())

    def _post_job_adopt(self, ctx: _RequestContext) -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(201, self.app.adopt_job_output(job_id))

    def _post_job_cancel(self, ctx: _RequestContext) -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.jobs.cancel_job(job_id))

    def _post_job_delete(self, ctx: _RequestContext) -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.delete_job_with_links(job_id))

    def _post_job_frame(self, ctx: _RequestContext) -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        position = (ctx.query.get("position") or ["first"])[0]
        self._send_json(201, self.app.adopt_job_frame(job_id, position))

    def _post_job_retry(self, ctx: _RequestContext) -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(202, self.app.retry_job(job_id))

    def _post_job_retry_stage2(self, ctx: _RequestContext) -> None:
        self._drain_body()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(202, self.app.retry_stage2(job_id))

    def _post_job_refine(self, ctx: _RequestContext) -> None:
        body = self._read_json()
        job_id = urllib.parse.unquote(ctx.match.group(1))
        action = str(body.get("action") or "refine")
        self._send_json(202, self.app.refine_preview_job(job_id, action))

    def _post_jobs(self, ctx: _RequestContext) -> None:
        self._send_json(202, self.app.create_job(self._read_json()))

    def _post_latent_chain(self, ctx: _RequestContext) -> None:
        self._send_json(202, self.app.create_latent_chain_job(self._read_json()))

    def _post_llm_unload(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(200, self.app.unload_llm_vram())

    def _post_model_download(self, ctx: _RequestContext) -> None:
        self._send_json(202, self.app.start_model_download(self._read_json()))

    def _post_model_requirements_delete(self, ctx: _RequestContext) -> None:
        body = self._read_json()
        relative = str(body.get("relative") or "").strip()
        self._send_json(200, self.app.delete_extra_model(relative))

    def _post_model_requirements_start(self, ctx: _RequestContext) -> None:
        body = self._read_json()
        key = str(body.get("key") or "").strip()
        if not key:
            raise ApiError("缺少模型标识 key。")
        self._send_json(202, self.app.start_required_models([key]))

    def _post_model_requirements_start_all(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(202, self.app.start_required_models(None))

    def _post_open_output(self, ctx: _RequestContext) -> None:
        self._drain_body()
        directory = Path(settings_output_root(self.app.settings.snapshot()))
        self._open_directory(directory, "输出目录")

    def _post_open_spill(self, ctx: _RequestContext) -> None:
        self._drain_body()
        snapshot = self.app.settings.snapshot()
        directory = Path(memory_guard.resolve_spill_dir(snapshot))
        self._open_directory(directory, "溢出目录")

    def _post_precheck(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.precheck_command(self._read_json()))

    def _post_preview(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.preview_command(self._read_json()))

    def _post_prompt_assistant(self, ctx: _RequestContext) -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_prompt,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_prompt_brief_compose(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.compose_brief(self._read_json()))

    def _post_prompt_skill_delete(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.delete_prompt_skill(self._read_json()))

    def _post_prompt_skill_import(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.import_prompt_skill(self._read_json()))

    def _post_prompt_skill_reload(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.reload_prompt_skills())

    def _post_prompt_skill_save(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.save_prompt_skill(self._read_json()))

    def _post_refmod_bake(self, ctx: _RequestContext) -> None:
        payload = self._read_json()
        payload["kind"] = "refmod"
        self._send_json(202, self.app.jobs.create_job(payload))

    def _post_refmod_delete(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.delete_refmod(self._read_json()))

    def _post_refmod_update(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.update_refmod(self._read_json()))

    def _post_serve_free(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(200, self.app.serve_free())

    def _post_serve_proxy(self, ctx: _RequestContext) -> None:
        body = None
        content_type = ""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > 0:
            body = self.rfile.read(length)
            content_type = str(self.headers.get("Content-Type") or "")
        self._serve_proxy("POST", body, content_type)

    def _post_serve_start(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(200, self.app.serve_start())

    def _post_serve_stop(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(200, self.app.serve_stop())

    def _post_settings(self, ctx: _RequestContext) -> None:
        incoming = self._read_json()
        updated = self.app.settings.update(incoming)
        self.app.presets = parse_presets(updated)
        self.app.inspector.get(force=True)
        self._send_json(200, self.app.bootstrap())

    def _post_shutdown_cancel(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.cancel_shutdown())

    def _post_tela_pull(self, ctx: _RequestContext) -> None:
        self._send_json(202, self.app.start_tela_pull(self._read_json()))

    def _post_tela_pull_cancel(self, ctx: _RequestContext) -> None:
        self._drain_body()
        self._send_json(200, self.app.cancel_tela_pull())

    def _post_upload(self, ctx: _RequestContext) -> None:
        self._send_json(201, self._upload())

    def _post_uploads_cleanup(self, ctx: _RequestContext) -> None:
        self._send_json(200, self.app.cleanup_uploads(self._read_json()))

    def _post_upscale(self, ctx: _RequestContext) -> None:
        payload = self._read_json()
        payload["kind"] = "upscale"
        job = self.app.jobs.create_job(payload, capabilities=self.app.capabilities())
        self._send_json(202, job)

    def _post_upscale_preview(self, ctx: _RequestContext) -> None:
        payload = self._read_json()
        payload["kind"] = "upscale"
        self._send_json(200, self.app.preview_command(payload))
