"""Render/upscale command builders and submission-time precheck."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from webui.base.core import (
    H3_FPS,
    H3_REF2VA_SWAP_GUIDE_SIZE,
    H3_REF2VA_SWAP_IMAGE_SIZE,
    JOB_ORIGIN_STUDIO,
    RENDER_FLAG_SPECS,
    RENDER_REPEATED_FLAG_SPECS,
    RENDER_TAIL_FLAG_SPECS,
    UPSCALE_IMAGE_EXTENSIONS,
    UPSCALE_VIDEO_EXTENSIONS,
    ApiError,
    _upscaler_family,
    origin_output_dir,
    settings_output_root,
)
from webui.base.field_meta import BATCH_SEED_MODES  # noqa: F401
from webui.base.payload_schema import normalize_payload
from webui.engine import memory_guard, vram_guard
from webui.engine.render_features import (  # noqa: F401
    DUAL_PASS_LATENT_SUFFIX,
    _color_match_source,
    _parse_lora_mode,
    _precheck_conflict,
    expand_batch_seeds,
)
from webui.engine.render_flags import (
    _append_supported_flag,
    _apply_flag_specs,
    _audit_extra_args,
    _normalize_upscaler_spec,
    _parse_watermark_options,
    _resolve_file_payload,
    _split_model_spec,
    _structured_upscaler_modifiers,
    _write_storyboard_file,
    build_extend_spec,
    command_display,
    estimate_render_metrics,
)
from webui.engine.render_plan import (
    CHUNK_DEFAULT_SECONDS,
    CHUNK_DEFAULT_THRESHOLD,
    _parse_chunk_options,
    build_normalized_payload,
    plan_render_foundation,
    plan_render_media,
    plan_render_options,
    plan_render_pipeline,
    render_prompt_warnings,
)
from webui.engine.tela_caps import supports_flag
from webui.models.model_files import checkpoint_mode_check


def _upscale_source_kind(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in UPSCALE_IMAGE_EXTENSIONS:
        return "image"
    if suffix in UPSCALE_VIDEO_EXTENSIONS:
        return "video"
    raise ApiError("独立超分仅支持常见图片或视频文件。")

def _upscale_output_extension(source: Path) -> str:
    suffix = source.suffix.lower()
    _upscale_source_kind(source)
    if suffix in {".jpg", ".jpeg"}:
        return ".jpg"
    if suffix == ".webp":
        return ".webp"
    if suffix == ".png":
        return ".png"
    if suffix == ".bmp":
        return ".png"
    # Tela's standalone video upscaler writes MP4 and preserves FPS/audio.
    return ".mp4"

def _chained_upscale_payload(config: dict[str, Any], source: Path) -> dict[str, Any]:
    """Build an upscale payload from a normalized chained-upscale config."""
    return {
        "source": str(source),
        "source_name": Path(source).name,
        "upscaler": config.get("upscaler") or "",
        "chunk_enabled": (config.get("chunking") or {}).get("enabled", True),
        "chunk_seconds": (config.get("chunking") or {}).get("seconds", CHUNK_DEFAULT_SECONDS),
        "chunk_threshold": (config.get("chunking") or {}).get("threshold", CHUNK_DEFAULT_THRESHOLD),
        "watermark_enabled": False,
    }


def _upscale_payload_from_params(params: dict[str, Any], source: Path) -> dict[str, Any]:
    """Rebuild an upscale payload for chunked execution from normalized params."""
    chunking = params.get("chunking") or {}
    return {
        "source": str(source),
        "source_name": Path(source).name,
        "upscaler": params.get("upscaler") or "",
        "chunk_enabled": chunking.get("enabled", True),
        "chunk_seconds": chunking.get("seconds", CHUNK_DEFAULT_SECONDS),
        "chunk_threshold": chunking.get("threshold", CHUNK_DEFAULT_THRESHOLD),
        "watermark_enabled": False,
    }

def _physical_memory_gb() -> float:
    try:
        if os.name == "nt":
            import ctypes

            class _MemoryStatus(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = _MemoryStatus()
            status.dwLength = ctypes.sizeof(_MemoryStatus)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
            return status.ullTotalPhys / (1024 ** 3)
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        return float(pages * page_size) / (1024 ** 3)
    except (AttributeError, OSError, TypeError, ValueError):
        return 0.0


def resolve_ram_budget(value: str, need_bytes: int = 0) -> tuple[str, str]:
    """Resolve a RAM budget setting into ``(flag_value, source)``.

    ``auto``/blank never injects ``--ram-budget`` (matches Tela-H3-Studio:
    let the engine see real host RAM); only an explicit user value sets a cap.
    """
    cleaned = str(value or "").strip()
    if cleaned and cleaned.lower() != "auto":
        return cleaned, "explicit"
    return "", "auto"


def _effective_ram_budget(value: str, need_bytes: int = 0) -> str:
    """Translate an auto/blank RAM budget into the flag to pass to Tela.

    Auto never passes ``--ram-budget`` (aligned with Tela-H3-Studio's
    ``ram_budget_mode=auto``).  Passing a cap makes Tela clamp available
    memory to ``budget - own committed memory``; as the render process commits
    several GiB of host memory while loading weights, that clamp collapses
    decode-time headroom to ~0 GiB and fails the final VAE decode with
    "needs X GiB host RAM, but only Y GiB headroom".  Letting Tela see the
    real available/commit memory avoids this; pre-launch waiting and cleanup
    in ``server._wait_for_host_memory`` remain the memory guard.
    """
    cleaned = str(value or "").strip()
    if cleaned and cleaned.lower() != "auto":
        return cleaned
    return ""


# Windows ffmpeg mux passes metadata on its command line; keep well below the
# 32K CreateProcess limit.  Mirrors Tela-H3-Studio's 8000-char estimate.
WIN_FFMPEG_METADATA_SAFE_CHARS = 8000


def _is_windows_host() -> bool:
    return os.name == "nt"


def _metadata_estimate_chars(
    prompt: str,
    negative_prompt: str,
    storyboard: list[dict[str, Any]] | None,
) -> int:
    shots_blob = (
        json.dumps(storyboard, ensure_ascii=False)
        if isinstance(storyboard, list) and storyboard
        else ""
    )
    raw = json.dumps(
        {"prompt": prompt, "prompt_neg": negative_prompt, "shots": shots_blob},
        ensure_ascii=False,
    )
    return len(raw) + raw.count('"') * 2 + raw.count("\\") * 2 + 2500


def _resolve_metadata_mode(
    metadata: str,
    *,
    mode: str,
    prompt: str,
    negative_prompt: str,
    storyboard: list[dict[str, Any]] | None,
    capabilities: dict[str, Any] | None,
) -> tuple[str, str]:
    """Return ``(metadata_mode, warning)``; auto-switch to sidecar on Windows."""
    if (
        not metadata
        and mode != "image"
        and _is_windows_host()
        and supports_flag(capabilities, "--metadata")
        and _metadata_estimate_chars(prompt, negative_prompt, storyboard)
        >= WIN_FFMPEG_METADATA_SAFE_CHARS
    ):
        return (
            "sidecar",
            "提示词或分镜脚本较长，Windows 下已自动将元数据切换为独立 .json 文件"
            "（--metadata sidecar），避免最终合成 MP4 时触发 FFmpeg 命令行超长"
            "（WinError 206）。",
        )
    return metadata, ""


def _apply_vram_auto_overrides(
    normalized: dict[str, Any],
    plan: dict[str, Any],
) -> None:
    """Low-VRAM cards disable codec preloading and let QKV chunk auto-decide."""
    normalized["vram_budget_effective"] = plan.get("budget") or "auto"
    normalized["vram_budget_source"] = plan.get("source") or "auto"
    normalized["vram_safe_gb"] = plan.get("safe_gb") or 0.0
    normalized["vram_total_gb"] = plan.get("total_gb") or 0.0
    if plan.get("low_vram"):
        if not normalized.get("qkv_chunk"):
            normalized["qkv_chunk"] = "auto"
        if not normalized.get("preload_codecs"):
            normalized["preload_codecs"] = "off"


def build_upscale_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    allow_missing_source: bool = False,
) -> tuple[list[str], dict[str, Any]]:
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    raw_source = str(payload.get("source") or payload.get("input") or "").strip()
    if allow_missing_source and raw_source:
        source = str(Path(raw_source).resolve())
    else:
        source = _resolve_file_payload(
            payload.get("source") or payload.get("input"),
            "超分源文件",
        )
    if not source:
        raise ApiError("请先选择要放大的图片或视频。")
    source_path = Path(source)
    source_kind = _upscale_source_kind(source_path)
    watermark = _parse_watermark_options(payload, source_kind)
    extension = _upscale_output_extension(source_path)
    if output_path.suffix.lower() != extension:
        raise ApiError("超分输出扩展名与源文件类型不匹配。")

    upscaler = _normalize_upscaler_spec(
        payload.get("upscaler"),
        Path(settings["models_dir"]),
        extra_modifiers=_structured_upscaler_modifiers(
            payload,
            _upscaler_family(str(payload.get("upscaler") or "")),
        ),
    )
    warnings: list[str] = []
    chunking = _parse_chunk_options(payload)
    command = [
        str(tela),
        "render",
        "--models",
        settings["models_dir"],
        "-i",
        source,
    ]
    _append_supported_flag(
        command,
        "--upscaler",
        (upscaler,),
        capabilities,
        warnings,
        critical=True,
    )

    device = str(settings.get("device", "0"))
    if device and device != "auto":
        _append_supported_flag(
            command,
            "--device",
            (device,),
            capabilities,
            warnings,
            critical=True,
        )
    vram_plan = vram_guard.resolve_vram_plan(settings.get("vram_budget"), device)
    for flag, setting_key in (
        ("--vram-budget", "vram_budget"),
        ("--ram-budget", "ram_budget"),
        ("--spill-dir", "spill_dir"),
    ):
        value = str(settings.get(setting_key) or "").strip()
        if flag == "--vram-budget":
            value = vram_plan["budget"]
        elif flag == "--ram-budget":
            value = _effective_ram_budget(value, 0)
        elif flag == "--spill-dir":
            value = memory_guard.resolve_spill_dir(settings, output_path)
        if value:
            _append_supported_flag(command, flag, (value,), capabilities, warnings)
    if settings.get("offline"):
        _append_supported_flag(command, "--offline", (), capabilities, warnings)
    command.extend(["-o", str(output_path)])

    upscaler_lower = upscaler.lower()
    if "seedvr2" in upscaler_lower and "7b" in upscaler_lower:
        warnings.append(
            "SeedVR2 7B 质量最高，但在 8 GB 显存上风险较大；"
            "建议先用短片段测试，或改用 RelayVSR。"
        )
    if source_kind == "video":
        warnings.append("独立超分会保留原视频 FPS 与音轨，并输出 MP4。")
        if _upscaler_family(upscaler) == "relayvsr":
            if chunking["enabled"]:
                warnings.append(
                    f"RelayVSR 长视频（超过 {chunking['threshold']:g} 秒）会自动按 "
                    f"{chunking['seconds']:g} 秒无损分块，逐段超分后拼接并保留原音轨。"
                )
            else:
                warnings.append(
                    "已关闭长视频自动分块；超过约 45 秒的视频在 8 GB 显存上可能显存不足。"
                )
    if watermark["applies"]:
        warnings.append(
            f"水印将在超分完成后由 ffmpeg 叠加到右下角：{watermark['text']}"
        )

    normalized: dict[str, Any] = {
        "kind": "upscale",
        "mode": "upscale",
        "source": source,
        "source_name": str(payload.get("source_name") or source_path.name),
        "source_url": str(payload.get("source_url") or ""),
        "source_kind": source_kind,
        "upscaler": upscaler,
        "upscaler_base": _split_model_spec(upscaler)[0],
        "upscaler_modifiers": _split_model_spec(upscaler)[1],
        "output_extension": extension,
        "chunking": chunking,
        "warnings": list(dict.fromkeys(warnings)),
        "prompt": "",
        "checkpoint": "",
        "refs": [],
        "frames": 0,
        "width": 0,
        "height": 0,
        "watermark": watermark,
        "watermark_enabled": watermark["enabled"],
        "watermark_text": watermark["text"],
        "watermark_image": watermark["image"],
        "watermark_video": watermark["video"],
        "preload_codecs": "",
        "qkv_chunk": "",
        "vram_budget_effective": vram_plan.get("budget") or "auto",
        "vram_budget_source": vram_plan.get("source") or "auto",
        "vram_safe_gb": vram_plan.get("safe_gb") or 0.0,
        "vram_total_gb": vram_plan.get("total_gb") or 0.0,
    }
    return command, normalized

def preview_upscale_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    clean, ignored = normalize_payload("upscale", payload)
    from webui.engine.precheck import precheck_upscale_payload

    precheck = precheck_upscale_payload(clean, settings, capabilities)
    source = str(clean.get("source") or clean.get("input") or "").strip()
    if not source:
        raise ApiError(precheck["errors"][0]["message"] if precheck["errors"] else "请先选择要放大的图片或视频。")
    extension = _upscale_output_extension(Path(source))
    output_path = origin_output_dir(settings_output_root(settings), JOB_ORIGIN_STUDIO) / f"tela-upscale-preview{extension}"
    compiled = compile_upscale_plan(
        clean,
        settings,
        output_path,
        capabilities=capabilities,
        _prechecked=precheck,
        _ignored=ignored,
    )
    if not compiled["ok"]:
        raise ApiError(compiled["errors"][0]["message"])
    return compiled["preview"]


def _effective_summary(normalized: dict[str, Any] | None) -> dict[str, Any]:
    """Compact view of what the engine will actually receive."""
    if not isinstance(normalized, dict):
        return {}
    if normalized.get("kind") == "upscale" or normalized.get("mode") == "upscale":
        chunking = normalized.get("chunking") if isinstance(normalized.get("chunking"), dict) else {}
        return {
            "mode": "upscale",
            "source_name": normalized.get("source_name") or "",
            "source_kind": normalized.get("source_kind") or "",
            "upscaler": normalized.get("upscaler") or "",
            "output_extension": normalized.get("output_extension") or "",
            "chunk_enabled": bool(chunking.get("enabled", True)),
            "chunk_seconds": chunking.get("seconds"),
            "chunk_threshold": chunking.get("threshold"),
        }
    loras = []
    for item in normalized.get("loras") or []:
        if not isinstance(item, dict):
            continue
        loras.append(
            {
                "name": Path(str(item.get("path") or "")).name,
                "strength": item.get("strength", 1.0),
                "modifier": item.get("modifier") or "",
            }
        )
    checkpoint = str(normalized.get("checkpoint") or "")
    chained = normalized.get("chained_upscale") if isinstance(normalized.get("chained_upscale"), dict) else None
    dual = normalized.get("dual_pass") if isinstance(normalized.get("dual_pass"), dict) else None
    return {
        "mode": normalized.get("mode") or "",
        "workflow": normalized.get("workflow") or "",
        "checkpoint": Path(checkpoint).name if checkpoint else "",
        "preset": normalized.get("preset") or "",
        "width": normalized.get("width"),
        "height": normalized.get("height"),
        "frames": normalized.get("frames"),
        "steps": normalized.get("steps"),
        "cfg": normalized.get("cfg"),
        "seed": normalized.get("seed"),
        "sampler": normalized.get("sampler") or "",
        "spark": normalized.get("spark"),
        "audio": normalized.get("audio") or "",
        "audio_mode": normalized.get("audio_mode") or "",
        "audio_file": normalized.get("audio_file") or "",
        "keep_raw_prompt": bool(normalized.get("keep_raw_prompt", True)),
        "color_match": normalized.get("color_match") or "",
        "spark_tau": normalized.get("spark_tau") or "",
        "spark_warmup": normalized.get("spark_warmup") or "",
        "spark_min_rows": normalized.get("spark_min_rows") or "",
        "spark_topk": normalized.get("spark_topk") or "",
        "quant": list(normalized.get("quant") or []),
        "loras": loras,
        "upscaler": normalized.get("upscaler") or "",
        "latent_upscaler": normalized.get("latent_upscaler") or "",
        "latent_upscaler_meta": normalized.get("latent_upscaler_meta") or {},
        "dual_pass": (
            {
                "enabled": bool(dual.get("enabled")),
                "active": bool(dual.get("active")),
                "split_step": dual.get("split_step") or 0,
                "total_steps": dual.get("total_steps") or 0,
                "split_sigma": dual.get("split_sigma"),
                "sampler": dual.get("sampler") or "",
                "spark_mode": dual.get("spark_mode") or "",
                "lora": dual.get("lora") or "",
                "lora_strength": dual.get("lora_strength", 1.0),
            }
            if dual
            else None
        ),
        "window_frames": normalized.get("window_frames") or 0,
        "window_overlap": normalized.get("window_overlap") or 0,
        "window_count": normalized.get("window_count"),
        "auto_schedule": bool(normalized.get("auto_schedule")),
        "chained_upscale": (
            {
                "upscaler": chained.get("upscaler_base") or chained.get("upscaler") or "",
                "scale": chained.get("scale") or "",
            }
            if chained
            else None
        ),
    }


def _plan_readiness(
    settings: dict[str, Any],
    normalized: dict[str, Any] | None,
    errors: list[dict[str, Any]],
) -> dict[str, Any]:
    reasons: list[str] = [str(item.get("message") or "") for item in errors if item.get("message")]
    tela_path = Path(str(settings.get("tela_path") or ""))
    if not tela_path.is_file():
        reasons.append("未找到 Tela 可执行文件，请先在“模型路径”中配置。")
    if isinstance(normalized, dict):
        checkpoint = str(normalized.get("checkpoint") or "")
        if checkpoint and not Path(checkpoint).is_file():
            reasons.append(f"找不到主模型文件：{Path(checkpoint).name}")
        source = str(normalized.get("source") or "")
        if normalized.get("kind") == "upscale" and source and not Path(source).is_file():
            reasons.append(f"找不到超分源文件：{Path(source).name}")
    return {"ready": not reasons, "reasons": list(dict.fromkeys(reasons))}


def compile_render_plan(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Single render compiler shared by precheck, preview and job submission.

    Always runs the conflict precheck first, then builds the command. Any
    failure raised while building is folded back into ``errors`` so callers
    see one consistent conflict list regardless of entry point.
    """
    clean, ignored = normalize_payload("render", payload)
    from webui.engine.precheck import precheck_render_payload

    precheck = precheck_render_payload(clean, settings, capabilities)
    errors: list[dict[str, Any]] = list(precheck["errors"])
    warnings: list[dict[str, Any]] = list(precheck["warnings"])
    command: list[str] | None = None
    normalized: dict[str, Any] | None = None

    tela_available = Path(str(settings.get("tela_path") or "")).is_file()
    if not errors and (tela_available or not dry_run):
        try:
            command, normalized = build_render_command(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                write_storyboard=not dry_run,
            )
        except ApiError as error:
            errors.append(_precheck_conflict("build_error", "error", error.message))

    effective = _effective_summary(normalized)
    readiness = _plan_readiness(settings, normalized, errors)
    warning_messages = (
        list(normalized.get("warnings") or [])
        if isinstance(normalized, dict)
        else [item["message"] for item in warnings]
    )
    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "warning_messages": warning_messages,
        "conflicts": [*errors, *warnings],
        "ignored_fields": ignored,
        "command": command,
        "normalized": normalized,
        "effective": effective,
        "readiness": readiness,
    }


