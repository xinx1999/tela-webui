"""Upscaler modifier validation and spec normalization."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

from webui.base.core import (
    LATENT_UPSCALER_DIRECTORIES,
    UPSCALER_ALIASES,
    UPSCALER_DIRECTORIES,
    UPSCALER_MODIFIER_KEYS,
    ApiError,
    _upscaler_family,
)

from .specs import _find_in_models, _split_model_spec


def _split_upscaler_modifiers(text: str) -> list[str]:
    value = str(text or "").strip()
    if not value:
        return []

    keys = tuple(key.lower() for key in UPSCALER_MODIFIER_KEYS)

    def starts_modifier(raw: str) -> bool:
        lowered = raw.lower()
        if re.match(r"x\d+(?::|$)", lowered):
            return True
        return any(lowered.startswith(key + "=") for key in keys)

    modifiers: list[str] = []
    while value:
        if value.startswith(":"):
            value = value[1:]
            continue
        if value.lower().startswith("x") and re.match(r"x\d+", value, re.IGNORECASE):
            match = re.match(r"(x\d+)(?::|$)", value, re.IGNORECASE)
            if not match:
                raise ApiError("超分缩放修饰符无效。")
            modifiers.append(match.group(1).lower())
            value = value[match.end() :]
            continue
        separator = value.find("=")
        if separator <= 0:
            raise ApiError(f"无法识别超分修饰符：{value[:40]}")
        key = value[:separator].strip().lower()
        if key not in keys:
            raise ApiError(f"不支持的超分修饰符：{key}")
        cursor = separator + 1
        end = len(value)
        while True:
            index = value.find(":", cursor)
            if index < 0:
                break
            if starts_modifier(value[index + 1 :]):
                end = index
                break
            cursor = index + 1
        modifiers.append(f"{key}={value[separator + 1 : end]}")
        value = value[end:]
    return modifiers

def _upscaler_modifier_value(modifier: str) -> tuple[str, str]:
    if modifier.lower().startswith("x") and "=" not in modifier:
        return "x", modifier[1:]
    key, _, value = modifier.partition("=")
    return key.lower(), value

_UPSCALER_FAMILY_KEYS: dict[str, set[str]] = {
    "common": {"x", "quant", "seed", "vae"},
    "relayvsr": {"detail", "interval"},
    "seedvr2": {"color-fix", "batch", "overlap", "tile", "tile-overlap", "noise"},
}


def _upscaler_family_allowed_keys(upscaler_family: str) -> set[str]:
    if upscaler_family in _UPSCALER_FAMILY_KEYS:
        return _UPSCALER_FAMILY_KEYS["common"] | _UPSCALER_FAMILY_KEYS[upscaler_family]
    if upscaler_family == "custom":
        return set(UPSCALER_MODIFIER_KEYS) | {"x"}
    return set(UPSCALER_MODIFIER_KEYS)


def _validate_upscaler_modifiers(
    modifiers: list[str],
    *,
    upscaler_family: str = "custom",
) -> list[str]:
    normalized: list[str] = []
    seen: dict[str, int] = {}
    allowed_keys = _upscaler_family_allowed_keys(upscaler_family)
    for modifier in modifiers:
        key, value = _upscaler_modifier_value(modifier)
        if key not in allowed_keys:
            label = "RelayVSR" if upscaler_family == "relayvsr" else "SeedVR2"
            raise ApiError(f"{label} 不支持超分修饰符：{key}。")
        text = value.strip()
        if key == "x":
            try:
                scale = int(text)
            except ValueError as error:
                raise ApiError("超分缩放倍数必须为整数。") from error
            if scale < 1 or scale > 8:
                raise ApiError("超分缩放倍数应在 1 到 8 之间。")
            canonical = f"x{scale}"
        elif key == "quant":
            if text.lower() not in {"auto", "int8", "bf16"}:
                raise ApiError("超分量仅支持 auto、int8 或 bf16。")
            canonical = f"quant={text.lower()}"
        elif key == "seed":
            try:
                seed = int(text)
            except ValueError as error:
                raise ApiError("超分种子必须为整数。") from error
            if seed < 0 or seed > 4294967295:
                raise ApiError("超分种子应为 0 到 4294967295 的非负整数；随机/默认请留空（不支持 -1）。")
            canonical = f"seed={seed}"
        elif key == "detail":
            try:
                detail = float(text)
            except ValueError as error:
                raise ApiError("RelayVSR 细节强度必须为数值。") from error
            if not math.isfinite(detail) or detail < 0 or detail > 1:
                raise ApiError("RelayVSR 细节强度应在 0 到 1 之间。")
            canonical = f"detail={detail:g}"
        elif key == "interval":
            try:
                interval = int(text)
            except ValueError as error:
                raise ApiError("RelayVSR 关键帧间隔必须为整数。") from error
            if interval < 1 or interval > 1000:
                raise ApiError("RelayVSR 关键帧间隔应在 1 到 1000 之间。")
            canonical = f"interval={interval}"
        elif key == "color-fix":
            if text.lower() not in {"lab", "wavelet", "adain", "off"}:
                raise ApiError("SeedVR2 校色仅支持 lab、wavelet、adain 或 off。")
            canonical = f"color-fix={text.lower()}"
        elif key == "batch":
            try:
                batch = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 批次必须为整数。") from error
            if batch != 0 and (batch < 5 or (batch - 1) % 4 or batch > 257):
                raise ApiError("SeedVR2 批次必须为 0 或 4k+1（例如 5、9、13）。")
            canonical = f"batch={batch}"
        elif key == "overlap":
            try:
                overlap = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 重叠帧必须为整数。") from error
            if overlap < 0 or overlap > 64:
                raise ApiError("SeedVR2 重叠帧应在 0 到 64 之间。")
            canonical = f"overlap={overlap}"
        elif key == "tile":
            try:
                tile = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 分块尺寸必须为整数。") from error
            if tile != 0 and (tile < 64 or tile > 4096):
                raise ApiError("SeedVR2 分块尺寸应为 0 或 64 到 4096 之间。")
            canonical = f"tile={tile}"
        elif key == "tile-overlap":
            try:
                overlap = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 分块重叠必须为整数。") from error
            if overlap < 0 or overlap > 2048:
                raise ApiError("SeedVR2 分块重叠应在 0 到 2048 之间。")
            canonical = f"tile-overlap={overlap}"
        elif key == "noise":
            try:
                noise = float(text)
            except ValueError as error:
                raise ApiError("SeedVR2 噪声强度必须为数值。") from error
            if not math.isfinite(noise) or noise < 0 or noise > 10:
                raise ApiError("SeedVR2 噪声强度应在 0 到 10 之间。")
            canonical = f"noise={noise:g}"
        elif key == "vae":
            if not text or "\n" in text or "\r" in text:
                raise ApiError("超分 VAE 路径无效。")
            candidate = Path(text)
            if candidate.is_file():
                text = str(candidate.resolve())
            canonical = f"vae={text}"
        else:
            raise ApiError(f"不支持的超分修饰符：{key}")

        if key in seen:
            normalized[seen[key]] = canonical
        else:
            seen[key] = len(normalized)
            normalized.append(canonical)
    return normalized

def _structured_upscaler_modifiers(
    payload: dict[str, Any],
    upscaler_family: str = "custom",
) -> list[str]:
    modifiers: list[str] = []
    allowed_keys = _upscaler_family_allowed_keys(upscaler_family)
    for key, item in (
        ("x", payload.get("scale")),
        ("quant", payload.get("upscaler_quant")),
        ("seed", payload.get("upscaler_seed")),
        ("detail", payload.get("upscaler_detail")),
        ("interval", payload.get("upscaler_interval")),
        ("color-fix", payload.get("upscaler_color_fix")),
        ("batch", payload.get("upscaler_batch")),
        ("overlap", payload.get("upscaler_overlap")),
        ("tile", payload.get("upscaler_tile")),
        ("tile-overlap", payload.get("upscaler_tile_overlap")),
        ("noise", payload.get("upscaler_noise")),
        ("vae", payload.get("upscaler_vae")),
    ):
        if key not in allowed_keys:
            continue
        if item in (None, ""):
            continue
        text = str(item).strip()
        if not text or text.lower() == "auto":
            continue
        if key == "seed" and text.lower() in {"-1", "random"}:
            continue
        if key == "x":
            modifiers.append(f"x{text}")
        else:
            modifiers.append(f"{key}={text}")
    return modifiers

def _normalize_upscaler_spec(
    value: Any,
    models_dir: Path,
    *,
    allow_off: bool = False,
    extra_modifiers: list[str] | None = None,
) -> str:
    raw = str(value or "").strip()
    if not raw or raw.lower() in {"off", "none", "auto"}:
        if allow_off:
            return ""
        raise ApiError("请选择超分模型或别名。")
    base, suffix = _split_model_spec(raw)
    base = base.strip()
    lowered = base.lower()

    if lowered in UPSCALER_ALIASES:
        base = lowered
    else:
        candidate = Path(base)
        if candidate.is_file():
            base = str(candidate.resolve())
        else:
            match = _find_in_models(candidate.name, models_dir, UPSCALER_DIRECTORIES)
            if match:
                base = match
            elif any(token in base for token in ("/", "\\")) or (
                len(base) >= 2 and base[1] == ":"
            ):
                raise ApiError(f"找不到超分模型：{base}")
            elif not lowered.endswith(".safetensors"):
                raise ApiError(
                    "超分模型请填写 relayvsr、seedvr2、seedvr2-7b，"
                    "或模型目录中的 .safetensors 文件名。"
                )

    modifiers = list(extra_modifiers or [])
    modifiers.extend(_split_upscaler_modifiers(suffix))
    modifiers = _validate_upscaler_modifiers(
        modifiers,
        upscaler_family=_upscaler_family(base),
    )
    return base + (":" + ":".join(modifiers) if modifiers else "")

def _normalize_latent_upscaler_spec(value: Any, models_dir: Path) -> str:
    """Resolve the model part of --latent-upscaler, keeping its modifiers.

    Accepts a bare model name from ``latent_upscale_models/``, a model path,
    ``none:denoise=<d>`` (same-size refine), or an empty/off value.
    """
    raw = str(value or "").strip()
    if not raw or raw.lower() in {"off", "none"}:
        return ""
    base, suffix = _split_model_spec(raw)
    base = base.strip()
    lowered = base.lower()
    if lowered == "none":
        # 同尺寸 refine：none:denoise=<d>
        return raw
    candidate = Path(base)
    if candidate.is_file():
        resolved = str(candidate.resolve())
    else:
        match = _find_in_models(candidate.name, models_dir, LATENT_UPSCALER_DIRECTORIES)
        if match:
            resolved = match
        elif any(token in base for token in ("/", "\\")) or (
            len(base) >= 2 and base[1] == ":"
        ):
            raise ApiError(f"找不到潜空间超分模型：{base}")
        elif not lowered.endswith(".safetensors"):
            raise ApiError(
                "潜空间超分模型请填写 latent_upscale_models 目录中的 .safetensors 文件名。"
            )
        else:
            resolved = base
    return resolved + (":" + suffix if suffix else "")

def _latent_upscaler_split(spec: str) -> tuple[int, int] | None:
    """Return (S1, S2) for the ``:<S1>+<S2>`` split form, else None."""
    match = re.search(r":(\d+)\+(\d+)(?=:|$)", str(spec or ""))
    if not match:
        return None
    return int(match.group(1)), int(match.group(2))

def _validate_latent_upscaler(
    spec: str,
    *,
    mode: str,
    upscaler: str,
    facefix: bool,
    spectral: str,
    dub: str,
    extend_clip: str,
    extend_soft: bool,
    window_frames: str,
    controlnet: str,
    denoise: float | None,
    dwd_adapter: str,
    steps: int,
    knots: str,
) -> None:
    """Mirror tela's --latent-upscaler guards with clear messages."""
    if not spec:
        return
    if mode == "image":
        raise ApiError("潜空间超分只支持视频工作流。")
    if upscaler:
        raise ApiError("潜空间超分不能与像素超分（--upscaler）同时使用。")
    if facefix:
        raise ApiError("潜空间超分不能与人脸修复（facefix）同时使用。")
    if spectral:
        raise ApiError("潜空间超分不能与 Spectral 同时使用。")
    if dub:
        raise ApiError("潜空间超分不能与配音视频同时使用。")
    if extend_clip and not extend_soft:
        raise ApiError("潜空间超分与视频续写同时使用时，需要开启续写软引导（:soft）。")
    split = _latent_upscaler_split(spec)
    two_stage = bool(split) or "denoise=" in spec
    if controlnet and two_stage:
        raise ApiError("潜空间超分两阶段模式不能与 ControlNet 同时使用（仅 upscale-only :x2 可用）。")
    if not two_stage and dwd_adapter:
        raise ApiError("潜空间超分 upscale-only 模式不能与 DWD 适配器同时使用（请加 :<S1>+<S2> 或 :denoise=<d>）。")
    if split:
        total = split[0] + split[1]
        try:
            window = int(window_frames or 0)
        except (TypeError, ValueError):
            window = 0
        if window > 0:
            raise ApiError("潜空间超分 split 模式（:<S1>+<S2>）不能与分窗同时使用，请把窗口帧数设为 0，或改用 :denoise=<d>。")
        if denoise is not None and denoise < 1:
            raise ApiError("潜空间超分 split 模式（:<S1>+<S2>）不能与重绘强度 < 1 同时使用。")
        if knots:
            knot_steps = len([item for item in str(knots).split(",") if item.strip()]) - 1
            if knot_steps != total:
                raise ApiError(f"潜空间超分 split 需要 {total} 步（{split[0]}+{split[1]}），当前 knots 为 {knot_steps} 步。")
        elif steps != total:
            raise ApiError(f"潜空间超分 split 需要 {total} 步（{split[0]}+{split[1]}），请把步数设为 {total}。")


LATENT_UPSCALER_STRUCTURED_KEYS = (
    "latent_upscaler_mode",
    "latent_upscaler_s1",
    "latent_upscaler_s2",
    "latent_upscaler_split_sigma",
    "latent_upscaler_denoise",
    "latent_upscaler_scale",
    "latent_upscaler_size",
    "latent_upscaler_steps",
)
