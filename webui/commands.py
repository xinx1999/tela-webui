"""Render/upscale command builders and submission-time precheck."""
from __future__ import annotations

import json
import math
import os
import re
import secrets
from pathlib import Path
from typing import Any

from .model_files import checkpoint_mode_check
from . import memory_guard
from . import vram_guard
from .core import (
    ALLOWED_EXTENSIONS,
    ApiError,
    CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS,
    H3_FPS,
    H3_IMAGE_DEFAULT_STEPS,
    H3_MAX_SINGLE_PASS_FRAMES,
    H3_REF2VA_SWAP_GUIDE_SIZE,
    H3_REF2VA_SWAP_IMAGE_SIZE,
    H3_REF2VA_SWAP_LORA,
    IDEOGRAM_DEFAULT_SAMPLER,
    IDEOGRAM_DEFAULT_STEPS,
    PRECHECK_CRITICAL_CAPABILITY_FIELDS,
    RENDER_FLAG_SPECS,
    RENDER_REPEATED_FLAG_SPECS,
    RENDER_TAIL_FLAG_SPECS,
    SAMPLERS,
    UPSCALE_IMAGE_EXTENSIONS,
    UPSCALE_VIDEO_EXTENSIONS,
    _upscaler_family,
    is_ideogram_checkpoint,
)
from .field_meta import (
    BATCH_COUNT_MAX,
    BATCH_COUNT_MIN,
    BATCH_SEED_MODES,
    LORA_MODES,
    MASK_PIXEL_MAX,
    MASK_PIXEL_MIN,
)
from .payload_schema import normalize_payload
from .render_flags import (
    _align_h3_dit_quant,
    _align_h3_text_quant,
    _append_supported_flag,
    _apply_flag_specs,
    _audit_extra_args,
    command_display,
    _find_codecopsd_lora,
    _find_in_models,
    build_latent_upscaler_spec,
    has_latent_upscaler_options,
    _latent_upscaler_split,
    _is_character_swap_checkpoint,
    _is_h3_ref2va_swap_checkpoint,
    _normalize_choice,
    _normalize_latent_upscaler_spec,
    _normalize_refmod_specs,
    _normalize_storyboard,
    _normalize_upscaler_spec,
    _parse_audio_file,
    _parse_color_match,
    _parse_controlnet,
    _parse_crf,
    _parse_denoise,
    _parse_extend_clip,
    _parse_extra_args,
    _parse_gpu_limit,
    _parse_guidance,
    _parse_keyframe_until,
    _parse_knots,
    _parse_mask,
    _parse_metadata,
    _parse_nonnegative_int,
    _parse_onoff,
    _parse_pins,
    _parse_pix_fmt,
    _parse_preview_mode,
    _parse_qkv_chunk,
    _parse_quant,
    _parse_ref_cache,
    _parse_ref_mask,
    _parse_ref_tokens,
    _parse_repeatable,
    _parse_required_path,
    engine_preset_family,
    _parse_shift,
    _parse_slg,
    _parse_spectral,
    _parse_step_cache,
    _parse_step_number,
    _parse_float_in_range,
    _parse_decode,
    _parse_save_dtype,
    _parse_reuse_schedule,
    _parse_spark_min_rows,
    _parse_spark_tau,
    _parse_spark_topk,
    _parse_spark_warmup,
    build_controlnet_spec,
    build_mask_spec,
    _parse_vae_path,
    _parse_video_codec,
    _parse_video_preset,
    _parse_watermark_options,
    _resolve_file_payload,
    _split_model_spec,
    _structured_upscaler_modifiers,
    _parse_window_blend,
    _parse_window_number,
    _parse_window_rope,
    _payload_bool,
    _validate_latent_upscaler,
    _write_storyboard_file,
    align_frames_up,
    build_extend_spec,
    compute_window_for_beats,
    count_h3_windows,
    count_prompt_window_beats,
    estimate_render_metrics,
    parse_presets,
    recommend_long_video_beats,
    strip_prompt_placeholder_labels,
)
from .tela_caps import supports_flag

DUAL_PASS_LATENT_SUFFIX = "_p1_latent.safetensors"

_COMPLETE_PROMPT_RE = re.compile(
    r"<Video\s+\d+>|<Audio\s+\d+>|^\s*(subject_definitions:|integrated_multimodal_description:|"
    r"For the target video|How the reference pictures align|#\s*H3|##\s*【)",
    re.IGNORECASE | re.MULTILINE,
)


def expand_batch_seeds(
    base_seed: Any, count: Any = 1, seed_mode: Any = "random"
) -> list[int]:
    """Expand a base seed into 1..10 seeds according to ``seed_mode``."""
    try:
        n = int(count)
    except (TypeError, ValueError):
        n = 1
    n = max(1, min(10, n))
    try:
        seed_val = int(base_seed)
    except (TypeError, ValueError):
        seed_val = -1
    if seed_val < -1:
        seed_val = -1
    mode = str(seed_mode or "random").strip().lower()
    if mode not in BATCH_SEED_MODES:
        mode = "random"
    if n == 1:
        return [seed_val]
    if mode == "same":
        shared = seed_val if seed_val >= 0 else (secrets.randbelow(2_000_000_000) + 1)
        return [shared] * n
    if mode == "increment":
        start = seed_val if seed_val >= 0 else (secrets.randbelow(2_000_000_000) + 1)
        return [start + idx for idx in range(n)]
    return [-1] * n


def _maybe_augment_prompt(
    prompt: str,
    *,
    mode: str,
    references: list[dict[str, Any]],
    keep_raw_prompt: bool,
) -> tuple[str, bool]:
    """Prefix reference tags for multimodal prompts unless ``keep_raw_prompt``."""
    if keep_raw_prompt or not prompt or not references or mode != "ref2va":
        return prompt, False
    if re.search(r"<(?:picture|video|audio|subject)\s*\d+>", prompt, re.IGNORECASE):
        return prompt, False
    if _COMPLETE_PROMPT_RE.search(prompt):
        return prompt, False
    images = sum(1 for item in references if item.get("kind") == "image")
    videos = sum(1 for item in references if item.get("kind") == "video")
    audios = sum(1 for item in references if item.get("kind") == "audio")
    tags = [f"<Picture {idx}>" for idx in range(1, images + 1)]
    tags += [f"<Video {idx}>" for idx in range(1, videos + 1)]
    tags += [f"<Audio {idx}>" for idx in range(1, audios + 1)]
    if not tags:
        return prompt, False
    return f"Using multimodal references ({', '.join(tags)}): {prompt}", True


def _color_match_source(params: dict[str, Any]) -> str:
    """Source image used by ``color_match`` (image mode only)."""
    if str(params.get("mode") or "").strip().lower() != "image":
        return ""
    canvas = str(params.get("canvas") or "").strip()
    if canvas and Path(canvas).is_file() and Path(canvas).suffix.lower() in UPSCALE_IMAGE_EXTENSIONS:
        return canvas
    raw_refs = params.get("refs")
    if isinstance(raw_refs, list):
        for item in raw_refs:
            if not isinstance(item, dict):
                continue
            path = str(item.get("path") or "")
            if not path:
                continue
            if str(item.get("kind") or "") == "image" or Path(path).suffix.lower() in UPSCALE_IMAGE_EXTENSIONS:
                if Path(path).is_file():
                    return path
    return ""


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

CHUNK_DEFAULT_SECONDS = 30.0
CHUNK_DEFAULT_THRESHOLD = 45.0


def _parse_chunk_number(value: Any, default: float, label: str, minimum: float, maximum: float) -> float:
    if value in (None, ""):
        return default
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}格式无效。") from error
    if number < minimum or number > maximum:
        raise ApiError(f"{label}应在 {minimum:g} 到 {maximum:g} 之间。")
    return number


def _parse_chunk_options(payload: dict[str, Any]) -> dict[str, Any]:
    """Parse RelayVSR long-video auto-chunking options (default on, 30s / >45s)."""
    nested = payload.get("chunking") if isinstance(payload.get("chunking"), dict) else {}
    enabled_raw = payload.get("chunk_enabled")
    if enabled_raw in (None, ""):
        enabled_raw = nested.get("enabled")
    enabled = True if enabled_raw in (None, "") else _payload_bool(enabled_raw, default=True)
    seconds_raw = payload.get("chunk_seconds")
    if seconds_raw in (None, ""):
        seconds_raw = nested.get("seconds")
    threshold_raw = payload.get("chunk_threshold")
    if threshold_raw in (None, ""):
        threshold_raw = nested.get("threshold")
    return {
        "enabled": enabled,
        "seconds": _parse_chunk_number(
            seconds_raw, CHUNK_DEFAULT_SECONDS, "分块时长", 5.0, 600.0
        ),
        "threshold": _parse_chunk_number(
            threshold_raw, CHUNK_DEFAULT_THRESHOLD, "分块阈值", 10.0, 3600.0
        ),
    }


def _parse_chained_upscale(raw: Any, settings: dict[str, Any]) -> dict[str, Any] | None:
    """Normalize the optional stage-2 upscale config attached to a render job."""
    if not isinstance(raw, dict) or not _payload_bool(raw.get("enabled"), default=False):
        return None
    upscaler_raw = str(raw.get("upscaler") or "").strip()
    if not upscaler_raw:
        raise ApiError("已开启两阶段超分，但还没有选择第二阶段超分模型。")
    models_dir = Path(settings["models_dir"])
    upscaler = _normalize_upscaler_spec(
        upscaler_raw,
        models_dir,
        extra_modifiers=_structured_upscaler_modifiers(raw),
    )
    scale = str(raw.get("scale") or "2").strip() or "2"
    if scale not in {"1", "2", "4"} and not scale.isdigit():
        raise ApiError("第二阶段超分倍数应为 1 到 8 的整数。")
    chunking = _parse_chunk_options(raw)
    return {
        "enabled": True,
        "upscaler": upscaler,
        "upscaler_base": _split_model_spec(upscaler)[0],
        "upscaler_modifiers": _split_model_spec(upscaler)[1],
        "scale": scale,
        "chunking": chunking,
    }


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


#: Conservative desktop tiers for the ``auto`` RAM budget fallback.  They are
#: only injected when real host headroom is below the decode safety line:
#: a smaller budget lowers Tela's reserve (budget/8) and asks it to limit its
#: own host pinning.  When memory is healthy no flag is passed at all, matching
#: Tela-H3-Studio ("auto" = let the engine see real RAM, no artificial cap).
_RAM_BUDGET_TIERS: tuple[tuple[float, str], ...] = (
    (4.5, "3gb"),
    (8.5, "6gb"),
    (16.5, "8gb"),
    (24.5, "16gb"),
    (34.0, "24gb"),
    (68.0, "48gb"),
)


def _ram_budget_tier(total_gb: float) -> str:
    for limit_gb, budget in _RAM_BUDGET_TIERS:
        if total_gb <= limit_gb:
            return budget
    return "64gb"


def resolve_ram_budget(value: str, need_bytes: int = 0) -> tuple[str, str]:
    """Resolve a RAM budget setting into ``(flag_value, source)``.

    ``source`` is ``explicit`` for a user-provided value, ``auto`` when auto
    leaves the budget unset (healthy headroom), or ``auto_tight`` when the
    auto fallback tier is injected because headroom is below the decode line.
    """
    cleaned = str(value or "").strip()
    if cleaned and cleaned.lower() != "auto":
        return cleaned, "explicit"
    resolved = _effective_ram_budget(cleaned, need_bytes)
    if resolved:
        return resolved, "auto_tight"
    return "", "auto"


def _effective_ram_budget(value: str, need_bytes: int = 0) -> str:
    """Translate an auto/blank RAM budget into the flag to pass to Tela.

    Auto is dynamic (aligned with Tela-H3-Studio's "auto = no cap"):

    * Healthy host memory: return ``""`` so ``--ram-budget`` is not passed.
      Tela then sees the real available/commit memory and is not exposed to
      the ``budget - own committed memory`` clamp, which could otherwise turn
      a healthy machine into "only 0.00 GiB headroom".
    * Tight host memory (headroom below the decode safety line): fall back to
      the conservative desktop tier for the physical RAM size, reducing
      Tela's reserve and capping its host pinning while the render runs.
    """
    cleaned = str(value or "").strip()
    if cleaned and cleaned.lower() != "auto":
        return cleaned
    total_gb = _physical_memory_gb()
    if total_gb <= 0:
        return ""
    snapshot = memory_guard.host_memory_snapshot("")
    required = memory_guard.required_headroom_bytes(need_bytes)
    if snapshot is not None and snapshot.headroom_bytes >= required:
        return ""
    return _ram_budget_tier(total_gb)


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
        extra_modifiers=_structured_upscaler_modifiers(payload),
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
    preload = str(payload.get("preload_codecs") or "").strip().lower()
    if preload not in {"on", "off"}:
        preload = "off" if vram_plan["low_vram"] else ""
    qkv_chunk = str(payload.get("qkv_chunk") or "").strip()
    if not qkv_chunk and vram_plan["low_vram"]:
        qkv_chunk = "auto"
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
    if qkv_chunk:
        _append_supported_flag(
            command, "--qkv-chunk", (qkv_chunk,), capabilities, warnings
        )
    if preload:
        _append_supported_flag(
            command, "--preload-codecs", (preload,), capabilities, warnings
        )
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
        "preload_codecs": preload,
        "qkv_chunk": qkv_chunk if qkv_chunk != "auto" else "",
    }
    _apply_vram_auto_overrides(normalized, vram_plan)
    return command, normalized