def compile_upscale_plan(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    dry_run: bool = False,
    _prechecked: dict[str, Any] | None = None,
    _ignored: list[str] | None = None,
) -> dict[str, Any]:
    clean, ignored = normalize_payload("upscale", payload)
    from webui.engine.precheck import precheck_upscale_payload

    precheck = _prechecked or precheck_upscale_payload(clean, settings, capabilities)
    if _ignored is not None:
        ignored = _ignored
    errors: list[dict[str, Any]] = list(precheck["errors"])
    warnings: list[dict[str, Any]] = list(precheck["warnings"])
    command: list[str] | None = None
    normalized: dict[str, Any] | None = None
    tela_available = Path(str(settings.get("tela_path") or "")).is_file()
    if not errors and (tela_available or not dry_run):
        try:
            command, normalized = build_upscale_command(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                allow_missing_source=dry_run,
            )
        except ApiError as error:
            errors.append(_precheck_conflict("build_error", "error", error.message))
    effective = _effective_summary(normalized)
    readiness = _plan_readiness(settings, normalized, errors)
    preview = {
        "command": command_display(command) if command else "",
        "arguments": command[1:] if command else [],
        "warnings": (
            list(normalized.get("warnings") or [])
            if isinstance(normalized, dict)
            else [item["message"] for item in warnings]
        ),
        "warning_messages": (
            list(normalized.get("warnings") or [])
            if isinstance(normalized, dict)
            else [item["message"] for item in warnings]
        ),
        "output_path": str(output_path),
        "estimate": {},
        "effective": effective,
        "readiness": readiness,
        "conflicts": [*errors, *warnings],
        "ignored_fields": ignored,
    }
    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "warning_messages": preview["warning_messages"],
        "conflicts": [*errors, *warnings],
        "ignored_fields": ignored,
        "command": command,
        "normalized": normalized,
        "effective": effective,
        "readiness": readiness,
        "preview": preview,
    }

