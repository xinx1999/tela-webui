"""Shared HTTP constants, helpers, request context and route tables."""
from __future__ import annotations

import ipaddress
import re
from pathlib import Path
from typing import Any, Callable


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
    "/api/system/storage": "_get_system_storage",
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
    (r"/api/jobs/([^/]+)/refine", "_post_job_refine"),
    (r"/api/model-downloads/([^/]+)/cancel", "_post_download_cancel"),
    (r"/api/jobs/([^/]+)/delete", "_post_job_delete"),
)
