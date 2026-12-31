"""Public job serialization, classification helpers and process queries."""
from __future__ import annotations

import os
import shutil
import subprocess
import time
import urllib.parse
from pathlib import Path
from typing import Any

from webui.base.core import (
    JOB_ORIGIN_DIRS,
    JOB_ORIGIN_DRAMA,
    JOB_ORIGIN_STUDIO,
    JOB_ORIGINS,
    UPLOADS_DIR,
    UPSCALE_IMAGE_EXTENSIONS,
)
from webui.engine.render_flags import diagnose_job_error


def upload_preview_url(value: Any) -> str:
    """Return the WebUI media URL for uploads or per-origin output files."""
    try:
        path = Path(str(value or "").strip()).resolve()
    except (OSError, RuntimeError, ValueError):
        return ""
    if not path.is_file():
        return ""
    try:
        path.relative_to(UPLOADS_DIR.resolve())
        return "/api/uploads/" + urllib.parse.quote(path.name)
    except ValueError:
        pass
    category = path.parent.name
    if category in JOB_ORIGIN_DIRS.values():
        return f"/api/output/{category}/" + urllib.parse.quote(path.name)
    return ""

def public_job_params(params: Any) -> Any:
    if not isinstance(params, dict):
        return params
    value = dict(params)
    refs = params.get("refs")
    if isinstance(refs, list):
        public_refs = []
        for raw in refs:
            if not isinstance(raw, dict):
                public_refs.append(raw)
                continue
            item = dict(raw)
            if not str(item.get("url") or "").strip():
                item["url"] = upload_preview_url(item.get("path"))
            public_refs.append(item)
        value["refs"] = public_refs
    for path_key, url_key in (
        ("first_frame", "first_frame_url"),
        ("last_frame", "last_frame_url"),
        ("canvas", "canvas_url"),
        ("mask", "mask_url"),
        ("control", "control_url"),
        ("dub", "dub_url"),
        ("extend_clip", "extend_clip_url"),
        ("source", "source_url"),
    ):
        if not str(value.get(url_key) or "").strip() and value.get(path_key):
            value[url_key] = upload_preview_url(value.get(path_key))
    return value

def public_job(job: dict[str, Any], origin: str | None = None) -> dict[str, Any]:
    value = {
        key: item
        for key, item in job.items()
        if key not in {"output_path", "log_path", "hud_lines", "hud_status"}
    }
    value["params"] = public_job_params(job.get("params"))
    value["kind"] = job.get("kind") or "render"
    value["origin"] = _job_origin(job) if origin is None else origin
    output_path = Path(job.get("output_path") or "")
    value["output_available"] = output_path.is_file()
    if (
        value["output_available"]
        and job.get("status") == "completed"
        and job.get("expose_output", True)
    ):
        value["output_url"] = f"/api/jobs/{job['id']}/output"
    else:
        value["output_url"] = ""
    if job.get("status") == "running" and job.get("started_epoch"):
        value["elapsed_s"] = round(max(0.0, time.time() - float(job["started_epoch"])), 2)
    value["peak_vram_mb"] = int(job.get("peak_vram_mb") or 0)
    value["diagnosis"] = diagnose_job_error(job)
    params = job.get("params") if isinstance(job.get("params"), dict) else {}
    stage1_saved = Path(str(params.get("stage1_saved") or ""))
    stage1_available = bool(str(params.get("stage1_saved") or "") and stage1_saved.is_file())
    value["stage1_output_available"] = stage1_available
    value["stage1_output_url"] = (
        f"/api/jobs/{job['id']}/output?stage=1" if stage1_available else ""
    )
    chained = params.get("chained_upscale")
    value["stage2_retry_available"] = bool(
        job.get("status") not in {"queued", "running"}
        and isinstance(chained, dict)
        and chained.get("enabled")
        and stage1_available
    )
    value["stage_label"] = str(job.get("stage_label") or "")
    latent_raw = str(params.get("latent_path") or "")
    latent_available = bool(latent_raw and Path(latent_raw).is_file())
    value["latent_available"] = latent_available
    value["latent_url"] = (
        f"/api/jobs/{job['id']}/latent" if latent_available else ""
    )
    preview_state = str(job.get("preview_state") or "")
    preview_latent = str(params.get("dual_pass_latent_path") or "")
    value["preview_state"] = preview_state
    value["preview_refine_available"] = bool(
        preview_state in {"pending", "refined"}
        and job.get("status") == "completed"
        and params.get("dual_pass_preview")
        and preview_latent
        and Path(preview_latent).is_file()
    )
    value["refined_from"] = str(job.get("refined_from") or "")
    value["refined_job_id"] = str(job.get("refined_job_id") or "")
    return value

def _job_basename(value: Any) -> str:
    return str(value or "").replace("\\", "/").rsplit("/", 1)[-1].strip()