def _assemble_render_command(
    tela: Path,
    normalized: dict[str, Any],
    capabilities: dict[str, Any] | None,
    warnings: list[str],
    settings: dict[str, Any],
    h3_ref2va_swap: bool,
    output_path: Path,
) -> list[str]:
    """Append every render flag to the base tela command in CLI order."""
    prompt = normalized["prompt"]
    preset = normalized["preset"]
    mode = normalized["mode"]
    width = normalized["width"]
    height = normalized["height"]
    frames = normalized["frames"]
    cfg = normalized["cfg"]
    seed = normalized["seed"]
    is_ideogram = normalized["ideogram"]
    snapback = normalized["snapback"]
    auto_schedule = normalized["auto_schedule"]
    sampler = normalized["sampler"]
    steps = normalized["steps"]
    knots = normalized["knots"]
    spark = normalized["spark"]
    preview_mode = normalized["preview"]
    references = normalized["refs"]
    first_frame = normalized["first_frame"]
    last_frame = normalized["last_frame"]
    extend_clip = normalized["extend_clip"]
    extend_frames = normalized["extend_frames"]
    extend_at = normalized["extend_at"]
    extend_no_audio = normalized["extend_no_audio"]
    extend_soft = normalized["extend_soft"]
    audio = normalized["audio"]
    loras = normalized["loras"]
    extra_args = normalized["extra_args"]
    command = [
        str(tela),
        "render",
        "--models",
        settings["models_dir"],
    ]
    # tela 按命令行顺序解析；preset 文件里的 sampler/steps/cfg/spark 会覆盖
    # 出现在它之前的同名显式参数，所以 preset 必须先于这些参数发出。
    if preset:
        _append_supported_flag(
            command, "--preset", (preset,), capabilities, warnings, critical=True
        )
    if normalized["storyboard_path"]:
        # 分镜提示词写在 storyboard.json 的每镜 prompt 里；Tela 明确禁止
        # --shots 与 --prompt 同时出现（"--shots cannot be combined with --prompt"）。
        command.extend(
            [
                "--size",
                f"{width}x{height}",
                "--frames",
                str(frames),
                "--cfg",
                str(cfg),
                "--seed",
                str(seed),
            ]
        )
    else:
        command.extend(["--prompt", prompt])
        if not (is_ideogram and snapback == "on" and references):
            command.extend(["--size", f"{width}x{height}"])
        command.extend(
            [
                "--frames",
                str(frames),
                "--cfg",
                str(cfg),
                "--seed",
                str(seed),
            ]
        )
    if not auto_schedule:
        command.extend(["--sampler", sampler])
        # tela 规定 --steps 与 --knots 互斥（后者覆盖前者）。显式 knots 时
        # 不再传 --steps，避免用户填的步数被引擎静默忽略。
        if knots:
            warnings.append(
                "已提供关键帧间隔 knots，按 tela 规则不再传 --steps；"
                "实际步数由 knots 的长度决定。"
            )
        else:
            command.extend(["--steps", str(steps)])
    # Ideogram 4.6 rejects --spark (Spark-H3 block-sparse attention is H3-only;
    # allowed family options: vae, snapback, canvas, mask, denoise,
    # diff-diffusion, facefix). Real tela 0.5.26 fails with
    # "spark=on: unsupported Ideogram 4.6 option" if it is passed.
    if not is_ideogram:
        _append_supported_flag(
            command, "--spark", ("on" if spark else "off",), capabilities, warnings
        )
    # Tela 的采样预览是 ANSI 虚拟屏幕；默认 on 才会往管道输出 HUD 帧。
    _append_supported_flag(
        command, "--preview", (preview_mode or "on",), capabilities, warnings
    )

    device = str(settings.get("device", "0"))
    if device and device != "auto":
        _append_supported_flag(
            command,
            "--device",
            (device,),
            capabilities,
            warnings,
            critical=True,
        )
    decode_need = 0
    if mode != "image":
        try:
            decode_need = memory_guard.decode_need_bytes(
                int(frames), int(width), int(height)
            )
        except (TypeError, ValueError):
            decode_need = 0
    vram_plan = vram_guard.resolve_vram_plan(settings.get("vram_budget"), device)
    _apply_vram_auto_overrides(normalized, vram_plan)
    # Ideogram 4.6 rejects --qkv-chunk (allowed family options: vae, snapback,
    # canvas, mask, denoise, diff-diffusion, facefix). Real tela 0.5.26 fails with
    # "qkv-chunk=auto: unsupported Ideogram 4.6 option" if auto VRAM overrides or
    # an explicit payload injects it. H3-only QKV chunking never applies to Ideogram.
    if is_ideogram:
        normalized["qkv_chunk"] = ""
    for flag, setting_key in (
        ("--vram-budget", "vram_budget"),
        ("--ram-budget", "ram_budget"),
        ("--spill-dir", "spill_dir"),
    ):
        value = str(settings.get(setting_key) or "").strip()
        if flag == "--vram-budget":
            value = vram_plan["budget"]
        elif flag == "--ram-budget":
            value = _effective_ram_budget(value, decode_need)
        elif flag == "--spill-dir":
            value = memory_guard.resolve_spill_dir(settings, output_path)
        if value:
            _append_supported_flag(
                command, flag, (value,), capabilities, warnings
            )
    _apply_flag_specs(
        command, RENDER_FLAG_SPECS, normalized, capabilities, warnings
    )
    for reference in references:
        reference_spec = reference["path"]
        if h3_ref2va_swap and reference.get("kind") == "video":
            reference_spec = f"{reference_spec}:{H3_REF2VA_SWAP_GUIDE_SIZE}"
        elif h3_ref2va_swap and reference.get("kind") == "image":
            reference_spec = f"{reference_spec}:{H3_REF2VA_SWAP_IMAGE_SIZE}"
        _append_supported_flag(
            command,
            "--ref",
            (reference_spec,),
            capabilities,
            warnings,
            critical=True,
        )
    if is_ideogram:
        _append_supported_flag(
            command, "--snapback", (snapback,), capabilities, warnings
        )
    if first_frame:
        _append_supported_flag(
            command,
            "--first-frame",
            (first_frame,),
            capabilities,
            warnings,
            critical=True,
        )
    if last_frame:
        _append_supported_flag(
            command,
            "--last-frame",
            (last_frame,),
            capabilities,
            warnings,
            critical=True,
        )
    if normalized["storyboard_path"]:
        _append_supported_flag(
            command,
            "--shots",
            (f"@{normalized['storyboard_path']}",),
            capabilities,
            warnings,
            critical=True,
        )
    if extend_clip:
        extend_spec = build_extend_spec(
            extend_clip,
            frames=extend_frames,
            at=extend_at,
            no_audio=extend_no_audio,
            soft=extend_soft,
        )
        _append_supported_flag(
            command,
            "--extend",
            (extend_spec,),
            capabilities,
            warnings,
            critical=True,
        )
    if mode != "image":
        _append_supported_flag(
            command,
            "--audio",
            (audio,),
            capabilities,
            warnings,
        )
    if loras:
        for lora in loras:
            strength = format(lora["strength"], ".6g")
            suffix = f"{strength}:{lora['modifier']}" if lora["modifier"] else strength
            _append_supported_flag(
                command,
                "--lora",
                (f"{lora['path']}:{suffix}",),
                capabilities,
                warnings,
                critical=True,
            )
    elif preset:
        # --lora none 会清空 preset 已加载的 LoRA，但 preset 的 4 步调度仍生效，
        # 结果是「无加速 LoRA 的 4 步渲染」。带 preset 时改为保留内置 LoRA。
        warnings.append("已选择预设，保留预设内置的 LoRA（不传 --lora none）。")
    else:
        _append_supported_flag(
            command, "--lora", ("none",), capabilities, warnings
        )
    _apply_flag_specs(
        command, RENDER_REPEATED_FLAG_SPECS, normalized, capabilities, warnings
    )
    _apply_flag_specs(
        command, RENDER_TAIL_FLAG_SPECS, normalized, capabilities, warnings
    )
    if settings.get("offline"):
        _append_supported_flag(
            command, "--offline", (), capabilities, warnings
        )
    if extra_args:
        audited, extra_warnings = _audit_extra_args(
            extra_args,
            [item for item in command if item.startswith("-")],
            capabilities,
        )
        command.extend(audited)
        warnings.extend(extra_warnings)
    return command


