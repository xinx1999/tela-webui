"""Standalone upscale command construction and payload helpers."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from webui.base.core import (
    UPSCALE_IMAGE_EXTENSIONS,
    UPSCALE_VIDEO_EXTENSIONS,
    ApiError,
    _upscaler_family,
)
from webui.engine import memory_guard, vram_guard
from webui.engine.ram_budget import _effective_ram_budget
from webui.engine.render_flags import (
    _append_supported_flag,
    _normalize_upscaler_spec,
    _parse_watermark_options,
    _resolve_file_payload,
    _split_model_spec,
    _structured_upscaler_modifiers,
)
from webui.engine.render_plan import (
    CHUNK_DEFAULT_SECONDS,
    CHUNK_DEFAULT_THRESHOLD,
    _parse_chunk_options,
)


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
    watermark = _parse_watermark_options(settings, source_kind)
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
