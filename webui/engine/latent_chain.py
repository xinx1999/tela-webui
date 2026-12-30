"""Lossless AV latent export and continuous decode chaining (Tela v0.6.0+).

Tela 0.6.0 stores a final H3 AV latent in ``tela_av_latent_v1`` safetensors
files.  ``tela render ... -o <latent>.safetensors`` skips VAE decode, and
``tela decode <seg1> <seg2> ... --overlap auto -o <out>.mp4`` decodes a chain
in one continuous pass, avoiding per-segment VAE roundtrip degradation and
cold-start seams.  This module keeps the eligibility checks and command
building in one place so the WebUI can fall back cleanly on older engines.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from webui.base.core import H3_FPS
from webui.engine.tela_caps import parse_version, supports_offline_commands
from webui.models.model_files import read_safetensors_header

MIN_VERSION = (0, 6, 0)
LATENT_FORMAT = "tela_av_latent_v1"
LATENT_FAMILY = "h3"
LATENT_SUFFIX = ".latent.safetensors"
MAX_CHAIN_SEGMENTS = 16
OVERLAP_RE = re.compile(r"^(auto|\d+)$")
_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
ENCODE_FLAGS = ("--crf", "--pix-fmt", "--video-codec", "--video-preset")


def supports_latent_chain(capabilities: dict[str, Any] | None) -> bool:
    """Whether the probed engine supports latent export + continuous decode."""
    if not isinstance(capabilities, dict) or not capabilities.get("probed"):
        return False
    semantic = capabilities.get("semantic")
    if isinstance(semantic, dict) and "latent_chain" in semantic:
        return bool(semantic["latent_chain"])
    version = parse_version(capabilities.get("version") or "")
    if version is None or version < MIN_VERSION:
        return False
    return "--overlap" in set(capabilities.get("flags") or [])


def phase_aligned_frames(frames: Any) -> bool:
    """H3 AV latents require 5+17k frames (exact (1,4,4,4,4) phase alignment)."""
    try:
        value = int(frames or 0)
    except (TypeError, ValueError):
        return False
    return value > 0 and (value - 5) % 17 == 0


def can_export_latent(
    payload: dict[str, Any],
    normalized: dict[str, Any] | None = None,
) -> tuple[bool, str]:
    """Return (eligible, reason) for keeping a final AV latent from a render.

    Image generation and multi-stage Tela pipelines (dual-pass, chained
    upscale, chunking, color match) keep their existing output contracts;
    latent chaining only applies to single-pass video renders.  Watermark is
    applied by the WebUI after Tela finishes, so it does not affect eligibility.
    """
    data = normalized or payload
    mode = str(data.get("mode") or payload.get("mode") or "").strip().lower()
    if mode == "image":
        return False, "图片模式不使用视频潜变量。"
    if mode not in {"t2va", "fl2va", "ref2va"}:
        return False, "当前模式不支持潜变量导出。"
    dual = data.get("dual_pass")
    if isinstance(dual, dict) and dual.get("active"):
        return False, "双采接力不使用该潜变量链路。"
    chained = data.get("chained_upscale")
    if isinstance(chained, dict) and chained.get("enabled"):
        return False, "两阶段超分不使用该潜变量链路。"
    if isinstance(data.get("chunking"), dict) or isinstance(payload.get("chunking"), dict):
        return False, "分段渲染任务不使用该潜变量链路。"
    if str(data.get("color_match") or "").strip().lower() in {"reinhard", "mean"}:
        return False, "色彩匹配任务不使用该潜变量链路。"
    frames = data.get("frames")
    if frames in (None, ""):
        frames = payload.get("frames")
    if not phase_aligned_frames(frames):
        return False, "帧数未满足 H3 潜变量相位对齐（5+17k）。"
    return True, ""


def latent_path_for(output_path: Path) -> Path:
    """Sidecar latent path next to the regular mp4 output."""
    output_path = Path(output_path)
    return output_path.with_name(f"{output_path.stem}{LATENT_SUFFIX}")


def render_latent_command(command: list[str], latent_path: str | Path) -> list[str]:
    """Point a render command's ``-o`` at a final AV latent file."""
    result = list(command)
    for index in range(len(result) - 1):
        if result[index] == "-o":
            result[index + 1] = str(latent_path)
            return result
    raise ValueError("渲染命令缺少 -o 输出参数。")