def build_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    write_storyboard: bool = True,
) -> tuple[list[str], dict[str, Any]]:
    foundation = plan_render_foundation(payload, settings, capabilities)
    media = plan_render_media(payload, settings, foundation)
    options = plan_render_options(payload, settings, foundation, media)
    pipeline = plan_render_pipeline(
        payload, settings, capabilities, foundation, media, options
    )
    metadata, metadata_warning = _resolve_metadata_mode(
        options.metadata,
        mode=foundation.mode,
        prompt=media.prompt,
        negative_prompt=foundation.negative_prompt,
        storyboard=foundation.storyboard,
        capabilities=capabilities,
    )

    normalized = build_normalized_payload(
        foundation,
        media,
        options,
        pipeline,
        metadata=metadata,
    )

    storyboard = foundation.storyboard
    if storyboard:
        if write_storyboard:
            storyboard_path = _write_storyboard_file(output_path, storyboard)
            normalized["storyboard_path"] = str(storyboard_path)
        else:
            # Dry-run compiles (precheck) must not touch disk; keep the same
            # path the real build would write so the command shape matches.
            normalized["storyboard_path"] = str(
                output_path.with_suffix(".storyboard.json")
            )

    prompt_warnings = render_prompt_warnings(
        mode=foundation.mode,
        prompt=media.prompt,
        refmods=media.refmods,
        references=media.references,
        video_swap=foundation.video_swap,
        audio=media.audio,
        placeholder_removed=foundation.placeholder_removed,
    )

    warnings: list[str] = [
        *pipeline.structural_warnings,
        *pipeline.long_video_warnings,
        *prompt_warnings,
    ]
    if media.prompt_augmented:
        warnings.append(
            "提示词未包含参考标签，已自动补充 <Picture/Video/Audio n> 开头；"
            "如需保持原文请在高级选项勾选“保留原始提示词”。"
        )
    if (
        media.color_match
        and foundation.mode == "image"
        and not _color_match_source(normalized)
    ):
        warnings.append("未找到可用于色彩匹配的参考图，色彩匹配不会生效。")
    if metadata_warning:
        warnings.append(metadata_warning)
    chained_upscale = foundation.chained_upscale
    if chained_upscale:
        warnings.append(
            "两阶段超分：生成完成后将自动执行第二阶段超分（"
            f"{chained_upscale['upscaler_base']} · x{chained_upscale['scale']}）。"
        )
        chained_chunk = chained_upscale.get("chunking") or {}
        if (
            foundation.mode != "image"
            and "relayvsr" in chained_upscale["upscaler"].lower()
            and chained_chunk.get("enabled", True)
            and foundation.frames / H3_FPS
            > float(chained_chunk.get("threshold", CHUNK_DEFAULT_THRESHOLD))
        ):
            warnings.append(
                f"两阶段超分的成片约 {foundation.frames / H3_FPS:.1f} 秒，将按 "
                f"{float(chained_chunk.get('seconds', CHUNK_DEFAULT_SECONDS)):g} 秒自动分块超分并拼接。"
            )
    watermark = foundation.watermark
    if watermark["applies"]:
        warnings.append(
            f"水印将在 Tela 完成后由 ffmpeg 叠加到右下角：{watermark['text']}"
        )
    dual_info = pipeline.dual_info
    if pipeline.dual_active:
        latent_path = output_path.with_name(
            f"{output_path.stem}{DUAL_PASS_LATENT_SUFFIX}"
        )
        split_step = int(dual_info["split_step"])
        p1_norm = dict(normalized)
        p1_norm.update(
            {
                "sampler": foundation.sampler,
                "spark": media.spark,
                "loras": options.loras,
                "upscaler": "",
                "canvas": "",
                "stop_after_step": str(split_step),
                "stop_preview": "",
                "resume_step": "",
                "denoise": None,
            }
        )
        p2_spark = media.spark
        if dual_info.get("spark_mode") == "on":
            p2_spark = True
        elif dual_info.get("spark_mode") == "off":
            p2_spark = False
        p2_norm = dict(normalized)
        p2_norm.update(
            {
                "sampler": dual_info.get("sampler") or foundation.sampler,
                "spark": p2_spark,
                "loras": pipeline.dual_pass_loras,
                "upscaler": media.upscaler,
                "canvas": str(latent_path),
                "stop_after_step": "",
                "stop_preview": "",
                "resume_step": str(split_step),
                "denoise": 1.0,
            }
        )
        # Pass 1 dumps the step-k latent; pass 2 resumes from it at full size.
        command = _assemble_render_command(
            foundation.tela,
            p1_norm,
            capabilities,
            warnings,
            settings,
            foundation.h3_ref2va_swap,
            latent_path,
        )
        command.extend(["-o", str(latent_path)])
        dual_command = _assemble_render_command(
            foundation.tela,
            p2_norm,
            capabilities,
            warnings,
            settings,
            foundation.h3_ref2va_swap,
            output_path,
        )
        dual_command.extend(["-o", str(output_path)])
        for key in (
            "vram_budget_effective",
            "vram_budget_source",
            "vram_safe_gb",
            "vram_total_gb",
            "qkv_chunk",
            "preload_codecs",
        ):
            if key in p1_norm:
                normalized[key] = p1_norm[key]
        sigma = dual_info.get("split_sigma")
        sigma_text = f" · σ={float(sigma):g}" if sigma is not None else ""
        sampler_text = dual_info.get("sampler") or foundation.sampler
        dual_display = (
            f"# [阶段 1/2 · 同分辨率一采 (0→{split_step}/{dual_info['total_steps']} 步{sigma_text})]\n"
            f"{command_display(command)}\n"
            f"# [阶段 2/2 · 同分辨率二采 ({split_step}→{dual_info['total_steps']}/{dual_info['total_steps']} 步 · "
            f"{sampler_text} · Spark={'on' if p2_spark else 'off'})]\n"
            f"{command_display(dual_command)}"
        )
        normalized["dual_pass_command"] = dual_command
        normalized["dual_pass_latent_path"] = str(latent_path)
        dual_info["latent_path"] = str(latent_path)
        dual_info["command_display"] = dual_display
        warnings.append(
            f"同分辨率双采接力：阶段 1 采样 0→{split_step} 步转储潜变量，"
            f"阶段 2 从第 {split_step} 步续采到 {dual_info['total_steps']} 步。"
        )
    else:
        command = _assemble_render_command(
            foundation.tela,
            normalized,
            capabilities,
            warnings,
            settings,
            foundation.h3_ref2va_swap,
            output_path,
        )
        command.extend(["-o", str(output_path)])
    normalized["warnings"] = list(dict.fromkeys(warnings))
    metrics = estimate_render_metrics(normalized)
    normalized["estimate"] = metrics
    normalized["estimated_vram_gb"] = metrics["estimated_vram_gb"]
    normalized["estimated_seconds"] = metrics["estimated_seconds"]
    normalized["window_count"] = metrics["windows"]
    return command, normalized