def preview_upscale_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    clean, ignored = normalize_payload("upscale", payload)
    precheck = precheck_upscale_payload(clean, settings, capabilities)
    source = str(clean.get("source") or clean.get("input") or "").strip()
    if not source:
        raise ApiError(precheck["errors"][0]["message"] if precheck["errors"] else "请先选择要放大的图片或视频。")
    extension = _upscale_output_extension(Path(source))
    output_path = Path(settings["output_dir"]) / f"tela-upscale-preview{extension}"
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

def _resolve_render_checkpoint(
    payload: dict[str, Any],
    settings: dict[str, Any],
    mode: str,
    workflow: str,
) -> tuple[str, str, bool, bool]:
    """Validate checkpoint/preset and derive Ideogram / swap flags."""
    video_swap = workflow == "character"
    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    preset_names = {item["name"] for item in parse_presets(settings)}
    if preset and preset not in preset_names:
        raise ApiError("未知预设。")
    h3_ref2va_swap = False
    if checkpoint:
        checkpoint_path = Path(checkpoint)
        if not checkpoint_path.is_file():
            raise ApiError(f"找不到模型文件：{checkpoint}")
        checkpoint = str(checkpoint_path.resolve())
        if video_swap:
            h3_ref2va_swap = _is_h3_ref2va_swap_checkpoint(checkpoint)
            if not _is_character_swap_checkpoint(checkpoint):
                raise ApiError(
                    "视频换人需要使用 H3 Ref2VA（推荐 Singularity）主模型，"
                    "当前主模型无法完成换人。"
                )
    elif video_swap:
        raise ApiError(
            "视频换人缺少主模型。请选择 H3 Ref2VA（推荐 Singularity）checkpoint。"
        )

    is_ideogram = is_ideogram_checkpoint(checkpoint)
    if is_ideogram and mode != "image":
        raise ApiError("Ideogram 4.6 仅支持「图片创作」模式。")

    # tela 明确禁止在自包含 INT4/NVFP4 checkpoint 上挂 :fold LoRA（会抛错）。
    # preset 内置的 LoRA 无法被 WebUI 改写成 :branch，所以预量化主模型 + 含 fold 的 preset
    # 必须拦截；提示改走该精度下的官方 8 步 / 6 步配方（用 :branch）。
    if (
        checkpoint
        and _is_prequantized_checkpoint(checkpoint)
        and _preset_has_fold_lora(preset, settings)
    ):
        raise ApiError(
            "当前是预量化 INT4/NVFP4 主模型，而所选预设内置 :fold LoRA，Tela 会拒绝执行。"
            "请改用该精度下的 8 步 / 6 步配方（LoRA 自动使用 :branch），或切换到 INT8 主模型后再用此预设。"
        )
    return checkpoint, preset, is_ideogram, h3_ref2va_swap


def _resolve_render_references(
    payload: dict[str, Any],
    mode: str,
    video_swap: bool,
    is_ideogram: bool,
) -> tuple[list[dict[str, Any]], str, list[Any]]:
    """Validate reference media / RefMods and derive the Ideogram snapback default."""
    references: list[dict[str, Any]] = []
    if mode in {"ref2va", "image"}:
        raw_references = payload.get("refs") or []
        if not isinstance(raw_references, list):
            raise ApiError("参考素材格式无效。")
        for raw in raw_references[:16]:
            if not isinstance(raw, dict):
                continue
            path = Path(str(raw.get("path") or ""))
            if not path.is_file():
                raise ApiError(f"参考素材不存在：{path}")
            kind = str(raw.get("kind") or ALLOWED_EXTENSIONS.get(path.suffix.lower(), ""))
            if kind not in {"image", "video", "audio"}:
                raise ApiError(f"不支持参考素材类型：{path.suffix}")
            if mode == "image" and kind != "image":
                raise ApiError("H3-Image 模式仅接受图片参考素材。")
            references.append(
                {
                    "path": str(path.resolve()),
                    "name": str(raw.get("name") or path.name),
                    "kind": kind,
                    "url": str(raw.get("url") or ""),
                }
            )
    snapback = _parse_onoff(payload.get("snapback"))
    if is_ideogram and not snapback:
        # Official Ideogram 4.6 default: pixel-exact background lock for single-ref
        # local edits, disabled for multi-ref fusion / global restyles.
        snapback = "off" if len(references) > 1 else "on"
    refmods = _normalize_refmod_specs(payload.get("refmods"), "RefMod")
    if mode == "ref2va" and not references and not refmods:
        raise ApiError(
            "Ref2VA 模式至少需要一张参考图、一个视频、一段音频，"
            "或一个已烘焙的 RefMod。"
        )
    if video_swap:
        video_refs = [item for item in references if item.get("kind") == "video"]
        if not video_refs:
            raise ApiError("视频换人需要上传一段带表演的参考视频。")
        if len(video_refs) > 1:
            raise ApiError("视频换人一次只能使用一段表演参考视频。")
        if not any(item.get("kind") == "image" for item in references) and not refmods:
            raise ApiError("视频换人需要人物参考图或角色 RefMod。")
    return references, snapback, refmods


def _parse_lora_mode(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"fold", "branch", "ref"}:
        raise ApiError("LoRA 挂载模式仅支持 auto、fold、branch 或 ref。")
    return text


def _normalize_lora_strength(value: Any, label: str, default: float = 1.0) -> float:
    if value is None or (isinstance(value, str) and not value.strip()):
        return float(default)
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}无效。") from error
    if not math.isfinite(number) or number < 0 or number > 5:
        raise ApiError(f"{label}应在 0 到 5 之间。")
    return number


def _extra_lora_entries(
    payload: dict[str, Any], default_mode: str = ""
) -> list[dict[str, Any]]:
    """Normalize legacy ``lora2`` + ``extra_loras`` into file/strength/mode entries."""
    entries: list[dict[str, Any]] = []

    def push(raw: Any, fallback_strength: float = 1.0) -> None:
        mode_raw = default_mode or "auto"
        if isinstance(raw, dict):
            file_text = str(
                raw.get("file")
                or raw.get("lora")
                or raw.get("name")
                or raw.get("path")
                or ""
            ).strip()
            strength_raw = raw.get("strength", fallback_strength)
            mode_raw = str(
                raw.get("mode") or raw.get("modifier") or mode_raw
            ).strip().lower()
        elif isinstance(raw, str):
            text = raw.strip()
            if not text:
                return
            parts = text.split(":")
            if len(parts) >= 2 and parts[-1].strip().lower() in {
                "auto",
                "fold",
                "branch",
                "ref",
            }:
                mode_raw = parts.pop().strip().lower()
            if len(parts) >= 2 and re.fullmatch(r"\d+(?:\.\d+)?", parts[-1].strip()):
                strength_raw = parts.pop().strip()
            else:
                strength_raw = fallback_strength
            file_text = ":".join(parts).strip()
        else:
            return
        low = file_text.lower()
        if not file_text or low in {"none", "off", "auto"}:
            return
        if mode_raw not in {"auto", "fold", "branch", "ref"}:
            raise ApiError("LoRA 修饰符仅支持 fold、branch 或 ref。")
        strength = _normalize_lora_strength(strength_raw, "额外 LoRA 强度", fallback_strength)
        entries.append({"file": file_text, "strength": strength, "mode": mode_raw})

    lora2 = str(payload.get("lora2") or "").strip()
    if lora2 and lora2.lower() not in {"none", "off", "auto"}:
        lora2_strength = _normalize_lora_strength(
            payload.get("lora2_strength"), "附加 LoRA 2 强度", 1.0
        )
        push(lora2, lora2_strength)
    extra = payload.get("extra_loras")
    if extra not in (None, ""):
        if not isinstance(extra, list):
            raise ApiError("额外 LoRA 必须是列表。")
        for item in extra:
            push(item, 1.0)
    return entries


def _resolve_render_loras(
    payload: dict[str, Any],
    settings: dict[str, Any],
    checkpoint: str,
    h3_ref2va_swap: bool,
    preset: str,
) -> tuple[list[dict[str, Any]], str]:
    """Normalize LoRA entries and auto-attach the H3 Ref2VA swap LoRA when missing."""
    loras: list[dict[str, Any]] = []
    prequantized_checkpoint = _is_prequantized_checkpoint(checkpoint)
    lora_mode = _parse_lora_mode(payload.get("lora_mode"))
    seen_paths: set[str] = set()
    for raw in payload.get("loras") or []:
        if not isinstance(raw, dict):
            continue
        path = Path(str(raw.get("path") or ""))
        if not path.is_file():
            raise ApiError(f"找不到 LoRA 文件：{path}")
        try:
            strength = float(raw.get("strength", 1.0))
        except (TypeError, ValueError) as error:
            raise ApiError("LoRA 强度无效。") from error
        if strength < 0 or strength > 5:
            raise ApiError("LoRA 强度应在 0 到 5 之间。")
        modifier = str(raw.get("modifier") or "").strip().lower()
        if not modifier:
            modifier = lora_mode
        if modifier and modifier not in {"fold", "branch", "ref"}:
            raise ApiError("LoRA 修饰符仅支持 fold、branch 或 ref。")
        if prequantized_checkpoint and modifier in {"", "fold"}:
            modifier = "branch"
        resolved = str(path.resolve())
        seen_paths.add(resolved.lower())
        loras.append(
            {
                "path": resolved,
                "strength": strength,
                "modifier": modifier,
            }
        )
    for entry in _extra_lora_entries(payload, lora_mode):
        resolved = _resolve_lora_payload_path(entry["file"], Path(settings["models_dir"]), "附加 LoRA")
        key = resolved.lower()
        if key in seen_paths:
            continue
        modifier = "" if entry["mode"] in {"", "auto"} else entry["mode"]
        if prequantized_checkpoint and modifier in {"", "fold"}:
            modifier = "branch"
        seen_paths.add(key)
        loras.append(
            {
                "path": resolved,
                "strength": entry["strength"],
                "modifier": modifier,
            }
        )
    auto_swap_lora = ""
    if h3_ref2va_swap and not loras and preset != "anyflow2-ref2va":
        pika_lora = Path(settings["models_dir"]) / "loras" / H3_REF2VA_SWAP_LORA
        if pika_lora.is_file():
            loras = [{
                "path": str(pika_lora.resolve()),
                "strength": 1.0,
                "modifier": "",
            }]
            auto_swap_lora = pika_lora.name
    return loras, auto_swap_lora


def _resolve_repro_flags(payload: dict[str, Any]) -> tuple[Any, ...]:
    """Parse reproducibility / latent handoff / fine sampling flags in one place."""
    return (
        _parse_required_path(payload.get("from_path"), "复现源文件"),
        _parse_required_path(payload.get("request_path"), "编码请求文件"),
        _parse_required_path(payload.get("save_request"), "保存请求路径"),
        _parse_decode(payload.get("decode")),
        _parse_step_number(payload.get("stop_after_step"), "早停步数"),
        _parse_required_path(payload.get("stop_preview"), "早停预览路径"),
        _parse_step_number(payload.get("resume_step"), "续跑步数"),
        _parse_save_dtype(payload.get("save_dtype")),
        _parse_float_in_range(payload.get("step_cache_thresh"), "Step Cache 阈值", 0.0001, 100.0),
        _parse_float_in_range(payload.get("step_cache_alpha"), "Step Cache 外推系数", -1.0, 2.0),
        _parse_onoff(payload.get("reuse")),
        _parse_step_number(payload.get("reuse_blocks"), "KV 复用块数", 0, 200),
        _parse_step_number(payload.get("reuse_anchor"), "KV 复用起始步", 0, 200),
        _parse_reuse_schedule(payload.get("reuse_schedule")),
        _parse_float_in_range(payload.get("prefix_noise_aug"), "前缀噪声增强", 0.0, 0.5),
        _parse_onoff(payload.get("strict_fastpath")),
        _parse_required_path(payload.get("guides"), "提示词列表文件"),
    )


