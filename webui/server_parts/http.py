"""HTTP request routing, static/media serving and server binding."""
from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    # Allow both `python webui/server.py` and `python -m webui.server`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "webui"

import argparse
import gc
import hmac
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
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

from webui.models.model_files import (
    checkpoint_mode_check,
    compute_model_readiness,
    inspect_model_entry,
)
from webui.models.model_downloads import ModelDownloadManager
from webui.engine.engine_upgrade import (
    check_latest,
    compare,
    start_upgrade,
    status as upgrade_status,
)
from webui.engine import tela_pull
from webui.engine.tela_caps import (
    derive_capabilities,
    probe_tela_capabilities,
    supports_flag,
)
from webui.engine.tela_hud import TelaHudParser, should_replace_hud_frame, split_hud_row
from webui.engine.tela_runtime import prepare_tela_command
from webui.base.events import EventBus, EventStreamClosed, format_sse


# Core modules used by the server; tests import shared helpers from their own modules.
from webui.models import media as _media_module
from webui.engine.serve_manager import ServeManager, terminate_tela_pid
from webui.base import instance_guard
from webui.models import thumbnails
from webui.base.settings import (
    browse_paths,
    SettingsStore,
    _ai_settings_from_payload,
)
from webui.models.models import tela_environment, ModelInspector
from webui.workspaces.jobs_data import (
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
from webui.models.media import (
    _find_ffmpeg,
    _find_ffprobe,
    color_match_image,
    probe_media_duration,
    split_video_chunks,
    concat_video_chunks,
)
from webui.base.core import (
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
from webui.workspaces.ai_prompts import (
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
from webui.engine.llm_vram import (
    auto_unload_local_llms,
    status_local_llms,
    unload_local_llms,
)
from webui.workspaces.canvas import CanvasProjectStore
from webui.workspaces.drama import (
    _drama_text,
    _extract_json_array,
    _normalize_ai_storyboard,
    DramaProjectStore,
    DramaSeriesStore,
)
from webui.engine.render_flags import (
    parse_presets,
    _payload_bool,
    diagnose_job_error,
    command_display,
    _resolve_file_payload,
)
from webui.models.refmods import (
    refmods_directory,
    inspect_refmod,
    rewrite_refmod_metadata,
    make_refmod_thumbnail,
    scan_refmods,
    _validate_refmod_name,
    _parse_retention,
    build_refmod_command,
)
from webui.engine.commands import (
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
from webui.base.field_meta import BATCH_COUNT_MAX, BATCH_COUNT_MIN, payload_meta
from webui.base.payload_schema import normalize_payload, payload_kind
from webui.engine import memory_guard
from webui.engine import vram_guard




def _uploads_dir() -> Path:
    # Resolve through webui.server at call time so tests patching
    # `webui.server.UPLOADS_DIR` continue to take effect.
    from webui import server as _server

    return _server.UPLOADS_DIR


def _run_ai_request_local(
    handler: Callable[[dict[str, Any]], dict[str, Any]],
    payload: dict[str, Any],
    settings: dict[str, Any],
) -> dict[str, Any]:
    from webui import server as _server

    return _server._run_ai_request(handler, payload, settings)

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_WILDCARD_BIND_HOSTS = frozenset({"", "0.0.0.0", "::"})
_WEBUI_TOKEN_COOKIE = "tela_webui_token"
_COMPRESSIBLE_SUFFIXES = frozenset({
    ".js", ".mjs", ".css", ".html", ".htm", ".json", ".svg", ".txt", ".map"
})


def _accepts_gzip(value: str) -> bool:
    """Check whether Accept-Encoding advertises gzip."""
    for token in str(value or "").split(","):
        if token.split(";", 1)[0].strip().lower() == "gzip":
            return True
    return False


def _etag_matches(header: str, etag: str) -> bool:
    """Match a strong/weak ETag against If-None-Match (including `*`)."""
    text = str(header or "").strip()
    if not text:
        return False
    if text == "*":
        return True
    weak = etag[2:] if etag.startswith("W/") else etag
    for candidate in text.split(","):
        tag = candidate.strip()
        if tag.startswith("W/"):
            tag = tag[2:].strip()
        if tag == etag or tag == weak:
            return True
    return False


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
    "/api/model-requirements": "_get_model_requirements",
    "/api/refmods": "_get_refmods",
    "/api/engine/upgrade": "_get_engine_upgrade",
    "/api/tela-pull": "_get_tela_pull",
    "/api/system/power": "_get_system_power",
    "/api/llm/status": "_get_llm_status",
    "/api/prompt/skills": "_get_prompt_skills",
    "/api/prompt/brief-options": "_get_prompt_brief_options",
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
    (r"/api/jobs/([^/]+)/latent", "_get_job_latent"),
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
    "/api/latent-chain": "_post_latent_chain",
    "/api/canvas/projects": "_post_canvas_create",
    "/api/drama/projects": "_post_drama_project_create",
    "/api/drama/series": "_post_drama_series_create",
    "/api/model-downloads": "_post_model_download",
    "/api/model-requirements/start": "_post_model_requirements_start",
    "/api/model-requirements/start-all": "_post_model_requirements_start_all",
    "/api/model-requirements/delete": "_post_model_requirements_delete",
    "/api/engine/upgrade": "_post_engine_upgrade",
    "/api/tela-pull/cancel": "_post_tela_pull_cancel",
    "/api/tela-pull": "_post_tela_pull",
    "/api/uploads/cleanup": "_post_uploads_cleanup",
    "/api/system/shutdown/cancel": "_post_shutdown_cancel",
    "/api/llm/unload": "_post_llm_unload",
    "/api/ai/config": "_post_ai_config",
    "/api/ai/test": "_post_ai_test",
    "/api/ai/models": "_post_ai_models",
    "/api/ai/scan": "_post_ai_scan",
    "/api/prompt/assistant": "_post_prompt_assistant",
    "/api/prompt/brief-compose": "_post_prompt_brief_compose",
    "/api/prompt/skills/save": "_post_prompt_skill_save",
    "/api/prompt/skills/delete": "_post_prompt_skill_delete",
    "/api/prompt/skills/reload": "_post_prompt_skill_reload",
    "/api/prompt/skills/import": "_post_prompt_skill_import",
    "/api/drama/ai-storyboard": "_post_drama_ai_storyboard",
    "/api/drama/ai-draft": "_post_drama_ai_draft",
    "/api/drama/ai-episode": "_post_drama_ai_episode",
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

    def _client_is_loopback(self) -> bool:
        try:
            address = ipaddress.ip_address(
                str((self.client_address or ("",))[0]).split("%", 1)[0]
            )
        except (ValueError, TypeError, IndexError):
            return False
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        return address.is_loopback

    def _configured_webui_token(self) -> str:
        return str(os.environ.get("TELA_WEBUI_TOKEN") or "").strip()

    def _provided_webui_token(self) -> str:
        direct = str(self.headers.get("X-Tela-Token") or "").strip()
        if direct:
            return direct
        authorization = str(self.headers.get("Authorization") or "").strip()
        if authorization.lower().startswith("bearer "):
            return authorization[7:].strip()
        cookie = SimpleCookie()
        try:
            cookie.load(str(self.headers.get("Cookie") or ""))
        except Exception:
            cookie = SimpleCookie()
        morsel = cookie.get(_WEBUI_TOKEN_COOKIE)
        if morsel:
            return urllib.parse.unquote(str(morsel.value or ""))
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        return str((query.get("token") or [""])[0])

    def _bootstrap_remote_access(self) -> bool:
        """Exchange a query token for an HttpOnly cookie, then strip it from URL."""
        configured = self._configured_webui_token()
        if not configured:
            return False
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        supplied = str((query.get("token") or [""])[0])
        if not supplied or not hmac.compare_digest(supplied, configured):
            return False
        parsed = urllib.parse.urlsplit(self.path)
        remaining = urllib.parse.urlencode(
            [
                (key, value)
                for key, values in urllib.parse.parse_qs(
                    parsed.query, keep_blank_values=True
                ).items()
                if key != "token"
                for value in values
            ]
        )
        location = urllib.parse.urlunsplit(
            ("", "", parsed.path or "/", remaining, "")
        )
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header(
            "Set-Cookie",
            f"{_WEBUI_TOKEN_COOKIE}={urllib.parse.quote(configured, safe='')}; "
            "Path=/; HttpOnly; SameSite=Strict",
        )
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()
        return True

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
        if self._client_is_loopback():
            return
        configured = self._configured_webui_token()
        if configured:
            supplied = self._provided_webui_token()
            if supplied and hmac.compare_digest(supplied, configured):
                return
            path = urllib.parse.urlsplit(self.path).path
            if path.startswith("/api/"):
                raise ApiError("局域网操作需要通过访问令牌认证。", 401)
            return
        if unsafe:
            raise ApiError(
                "局域网访问默认只读；设置 TELA_WEBUI_TOKEN 后可使用访问令牌启用远程操作。",
                403,
            )

    def _reject_request(self, error: ApiError) -> None:
        self.close_connection = True
        self._send_json(error.status, {"error": error.message})
        if str(self.headers.get("Expect") or "").strip().lower() == "100-continue":
            return
        try:
            length = self._content_length()
            if 0 < length <= MAX_JSON_BYTES:
                self._drain_body()
        except (ApiError, OSError):
            pass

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
        stat = path.stat()
        mime = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        range_header = self.headers.get("Range")

        # E7: 优先直出预压缩的 .gz（与 Range 互斥，避免字节区间语义错位）。
        body_path = path
        body_stat = stat
        content_encoding = ""
        if (
            _accepts_gzip(self.headers.get("Accept-Encoding"))
            and not range_header
            and path.suffix.lower() in _COMPRESSIBLE_SUFFIXES
        ):
            gz_path = Path(f"{path}.gz")
            try:
                gz_stat = gz_path.stat()
            except OSError:
                gz_stat = None
            if gz_stat is not None and gz_stat.st_mtime_ns >= stat.st_mtime_ns:
                body_path = gz_path
                body_stat = gz_stat
                content_encoding = "gzip"

        size = body_stat.st_size
        etag = f'"{body_stat.st_size:x}-{body_stat.st_mtime_ns:x}"'
        if _etag_matches(self.headers.get("If-None-Match"), etag):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return

        start = 0
        end = size - 1
        status = 200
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
        self.send_header("ETag", etag)
        self.send_header("Vary", "Accept-Encoding")
        if content_encoding:
            self.send_header("Content-Encoding", content_encoding)
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head_only:
            return
        with body_path.open("rb") as handle:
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
            cache_control="no-cache",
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
                except EventStreamClosed:
                    break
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
        self._send_json(200, {
            "projects": [self.app.sanitize_drama_assets(item) for item in self.app.drama.list()],
        })

    def _get_drama_series(self, ctx: "_RequestContext") -> None:
        self._send_json(200, {
            "series": [self.app.sanitize_drama_assets(item) for item in self.app.drama_series.list()],
        })

    def _get_drama_series_item(self, ctx: "_RequestContext") -> None:
        series_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.sanitize_drama_assets(
            self.app.drama_series.get(series_id)
        ))

    def _get_drama_project(self, ctx: "_RequestContext") -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.sanitize_drama_assets(self.app.drama.get(project_id)))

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
            output_path, cache_control="no-cache", head_only=ctx.head_only
        )

    def _get_job_latent(self, ctx: "_RequestContext") -> None:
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

    def _get_output_file(self, ctx: "_RequestContext") -> None:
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

    def _get_upload(self, ctx: "_RequestContext") -> None:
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

    def _get_favicon(self, ctx: "_RequestContext") -> None:
        self._send_bytes(204, b"", "image/x-icon", head_only=ctx.head_only)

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
        destination = _uploads_dir() / stored_name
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

    def _post_latent_chain(self, ctx: "_RequestContext") -> None:
        self._send_json(202, self.app.create_latent_chain_job(self._read_json()))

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
        self._send_json(201, self.app.drama.create(
            self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_drama_series_create(self, ctx: "_RequestContext") -> None:
        self._send_json(201, self.app.drama_series.create(
            self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_drama_series_update(self, ctx: "_RequestContext") -> None:
        series_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama_series.update(
            series_id, self.app.sanitize_drama_assets(self._read_json())
        ))

    def _post_drama_project_update(self, ctx: "_RequestContext") -> None:
        project_id = urllib.parse.unquote(ctx.match.group(1))
        self._send_json(200, self.app.drama.update(
            project_id, self.app.sanitize_drama_assets(self._read_json())
        ))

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

    def _get_model_requirements(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.model_requirements_info())

    def _post_model_requirements_start(self, ctx: "_RequestContext") -> None:
        body = self._read_json()
        key = str(body.get("key") or "").strip()
        if not key:
            raise ApiError("缺少模型标识 key。")
        self._send_json(202, self.app.start_required_models([key]))

    def _post_model_requirements_start_all(self, ctx: "_RequestContext") -> None:
        self._drain_body()
        self._send_json(202, self.app.start_required_models(None))

    def _post_model_requirements_delete(self, ctx: "_RequestContext") -> None:
        body = self._read_json()
        relative = str(body.get("relative") or "").strip()
        self._send_json(200, self.app.delete_extra_model(relative))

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

    def _post_ai_scan(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.scan_ai_models(self._read_json()))

    def _get_prompt_skills(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.prompt_skills())

    def _get_prompt_brief_options(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.brief_options())

    def _post_prompt_brief_compose(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.compose_brief(self._read_json()))

    def _post_prompt_skill_save(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.save_prompt_skill(self._read_json()))

    def _post_prompt_skill_delete(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.delete_prompt_skill(self._read_json()))

    def _post_prompt_skill_reload(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.reload_prompt_skills())

    def _post_prompt_skill_import(self, ctx: "_RequestContext") -> None:
        self._send_json(200, self.app.import_prompt_skill(self._read_json()))

    def _post_prompt_assistant(self, ctx: "_RequestContext") -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_prompt,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_ai_storyboard(self, ctx: "_RequestContext") -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_storyboard,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_ai_draft(self, ctx: "_RequestContext") -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_drama_draft,
                self._read_json(),
                self.app.settings.snapshot(),
            ),
        )

    def _post_drama_ai_episode(self, ctx: "_RequestContext") -> None:
        self._send_json(
            200,
            _run_ai_request_local(
                self.app.ai_drama_episode,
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

    def do_DELETE(self) -> None:
        try:
            self._guard_request(unsafe=True)
        except ApiError as error:
            self._reject_request(error)
            return
        try:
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


class TelaHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows lets two sockets bind the same port when both use SO_REUSEADDR,
    # which used to leave the previous WebUI listening beside a new one.  Use
    # exclusive binding on Windows; on POSIX SO_REUSEADDR only skips TIME_WAIT
    # and never allows two simultaneous listeners.
    allow_reuse_address = os.name != "nt"

    def __init__(self, address: tuple[str, int], app: "App") -> None:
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
