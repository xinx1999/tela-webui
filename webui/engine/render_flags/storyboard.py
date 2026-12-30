"""Storyboard normalization, watermark and prompt labels."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

from webui.base.core import (
    H3_FPS,
    PROMPT_PLACEHOLDER_RE,
    WATERMARK_POSITIONS,
    ApiError,
    write_json_atomic,
)

from .specs import _normalize_refmod_specs, _payload_bool, _resolve_file_payload
from .windows import align_frames_up


def _normalize_storyboard(value: Any) -> list[dict[str, Any]]:
    if value in (None, "", []):
        return []
    if not isinstance(value, list):
        raise ApiError("故事板格式无效，应为分镜数组。")
    if len(value) > 64:
        raise ApiError("故事板最多支持 64 个分镜。")
    shots: list[dict[str, Any]] = []
    for index, raw in enumerate(value, 1):
        if not isinstance(raw, dict):
            raise ApiError(f"第 {index} 镜格式无效。")
        prompt = str(raw.get("prompt") or "").strip()
        if not prompt:
            raise ApiError(f"第 {index} 镜缺少提示词。")
        if len(prompt) > 4000:
            raise ApiError(f"第 {index} 镜提示词过长。")
        raw_frames = raw.get("frames")
        if raw_frames not in (None, ""):
            try:
                shot_frames = int(raw_frames)
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜帧数无效。") from error
        else:
            try:
                seconds = float(raw.get("seconds") or 5.0)
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜时长无效。") from error
            if not math.isfinite(seconds) or seconds <= 0 or seconds > 120:
                raise ApiError(f"第 {index} 镜时长应在 0 到 120 秒之间。")
            shot_frames = align_frames_up(round(seconds * H3_FPS))
        if shot_frames < 5:
            raise ApiError(f"第 {index} 镜帧数不能小于 5。")
        shot: dict[str, Any] = {
            "prompt": prompt,
            "frames": shot_frames,
            "chain": bool(raw.get("chain", index > 1)),
        }
        negative = str(raw.get("prompt_neg") or raw.get("negative_prompt") or "").strip()
        if negative:
            if len(negative) > 4000:
                raise ApiError(f"第 {index} 镜负向提示词过长。")
            shot["prompt_neg"] = negative
        refmod = raw.get("refmod")
        if isinstance(refmod, list):
            clear_refmod = any(
                str(item or "").strip().lower() in {"none", "off"}
                for item in refmod
            )
            refmod_values = _normalize_refmod_specs(
                refmod,
                f"第 {index} 镜 RefMod",
            )
            if refmod_values:
                shot["refmod"] = refmod_values
            elif clear_refmod:
                shot["refmod"] = "none"
        elif refmod not in (None, ""):
            if not isinstance(refmod, str):
                raise ApiError(f"第 {index} 镜 RefMod 格式无效。")
            refmod_text = refmod.strip()
            if len(refmod_text) > 500:
                raise ApiError(f"第 {index} 镜 RefMod 过长。")
            if refmod_text.lower() in {"none", "off"}:
                shot["refmod"] = "none"
            elif refmod_text:
                refmod_values = _normalize_refmod_specs(
                    refmod_text,
                    f"第 {index} 镜 RefMod",
                )
                if refmod_values:
                    shot["refmod"] = refmod_values
        raw_refs = raw.get("ref", raw.get("refs"))
        if raw_refs not in (None, ""):
            ref_items = raw_refs if isinstance(raw_refs, list) else [raw_refs]
            resolved_refs: list[str] = []
            for item in ref_items[:16]:
                value = item.get("path") if isinstance(item, dict) else item
                text = str(value or "").strip()
                if not text:
                    continue
                resolved = _resolve_file_payload(
                    text,
                    f"第 {index} 镜参考素材",
                )
                if resolved and resolved not in resolved_refs:
                    resolved_refs.append(resolved)
            if resolved_refs:
                shot["ref"] = resolved_refs
        for key in ("first_frame", "last_frame"):
            value = str(raw.get(key) or "").strip()
            if not value:
                continue
            if value.lower() in {"prev", "chain", "none", "off"}:
                shot[key] = value.lower()
            else:
                shot[key] = _resolve_file_payload(
                    value,
                    f"第 {index} 镜{'首帧' if key == 'first_frame' else '尾帧'}",
                )
        for key in ("seed", "steps"):
            if raw.get(key) in (None, ""):
                continue
            try:
                number = int(raw[key])
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜 {key} 无效。") from error
            if key == "steps" and number < 1:
                raise ApiError(f"第 {index} 镜步数必须大于 0。")
            if key == "steps" and number > 200:
                raise ApiError(f"第 {index} 镜步数不能超过 200。")
            if key == "seed" and (number < -1 or number > 4294967295):
                raise ApiError(f"第 {index} 镜种子应为 -1 或 0 到 4294967295。")
            shot[key] = number
        if raw.get("cfg") not in (None, ""):
            try:
                cfg_value = float(raw["cfg"])
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜 CFG 无效。") from error
            if not math.isfinite(cfg_value) or cfg_value < 0 or cfg_value > 20:
                raise ApiError(f"第 {index} 镜 CFG 应在 0 到 20 之间。")
            shot["cfg"] = cfg_value
        shots.append(shot)
    return shots

def _write_storyboard_file(output_path: Path, shots: list[dict[str, Any]]) -> Path:
    path = output_path.with_name(f"{output_path.stem}.storyboard.json")
    write_json_atomic(path, {"shots": shots})
    return path

def strip_prompt_placeholder_labels(text: str) -> tuple[str, int]:
    source = str(text or "")
    cleaned, count = PROMPT_PLACEHOLDER_RE.subn("", source)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\s+([,.;:!?，。；：])", r"\1", cleaned)
    return cleaned.strip(), count

def _parse_watermark_options(settings: dict[str, Any], media_kind: str) -> dict[str, Any]:
    """Resolve the watermark policy from global settings only.

    Task payloads never override the watermark: when enabled globally, every
    image and video output gets the same watermark, and when disabled none do.
    """
    kind = "image" if media_kind == "image" else "video"
    enabled = _payload_bool(settings.get("watermark_enabled"), default=True)
    text = str(settings.get("watermark_text") or "xin").replace("\r", " ").replace("\n", " ").strip()[:40] or "xin"
    position = str(settings.get("watermark_position") or "bottom_right").strip().lower()
    if position not in WATERMARK_POSITIONS:
        position = "bottom_right"
    return {
        "enabled": enabled,
        "text": text,
        "position": position,
        "image": enabled,
        "video": enabled,
        "media_kind": kind,
        "applies": enabled,
    }