def _job_workflow_id(params: dict[str, Any]) -> str:
    """Mirror workflows.js workflowForParams so the library can filter server-side."""
    if params.get("kind") == "upscale" or params.get("mode") == "upscale":
        return "upscale"
    mode = params.get("mode") or "t2va"
    if params.get("workflow") == "character":
        return "character"
    refmods = params.get("refmods")
    if isinstance(refmods, list):
        has_refmods = len(refmods) > 0
    else:
        has_refmods = bool(str(refmods or "").split())
    storyboard = params.get("storyboard")
    if isinstance(storyboard, list) and len(storyboard) > 0:
        return "storyboard"
    if params.get("extend_clip"):
        return "extend"
    if params.get("dub"):
        return "dub"
    if params.get("canvas"):
        return "edit"
    if mode == "ref2va" and has_refmods:
        return "character"
    if mode == "ref2va":
        return "reference"
    if mode == "image":
        return "image"
    if mode == "fl2va":
        return "frames"
    return "text"

def _job_is_image(job: dict[str, Any]) -> bool:
    """Mirror LibraryPage.jsx isImageJob."""
    params = job.get("params") if isinstance(job.get("params"), dict) else {}
    if params.get("kind") == "upscale" or params.get("mode") == "upscale":
        return params.get("source_kind") == "image"
    extension = str(job.get("output_extension") or "").lower()
    if extension:
        return extension in UPSCALE_IMAGE_EXTENSIONS
    return params.get("mode") == "image"

def _job_lora_names(params: dict[str, Any]) -> list[str]:
    loras = params.get("loras")
    if not isinstance(loras, list):
        return []
    names = []
    for item in loras:
        name = _job_basename(item.get("path") if isinstance(item, dict) else "")
        if name:
            names.append(name)
    return names

def _normalized_origin(payload: Any) -> str:
    value = payload.get("origin") if isinstance(payload, dict) else ""
    text = str(value or "").strip().lower()
    return text if text in JOB_ORIGINS else JOB_ORIGIN_STUDIO


def _job_origin(job: dict[str, Any], drama_job_ids: set[str] | None = None) -> str:
    """Return which workspace created a job: studio / drama / canvas."""
    explicit = str(job.get("origin") or "").strip().lower()
    if explicit in JOB_ORIGINS:
        return explicit
    params = job.get("params") if isinstance(job.get("params"), dict) else {}
    params_origin = str(params.get("origin") or "").strip().lower()
    if params_origin in JOB_ORIGINS:
        return params_origin
    if drama_job_ids and str(job.get("id") or "") in drama_job_ids:
        return JOB_ORIGIN_DRAMA
    return JOB_ORIGIN_STUDIO

def collect_drama_job_ids(
    projects: Any = None,
    series_list: Any = None,
) -> set[str]:
    """Collect job ids that belong to short-drama projects/series.

    Only generation references count (asset generation, shot render/keyframe,
    extension, episode render). ``source_job_id`` is deliberately ignored:
    picking a 创作台 work from the library as a drama reference must not
    reclassify that original work as a drama output.
    """
    ids: set[str] = set()

    def add(value: Any) -> None:
        text = str(value or "").strip()
        if text:
            ids.add(text)

    def visit_assets(items: Any) -> None:
        if not isinstance(items, list):
            return
        for asset in items:
            if not isinstance(asset, dict):
                continue
            add(asset.get("generation_job_id"))
            views = asset.get("ref_views")
            if isinstance(views, dict):
                for view in views.values():
                    if isinstance(view, dict):
                        add(view.get("job_id"))
            for look in asset.get("looks") or []:
                if isinstance(look, dict):
                    add(look.get("generation_job_id"))

    if isinstance(projects, list):
        for project in projects:
            if not isinstance(project, dict):
                continue
            add(project.get("render_job_id"))
            visit_assets(project.get("characters"))
            visit_assets(project.get("scenes"))
            for shot in project.get("shots") or []:
                if isinstance(shot, dict):
                    add(shot.get("job_id"))
                    add(shot.get("keyframe_job_id"))
            for extension in project.get("extensions") or []:
                if isinstance(extension, dict):
                    add(extension.get("job_id"))
    if isinstance(series_list, list):
        for series in series_list:
            if not isinstance(series, dict):
                continue
            visit_assets(series.get("characters"))
            visit_assets(series.get("scenes"))
    return ids

def _query_int(
    query: dict[str, list[str]],
    name: str,
    default: int,
    minimum: int = 0,
    maximum: int | None = None,
) -> int:
    raw = (query.get(name) or [""])[0]
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    value = max(minimum, value)
    if maximum is not None:
        value = min(maximum, value)
    return value

def _pid_alive(pid: Any) -> bool:
    try:
        value = int(pid)
    except (TypeError, ValueError):
        return False
    if value <= 0:
        return False
    if os.name == "nt":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, value)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return exit_code.value == 259
            return False
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(value, 0)
        return True
    except OSError:
        return False

def _query_gpu_memory_used_mb(device: Any) -> int:
    executable = shutil.which("nvidia-smi")
    if not executable:
        return 0
    command = [
        executable,
        "--query-gpu=memory.used",
        "--format=csv,noheader,nounits",
    ]
    device_text = str(device or "").strip()
    if device_text and device_text != "auto":
        command.extend(["-i", device_text])
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return 0
    if completed.returncode != 0:
        return 0
    values: list[int] = []
    for line in completed.stdout.splitlines():
        try:
            values.append(int(line.strip()))
        except ValueError:
            continue
    return max(values) if values else 0
