"""Deterministic, offline structured Brief composer for the prompt assistant.

``brief_options.json`` is the single source of truth for option groups and presets.
Composition is a pure function: no network, no model call, no filesystem writes.
"""
from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Any

from webui.base.core import ApiError

OPTIONS_PATH = Path(__file__).with_name("brief_options.json")
MAX_EXTRA_CHARS = 1000
MAX_LIST_ITEMS = 12
MAX_LIST_ITEM_CHARS = 300

_cached: dict[str, Any] | None = None


def brief_options() -> dict[str, Any]:
    """Return the validated option catalog shared with the frontend."""
    global _cached
    if _cached is None:
        try:
            raw = json.loads(OPTIONS_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ApiError(f"读取 Brief 选项表失败：{exc}", 500) from exc
        if not isinstance(raw, dict) or not isinstance(raw.get("groups"), list):
            raise ApiError("Brief 选项表格式无效。", 500)
        _cached = raw
    return _cached


def _group_map() -> dict[str, dict[str, Any]]:
    return {
        str(group["id"]): group
        for group in brief_options()["groups"]
        if isinstance(group, dict) and group.get("id")
    }


def _option_map(group: dict[str, Any]) -> dict[str, dict[str, str]]:
    return {
        str(option["value"]): option
        for option in group.get("options", [])
        if isinstance(option, dict) and option.get("value") is not None
    }


def _normalize_list(value: Any, field_name: str) -> list[str]:
    if value is None:
        return []
    raw = [value] if isinstance(value, str) else value
    if not isinstance(raw, (list, tuple)):
        raise ApiError(f"{field_name} 必须是字符串或字符串数组。", 400)
    result: list[str] = []
    for item in raw:
        text = str(item or "").strip()
        if text:
            result.append(text[:MAX_LIST_ITEM_CHARS])
        if len(result) >= MAX_LIST_ITEMS:
            break
    return result


def compose_brief(payload: dict[str, Any] | None = None) -> dict[str, Any]:
    """Compose a structured brief from a story and validated axis selections."""
    payload = payload if isinstance(payload, dict) else {}
    data = brief_options()
    groups = _group_map()
    presets = {
        str(preset["id"]): preset
        for preset in data.get("presets", [])
        if isinstance(preset, dict) and preset.get("id")
    }
    language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"

    story = str(payload.get("story") or "").strip()
    max_story = int(data.get("max_story_chars", 3000))
    if not story:
        raise ApiError("请先填写原文（一句话梗概、故事或分镜）。", 400)
    if len(story) > max_story:
        raise ApiError(f"原文不能超过 {max_story} 字符。", 400)

    preset_id = str(payload.get("preset") or "").strip()
    if preset_id and preset_id not in presets:
        raise ApiError(f"未知的 Brief 预设：{preset_id}", 400)
    preset = presets.get(preset_id)

    raw_selections = payload.get("selections")
    if raw_selections is None:
        raw_selections = {}
    if not isinstance(raw_selections, dict):
        raise ApiError("selections 必须是键值映射。", 400)
    selections: dict[str, str] = {}
    for group_id, value in raw_selections.items():
        group_id = str(group_id)
        if group_id not in groups:
            raise ApiError(f"未知的 Brief 选项组：{group_id}", 400)
        str_value = str(value or "").strip()
        options = _option_map(groups[group_id])
        if str_value not in options:
            raise ApiError(f"Brief 选项组 {group_id} 不支持该取值：{str_value}", 400)
        selections[group_id] = str_value

    resolved: dict[str, str] = {}
    if preset and preset.get("random"):
        seed = payload.get("seed")
        try:
            rng = random.Random(None if seed is None else int(seed))
        except (TypeError, ValueError) as exc:
            raise ApiError("随机种子必须是整数。", 400) from exc
        for group_id, group in groups.items():
            candidates = [
                str(option["value"])
                for option in group.get("options", [])
                if str(option["value"]) != "auto"
            ]
            resolved[group_id] = rng.choice(candidates) if candidates else "auto"
    elif preset:
        for group_id, value in (preset.get("selections") or {}).items():
            if str(group_id) in groups and str(value) in _option_map(groups[str(group_id)]):
                resolved[str(group_id)] = str(value)
    resolved.update(selections)

    must_keep = _normalize_list(payload.get("must_keep"), "must_keep")
    avoid = _normalize_list(payload.get("avoid"), "avoid")
    extra = str(payload.get("extra") or "").strip()
    if len(extra) > MAX_EXTRA_CHARS:
        raise ApiError(f"补充要求不能超过 {MAX_EXTRA_CHARS} 字符。", 400)

    if language == "en":
        lines = [
            "The following settings are fixed. Follow MiniMax H3 rules directly without asking for confirmation.",
            "",
            f"[Story] {story}",
        ]
    else:
        lines = [
            "以下设定已定好，请按 MiniMax H3 规范直接开工，不用再向我确认。",
            "",
            f"【原文】{story}",
        ]
    for group in data["groups"]:
        group_id = str(group["id"])
        value = resolved.get(group_id, "auto")
        if not value or value == "auto":
            continue
        option = _option_map(group).get(value)
        if not option:
            continue
        label = str(group["label_en"] if language == "en" else group["label_zh"])
        text = str(option["label_en"] if language == "en" else option["label_zh"])
        lines.append(f"[{label}] {text}" if language == "en" else f"【{label}】{text}")
    if must_keep:
        joined = "；".join(must_keep)
        lines.append(f"[Must keep] {joined}" if language == "en" else f"【必须保留】{joined}")
    if avoid:
        joined = "；".join(avoid)
        lines.append(f"[Avoid] {joined}" if language == "en" else f"【不要做】{joined}")
    if extra:
        lines.append(f"[Extra] {extra}" if language == "en" else f"【补充】{extra}")

    return {
        "brief": "\n".join(lines),
        "selections": resolved,
        "preset": preset_id,
        "language": language,
        "version": str(data.get("version", "1.0.0")),
    }
