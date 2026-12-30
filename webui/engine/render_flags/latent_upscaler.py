"""Latent upscaler spec parsing and step auto-splitting."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from webui.base.core import ApiError
from webui.base.field_meta import LATENT_UPSCALER_MODES

from .specs import _split_model_spec
from .upscaler import LATENT_UPSCALER_STRUCTURED_KEYS, _latent_upscaler_split, _normalize_latent_upscaler_spec


def has_latent_upscaler_options(payload: dict[str, Any]) -> bool:
    """Whether any structured ``latent_upscaler_*`` option is supplied."""
    for key in LATENT_UPSCALER_STRUCTURED_KEYS:
        value = payload.get(key)
        if value is None:
            continue
        if isinstance(value, str) and not value.strip():
            continue
        return True
    return False


def _latent_structured_requested(payload: dict[str, Any], raw: str) -> bool:
    """Whether structured latent-upscaler fields should override the raw spec.

    A legacy raw spec (``model:6+2``) loaded by the UI still sends the default
    ``latent_upscaler_mode="split"`` with all other structured fields empty;
    keep that on the legacy path so saved raw modifiers are not dropped.
    """
    if not has_latent_upscaler_options(payload):
        return False
    mode = str(payload.get("latent_upscaler_mode") or "split").strip().lower()
    has_other = False
    for key in LATENT_UPSCALER_STRUCTURED_KEYS:
        if key == "latent_upscaler_mode":
            continue
        value = payload.get(key)
        if value is None:
            continue
        if isinstance(value, str) and not value.strip():
            continue
        has_other = True
        break
    _base, suffix = _split_model_spec(raw)
    if suffix and not has_other and mode in {"", "split"}:
        return False
    return True


def _auto_split_latent_steps(total_steps: int) -> tuple[int, int]:
    """Allocate high-noise (S1) and low-noise high-res (S2) steps cleanly."""
    total = int(total_steps or 0)
    if total < 2:
        return 2, 1
    presets = {
        2: (1, 1),
        3: (2, 1),
        4: (3, 1),
        5: (3, 2),
        6: (4, 2),
        8: (6, 2),
        15: (10, 5),
        25: (17, 8),
    }
    if total in presets:
        return presets[total]
    s2 = max(1, int(round(total * 0.3)))
    return max(1, total - s2), s2


def _latent_upscaler_int(value: Any, label: str, minimum: int = 0, maximum: int = 200) -> int:
    if value is None or (isinstance(value, str) and not value.strip()):
        return 0
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须是整数。") from error
    if number < minimum or number > maximum:
        raise ApiError(f"{label}应在 {minimum} 到 {maximum} 之间。")
    return number


def _latent_upscaler_float(
    value: Any,
    label: str,
    default: float,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
    exclusive_min: bool = False,
) -> float:
    if value is None or (isinstance(value, str) and not value.strip()):
        number = float(default)
    else:
        try:
            number = float(str(value).strip())
        except (TypeError, ValueError) as error:
            raise ApiError(f"{label}必须是数字。") from error
    if minimum is not None:
        if exclusive_min and number <= minimum:
            raise ApiError(f"{label}必须大于 {minimum:g}。")
        if not exclusive_min and number < minimum:
            raise ApiError(f"{label}不能小于 {minimum:g}。")
    if maximum is not None and number > maximum:
        raise ApiError(f"{label}不能大于 {maximum:g}。")
    return number


def build_latent_upscaler_spec(
    payload: dict[str, Any],
    models_dir: Path,
    *,
    steps: int = 0,
    knots: str = "",
) -> tuple[str, dict[str, Any]]:
    """Resolve ``--latent-upscaler`` from the legacy raw spec or structured fields.

    Structured ``latent_upscaler_mode`` / ``_s1`` / ``_s2`` / ``_split_sigma`` /
    ``_denoise`` / ``_scale`` / ``_size`` / ``_steps`` mirror Tela-H3-Studio's
    feature-level wrapper and compile to the same colon-delimited CLI spec.
    """
    meta: dict[str, Any] = {
        "enabled": False,
        "structured": False,
        "base": "",
        "mode": "split",
        "s1": 0,
        "s2": 0,
        "split_sigma": None,
        "denoise": 0.45,
        "scale": 2.0,
        "size": "",
        "steps": 0,
    }
    raw = str(payload.get("latent_upscaler") or "").strip()
    low = raw.lower()
    if not raw or low == "off":
        return "", meta

    if not _latent_structured_requested(payload, raw):
        # Legacy raw spec (pre-structured payloads and direct API callers).
        if low == "none":
            return "", meta
        spec = _normalize_latent_upscaler_spec(raw, models_dir)
        if not spec:
            return "", meta
        base, suffix = _split_model_spec(spec)
        meta.update(enabled=True, base=base)
        split = _latent_upscaler_split(spec)
        if split:
            meta.update(mode="split", s1=split[0], s2=split[1])
        elif "denoise=" in suffix:
            meta.update(mode="refine")
            match = re.search(r"denoise=([0-9.]+)", suffix, re.I)
            if match:
                meta["denoise"] = float(match.group(1))
        else:
            meta.update(mode="upscale_only")
        match = re.search(r"size=(\d+)x(\d+)", suffix, re.I)
        if match:
            meta["size"] = f"{match.group(1)}x{match.group(2)}"
        match = re.search(r"(?:^|:)x(\d+(?:\.\d+)?)(?=:|$)", suffix, re.I)
        if match:
            try:
                meta["scale"] = float(match.group(1))
            except ValueError:
                pass
        return spec, meta

    mode_raw = str(payload.get("latent_upscaler_mode") or "split").strip().lower()
    aliases = {
        "denoise": "refine",
        "upscale-only": "upscale_only",
        "upscaleonly": "upscale_only",
    }
    mode = aliases.get(mode_raw, mode_raw)
    if mode not in LATENT_UPSCALER_MODES:
        raise ApiError("潜空间超分模式仅支持 split、refine 或 upscale_only。")

    base_raw, _suffix = _split_model_spec(raw)
    base_raw = base_raw.strip()
    if base_raw.lower() == "none":
        if mode != "refine":
            raise ApiError("潜空间超分的 none 模型仅支持 refine（同尺寸二采）模式。")
        base = "none"
    else:
        base = _normalize_latent_upscaler_spec(base_raw, models_dir)
    if not base:
        return "", meta

    parts = [base]
    denoise_val = _latent_upscaler_float(
        payload.get("latent_upscaler_denoise"),
        "潜空间精修强度 denoise",
        0.45,
        minimum=0.0,
        maximum=1.0,
        exclusive_min=True,
    )
    scale_val = _latent_upscaler_float(
        payload.get("latent_upscaler_scale"),
        "潜空间超分倍率",
        2.0,
        minimum=1.0,
        maximum=4.0,
        exclusive_min=True,
    )
    lu_steps = _latent_upscaler_int(payload.get("latent_upscaler_steps"), "潜空间精修步数", 0, 2)
    meta.update(mode=mode, denoise=denoise_val, scale=scale_val, steps=lu_steps)

    if mode == "split":
        if base == "none":
            raise ApiError("潜空间超分 split 模式需要选择具体模型，不能使用 none。")
        knot_values = [item for item in str(knots or "").split(",") if item.strip()]
        total_steps = (len(knot_values) - 1) if len(knot_values) >= 2 else int(steps or 0)
        s1 = _latent_upscaler_int(payload.get("latent_upscaler_s1"), "潜空间第一段步数 S1", 0, 200)
        s2 = _latent_upscaler_int(payload.get("latent_upscaler_s2"), "潜空间第二段步数 S2", 0, 200)
        if s1 == 0 and s2 == 0:
            if total_steps < 2:
                raise ApiError("潜空间超分 split 模式需要至少 2 步（请先设置采样步数或关键帧间隔 knots）。")
            s1, s2 = _auto_split_latent_steps(total_steps)
        elif s1 == 0:
            if total_steps < 2 or total_steps <= s2:
                raise ApiError("潜空间超分 S1 留空时需要总步数大于 S2。")
            s1 = max(1, total_steps - s2)
        elif s2 == 0:
            if total_steps < 2 or total_steps <= s1:
                raise ApiError("潜空间超分 S2 留空时需要总步数大于 S1。")
            s2 = max(1, total_steps - s1)
        parts.append(f"{s1}+{s2}")
        meta.update(s1=s1, s2=s2)
        sigma_raw = payload.get("latent_upscaler_split_sigma")
        if sigma_raw not in (None, "") and not (isinstance(sigma_raw, str) and not sigma_raw.strip()):
            try:
                sigma = float(str(sigma_raw).strip())
            except (TypeError, ValueError) as error:
                raise ApiError("潜空间分界噪声 split_sigma 必须是数字。") from error
            if not (0.0 < sigma < 1.0):
                raise ApiError("潜空间分界噪声 split_sigma 必须在 (0, 1) 范围内。")
            parts.append(f"split={sigma:g}")
            meta["split_sigma"] = sigma
    elif mode == "refine":
        parts.append(f"denoise={denoise_val:g}")
        if lu_steps:
            parts.append(f"steps={lu_steps}")
    else:
        if base == "none":
            raise ApiError("潜空间超分 upscale_only 模式需要选择具体模型，不能使用 none。")
        if abs(scale_val - 2.0) > 1e-3:
            parts.append(f"x{scale_val:g}")

    size_raw = str(payload.get("latent_upscaler_size") or "").strip().lower()
    if size_raw:
        match = re.fullmatch(r"(\d+)x(\d+)", size_raw)
        if (
            not match
            or int(match.group(1)) <= 0
            or int(match.group(2)) <= 0
            or int(match.group(1)) % 32
            or int(match.group(2)) % 32
        ):
            raise ApiError(
                f"潜空间超分目标分辨率 {size_raw} 无效：宽高必须为正整数且均为 32 的倍数（示例 1920x1088）。"
            )
        parts.append(f"size={size_raw}")
        meta["size"] = size_raw

    spec = ":".join(parts)
    meta.update(enabled=True, structured=True, base=base)
    return spec, meta