def encoding_flags_from_command(command: list[str]) -> list[str]:
    """Carry video encoding flags from the render command into ``tela decode``."""
    flags: list[str] = []
    for index, arg in enumerate(command):
        if arg in ENCODE_FLAGS and index + 1 < len(command):
            flags.extend([arg, command[index + 1]])
    return flags


def normalize_overlap(value: Any) -> str:
    text = str(value or "auto").strip().lower()
    if not OVERLAP_RE.fullmatch(text):
        raise ValueError("重叠帧数仅支持 auto 或非负整数。")
    return text


def normalize_segment_specs(latent_paths: list[Any]) -> list[str]:
    """Validate ``path`` or ``path:overlap=N|auto`` decode segment specs."""
    specs: list[str] = []
    for raw in latent_paths:
        text = str(raw or "").strip()
        if not text:
            raise ValueError("连续解码包含空的潜变量路径。")
        if ":overlap=" in text:
            path, overlap = text.rsplit(":overlap=", 1)
            if not path.strip():
                raise ValueError("连续解码包含空的潜变量路径。")
            specs.append(f"{path.strip()}:overlap={normalize_overlap(overlap)}")
        else:
            specs.append(text)
    return specs


def safe_output_name(name: Any, default: str = "latent-chain") -> str:
    text = _SAFE_NAME_RE.sub("_", str(name or "")).strip("._-")
    return (text or default)[:80]


def inspect_latent(path: Path) -> dict[str, Any]:
    """Validate a final AV latent file and return its metadata."""
    result = read_safetensors_header(Path(path))
    if not result["valid"]:
        raise ValueError(result["reason"] or "潜变量文件无效或未下载完整。")
    metadata = result.get("metadata") or {}
    fmt = str(metadata.get("format") or "")
    family = str(metadata.get("family") or "")
    if fmt != LATENT_FORMAT or family != LATENT_FAMILY:
        raise ValueError(f"不是有效的 {LATENT_FORMAT} / {LATENT_FAMILY} 潜变量文件。")
    if "video" not in result["tensor_names"]:
        raise ValueError("潜变量缺少 video 张量。")
    return {
        "path": str(path),
        "size": result["size"],
        "metadata": metadata,
        "tela": metadata.get("tela") or {},
    }


def build_decode_command(
    tela_path: str | Path,
    settings: dict[str, Any],
    latent_paths: list[Any],
    output_path: str | Path,
    *,
    overlap: Any = "auto",
    encode_flags: list[str] | None = None,
    capabilities: dict[str, Any] | None = None,
) -> list[str]:
    """Build ``tela decode <seg1> [seg2 ...] --overlap auto -o out.mp4``.

    Each segment may also carry its own ``:overlap=N|auto`` suffix, which
    Tela uses for the seam with the preceding segment.
    """
    if not latent_paths or len(latent_paths) > MAX_CHAIN_SEGMENTS:
        raise ValueError(f"连续解码需要 1~{MAX_CHAIN_SEGMENTS} 个潜变量文件。")
    specs = normalize_segment_specs(latent_paths)
    command = [str(tela_path), "decode"]
    models_dir = str(settings.get("models_dir") or "").strip()
    if models_dir:
        command.extend(["--models", models_dir])
    device = str(settings.get("device") or "").strip()
    if device:
        command.extend(["--device", device])
    vram_budget = str(settings.get("vram_budget") or "").strip()
    if vram_budget:
        command.extend(["--vram-budget", vram_budget])
    ram_budget = str(settings.get("ram_budget") or "").strip()
    if ram_budget:
        command.extend(["--ram-budget", ram_budget])
    spill_dir = str(settings.get("spill_dir") or "").strip()
    if spill_dir:
        command.extend(["--spill-dir", spill_dir])
    if settings.get("offline") and supports_offline_commands(capabilities):
        command.append("--offline")
    for flag in ENCODE_FLAGS:
        if encode_flags and flag in encode_flags:
            index = encode_flags.index(flag)
            if index + 1 < len(encode_flags):
                command.extend([flag, encode_flags[index + 1]])
    command.extend(specs)
    command.extend(["--overlap", normalize_overlap(overlap), "-o", str(output_path)])
    return command


def frame_seconds(frames: Any) -> float:
    """Human-readable duration for a latent's frame count."""
    try:
        return round(int(frames or 0) / H3_FPS, 2)
    except (TypeError, ValueError):
        return 0.0