def _resolve_dual_pass(
    payload: dict[str, Any],
    *,
    mode: str,
    storyboard_active: bool,
    frames: int,
    canvas: str,
    mask: str,
    denoise: float | None,
    facefix: bool,
    dub: str,
    remake: str,
    dwd_adapter: str,
    latent_upscaler: str,
    spectral: str,
    steps: int,
    knots: str,
    window_frames: str,
    window_overlap: str,
    decode: str,
    stop_after_step: Any,
    stop_preview: str,
    resume_step: Any,
    from_path: str = "",
    request_path: str = "",
    save_request: str = "",
    capabilities: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Validate same-resolution dual-pass handoff (two-pass at identical size).

    Returns ``(info, conflicts)``. ``info["active"]`` is True only when the
    wrapper can compile into paired ``--stop-after-step`` / ``--resume-step``
    commands. Shared by precheck and command building so both agree.
    """
    enabled = _payload_bool(payload.get("dual_pass_enabled"), default=False)
    info: dict[str, Any] = {
        "enabled": enabled,
        "active": False,
        "split_step": 0,
        "total_steps": 0,
        "split_sigma": None,
        "sampler": "",
        "spark_mode": "",
        "lora": "",
        "lora_strength": 1.0,
        "extra_loras": [],
    }
    if not enabled:
        return info, []
    conflicts: list[dict[str, Any]] = []

    def add(code: str, message: str, fix_label: str = "", fix_patch: dict[str, Any] | None = None) -> None:
        conflicts.append(_precheck_conflict(code, "error", message, fix_label, fix_patch))

    if isinstance(capabilities, dict) and capabilities.get("probed"):
        missing = [
            flag
            for flag in ("--stop-after-step", "--resume-step")
            if not supports_flag(capabilities, flag)
        ]
        if missing:
            add(
                "dual_pass_requires_selflift",
                f"当前 Tela 不支持 {' / '.join(missing)}，无法启用同分辨率双采接力（请升级 Tela 或关闭双采）。",
                "关闭双采接力",
                {"dual_pass_enabled": False},
            )
            return info, conflicts

    unsupported: list[str] = []
    if mode == "image":
        unsupported.append("图片创作")
    if storyboard_active:
        unsupported.append("故事板分镜")
    if canvas or mask or facefix or (denoise is not None and denoise < 1.0):
        unsupported.append("局部重绘/画布/遮罩/人脸修复")
    if dub:
        unsupported.append("配音视频")
    if remake == "on":
        unsupported.append("Viggle Remake")
    if dwd_adapter:
        unsupported.append("DWD 适配器")
    if unsupported:
        add(
            "dual_pass_unsupported_submode",
            f"同分辨率双采接力不支持{'、'.join(unsupported)}；请关闭双采或切换回常规工作流。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
    if latent_upscaler:
        add(
            "dual_pass_latent_upscaler_mutex",
            "同分辨率双采接力与潜空间超分（--latent-upscaler）互斥（二采依赖 --resume-step）。请关闭其一。",
            "关闭潜空间超分",
            {"latent_upscaler": ""},
        )
    if spectral:
        add(
            "dual_pass_spectral_mutex",
            "同分辨率双采接力与 Spectral 互斥（--resume-step 不接受 --spectral）。请关闭其一。",
            "关闭 Spectral",
            {"spectral": ""},
        )
    if from_path or request_path or save_request:
        add(
            "dual_pass_replay_mutex",
            "双采接力无法与 --from / --request / --save-request 同时使用。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
    if stop_after_step or stop_preview or resume_step:
        add(
            "dual_pass_manual_handoff_mutex",
            "双采接力会自动生成 --stop-after-step / --resume-step；请先清空手动填写的早停/续跑参数。",
            "清空手动早停/续跑",
            {"stop_after_step": "", "stop_preview": "", "resume_step": ""},
        )
    if decode == "off":
        add(
            "dual_pass_decode_off_mutex",
            "双采接力最终阶段需要解码成片，不支持 --decode off。",
            "清除解码开关",
            {"decode": ""},
        )
    if str(window_frames or "").strip() not in {"", "0"} or str(window_overlap or "").strip() not in {"", "0"}:
        add(
            "dual_pass_window_mutex",
            "同分辨率双采接力为单次直出，不支持长视频分窗（--window-frames）。",
            "清空窗口参数",
            {"window_frames": "", "window_overlap": ""},
        )
    elif mode != "image" and not storyboard_active and frames > H3_MAX_SINGLE_PASS_FRAMES:
        add(
            "dual_pass_long_video_mutex",
            f"同分辨率双采接力仅支持单次直出（不超过约 {H3_MAX_SINGLE_PASS_FRAMES} 帧 / 约 22 秒）；"
            f"当前 {frames} 帧，请缩短时长或关闭双采。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
    if conflicts:
        return info, conflicts

    knot_list = [item.strip() for item in str(knots or "").split(",") if item.strip()]
    total_steps = (len(knot_list) - 1) if len(knot_list) >= 2 else int(steps or 0)
    info["total_steps"] = total_steps
    if total_steps < 2:
        add(
            "dual_pass_steps_too_few",
            "启用同分辨率双采需先设置至少 2 步采样（--steps 或 --knots）。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
        return info, conflicts

    recommended = max(1, total_steps - 3)
    raw_split = payload.get("dual_pass_split_step")
    if raw_split in (None, "") or (isinstance(raw_split, str) and not raw_split.strip()):
        split_step = recommended
    else:
        try:
            split_step = int(str(raw_split).strip())
        except (TypeError, ValueError):
            add(
                "dual_pass_invalid_split_step",
                f"双采切分步数 ({raw_split}) 无效：需满足 1 ≤ 切分步数 < 总步数 ({total_steps})。",
                f"设为 {recommended} 步切分",
                {"dual_pass_split_step": recommended},
            )
            return info, conflicts
        if not (1 <= split_step < total_steps):
            add(
                "dual_pass_invalid_split_step",
                f"双采切分步数 ({split_step}) 无效：需满足 1 ≤ 切分步数 < 总步数 ({total_steps})。",
                f"设为 {recommended} 步切分",
                {"dual_pass_split_step": recommended},
            )
            return info, conflicts

    split_sigma: float | None = None
    if len(knot_list) >= 2 and split_step < len(knot_list):
        try:
            split_sigma = float(knot_list[split_step])
        except ValueError:
            split_sigma = None

    sampler_raw = str(payload.get("dual_pass_sampler") or "").strip().lower()
    p2_sampler = ""
    if sampler_raw and sampler_raw not in {"auto", "inherit"}:
        if sampler_raw not in SAMPLERS:
            add(
                "dual_pass_invalid_sampler",
                f"二采采样器 {sampler_raw} 无效，仅支持：{'、'.join(SAMPLERS)}。",
                "继承一采采样器",
                {"dual_pass_sampler": ""},
            )
            return info, conflicts
        p2_sampler = sampler_raw

    spark_raw = str(payload.get("dual_pass_spark_mode") or "").strip().lower()
    if spark_raw in {"", "auto", "inherit"}:
        p2_spark = ""
    elif spark_raw in {"on", "off"}:
        p2_spark = spark_raw
    else:
        add(
            "dual_pass_invalid_spark_mode",
            "二采 Spark 模式仅支持继承、on 或 off。",
            "继承一采 Spark",
            {"dual_pass_spark_mode": ""},
        )
        return info, conflicts

    raw_lora_strength = payload.get("dual_pass_lora_strength")
    lora_strength = 1.0
    if raw_lora_strength not in (None, "") and not (
        isinstance(raw_lora_strength, str) and not raw_lora_strength.strip()
    ):
        try:
            lora_strength = float(str(raw_lora_strength).strip())
        except (TypeError, ValueError):
            lora_strength = -1.0
        if not (0.0 <= lora_strength <= 5.0):
            add(
                "dual_pass_invalid_lora_strength",
                "二采 LoRA 强度应是 0 到 5 之间的数字。",
                "设为 1.0",
                {"dual_pass_lora_strength": 1.0},
            )
            return info, conflicts
    extra_raw = payload.get("dual_pass_extra_loras")
    if extra_raw in (None, ""):
        extra_loras: list[Any] = []
    elif not isinstance(extra_raw, list):
        add(
            "dual_pass_invalid_extra_loras",
            "二采额外 LoRA 必须是列表。",
            "清空额外 LoRA",
            {"dual_pass_extra_loras": []},
        )
        return info, conflicts
    else:
        extra_loras = extra_raw

    info.update(
        {
            "active": True,
            "split_step": split_step,
            "split_sigma": split_sigma,
            "sampler": p2_sampler,
            "spark_mode": p2_spark,
            "lora": str(payload.get("dual_pass_lora") or "").strip(),
            "lora_strength": lora_strength,
            "extra_loras": extra_loras,
        }
    )
    return info, conflicts


def _resolve_lora_payload_path(raw: Any, models_dir: Path, label: str = "LoRA") -> str:
    """Resolve a LoRA name/path against the models ``loras/`` directory."""
    text = str(raw or "").strip()
    if not text:
        raise ApiError(f"{label}不能为空。")
    candidate = Path(text)
    if candidate.is_file():
        return str(candidate.resolve())
    lowered = text.lower()
    if not lowered.endswith(".safetensors"):
        match = _find_in_models(f"{Path(text).name}.safetensors", models_dir, ("loras",))
        if match:
            return match
    match = _find_in_models(Path(text).name, models_dir, ("loras",))
    if match:
        return match
    if any(token in text for token in ("/", "\\")) or (
        len(text) >= 2 and text[1] == ":"
    ):
        raise ApiError(f"找不到{label}文件：{text}")
    raise ApiError(f"找不到{label}：{text}（请填写 loras 目录中的文件名或完整路径）。")


def _resolve_dual_pass_loras(
    info: dict[str, Any],
    base_loras: list[dict[str, Any]],
    settings: dict[str, Any],
) -> list[dict[str, Any]]:
    """Build the pass-2 LoRA list from the dual-pass wrapper fields."""
    raw = str(info.get("lora") or "").strip()
    low = raw.lower()
    if not raw or low in {"auto", "inherit"}:
        result = [dict(item) for item in base_loras]
    elif low in {"none", "off"}:
        result = []
    else:
        path = _resolve_lora_payload_path(raw, Path(settings["models_dir"]), "二采 LoRA")
        result = [
            {
                "path": path,
                "strength": float(info.get("lora_strength") or 1.0),
                "modifier": "",
            }
        ]
    for entry in info.get("extra_loras") or []:
        strength = 1.0
        modifier = ""
        if isinstance(entry, dict):
            raw_path = entry.get("path") or entry.get("file") or entry.get("name") or ""
            try:
                strength = float(entry.get("strength", 1.0))
            except (TypeError, ValueError) as error:
                raise ApiError("二采额外 LoRA 强度无效。") from error
            modifier = str(entry.get("modifier") or "").strip().lower()
        else:
            raw_path = entry
        if strength < 0 or strength > 5:
            raise ApiError("二采额外 LoRA 强度应在 0 到 5 之间。")
        if modifier and modifier not in {"fold", "branch", "ref"}:
            raise ApiError("二采额外 LoRA 修饰符仅支持 fold、branch 或 ref。")
        result.append(
            {
                "path": _resolve_lora_payload_path(raw_path, Path(settings["models_dir"]), "二采 LoRA"),
                "strength": strength,
                "modifier": modifier,
            }
        )
    return result


def _plan_long_video_windows(
    *,
    mode: str,
    storyboard: list[dict[str, Any]],
    frames: int,
    prompt: str,
    cfg: float,
    window_frames: str,
    window_overlap: str,
    window_rope: str,
    window_blend: str,
    sampler: str,
) -> tuple[str, str, str, str, list[str]]:
    """Validate / auto-plan long-video windowing; returns updated fields + warnings."""
    warnings: list[str] = []
    if mode == "image" or storyboard or frames <= H3_MAX_SINGLE_PASS_FRAMES:
        return window_frames, window_overlap, window_rope, window_blend, warnings

    beat_count = count_prompt_window_beats(prompt)
    recommended_beats = recommend_long_video_beats(frames)
    if beat_count < 2:
        raise ApiError(
            f"视频时长 {frames / H3_FPS:.1f} 秒，超过 Tela 约 22 秒的单次稳定上限。"
            "请在正向提示词中用 || 拆成多个连续镜头段，"
            f"当前时长建议至少 {recommended_beats} 段。"
        )
    if cfg > 1:
        raise ApiError("长视频分窗模式不支持 CFG > 1.0，请将 CFG 调整为 1.0。")

    frames_auto = window_frames in {"", "0"}
    overlap_auto = window_overlap in {"", "0"}
    if frames_auto != overlap_auto:
        raise ApiError(
            "长视频自动分窗需要将“窗口帧数”和“窗口重叠”同时留空，"
            "或同时填写手动值。"
        )
    if frames_auto:
        computed_frames, computed_overlap = compute_window_for_beats(
            frames, beat_count
        )
        window_frames = str(computed_frames)
        window_overlap = str(computed_overlap)
        window_rope = window_rope or "local"
        warnings.append(
            f"已按提示词的 {beat_count} 段 || 自动设置长视频分窗："
            f"{computed_frames} 帧/窗，重叠 {computed_overlap} 帧。"
        )

    window_frames_value = int(window_frames)
    window_overlap_value = int(window_overlap)
    if window_overlap_value >= window_frames_value:
        raise ApiError("窗口重叠必须小于窗口帧数。")
    if window_frames_value > H3_MAX_SINGLE_PASS_FRAMES:
        raise ApiError(
            f"当前 {beat_count} 段 || 会让单个窗口达到 "
            f"{window_frames_value / H3_FPS:.1f} 秒，超过约 22 秒上限；"
            f"建议至少拆为 {recommended_beats} 段。"
        )
    actual_windows = count_h3_windows(
        frames,
        window_frames_value,
        window_overlap_value,
    )
    if actual_windows != beat_count:
        raise ApiError(
            f"提示词有 {beat_count} 段 ||，但当前分窗会生成 "
            f"{actual_windows} 个窗口；请调整提示词分段或窗口参数。"
        )
    if beat_count < recommended_beats:
        warnings.append(
            f"当前 {beat_count} 段 || 偏少，建议扩展到约 "
            f"{recommended_beats} 段（每段 8–10 秒），以减少单窗负担。"
        )
    if (window_frames_value - 5) % 17 or (window_overlap_value - 5) % 17:
        warnings.append(
            "手动窗口参数未落在 17k+5 相位网格上，Tela 可能自动校正；"
            "建议窗口帧数使用 73/90/107…，重叠使用 22/39/56…。"
        )
    if sampler in {
        "res_multistep",
        "dpmpp_2m",
        "dpmpp_2m_sde",
        "er_sde",
        "dpmpp_3m_sde",
    }:
        if not window_blend or window_blend == "auto":
            window_blend = "pin"
            warnings.append(
                "多步采样器在分窗模式下已自动使用 pin 接缝策略。"
            )
        elif not window_blend.startswith("pin"):
            raise ApiError(
                "多步采样器在长视频分窗模式下需要使用 pin 接缝策略。"
            )
    return window_frames, window_overlap, window_rope, window_blend, warnings


def _render_prompt_warnings(
    *,
    mode: str,
    prompt: str,
    refmods: list[Any],
    references: list[dict[str, Any]],
    video_swap: bool,
    audio: str,
    placeholder_removed: int,
) -> list[str]:
    """Warnings about prompt structure, dialogue tags and reference usage."""
    warnings: list[str] = []
    if placeholder_removed:
        warnings.append(
            f"已自动移除提示词中的 {placeholder_removed} 处【…】占位标签，"
            "避免模板说明被画进成片。"
        )
    prompt_lower = prompt.lower()
    if mode == "ref2va" and (refmods or references):
        if len(prompt) < 80:
            warnings.append(
                "人物替换提示词偏短。Ref2VA 在 CFG=1.0 下容易直接复刻参考画面，"
                "建议使用六段式模板补全主体、动作、镜头、环境与声音。"
            )
        if not re.search(r"<(?:picture|subject|video|audio)\s*1>", prompt, re.IGNORECASE):
            warnings.append(
                "提示词没有引用 <Picture 1>、<Subject 1> 或 <Video 1>，"
                "纯 RefMod 也应至少用 <Subject 1> 明确角色身份。"
            )
        if video_swap and not re.search(r"<Subject\s*1>", prompt, re.IGNORECASE):
            warnings.append(
                "视频换人提示词没有定义 <Subject 1>；只写「所选角色 RefMod」时，"
                "模型可能直接复刻原表演者。请重新套用「视频换人」提示词模板。"
            )
        has_image_reference = any(item.get("kind") == "image" for item in references)
        if (
            refmods
            and not has_image_reference
            and not video_swap
            and re.search(r"<Picture\s*1>", prompt, re.IGNORECASE)
        ):
            warnings.append(
                "当前只提供了 RefMod 和参考视频，没有人物图；"
                "提示词请删除 <Picture 1>，改用所选角色 RefMod 或 <Subject 1>。"
            )
        if not re.search(
            r"retention|preserv|identity|same person|consistent|一致|保持|同一人物",
            prompt_lower,
        ):
            warnings.append(
                "提示词没有描述身份保持范围。建议写明 fully_preserved、"
                "attribute_transfer 与允许变化的服装/表情/背景。"
            )

    speech_requested = bool(
        re.search(
            r"\b(?:say|says|said|speak|speaks|speaking|talk|talks|talking|"
            r"whisper|whispers|whispering|shout|shouts|shouting|sing|sings|"
            r"singing|dialogue|line)\b|对白|台词|说话|说道|耳语|低语|喊|唱",
            prompt,
            re.IGNORECASE,
        )
    )
    has_dialogue_tag = bool(
        re.search(r"<d>\s*\[[^\]]+\].*?</d>", prompt, re.IGNORECASE | re.DOTALL)
    )
    has_speaker_id = bool(re.search(r"\(S\d+\)", prompt, re.IGNORECASE))
    if speech_requested and audio != "forced" and not has_dialogue_tag:
        warnings.append(
            "提示词提到说话、耳语或演唱，但没有 <d>[Language] 原文</d>。"
            "这容易出现乱码音频或口型错误；请写出逐字台词并标注语言。"
        )
    if has_dialogue_tag and not has_speaker_id:
        warnings.append(
            "提示词包含 <d> 对白，但没有稳定的 (S1)/(S2) 说话人标记。"
            "请给每个说话角色绑定固定 ID。"
        )
    if audio == "forced" and (has_dialogue_tag or has_speaker_id):
        warnings.append(
            "当前音频模式为“沿用参考音频”（--audio forced）。"
            "该模式不要再写 (S1) 或 <d> 标签，应描述角色对 <Audio 1> 的对白口型同步。"
        )

    if mode == "ref2va" and any(item.get("kind") == "video" for item in references) and audio == "generate":
        warnings.append(
            "当前包含参考视频且音频模式为“自动生成”。如需沿用参考视频的声音，"
            "请把音频模式改为“沿用参考音频”（--audio forced）。"
        )
    return warnings


def _build_structural_warnings(
    *,
    checkpoint: str,
    dit_quant_aligned: str,
    text_quant_aligned: str,
    ideogram_sampler_forced: str,
    ideogram_encoder_ignored: str,
    ideogram_quant_removed: list[str],
    is_ideogram: bool,
    references: list[dict[str, Any]],
    snapback: str,
    auto_codec_lora: str,
    ref_tokens: str,
    preset: str,
    loras: list[dict[str, Any]],
    preview_mode: str,
    video_swap: bool,
    h3_ref2va_swap: bool,
    auto_swap_lora: str,
    width: int,
    height: int,
    storyboard: list[dict[str, Any]],
    window_frames: str,
    window_overlap: str,
    window_rope: str,
    window_blend: str,
) -> tuple[list[str], str, str, str, str]:
    """Warnings about automatic corrections; storyboard clears manual window fields."""
    structural_warnings: list[str] = []
    if dit_quant_aligned:
        structural_warnings.append(
            f"主模型是预量化 {Path(checkpoint).name}，已将不匹配的 dit 量化自动纠正为 "
            f"dit={dit_quant_aligned}。"
        )
    if text_quant_aligned:
        structural_warnings.append(
            "H3 主模型使用 INT8 文本编码器，已将 text=w4a8/int4/w4a4/nvfp4 "
            "自动纠正为 text=int8。"
        )
    if ideogram_sampler_forced:
        structural_warnings.append(
            f"Ideogram 4.6 仅支持 euler 采样器，已将 {ideogram_sampler_forced} 自动改为 euler。"
        )
    if ideogram_encoder_ignored:
        structural_warnings.append(
            f"Ideogram 4.6 使用 Qwen3-VL-8B 文本编码器，已忽略 {ideogram_encoder_ignored}，"
            "由引擎自动匹配 8B 编码器。"
        )
    if ideogram_quant_removed:
        structural_warnings.append(
            "Ideogram 4.6 的 dit 量化仅支持 int8 或 bf16，已移除不兼容参数："
            + "、".join(ideogram_quant_removed)
            + "。"
        )
    if is_ideogram and len(references) > 1:
        structural_warnings.append(
            "多参考 Ideogram 编辑已自动关闭 Snapback（--snapback off），"
            "避免把首图背景贴回融合画面。"
        )
    elif is_ideogram and snapback == "on" and references:
        structural_warnings.append(
            "单图局部编辑已省略 --size，自动匹配参考图尺寸以启用像素级背景保持（--snapback on）。"
        )
    if auto_codec_lora:
        structural_warnings.append(
            f"参考编码为 codec，已自动挂载 {auto_codec_lora}（强度 1.0，修饰符 ref）。"
        )
    elif ref_tokens.startswith("codec") and not preset and not any(
        "codecopsd" in Path(item["path"]).name.lower() for item in loras
    ):
        structural_warnings.append(
            "参考编码为 codec，但未找到 CodecOPSD LoRA；请安装 codecopsd_*.safetensors 到 loras 目录。"
        )
    if preview_mode == "off":
        structural_warnings.append(
            "已关闭采样预览（--preview off）：实时画面与 HUD 进度将不可用。"
        )
    if video_swap:
        if h3_ref2va_swap:
            if auto_swap_lora:
                structural_warnings.append(
                    f"H3 Ref2VA 换人已自动挂载 {auto_swap_lora}（6 步加速）。"
                )
            elif not loras and preset != "anyflow2-ref2va":
                structural_warnings.append(
                    "H3 Ref2VA 换人没有 Pika 6 步 LoRA；建议安装 "
                    f"{H3_REF2VA_SWAP_LORA} 并使用 6 步 Pika 参数。"
                )
        megapixels = width * height / 1_000_000
        if megapixels > CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS * 1.3:
            structural_warnings.append(
                f"当前换人输出约 {megapixels:.2f} MP，高于推荐的 "
                f"{CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS:.2f} MP；"
                "首测建议降低到 0.57 MP 附近。"
            )
    if storyboard:
        if window_frames not in {"", "0"} or window_overlap not in {"", "0"}:
            structural_warnings.append(
                "故事板由 Tela 按分镜逐段渲染，已忽略手动窗口帧数/重叠设置。"
            )
        window_frames = ""
        window_overlap = ""
        window_rope = ""
        window_blend = ""
    return structural_warnings, window_frames, window_overlap, window_rope, window_blend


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
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    mode = str(payload.get("mode") or "").lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        raise ApiError("未知生成模式。")
    workflow = str(payload.get("workflow") or "").strip().lower()
    video_swap = workflow == "character"

    storyboard = _normalize_storyboard(payload.get("storyboard") or payload.get("shots"))
    if storyboard and mode == "image":
        raise ApiError("H3-Image 模式不支持故事板分镜。")
    if storyboard and video_swap:
        raise ApiError("视频换人暂不支持故事板分镜，请改用单段参考视频。")

    placeholder_removed = 0
    for shot in storyboard:
        shot["prompt"], removed = strip_prompt_placeholder_labels(shot["prompt"])
        placeholder_removed += removed

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt and storyboard:
        prompt = " || ".join(str(shot["prompt"]) for shot in storyboard)
    prompt, removed = strip_prompt_placeholder_labels(prompt)
    placeholder_removed += removed
    if not prompt:
        raise ApiError("请填写正向提示词，不能只保留【…】占位标签。")
    if len(prompt) > 20000:
        raise ApiError("提示词过长，请控制在 20000 字以内。")
    negative_prompt = str(payload.get("negative_prompt") or "").strip()
    negative_prompt, removed = strip_prompt_placeholder_labels(negative_prompt)
    placeholder_removed += removed
    if len(negative_prompt) > 10000:
        raise ApiError("负向提示词过长。")
    watermark = _parse_watermark_options(
        payload,
        "image" if mode == "image" else "video",
    )
    chained_upscale = _parse_chained_upscale(payload.get("chained_upscale"), settings)
    if chained_upscale and not supports_flag(capabilities, "--upscaler"):
        raise ApiError(
            "当前 Tela 不支持 --upscaler，无法执行第二阶段超分；请升级 Tela 或关闭两阶段超分。",
            409,
        )

    checkpoint, preset, is_ideogram, h3_ref2va_swap = _resolve_render_checkpoint(
        payload, settings, mode, workflow
    )

    try:
        width = int(payload.get("width") or 0)
        height = int(payload.get("height") or 0)
    except (TypeError, ValueError) as error:
        raise ApiError("输出分辨率无效。") from error
    size_alignment = 16 if is_ideogram else 32
    if (
        width < 64
        or height < 64
        or width > 16384
        or height > 16384
        or width % size_alignment
        or height % size_alignment
    ):
        raise ApiError(
            f"输出宽高必须是 {size_alignment} 的倍数，且位于 64 到 16384 之间。"
        )

    try:
        frames = int(payload.get("frames") or 1)
        default_steps = _default_render_steps(mode, is_ideogram)
        steps = int(payload.get("steps") or default_steps)
        cfg = float(payload.get("cfg") if payload.get("cfg") is not None else 1.0)
        seed = int(payload.get("seed") if payload.get("seed") is not None else -1)
    except (TypeError, ValueError) as error:
        raise ApiError("帧数、步数、CFG 或种子格式无效。") from error
    if (
        storyboard
        and abs(cfg - 1.0) < 1e-9
        and storyboard[0].get("cfg") is not None
    ):
        cfg = float(storyboard[0]["cfg"])
    if mode == "image":
        frames = 1
    elif storyboard:
        storyboard_frames = sum(int(shot["frames"]) for shot in storyboard)
        if frames != storyboard_frames:
            frames = storyboard_frames
    else:
        frames = align_frames_up(frames)
    if frames > 5000:
        raise ApiError("帧数过大，请控制在 5000 帧以内。")
    if steps < 1 or steps > 200:
        raise ApiError("采样步数应在 1 到 200 之间。")
    if cfg < 0 or cfg > 20:
        raise ApiError("CFG 应在 0 到 20 之间。")
    if seed < -1 or seed > 4294967295:
        raise ApiError("种子应为 -1 或 0 到 4294967295。")
    # 故事板每镜自带 cfg / prompt_neg（写入 storyboard.json），不能用顶层负向提示词
    # 去套每镜；这里按镜校验，顶层校验只覆盖单次渲染。
    if storyboard:
        for index, shot in enumerate(storyboard, 1):
            shot_cfg = shot.get("cfg", cfg)
            if shot_cfg > 1.0 and not shot.get("prompt_neg") and not negative_prompt:
                raise ApiError(
                    f"第 {index} 镜 CFG 大于 1.0 时必须填写该镜负向提示词（Tela 要求）。"
                )
    elif cfg > 1.0 and not negative_prompt:
        raise ApiError("CFG 大于 1.0 时必须填写负向提示词（Tela 要求）。")

    auto_schedule_request = payload.get("auto_schedule")
    if auto_schedule_request is None:
        checkpoint_name = Path(checkpoint).name.lower() if checkpoint else ""
        auto_schedule = (
            mode == "image"
            and not is_ideogram
            and steps == H3_IMAGE_DEFAULT_STEPS
            and not preset
            and "image" in checkpoint_name
        )
    else:
        auto_schedule = (
            bool(auto_schedule_request)
            and mode == "image"
            and not is_ideogram
            and steps == H3_IMAGE_DEFAULT_STEPS
        )

    sampler = str(
        payload.get("sampler")
        or (IDEOGRAM_DEFAULT_SAMPLER if is_ideogram else "lcm")
    )
    if sampler not in SAMPLERS:
        raise ApiError("不支持该采样器。")
    ideogram_sampler_forced = ""
    if is_ideogram and sampler != IDEOGRAM_DEFAULT_SAMPLER:
        ideogram_sampler_forced = sampler
        sampler = IDEOGRAM_DEFAULT_SAMPLER
    if is_ideogram:
        if cfg > 1.0:
            raise ApiError("Ideogram 4.6 是 CFG-free 模型，请将 CFG 设为 1.0。")
        if negative_prompt:
            raise ApiError("Ideogram 4.6 是 CFG-free 模型，不支持负向提示词，请清空。")
        if preset and engine_preset_family(preset) != "ideogram4":
            raise ApiError(
                "Ideogram 4.6 只支持引擎自带的 ideogram4.6 预设，"
                "H3 预设（default / anyflow2-* / viggle-remake）不适用，请清空或改用 ideogram4.6。"
            )
    spark = bool(payload.get("spark", True))
    spark_tau = _parse_spark_tau(payload.get("spark_tau"))
    spark_warmup = _parse_spark_warmup(payload.get("spark_warmup"))
    spark_min_rows = _parse_spark_min_rows(payload.get("spark_min_rows"))
    spark_topk = _parse_spark_topk(payload.get("spark_topk"))
    color_match = _parse_color_match(payload.get("color_match"))
    if color_match and mode != "image":
        raise ApiError("色彩匹配仅支持图片创作（image）模式。")
    audio_mode = str(payload.get("audio") or "generate")
    if audio_mode not in {"generate", "forced", "none"}:
        raise ApiError("音频模式无效。")
    audio_file = _parse_audio_file(payload.get("audio_file"))
    if audio_file and audio_mode == "none":
        raise ApiError("音频模式为 none 时不能同时指定自定义音频文件。")
    audio = audio_file or audio_mode

    references, snapback, refmods = _resolve_render_references(
        payload, mode, video_swap, is_ideogram
    )
    keep_raw_prompt_raw = payload.get("keep_raw_prompt")
    keep_raw_prompt = (
        True
        if keep_raw_prompt_raw is None
        else _payload_bool(keep_raw_prompt_raw, default=False)
    )
    prompt_augmented = False
    if not storyboard:
        prompt, prompt_augmented = _maybe_augment_prompt(
            prompt,
            mode=mode,
            references=references,
            keep_raw_prompt=keep_raw_prompt,
        )

    first_frame = ""
    last_frame = ""
    if mode == "fl2va":
        for field in ("first_frame", "last_frame"):
            value = str(payload.get(field) or "").strip()
            if value:
                path = Path(value)
                if not path.is_file():
                    raise ApiError(f"找不到关键帧图片：{path}")
                if field == "first_frame":
                    first_frame = str(path.resolve())
                else:
                    last_frame = str(path.resolve())
        if not first_frame and not last_frame:
            raise ApiError("FL2VA 模式至少需要首帧或尾帧图片。")

    loras, auto_swap_lora = _resolve_render_loras(
        payload, settings, checkpoint, h3_ref2va_swap, preset
    )

    text_encoder = str(payload.get("text_encoder") or "").strip()
    if text_encoder:
        encoder_path = Path(text_encoder)
        if not encoder_path.exists():
            raise ApiError(f"找不到文本编码器：{text_encoder}")
        text_encoder = str(encoder_path.resolve())
    ideogram_encoder_ignored = ""
    if is_ideogram and text_encoder and "32b" in Path(text_encoder).name.lower():
        ideogram_encoder_ignored = Path(text_encoder).name
        text_encoder = ""

    image_vae = str(payload.get("image_vae") or "").strip()
    if image_vae:
        vae_path = Path(image_vae)
        if not vae_path.is_file():
            raise ApiError(f"找不到图像 VAE：{image_vae}")
        image_vae = str(vae_path.resolve())
    video_vae = _parse_vae_path(payload.get("video_vae"), "视频 VAE")
    video_vae_decode = _parse_vae_path(payload.get("video_vae_decode"), "视频解码 VAE")
    audio_vae = _parse_vae_path(payload.get("audio_vae"), "音频 VAE")

    pins = _parse_pins(payload.get("pins"))
    keyframe_until = _parse_keyframe_until(payload.get("keyframe_until"))
    knots = _parse_knots(payload.get("knots"))
    shift = _parse_shift(payload.get("shift"))

    upscaler = str(payload.get("upscaler") or "").strip()
    if upscaler and upscaler.lower() not in {"off", "none"}:
        upscaler = _normalize_upscaler_spec(
            upscaler,
            Path(settings["models_dir"]),
            allow_off=True,
        )
    latent_upscaler, latent_upscaler_meta = build_latent_upscaler_spec(
        payload,
        Path(settings["models_dir"]),
        steps=steps,
        knots=knots,
    )

    canvas = _resolve_file_payload(payload.get("canvas"), "画布素材")
    mask = build_mask_spec(payload)
    denoise = _parse_denoise(payload.get("denoise"))
    diff_diffusion = _normalize_choice(payload.get("diff_diffusion"), {"auto", "on", "off"})
    facefix = bool(payload.get("facefix"))

    if facefix and not (canvas and mask):
        raise ApiError("人脸修复需要同时提供画布与遮罩。")
    if denoise is not None and denoise < 1 and not canvas:
        raise ApiError("局部重绘需要在画布上进行，请先提供画布素材。")

    controlnet = build_controlnet_spec(payload, Path(settings["models_dir"]))
    control = _resolve_file_payload(
        payload.get("control") or payload.get("control_media"), "控制素材"
    )

    guidance = _parse_guidance(payload.get("guidance"))
    slg = _parse_slg(payload.get("slg"))
    spectral = _parse_spectral(payload.get("spectral"))
    dials = _parse_repeatable(payload.get("dials"), "方向调节")

    quants = _parse_quant(payload.get("quant"))
    quants, dit_quant_aligned = _align_h3_dit_quant(quants, checkpoint)
    quants, text_quant_aligned = _align_h3_text_quant(
        quants, checkpoint, text_encoder
    )
    ideogram_quant_removed: list[str] = []
    if is_ideogram and quants:
        quants, ideogram_quant_removed = _ideogram_quant_filter(quants)
    crf = _parse_crf(payload.get("crf"))
    pix_fmt = _parse_pix_fmt(payload.get("pix_fmt"))
    video_codec = _parse_video_codec(payload.get("video_codec"))
    video_preset = _parse_video_preset(payload.get("video_preset"))
    preview_mode = _parse_preview_mode(payload.get("preview"))
    remake = _parse_onoff(payload.get("remake"))
    if remake == "on" and not video_swap:
        raise ApiError("Viggle Remake（--remake on）仅支持「视频换人」工作流。")
    step_cache = _parse_step_cache(payload.get("step_cache"))
    metadata, metadata_warning = _resolve_metadata_mode(
        _parse_metadata(payload.get("metadata")),
        mode=mode,
        prompt=prompt,
        negative_prompt=negative_prompt,
        storyboard=storyboard,
        capabilities=capabilities,
    )
    name_template = str(payload.get("name") or "").strip()
    ref_tokens = _parse_ref_tokens(payload.get("ref_tokens"))
    auto_codec_lora = ""
    if ref_tokens.startswith("codec") and not preset and not is_ideogram:
        has_codec_lora = any(
            "codecopsd" in Path(item["path"]).name.lower() for item in loras
        )
        if not has_codec_lora:
            codec_lora = _find_codecopsd_lora(Path(settings["models_dir"]))
            if codec_lora:
                loras.append(
                    {"path": codec_lora, "strength": 1.0, "modifier": "ref"}
                )
                auto_codec_lora = Path(codec_lora).name
    ref_mask = _parse_ref_mask(payload.get("ref_mask"))
    ref_vlm_drop = _parse_onoff(payload.get("ref_vlm_drop"))
    ref_cache = _parse_ref_cache(payload.get("ref_cache"))
    window_frames = _parse_window_number(payload.get("window_frames"), "窗口帧数")
    window_overlap = _parse_window_number(payload.get("window_overlap"), "窗口重叠")
    window_rope = _parse_window_rope(payload.get("window_rope"))
    window_blend = _parse_window_blend(payload.get("window_blend"))
    cuda_graph = _parse_onoff(payload.get("cuda_graph"))
    swiglu = _parse_onoff(payload.get("swiglu_quant"))
    spark_reblock = _parse_onoff(payload.get("spark_reblock_reuse"))
    gpu_limit = _parse_gpu_limit(payload.get("gpu_limit"))
    qkv_chunk = _parse_qkv_chunk(payload.get("qkv_chunk"))
    preload_codecs = _parse_onoff(payload.get("preload_codecs"))
    refiner_residency = str(payload.get("refiner_residency") or "").strip().lower()
    if refiner_residency and refiner_residency not in {"auto", "host"}:
        raise ApiError("Refiner 驻留仅支持 auto 或 host。")
    dub = _resolve_file_payload(payload.get("dub"), "配音视频")
    extend_clip = _parse_extend_clip(payload.get("extend_clip"))
    extend_frames = _parse_nonnegative_int(payload.get("extend_frames"), "续写帧数")
    extend_at_raw = payload.get("extend_at")
    extend_at = (
        _parse_nonnegative_int(extend_at_raw, "续写衔接帧")
        if extend_at_raw not in (None, "")
        else None
    )
    extend_no_audio = bool(payload.get("extend_no_audio"))
    extend_soft = bool(payload.get("extend_soft"))
    if extend_clip and mode == "image":
        raise ApiError("H3-Image 模式不支持视频续写。")
    if extend_clip and storyboard:
        raise ApiError("故事板分镜与视频续写暂不支持同时使用，请二选一。")
    if extend_clip and dub:
        raise ApiError("视频续写与配音视频不能同时使用。")
    if extend_clip and canvas and not extend_soft:
        raise ApiError("视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。")
    if not extend_clip and any(
        (extend_frames > 0, extend_at is not None, extend_no_audio, extend_soft)
    ):
        raise ApiError("已填写续写选项，但还没有选择前续视频。")
    plato_key = _parse_required_path(payload.get("plato_key"), "Plato 密钥")
    dwd_adapter = _parse_required_path(payload.get("dwd_adapter"), "DWD 适配器")

    # --- Reproducibility / latent handoff / fine sampling chain ---
    (
        from_path,
        request_path,
        save_request,
        decode,
        stop_after_step,
        stop_preview,
        resume_step,
        save_dtype,
        step_cache_thresh,
        step_cache_alpha,
        reuse,
        reuse_blocks,
        reuse_anchor,
        reuse_schedule,
        prefix_noise_aug,
        strict_fastpath,
        guides,
    ) = _resolve_repro_flags(payload)

    dual_info, dual_conflicts = _resolve_dual_pass(
        payload,
        mode=mode,
        storyboard_active=bool(storyboard),
        frames=frames,
        canvas=canvas,
        mask=mask,
        denoise=denoise,
        facefix=facefix,
        dub=dub,
        remake=remake,
        dwd_adapter=dwd_adapter,
        latent_upscaler=latent_upscaler,
        spectral=spectral,
        steps=steps,
        knots=knots,
        window_frames=window_frames,
        window_overlap=window_overlap,
        decode=decode,
        stop_after_step=stop_after_step,
        stop_preview=stop_preview,
        resume_step=resume_step,
        from_path=from_path,
        request_path=request_path,
        save_request=save_request,
        capabilities=capabilities,
    )
    dual_errors = [item for item in dual_conflicts if item.get("severity") == "error"]
    if dual_errors:
        raise ApiError(str(dual_errors[0].get("message") or "双采接力参数无效。"))
    dual_active = bool(dual_info.get("active"))
    dual_pass_loras: list[dict[str, Any]] = []
    if dual_active:
        dual_pass_loras = _resolve_dual_pass_loras(dual_info, loras, settings)

    # cli.md Incompatible Flags Matrix — upfront fail-fast guards.
    if from_path and request_path:
        raise ApiError("--from 与 --request 不能同时使用，请二选一。")
    if request_path and save_request:
        raise ApiError("--request 与 --save-request 互斥，请二选一。")
    if (request_path or save_request) and (storyboard or guides):
        raise ApiError("编码请求重放/保存不支持分镜或批量提示词列表。")
    if (request_path or save_request) and window_frames:
        raise ApiError("编码请求重放/保存不支持分窗渲染，请关闭窗口帧数。")
    if stop_preview and not stop_after_step:
        raise ApiError("--stop-preview 需要同时指定 --stop-after-step。")
    if stop_after_step and int(stop_after_step) >= steps:
        raise ApiError("早停步数必须小于总步数。")
    if resume_step and not canvas:
        raise ApiError("--resume-step 需要潜变量 .safetensors 画布（--stop-after-step 产物）。")
    if resume_step and denoise is not None and denoise < 1.0:
        raise ApiError("--resume-step 不支持 --denoise < 1.0。")
    if resume_step and (latent_upscaler or spectral):
        raise ApiError("--resume-step 不支持潜空间超分或 Spectral。")
    if prefix_noise_aug and (dub or canvas or mask or facefix):
        raise ApiError("--prefix-noise-aug 不支持配音、画布、遮罩或人脸修复。")
    if (reuse == "on" or reuse_blocks or reuse_schedule) and controlnet:
        raise ApiError("KV 块复用（--reuse）与 ControlNet 冲突，请关闭其一。")
    if guides and (storyboard or stop_preview):
        raise ApiError("批量提示词列表（--guides）不支持分镜或早停预览。")
    if guides and any(item.get("kind") == "video" for item in references):
        raise ApiError("批量提示词列表（--guides）不支持参考视频。")

    if latent_upscaler:
        _validate_latent_upscaler(
            latent_upscaler,
            mode=mode,
            upscaler=upscaler,
            facefix=facefix,
            spectral=spectral,
            dub=dub,
            extend_clip=extend_clip,
            extend_soft=extend_soft,
            window_frames=window_frames,
            controlnet=controlnet,
            denoise=denoise,
            dwd_adapter=dwd_adapter,
            steps=steps,
            knots=knots,
        )

    (
        structural_warnings,
        window_frames,
        window_overlap,
        window_rope,
        window_blend,
    ) = _build_structural_warnings(
        checkpoint=checkpoint,
        dit_quant_aligned=dit_quant_aligned,
        text_quant_aligned=text_quant_aligned,
        ideogram_sampler_forced=ideogram_sampler_forced,
        ideogram_encoder_ignored=ideogram_encoder_ignored,
        ideogram_quant_removed=ideogram_quant_removed,
        is_ideogram=is_ideogram,
        references=references,
        snapback=snapback,
        auto_codec_lora=auto_codec_lora,
        ref_tokens=ref_tokens,
        preset=preset,
        loras=loras,
        preview_mode=preview_mode,
        video_swap=video_swap,
        h3_ref2va_swap=h3_ref2va_swap,
        auto_swap_lora=auto_swap_lora,
        width=width,
        height=height,
        storyboard=storyboard,
        window_frames=window_frames,
        window_overlap=window_overlap,
        window_rope=window_rope,
        window_blend=window_blend,
    )

    (
        window_frames,
        window_overlap,
        window_rope,
        window_blend,
        long_video_warnings,
    ) = _plan_long_video_windows(
        mode=mode,
        storyboard=storyboard,
        frames=frames,
        prompt=prompt,
        cfg=cfg,
        window_frames=window_frames,
        window_overlap=window_overlap,
        window_rope=window_rope,
        window_blend=window_blend,
        sampler=sampler,
    )

    extra_args = _parse_extra_args(payload.get("extra_args"))
    normalized: dict[str, Any] = {
        "mode": mode,
        "workflow": workflow,
        "swap_pipeline": "ref2va" if h3_ref2va_swap else "",
        "prompt": prompt,
        "negative_prompt": negative_prompt,
        "checkpoint": checkpoint,
        "preset": preset,
        "width": width,
        "height": height,
        "frames": frames,
        "sampler": sampler,
        "steps": steps,
        "cfg": cfg,
        "seed": seed,
        "spark": spark,
        "audio": audio if mode != "image" else "none",
        "audio_mode": audio_mode,
        "audio_file": audio_file,
        "keep_raw_prompt": keep_raw_prompt,
        "color_match": color_match,
        "refs": references,
        "first_frame": first_frame,
        "last_frame": last_frame,
        "loras": loras,
        "text_encoder": text_encoder,
        "image_vae": "" if is_ideogram else (image_vae if mode == "image" else ""),
        "vae": image_vae if is_ideogram else "",
        "ideogram": is_ideogram,
        "snapback": snapback if is_ideogram else "",
        "video_vae": video_vae,
        "video_vae_decode": video_vae_decode,
        "audio_vae": audio_vae,
        "pins": pins,
        "keyframe_until": keyframe_until,
        "knots": knots,
        "shift": shift,
        "upscaler": upscaler,
        "latent_upscaler": latent_upscaler,
        "latent_upscaler_meta": latent_upscaler_meta,
        "dual_pass": dual_info,
        "canvas": canvas,
        "mask": mask,
        "denoise": denoise,
        "diff_diffusion": diff_diffusion,
        "facefix": facefix,
        "controlnet": controlnet,
        "control": control,
        "guidance": guidance,
        "slg": slg,
        "spectral": spectral,
        "dials": dials,
        "refmods": refmods,
        "quant": quants,
        "crf": crf,
        "pix_fmt": pix_fmt,
        "video_codec": video_codec,
        "video_preset": video_preset,
        "preview": preview_mode,
        "remake": remake,
        "step_cache": step_cache,
        "metadata": metadata,
        "name": name_template,
        "ref_tokens": ref_tokens,
        "ref_mask": ref_mask,
        "ref_vlm_drop": ref_vlm_drop,
        "ref_cache": ref_cache,
        "window_frames": window_frames,
        "window_overlap": window_overlap,
        "window_rope": window_rope,
        "window_blend": window_blend,
        "cuda_graph": cuda_graph,
        "swiglu_quant": swiglu,
        "spark_reblock_reuse": spark_reblock,
        "spark_tau": spark_tau,
        "spark_warmup": spark_warmup,
        "spark_min_rows": spark_min_rows,
        "spark_topk": spark_topk,
        "gpu_limit": gpu_limit,
        "qkv_chunk": qkv_chunk,
        "preload_codecs": preload_codecs,
        "refiner_residency": refiner_residency,
        "dub": dub,
        "extend_clip": extend_clip,
        "extend_frames": extend_frames,
        "extend_at": extend_at,
        "extend_no_audio": extend_no_audio,
        "extend_soft": extend_soft,
        "plato_key": plato_key,
        "dwd_adapter": dwd_adapter,
        "from_path": from_path,
        "request_path": request_path,
        "save_request": save_request,
        "decode": decode,
        "stop_after_step": stop_after_step,
        "stop_preview": stop_preview,
        "resume_step": resume_step,
        "save_dtype": save_dtype,
        "step_cache_thresh": step_cache_thresh,
        "step_cache_alpha": step_cache_alpha,
        "reuse": reuse,
        "reuse_blocks": reuse_blocks,
        "reuse_anchor": reuse_anchor,
        "reuse_schedule": reuse_schedule,
        "prefix_noise_aug": prefix_noise_aug,
        "strict_fastpath": strict_fastpath,
        "guides": guides,
        "storyboard": storyboard,
        "storyboard_path": "",
        "auto_schedule": auto_schedule,
        "chained_upscale": chained_upscale,
        "watermark": watermark,
        "watermark_enabled": watermark["enabled"],
        "watermark_text": watermark["text"],
        "watermark_image": watermark["image"],
        "watermark_video": watermark["video"],
        "extra_args": extra_args,
    }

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

    prompt_warnings = _render_prompt_warnings(
        mode=mode,
        prompt=prompt,
        refmods=refmods,
        references=references,
        video_swap=video_swap,
        audio=audio,
        placeholder_removed=placeholder_removed,
    )

    warnings: list[str] = [*structural_warnings, *long_video_warnings, *prompt_warnings]
    if prompt_augmented:
        warnings.append(
            "提示词未包含参考标签，已自动补充 <Picture/Video/Audio n> 开头；"
            "如需保持原文请在高级选项勾选“保留原始提示词”。"
        )
    if color_match and mode == "image" and not _color_match_source(normalized):
        warnings.append("未找到可用于色彩匹配的参考图，色彩匹配不会生效。")
    if metadata_warning:
        warnings.append(metadata_warning)
    if chained_upscale:
        warnings.append(
            "两阶段超分：生成完成后将自动执行第二阶段超分（"
            f"{chained_upscale['upscaler_base']} · x{chained_upscale['scale']}）。"
        )
        chained_chunk = chained_upscale.get("chunking") or {}
        if (
            mode != "image"
            and "relayvsr" in chained_upscale["upscaler"].lower()
            and chained_chunk.get("enabled", True)
            and frames / H3_FPS > float(chained_chunk.get("threshold", CHUNK_DEFAULT_THRESHOLD))
        ):
            warnings.append(
                f"两阶段超分的成片约 {frames / H3_FPS:.1f} 秒，将按 "
                f"{float(chained_chunk.get('seconds', CHUNK_DEFAULT_SECONDS)):g} 秒自动分块超分并拼接。"
            )
    if watermark["applies"]:
        warnings.append(
            f"水印将在 Tela 完成后由 ffmpeg 叠加到右下角：{watermark['text']}"
        )
    if dual_active:
        latent_path = output_path.with_name(
            f"{output_path.stem}{DUAL_PASS_LATENT_SUFFIX}"
        )
        split_step = int(dual_info["split_step"])
        p1_norm = dict(normalized)
        p1_norm.update(
            {
                "sampler": sampler,
                "spark": spark,
                "loras": loras,
                "upscaler": "",
                "canvas": "",
                "stop_after_step": str(split_step),
                "stop_preview": "",
                "resume_step": "",
                "denoise": None,
            }
        )
        p2_spark = spark
        if dual_info.get("spark_mode") == "on":
            p2_spark = True
        elif dual_info.get("spark_mode") == "off":
            p2_spark = False
        p2_norm = dict(normalized)
        p2_norm.update(
            {
                "sampler": dual_info.get("sampler") or sampler,
                "spark": p2_spark,
                "loras": dual_pass_loras,
                "upscaler": upscaler,
                "canvas": str(latent_path),
                "stop_after_step": "",
                "stop_preview": "",
                "resume_step": str(split_step),
                "denoise": 1.0,
            }
        )
        # Pass 1 dumps the step-k latent; pass 2 resumes from it at full size.
        command = _assemble_render_command(
            tela, p1_norm, capabilities, warnings, settings, h3_ref2va_swap, latent_path
        )
        command.extend(["-o", str(latent_path)])
        dual_command = _assemble_render_command(
            tela, p2_norm, capabilities, warnings, settings, h3_ref2va_swap, output_path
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
        sampler_text = dual_info.get("sampler") or sampler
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
            tela, normalized, capabilities, warnings, settings, h3_ref2va_swap, output_path
        )
        command.extend(["-o", str(output_path)])
    normalized["warnings"] = list(dict.fromkeys(warnings))
    metrics = estimate_render_metrics(normalized)
    normalized["estimate"] = metrics
    normalized["estimated_vram_gb"] = metrics["estimated_vram_gb"]
    normalized["estimated_seconds"] = metrics["estimated_seconds"]
    normalized["window_count"] = metrics["windows"]
    return command, normalized

def _is_prequantized_checkpoint(path: str) -> bool:
    name = Path(path).name.lower()
    return any(token in name for token in ("int4", "w4a4", "nvfp4"))

def _preset_has_fold_lora(preset: str, settings: dict[str, Any]) -> bool:
    """Whether a preset pins a :fold LoRA (incompatible with pre-quantized INT4/NVFP4)."""
    if not preset:
        return False
    for item in parse_presets(settings):
        if item.get("name") != preset:
            continue
        raw = str(item.get("values", {}).get("lora") or "").strip()
        if raw.lower() in {"", "none", "off"}:
            return False
        # preset 里的 lora 形如 file.safetensors:1.0:fold；第三段是 modifier。
        parts = raw.split(":")
        modifier = parts[-1].strip().lower() if len(parts) >= 3 else ""
        # 无显式 modifier 时 tela 默认 fold；显式 :fold 也是 fold。
        return modifier in {"", "fold"}
    return False

def _precheck_conflict(
    code: str,
    severity: str,
    message: str,
    fix_label: str = "",
    fix_patch: dict[str, Any] | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {"code": code, "severity": severity, "message": message}
    if fix_label and fix_patch:
        item["fix_label"] = fix_label
        item["fix_patch"] = dict(fix_patch)
    return item

def _precheck_float(value: Any, default: float | None = None) -> float | None:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default

def _precheck_clean(value: Any) -> str:
    text = str(value or "").strip()
    return "" if text.lower() in {"off", "none"} else text

def _default_render_steps(mode: str, is_ideogram: bool) -> int:
    """Default sampling steps shared by precheck and command building."""
    if is_ideogram:
        return IDEOGRAM_DEFAULT_STEPS
    return H3_IMAGE_DEFAULT_STEPS if mode == "image" else 1


def _ideogram_quant_filter(quants: list[str]) -> tuple[list[str], list[str]]:
    """Ideogram 4.6 only accepts int8/bf16 DiT quantisation; drop the rest."""
    kept: list[str] = []
    removed: list[str] = []
    for item in quants:
        lowered = item.lower()
        if (
            lowered.startswith("dit=")
            and lowered.partition("=")[2] not in {"int8", "bf16"}
        ):
            removed.append(item)
            continue
        kept.append(item)
    return kept, removed


def precheck_render_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Collect render conflicts without building the command.

    Returns `{ok, errors, warnings, conflicts}`; each conflict may carry a
    `fix_label` + `fix_patch` (payload-shaped fields) for one-click repair.
    """
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def add(
        severity: str,
        code: str,
        message: str,
        fix_label: str = "",
        fix_patch: dict[str, Any] | None = None,
    ) -> None:
        item = _precheck_conflict(code, severity, message, fix_label, fix_patch)
        (errors if severity == "error" else warnings).append(item)

    mode = str(payload.get("mode") or "").strip().lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        add("error", "mode_invalid", "未知生成模式。")
        return {"ok": False, "errors": errors, "warnings": warnings, "conflicts": list(errors)}

    workflow = str(payload.get("workflow") or "").strip().lower()
    video_swap = workflow == "character"
    raw_storyboard = payload.get("storyboard") or payload.get("shots")
    storyboard_active = isinstance(raw_storyboard, list) and len(raw_storyboard) > 0
    prompt = str(payload.get("prompt") or "").strip()
    negative_prompt = str(payload.get("negative_prompt") or "").strip()
    refs = payload.get("refs") if isinstance(payload.get("refs"), list) else []
    refmods = payload.get("refmods") if isinstance(payload.get("refmods"), list) else []
    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    canvas = str(payload.get("canvas") or "").strip()
    mask = str(payload.get("mask") or "").strip()
    dub = str(payload.get("dub") or "").strip()
    extend_clip = str(payload.get("extend_clip") or "").strip()
    extend_soft = bool(payload.get("extend_soft"))
    facefix = bool(payload.get("facefix"))
    latent_upscaler_raw = str(payload.get("latent_upscaler") or "").strip()
    upscaler_raw = str(payload.get("upscaler") or "").strip()
    spectral = str(payload.get("spectral") or "").strip()
    controlnet = str(payload.get("controlnet") or "").strip()
    dwd_adapter = str(payload.get("dwd_adapter") or "").strip()
    audio = str(payload.get("audio") or "generate").strip().lower()
    try:
        watermark = _parse_watermark_options(
            payload,
            "image" if mode == "image" else "video",
        )
    except ApiError as error:
        add("error", "watermark_invalid", error.message, "关闭水印", {"watermark_enabled": False})
        watermark = {"applies": False, "enabled": False, "text": "", "image": "", "video": ""}
    try:
        chained_upscale = _parse_chained_upscale(payload.get("chained_upscale"), settings)
    except ApiError:
        # 下方 chained 段会重新解析并给出带修复按钮的 chained_upscale_invalid。
        chained_upscale = None
    decode_raw = str(payload.get("decode") or "").strip().lower()

    # --- Mode / media dependencies ---
    if storyboard_active and mode == "image":
        add("error", "storyboard_image", "H3-Image 模式不支持故事板分镜。",
            "关闭故事板", {"storyboard": []})
    if storyboard_active and video_swap:
        add("error", "storyboard_swap", "视频换人暂不支持故事板分镜。",
            "关闭故事板", {"storyboard": []})
    if not storyboard_active and not prompt:
        add("error", "prompt_missing", "请填写正向提示词。")
    if mode == "ref2va" and not refs and not refmods:
        add("error", "ref2va_refs_missing",
            "Ref2VA 至少需要一张参考图、一个视频、一段音频，或一个已烘焙的 RefMod。",
            "切换为文生视频", {"mode": "t2va", "workflow": "text"})
    if (
        mode == "fl2va"
        and not str(payload.get("first_frame") or "").strip()
        and not str(payload.get("last_frame") or "").strip()
    ):
        add("error", "fl2va_frames_missing", "FL2VA 模式至少需要首帧或尾帧图片。",
            "切换为文生视频", {"mode": "t2va", "workflow": "text"})
    if mode == "image" and any(
        isinstance(item, dict) and str(item.get("kind") or "") != "image" for item in refs
    ):
        add("error", "image_refs_invalid", "H3-Image 模式仅接受图片参考素材。")
    if not checkpoint:
        # The compiler itself allows an empty checkpoint (engine defaults /
        # internal retry jobs rely on it); keep it as a prominent warning so
        # precheck and build agree while the UI still blocks via validateCreative.
        add("warning", "checkpoint_missing", "还没有可用的主模型，请先选择主模型。")
    elif video_swap and not _is_character_swap_checkpoint(checkpoint):
        add("error", "swap_model_invalid",
            "视频换人需要使用 H3 Ref2VA（推荐 Singularity）主模型。",
            "清空主模型", {"checkpoint": ""})
    if video_swap:
        video_refs = [
            item for item in refs if isinstance(item, dict) and item.get("kind") == "video"
        ]
        image_refs = [
            item for item in refs if isinstance(item, dict) and item.get("kind") == "image"
        ]
        if not video_refs:
            add("error", "swap_video_missing", "视频换人需要上传一段带表演的参考视频。")
        elif len(video_refs) > 1:
            add("error", "swap_video_multiple", "视频换人一次只能使用一段表演参考视频。")
        if not image_refs and not refmods:
            add("error", "swap_image_missing", "视频换人需要人物参考图或角色 RefMod。")
    if str(payload.get("remake") or "").strip().lower() == "on" and not video_swap:
        add("error", "remake_requires_swap",
            "Viggle Remake（--remake on）仅支持「视频换人」工作流。",
            "关闭 Remake", {"remake": ""})

    # --- Ideogram 4.6 (CFG-free Euler image model) ---
    is_ideogram = is_ideogram_checkpoint(checkpoint)
    if is_ideogram and mode != "image":
        add("error", "ideogram_mode_invalid",
            "Ideogram 4.6 仅支持「图片创作」模式。",
            "切换为图片创作", {"mode": "image", "workflow": "image"})
    if is_ideogram:
        if preset and engine_preset_family(preset) != "ideogram4":
            add("error", "ideogram_preset_unsupported",
                "Ideogram 4.6 只支持引擎自带的 ideogram4.6 预设，H3 预设不适用。",
                "清除预设", {"preset": ""})
        if negative_prompt:
            add("error", "ideogram_negative_prompt",
                "Ideogram 4.6 是 CFG-free 模型，不支持负向提示词，请清空。",
                "清空负向提示词", {"negative_prompt": ""})
        cfg_pre = _precheck_float(payload.get("cfg"), 1.0)
        if cfg_pre is not None and cfg_pre > 1.0:
            add("error", "ideogram_cfg_gt1",
                "Ideogram 4.6 是 CFG-free 模型，CFG 必须为 1.0。",
                "将 CFG 设为 1.0", {"cfg": 1.0, "guidance": "", "slg": ""})
        sampler_pre = str(payload.get("sampler") or "").strip().lower()
        if sampler_pre and sampler_pre != "euler":
            add("warning", "ideogram_sampler_euler",
                "Ideogram 4.6 仅支持 euler 采样器，将自动改为 euler。",
                "切换为 euler", {"sampler": "euler"})
        quant_pre = payload.get("quant") or []
        if isinstance(quant_pre, (list, tuple)):
            _kept_quants, removed_quants = _ideogram_quant_filter([str(item) for item in quant_pre])
            if removed_quants:
                add("warning", "ideogram_dit_quant",
                    "Ideogram 4.6 的 dit 量化仅支持 int8 或 bf16，不兼容项将被移除。",
                    "清空量化参数", {"quant": []})

    # --- Numeric ranges ---
    steps_raw = payload.get("steps")
    try:
        steps_value = (
            int(steps_raw) if steps_raw not in (None, "")
            else _default_render_steps(mode, is_ideogram)
        )
    except (TypeError, ValueError):
        steps_value = 1
    cfg = _precheck_float(payload.get("cfg"), 1.0)
    if cfg is None:
        cfg = 1.0
    if steps_value < 1 or steps_value > 200:
        add("error", "steps_range", "采样步数应在 1 到 200 之间。")
    if cfg < 0 or cfg > 20:
        add("error", "cfg_range", "CFG 应在 0 到 20 之间。")
    if cfg > 1.0 and not storyboard_active and not negative_prompt:
        add("error", "cfg_requires_negative",
            "CFG 大于 1.0 时必须填写负向提示词（Tela 要求）。",
            "将 CFG 设为 1.0", {"cfg": 1.0, "guidance": "", "slg": ""})

    # --- Long video windowing ---
    try:
        frames_value = int(payload.get("frames") or 1)
    except (TypeError, ValueError):
        frames_value = 1
    if mode == "image":
        frames_value = 1
    long_video = (
        mode != "image"
        and not storyboard_active
        and frames_value > H3_MAX_SINGLE_PASS_FRAMES
    )
    if long_video:
        beat_count = count_prompt_window_beats(prompt)
        if beat_count < 2:
            add("error", "long_video_beats_missing",
                f"视频约 {frames_value / H3_FPS:.1f} 秒，超过约 22 秒单次稳定上限；"
                f"请在正向提示词中用 || 拆成至少 2 段（建议约 {recommend_long_video_beats(frames_value)} 段）。")
        if cfg > 1:
            add("error", "long_video_cfg_gt1", "长视频分窗模式不支持 CFG > 1.0。",
                "将 CFG 设为 1.0", {"cfg": 1})
        raw_frames = str(payload.get("window_frames") or "").strip()
        raw_overlap = str(payload.get("window_overlap") or "").strip()
        frames_auto = raw_frames in {"", "0"}
        overlap_auto = raw_overlap in {"", "0"}
        if frames_auto != overlap_auto:
            add("error", "window_half_filled",
                "长视频自动分窗需要将窗口帧数与窗口重叠同时留空，或同时填写手动值。",
                "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
        else:
            try:
                window_frames_value = int(raw_frames) if raw_frames else 0
                window_overlap_value = int(raw_overlap) if raw_overlap else 0
            except ValueError:
                window_frames_value, window_overlap_value = 0, 0
            if window_frames_value and window_overlap_value >= window_frames_value:
                add("error", "window_overlap_too_big", "窗口重叠必须小于窗口帧数。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
            elif window_frames_value > H3_MAX_SINGLE_PASS_FRAMES:
                add("error", "window_frames_too_big",
                    f"单个窗口不能超过约 22 秒（{H3_MAX_SINGLE_PASS_FRAMES} 帧）。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})

    # --- Local edit / facefix ---
    denoise = _precheck_float(payload.get("denoise"), None)
    if denoise is not None and denoise < 1 and not canvas:
        add("error", "denoise_needs_canvas", "局部重绘需要在画布上进行，请先提供画布素材。",
            "清除重绘强度", {"denoise": ""})
    if facefix and not (canvas and mask):
        add("error", "facefix_needs_canvas_mask", "人脸修复需要同时提供画布与遮罩。",
            "关闭人脸修复", {"facefix": False})

    # --- Extend / dub ---
    if extend_clip and storyboard_active:
        add("error", "extend_storyboard", "故事板分镜与视频续写暂不支持同时使用，请二选一。",
            "清除续写视频", {"extend_clip": ""})
    if extend_clip and dub:
        add("error", "extend_dub", "视频续写与配音视频不能同时使用。",
            "清除续写视频", {"extend_clip": ""})
    if extend_clip and canvas and not extend_soft:
        add("error", "extend_canvas_soft",
            "视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。",
            "开启续写软引导", {"extend_soft": True})
    if not extend_clip and (
        str(payload.get("extend_frames") or "").strip()
        or payload.get("extend_at") not in (None, "")
        or payload.get("extend_no_audio")
        or extend_soft
    ):
        add("error", "extend_options_without_clip", "已填写续写选项，但还没有选择前续视频。",
            "清空续写选项",
            {"extend_frames": "", "extend_at": None, "extend_no_audio": False, "extend_soft": False})
    if workflow == "dub" and not dub:
        add("error", "dub_missing", "配音重制需要先上传源视频。")

    # --- Format checks ---
    for field, parser, label in (
        ("pins", _parse_pins, "关键帧固定"),
        ("knots", _parse_knots, "关键帧间隔"),
        ("shift", _parse_shift, "偏移校正"),
        ("video_preset", _parse_video_preset, "视频编码预设"),
        ("preview", _parse_preview_mode, "采样预览"),
        ("spark_tau", _parse_spark_tau, "Spark tau"),
        ("spark_warmup", _parse_spark_warmup, "Spark 预热比例"),
        ("spark_min_rows", _parse_spark_min_rows, "Spark 最小稀疏行数"),
        ("spark_topk", _parse_spark_topk, "Spark topk"),
        ("color_match", _parse_color_match, "色彩匹配"),
        ("audio_file", lambda value: _parse_audio_file(value, check_files=False), "自定义音频"),
    ):
        raw = payload.get(field)
        if raw in (None, ""):
            continue
        try:
            parser(raw)
        except ApiError as error:
            add("error", f"{field}_invalid", error.message, f"清除{label}", {field: ""})

    # --- P1 structured options / batch output ---
    if str(payload.get("mask") or "").strip():
        try:
            build_mask_spec(payload, check_files=False)
        except ApiError as error:
            add("error", "mask_invalid", error.message,
                "清除遮罩修饰符", {"mask_invert": False, "mask_grow": "", "mask_feather": ""})
    if controlnet:
        try:
            build_controlnet_spec(payload, Path(settings["models_dir"]), check_files=False)
        except ApiError as error:
            add("error", "controlnet_invalid", error.message,
                "关闭 ControlNet",
                {"controlnet": "", "controlnet_strength": "", "controlnet_start": "", "controlnet_end": ""})
    if str(payload.get("audio_file") or "").strip() and audio == "none":
        add("error", "audio_file_mode_conflict",
            "音频模式为 none 时不能同时指定自定义音频文件。",
            "清除自定义音频", {"audio_file": ""})
    color_match_pre = _precheck_clean(payload.get("color_match")).lower()
    if color_match_pre in {"reinhard", "mean"} and mode != "image":
        add("error", "color_match_image_only",
            "色彩匹配仅支持图片创作（image）模式。",
            "关闭色彩匹配", {"color_match": ""})
    batch_count_raw = payload.get("batch_count")
    if batch_count_raw not in (None, ""):
        try:
            batch_count_num = int(str(batch_count_raw).strip())
        except (TypeError, ValueError):
            batch_count_num = 0
        if batch_count_num < BATCH_COUNT_MIN or batch_count_num > BATCH_COUNT_MAX:
            add("error", "batch_count_invalid",
                f"批量出片数量应在 {BATCH_COUNT_MIN} 到 {BATCH_COUNT_MAX} 之间。",
                "设为 1 张", {"batch_count": BATCH_COUNT_MIN})
    batch_mode_pre = str(payload.get("batch_seed_mode") or "random").strip().lower()
    if batch_mode_pre not in BATCH_SEED_MODES:
        add("error", "batch_seed_mode_invalid",
            "批量种子模式仅支持 random、increment 或 same。",
            "恢复随机种子", {"batch_seed_mode": "random"})
    elif batch_mode_pre == "increment":
        try:
            batch_base_seed = int(
                payload.get("seed") if payload.get("seed") is not None else -1
            )
        except (TypeError, ValueError):
            batch_base_seed = -1
        try:
            batch_count_pre = int(str(payload.get("batch_count") or 1).strip())
        except (TypeError, ValueError):
            batch_count_pre = 1
        if (
            batch_base_seed >= 0
            and batch_count_pre > 1
            and batch_base_seed + batch_count_pre - 1 > 4294967295
        ):
            add("error", "batch_seed_overflow",
                "批量递增种子超出上限（最大 4294967295），请降低起始种子或批量数量。",
                "恢复随机种子", {"batch_seed_mode": "random"})
    try:
        lora_mode_pre = _parse_lora_mode(payload.get("lora_mode"))
    except ApiError as error:
        add("error", "lora_mode_invalid", error.message,
            "恢复自动", {"lora_mode": ""})
        lora_mode_pre = ""
    try:
        _extra_lora_entries(payload, lora_mode_pre)
    except ApiError as error:
        add("error", "extra_loras_invalid", error.message,
            "清空附加 LoRA", {"lora2": "", "lora2_strength": "", "extra_loras": []})

    # --- Reproducibility / latent handoff / fine sampling guards ---
    from_pre = _precheck_clean(payload.get("from_path"))
    request_pre = _precheck_clean(payload.get("request_path"))
    save_request_pre = _precheck_clean(payload.get("save_request"))
    decode_pre = _precheck_clean(payload.get("decode"))
    stop_after_pre = _precheck_clean(payload.get("stop_after_step"))
    stop_preview_pre = _precheck_clean(payload.get("stop_preview"))
    resume_pre = _precheck_clean(payload.get("resume_step"))
    reuse_pre = _precheck_clean(payload.get("reuse"))
    reuse_blocks_pre = _precheck_clean(payload.get("reuse_blocks"))
    reuse_schedule_pre = _precheck_clean(payload.get("reuse_schedule"))
    prefix_aug_pre = _precheck_clean(payload.get("prefix_noise_aug"))
    guides_pre = _precheck_clean(payload.get("guides"))
    if from_pre and request_pre:
        add("error", "replay_mutex", "--from 与 --request 不能同时使用，请二选一。",
            "清除编码请求", {"request_path": ""})
    if request_pre and save_request_pre:
        add("error", "request_save_mutex", "--request 与 --save-request 互斥，请二选一。",
            "清除保存请求", {"save_request": ""})
    if (request_pre or save_request_pre) and (
        storyboard_active or str(payload.get("window_frames") or "").strip() not in {"", "0"}
    ):
        add("error", "request_window_or_shots",
            "编码请求重放/保存不支持分镜或分窗渲染，请关闭相关选项。")
    if stop_preview_pre and not stop_after_pre:
        add("error", "stop_preview_needs_step",
            "--stop-preview 需要同时指定 --stop-after-step。",
            "清除预览路径", {"stop_preview": ""})
    try:
        stop_after_num = int(stop_after_pre) if stop_after_pre else 0
    except ValueError:
        stop_after_num = 0
    if stop_after_num and stop_after_num >= steps_value:
        add("error", "stop_after_step_range", "早停步数必须小于总步数。",
            "清除早停步数", {"stop_after_step": "", "stop_preview": ""})
    if resume_pre and not canvas:
        add("error", "resume_step_needs_canvas",
            "--resume-step 需要潜变量 .safetensors 画布（--stop-after-step 产物）。",
            "清除续跑步数", {"resume_step": ""})
    if resume_pre and latent_upscaler_raw.lower() not in {"", "off", "none"}:
        add("error", "resume_step_latent_upscaler",
            "--resume-step 不支持潜空间超分。",
            "清除续跑步数", {"resume_step": ""})
    if decode_raw == "off" and (watermark["applies"] or bool(chained_upscale)):
        add("error", "decode_off_postprocess",
            "--decode off 输出原始潜变量 .safetensors，无法叠加水印或执行第二阶段超分。",
            "关闭水印与两阶段超分",
            {"chained_upscale": {"enabled": False}, "watermark": {"enabled": False}})
    if prefix_aug_pre and (dub or canvas or mask or facefix):
        add("error", "prefix_aug_conflict",
            "--prefix-noise-aug 不支持配音、画布、遮罩或人脸修复。",
            "清除前缀噪声增强", {"prefix_noise_aug": ""})
    if (reuse_pre == "on" or reuse_blocks_pre or reuse_schedule_pre) and controlnet:
        add("error", "reuse_controlnet_conflict",
            "KV 块复用与 ControlNet 冲突，请关闭其一。",
            "清除 KV 复用",
            {"reuse": "", "reuse_blocks": "", "reuse_anchor": "", "reuse_schedule": ""})
    if guides_pre and (storyboard_active or stop_preview_pre):
        add("error", "guides_conflict",
            "批量提示词列表（--guides）不支持分镜或早停预览。",
            "清除提示词列表", {"guides": ""})
    for field, parser, label in (
        ("decode", _parse_decode, "潜变量解码开关"),
        ("save_dtype", _parse_save_dtype, "潜变量保存精度"),
        ("stop_after_step", lambda v: _parse_step_number(v, "早停步数"), "早停步数"),
        ("resume_step", lambda v: _parse_step_number(v, "续跑步数"), "续跑步数"),
        ("step_cache_thresh", lambda v: _parse_float_in_range(v, "Step Cache 阈值", 0.0001, 100.0), "Step Cache 阈值"),
        ("step_cache_alpha", lambda v: _parse_float_in_range(v, "Step Cache 外推系数", -1.0, 2.0), "Step Cache 外推系数"),
        ("prefix_noise_aug", lambda v: _parse_float_in_range(v, "前缀噪声增强", 0.0, 0.5), "前缀噪声增强"),
        ("reuse_schedule", _parse_reuse_schedule, "KV 复用调度"),
    ):
        raw = payload.get(field)
        if raw in (None, ""):
            continue
        try:
            parser(raw)
        except ApiError as error:
            add("error", f"{field}_invalid", error.message, f"清除{label}", {field: ""})

    # --- Latent upscaler (structured wrapper + legacy spec) ---
    latent_spec = ""
    if latent_upscaler_raw.lower() not in {"", "off"}:
        try:
            latent_spec, _latent_meta = build_latent_upscaler_spec(
                payload,
                Path(settings["models_dir"]),
                steps=steps_value,
                knots=str(payload.get("knots") or ""),
            )
        except ApiError as error:
            add("error", "latent_upscaler_invalid", error.message,
                "关闭潜空间超分", {"latent_upscaler": ""})
        if latent_spec:
            try:
                _validate_latent_upscaler(
                    latent_spec,
                    mode=mode,
                    upscaler=_precheck_clean(upscaler_raw),
                    facefix=facefix,
                    spectral=_precheck_clean(spectral),
                    dub=dub,
                    extend_clip=extend_clip,
                    extend_soft=extend_soft,
                    window_frames=str(payload.get("window_frames") or ""),
                    controlnet=_precheck_clean(controlnet),
                    denoise=denoise,
                    dwd_adapter=dwd_adapter,
                    steps=steps_value,
                    knots=str(payload.get("knots") or ""),
                )
            except ApiError as error:
                split_pair = _latent_upscaler_split(latent_spec)
                if (
                    split_pair
                    and "请把步数设为" in error.message
                    and not str(payload.get("knots") or "").strip()
                ):
                    total_split = split_pair[0] + split_pair[1]
                    add("error", "latent_upscaler_conflict", error.message,
                        f"步数设为 {total_split}", {"steps": total_split})
                else:
                    add("error", "latent_upscaler_conflict", error.message,
                        "关闭潜空间超分", {"latent_upscaler": ""})

    # --- Same-resolution dual-pass handoff (structured wrapper) ---
    remake_pre = str(payload.get("remake") or "").strip().lower()
    _dual_info, dual_conflicts = _resolve_dual_pass(
        payload,
        mode=mode,
        storyboard_active=storyboard_active,
        frames=frames_value,
        canvas=canvas,
        mask=mask,
        denoise=denoise,
        facefix=facefix,
        dub=dub,
        remake=remake_pre,
        dwd_adapter=dwd_adapter,
        latent_upscaler=latent_spec,
        spectral=_precheck_clean(spectral),
        steps=steps_value,
        knots=str(payload.get("knots") or ""),
        window_frames=str(payload.get("window_frames") or ""),
        window_overlap=str(payload.get("window_overlap") or ""),
        decode=decode_raw,
        stop_after_step=stop_after_pre,
        stop_preview=stop_preview_pre,
        resume_step=resume_pre,
        from_path=from_pre,
        request_path=request_pre,
        save_request=save_request_pre,
        capabilities=capabilities,
    )
    for item in dual_conflicts:
        (errors if item.get("severity") == "error" else warnings).append(item)

    # --- Pre-quantized checkpoint vs preset LoRA ---
    if (
        checkpoint
        and _is_prequantized_checkpoint(checkpoint)
        and _preset_has_fold_lora(preset, settings)
    ):
        add("error", "prequant_preset_fold",
            "当前是预量化 INT4/NVFP4 主模型，所选预设内置 :fold LoRA，Tela 会拒绝执行。",
            "清除预设", {"preset": ""})

    # --- Chained stage-2 upscale ---
    raw_chained = payload.get("chained_upscale")
    if isinstance(raw_chained, dict) and _payload_bool(raw_chained.get("enabled"), default=False):
        disable_fix = ("关闭两阶段超分", {"chained_upscale": {"enabled": False}})
        chained_upscaler_raw = str(raw_chained.get("upscaler") or "").strip()
        if not chained_upscaler_raw:
            add("error", "chained_upscale_missing_model",
                "已开启两阶段超分，但还没有选择第二阶段超分模型。", *disable_fix)
        else:
            if chained_upscale is None:
                try:
                    _parse_chained_upscale(raw_chained, settings)
                except ApiError as error:
                    add("error", "chained_upscale_invalid", error.message, *disable_fix)
                chained_config = None
            else:
                chained_config = chained_upscale
            if chained_config and isinstance(capabilities, dict) and capabilities.get("probed") and not supports_flag(capabilities, "--upscaler"):
                add("error", "chained_upscale_unsupported",
                    "当前 Tela 不支持 --upscaler，无法执行第二阶段超分；请升级 Tela 或关闭两阶段超分。",
                    *disable_fix)
            if chained_config and mode != "image":
                chained_chunk = chained_config.get("chunking") or {}
                seconds = frames_value / H3_FPS
                is_relay = "relayvsr" in chained_config["upscaler"].lower()
                if is_relay and seconds > float(chained_chunk.get("threshold", CHUNK_DEFAULT_THRESHOLD)):
                    if chained_chunk.get("enabled", True):
                        add("warning", "chained_upscale_chunked",
                            f"成片约 {seconds:.1f} 秒，RelayVSR 会自动按 {float(chained_chunk.get('seconds', CHUNK_DEFAULT_SECONDS)):g} 秒分块超分后无损拼接，并保留原音轨。")
                    else:
                        add("warning", "chained_upscale_long_no_chunk",
                            f"成片约 {seconds:.1f} 秒且已关闭自动分块；长视频直接超分可能显存不足。",
                            "开启自动分块", {"chained_upscale": {"enabled": True, "chunk_enabled": True}})
    elif isinstance(raw_chained, dict):
        # Keep the rest of the chained config when enabling from a warning fix.
        pass

    # --- Fixable warnings ---
    if (
        mode == "ref2va"
        and audio == "generate"
        and any(isinstance(item, dict) and item.get("kind") == "video" for item in refs)
    ):
        add("warning", "ref_video_audio_generate",
            "当前包含参考视频且音频模式为“自动生成”。如需沿用参考视频的声音，请改为“沿用参考音频”。",
            "沿用参考音频", {"audio": "forced"})

    # --- Engine capability gating (critical flags only) ---
    if isinstance(capabilities, dict) and capabilities.get("probed"):
        for field, flag, fix_value, label in PRECHECK_CRITICAL_CAPABILITY_FIELDS:
            raw = payload.get(field)
            if is_ideogram and field == "image_vae":
                flag = "--vae"
            elif field == "image_vae" and mode != "image":
                continue
            if not raw:
                continue
            if supports_flag(capabilities, flag):
                continue
            add("error", f"unsupported_{field}",
                f"当前 Tela 不支持 {flag}，无法应用所选功能；请升级 Tela 或关闭该选项。",
                label, {field: fix_value})

    conflicts = [*errors, *warnings]
    return {"ok": not errors, "errors": errors, "warnings": warnings, "conflicts": conflicts}

def precheck_upscale_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate standalone upscale options before submission."""
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def add(
        severity: str,
        code: str,
        message: str,
        fix_label: str = "",
        fix_patch: dict[str, Any] | None = None,
    ) -> None:
        item = _precheck_conflict(code, severity, message, fix_label, fix_patch)
        (errors if severity == "error" else warnings).append(item)

    raw_source = str(payload.get("source") or payload.get("input") or "").strip()
    if not raw_source:
        add("error", "upscale_source_missing", "请先上传或从作品库选择要放大的图片或视频。")
    else:
        try:
            _upscale_source_kind(Path(raw_source))
        except ApiError as error:
            add("error", "upscale_source_invalid", error.message)
    upscaler_raw = str(payload.get("upscaler") or "").strip()
    if not upscaler_raw:
        add("error", "upscale_model_missing", "请选择超分模型或别名。")
    else:
        try:
            _normalize_upscaler_spec(
                upscaler_raw,
                Path(settings["models_dir"]),
                extra_modifiers=_structured_upscaler_modifiers(payload),
            )
        except ApiError as error:
            add("error", "upscale_model_invalid", error.message)
        if isinstance(capabilities, dict) and capabilities.get("probed") and not supports_flag(capabilities, "--upscaler"):
            add("error", "upscale_unsupported",
                "当前 Tela 不支持 --upscaler，无法执行独立超分；请升级 Tela。")
    try:
        chunking = _parse_chunk_options(payload)
    except ApiError as error:
        add("error", "upscale_chunk_invalid", error.message,
            "恢复默认分块参数", {"chunk_seconds": "", "chunk_threshold": ""})
        chunking = None
    if (
        chunking
        and raw_source
        and _upscale_output_extension(Path(raw_source)) == ".mp4"
        and "relayvsr" in upscaler_raw.lower()
    ):
        if chunking["enabled"]:
            add("warning", "upscale_long_video_chunked",
                f"RelayVSR 长视频（超过 {chunking['threshold']:g} 秒）会自动按 {chunking['seconds']:g} 秒无损分块超分后拼接，并保留原音轨。")
        else:
            add("warning", "upscale_long_video_no_chunk",
                "已关闭长视频自动分块；超过约 45 秒的视频在 8 GB 显存上可能显存不足。",
                "开启自动分块", {"chunk_enabled": True})
    conflicts = [*errors, *warnings]
    return {"ok": not errors, "errors": errors, "warnings": warnings, "conflicts": conflicts}

def preview_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if str(payload.get("kind") or "").strip().lower() == "upscale":
        return preview_upscale_command(payload, settings, capabilities)
    extension = ".png" if str(payload.get("mode") or "").lower() == "image" else ".mp4"
    output_path = Path(settings["output_dir"]) / f"tela-preview{extension}"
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