def preview_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if str(payload.get("kind") or "").strip().lower() == "upscale":
        return preview_upscale_command(payload, settings, capabilities)
    extension = ".png" if str(payload.get("mode") or "").lower() == "image" else ".mp4"
    output_path = origin_output_dir(settings_output_root(settings), JOB_ORIGIN_STUDIO) / f"tela-preview{extension}"
    compiled = compile_render_plan(
        payload,
        settings,
        output_path,
        capabilities=capabilities,
        dry_run=False,
    )
    if not compiled["ok"]:
        raise ApiError(compiled["errors"][0]["message"])
    command = compiled["command"]
    normalized = compiled["normalized"]
    assert command is not None and normalized is not None
    if normalized["checkpoint"]:
        valid, message, _ = checkpoint_mode_check(
            Path(normalized["checkpoint"]),
            normalized["mode"],
        )
        if not valid:
            raise ApiError(message)
        if message:
            normalized["warnings"].append(message)
    chained_stage = None
    chained = normalized.get("chained_upscale")
    if chained:
        stage1_output = output_path.with_name(f"{output_path.stem}_stage1{output_path.suffix}")
        stage2_output = output_path.with_name(f"{output_path.stem}_upscaled{output_path.suffix}")
        try:
            stage2_command, stage2_normalized = build_upscale_command(
                _chained_upscale_payload(chained, stage1_output),
                settings,
                stage2_output,
                capabilities,
                allow_missing_source=True,
            )
            chained_stage = {
                "command": command_display(stage2_command),
                "arguments": stage2_command[1:],
                "warnings": stage2_normalized.get("warnings", []),
                "output_path": str(stage2_output),
            }
        except ApiError as error:
            chained_stage = {"error": error.message}
    warnings = list(normalized.get("warnings") or [])
    dual_info = normalized.get("dual_pass") if isinstance(normalized.get("dual_pass"), dict) else {}
    dual_command = (
        normalized.get("dual_pass_command")
        if isinstance(normalized.get("dual_pass_command"), list)
        else []
    )
    return {
        "command": dual_info.get("command_display") or command_display(command),
        "arguments": command[1:],
        "warnings": warnings,
        "output_path": str(output_path),
        "estimate": normalized.get("estimate") or {},
        "chained_stage": chained_stage,
        "dual_pass": (
            {
                "command": command_display(dual_command),
                "arguments": dual_command[1:],
                "latent_path": str(dual_info.get("latent_path") or ""),
                "split_step": dual_info.get("split_step"),
                "total_steps": dual_info.get("total_steps"),
            }
            if dual_command
            else None
        ),
        "effective": compiled["effective"],
        "readiness": compiled["readiness"],
        "conflicts": compiled["conflicts"],
        "ignored_fields": compiled["ignored_fields"],
    }


# Backward-compatible lazy re-exports: precheck.py imports shared helpers from
# this module, so importing it eagerly here would create a circular import.
_PRECHECK_EXPORTS = frozenset({"precheck_render_payload", "precheck_upscale_payload"})


def __getattr__(name: str) -> Any:
    if name in _PRECHECK_EXPORTS:
        from webui.engine import precheck

        return getattr(precheck, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
