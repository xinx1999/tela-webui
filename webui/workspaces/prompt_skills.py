"""Declarative, file-backed prompt skills for the AI prompt assistant.

Skills are Markdown files with a small YAML-like frontmatter subset. Built-in
skills live in ``webui/skills/builtin`` (organized into layer subfolders) and are
read-only; user skills live in ``webui/data/skills`` and may be created/edited
from the WebUI. An online skill with the same ``id`` overrides a built-in one.
Discovery is recursive, so both directories may contain nested folders.
"""
from __future__ import annotations

import hashlib
import re
import threading
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from webui.base.core import (
    ApiError,
    AI_WORKFLOW_LABELS,
    DATA_DIR,
    H3_BASIC_SECTIONS,
    H3_REFERENCE_SECTIONS,
    WEBUI_DIR,
)

BUILTIN_SKILLS_DIR = WEBUI_DIR / "skills" / "builtin"
USER_SKILLS_DIR = DATA_DIR / "skills"

LAYERS = ("base", "constraint", "schema", "task", "repair")
LAYER_ORDER = {name: index for index, name in enumerate(LAYERS)}

SKILL_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$")
MAX_SKILL_BODY_CHARS = 8000
MAX_SYSTEM_CHARS = 24000
MAX_APPLIES_ITEMS = 64

APPLIES_LIST_KEYS = ("modes", "workflows", "languages", "when_all", "when_any")
CONSTRAINT_KEYS = frozenset(
    {
        "max_chars",
        "retention_tokens",
        "require_sections",
        "required_sections",
        "required_schema",
        "forbid_sections",
        "require_nondiegetic_na",
        "forbid_reference_tags",
        "require_frame_alignment",
        "section_order",
        "separator",
    }
)
FLAG_KEYS = frozenset(
    {
        "is_generate",
        "is_optimize",
        "is_video_prompt",
        "reference_workflow",
        "frames_workflow",
        "edit_workflow",
        "image_workflow",
        "storyboard_workflow",
        "has_frame_alignment",
        "has_explicit_segments",
        "source_has_sections",
        "source_has_reference_sections",
        "audio_forced",
        "audio_none",
        "audio_generate",
        "has_canvas_mentions",
        "canvas_prompt",
        "drama_shot_only",
        "still_image",
    }
)

DEPRECATED_SKILL_REPLACEMENTS = {
    "repair.timeline": "constraint.timeline",
    "schema.h3-video-basic.frames": "schema.h3-video-basic",
    "schema.h3-video-basic.general": "schema.h3-video-basic",
    "schema.image-natural": "schema.natural-language",
    "schema.image-preserve-h3": "schema.preserve-image",
    "schema.storyboard-natural": "schema.natural-language",
    "task.generate.base": "task.base",
    "task.generate.canvas": "task.canvas",
    "task.generate.drama-shot": "task.drama-shot",
    "task.generate.dub": "task.dub",
    "task.generate.extend": "task.extend",
    "task.generate.frames": "task.frames",
    "task.generate.reference": "task.reference",
    "task.generate.storyboard": "task.storyboard",
    "task.optimize.base": "task.base",
    "task.optimize.canvas": "task.canvas",
    "task.optimize.drama-shot": "task.drama-shot",
    "task.optimize.dub": "task.dub",
    "task.optimize.extend": "task.extend",
    "task.optimize.frames": "task.frames",
    "task.optimize.reference": "task.reference",
    "task.optimize.storyboard": "task.storyboard",
}

VAR_PATTERN = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
IF_PATTERN = re.compile(
    r"\{\{#if\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}(.*?)\{\{/if\}\}",
    re.DOTALL,
)

# Validation issue wording is owned by skills, not by Python executors.
# The executor only supplies deterministic facts (label, number, names, ...)
# and decides which checks to run based on the keys contributed by skills.
ISSUE_MESSAGE_KEYS = frozenset(
    {
        "empty_prompt",
        "max_chars_exceeded",
        "bare_separator",
        "explicit_segments_mismatch",
        "segment_structure_changed",
        "beat_schema_mismatch",
        "source_schema_mismatch",
        "missing_source_fields",
        "output_language_wrong",
        "invalid_retention_words",
        "timeline_duplicate_number",
        "timeline_non_sequential",
        "timeline_invalid_timestamp",
        "timeline_must_start_zero",
        "timeline_not_increasing",
        "timeline_invalid_range",
        "timeline_range_order",
        "timeline_range_overlap",
        "timeline_range_gap",
        "frame_alignment_missing_zh",
        "frame_alignment_missing_en",
        "frame_alignment_both_zh",
        "frame_alignment_first_zh",
        "frame_alignment_last_zh",
        "frame_alignment_generic_zh",
        "frame_alignment_both_en",
        "frame_alignment_first_en",
        "frame_alignment_last_en",
        "frame_alignment_generic_en",
        "dialogue_malformed_speaker",
        "dialogue_unclosed_tag",
        "dialogue_missing_language",
        "dialogue_empty",
        "dialogue_missing_speaker",
        "dialogue_missing_tag",
        "h3_missing_reference_sections",
        "h3_missing_any_sections",
        "h3_duplicate_fields",
        "h3_missing_fields",
        "h3_mixed_schemas",
        "h3_wrong_order",
        "h3_empty_field",
        "forbid_sections",
        "require_nondiegetic_na",
        "forbid_reference_tags",
        "duration_out_of_range",
        "duration_closure_mismatch",
        "one_take_marker_missing",
        "aspect_ratio_missing",
        "visual_tier_mixed",
        "meta_prompt_leak",
        "soundscape_duplication",
        "negative_constraint_pileup",
    }
)
CRAFT_ISSUE_KEYS = frozenset(
    {
        "duration_out_of_range",
        "duration_closure_mismatch",
        "one_take_marker_missing",
        "aspect_ratio_missing",
        "visual_tier_mixed",
        "meta_prompt_leak",
        "soundscape_duplication",
    }
)
PHASE_ISSUE_KEYS = frozenset({"negative_constraint_pileup"})
TIMELINE_ISSUE_KEYS = frozenset(
    key for key in ISSUE_MESSAGE_KEYS if key.startswith("timeline_")
)
DIALOGUE_ISSUE_KEYS = frozenset(
    key for key in ISSUE_MESSAGE_KEYS if key.startswith("dialogue_")
)
SCHEMA_ISSUE_KEYS = frozenset(
    key for key in ISSUE_MESSAGE_KEYS if key.startswith("h3_")
)
FRAME_ALIGNMENT_MISSING_KEYS = frozenset(
    {"frame_alignment_missing_zh", "frame_alignment_missing_en"}
)


def guard_flags(
    constraints: dict[str, Any],
    *,
    source_has_sections: bool = False,
) -> dict[str, Any]:
    """Derive deterministic guard switches from merged skill constraints only.

    Workflow facts never leak into this layer: a skill opts in by declaring a
    constraint (and by matching the context), so disabling or overriding a skill
    immediately changes the guard behavior.
    """
    raw_sections = constraints.get("required_sections")
    required_sections = (
        tuple(str(item) for item in raw_sections)
        if isinstance(raw_sections, (list, tuple))
        else ()
    )
    inferred_schema = ""
    if required_sections == H3_REFERENCE_SECTIONS:
        inferred_schema = "reference"
    elif required_sections == H3_BASIC_SECTIONS:
        inferred_schema = "basic"
    require_sections = bool(
        constraints.get("require_sections", bool(required_sections))
    ) or source_has_sections
    return {
        "require_sections": require_sections,
        "required_schema": str(
            constraints.get("required_schema", inferred_schema) or ""
        ),
        "require_frame_alignment": bool(constraints.get("require_frame_alignment", False)),
        "forbid_sections": bool(constraints.get("forbid_sections", False)),
        "require_nondiegetic_na": bool(constraints.get("require_nondiegetic_na", False)),
        "forbid_reference_tags": bool(constraints.get("forbid_reference_tags", False)),
        "required_sections": required_sections,
    }


@dataclass(frozen=True)
class PromptContext:
    """Normalized request facts shared by every skill and the guard layer."""

    mode: str
    language: str
    language_label: str
    dialogue_language: str
    workflow: str
    workflow_label: str
    prompt: str
    instruction: str
    context: dict[str, Any]
    is_video_prompt: bool
    reference_workflow: bool
    frames_workflow: bool
    edit_workflow: bool
    image_workflow: bool
    source_segments: int
    source_has_sections: bool
    source_has_reference_sections: bool
    source_schema: tuple[str, ...] | None
    explicit_segments: int | None
    frame_alignment: str
    audio: str
    reference_kinds: dict[str, int]
    context_lines: tuple[str, ...]
    flags: dict[str, bool] = field(default_factory=dict)

    @classmethod
    def from_payload(cls, payload: dict[str, Any]) -> "PromptContext":
        # Local imports keep the dependency graph acyclic (ai_prompts imports this module).
        from webui.workspaces.ai_prompts import (
            _ai_frame_alignment_instruction,
            ai_prompt_schema,
            ai_prompt_section_names,
            ai_prompt_segment_count,
            requested_ai_segment_count,
        )
        from webui.base.core import H3_PROMPT_MAX_CHARS

        mode = str(payload.get("mode") or "optimize").strip().lower()
        if mode not in {"optimize", "generate", "storyboard-split"}:
            raise ApiError("AI 提示词模式无效。")
        if mode == "storyboard-split":
            return cls._from_storyboard_split(payload)
        language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
        prompt = str(payload.get("prompt") or "").strip()
        instruction = str(payload.get("instruction") or "").strip()
        if len(prompt) > H3_PROMPT_MAX_CHARS:
            raise ApiError(
                f"当前提示词过长（{len(prompt)} 字符），"
                f"请控制在 {H3_PROMPT_MAX_CHARS} 字符以内。"
            )
        if len(instruction) > 4000:
            raise ApiError("补充要求过长，请控制在 4000 字以内。")
        if mode == "optimize" and not prompt:
            raise ApiError("当前提示词为空，请先填写提示词，或改用“一句话生成”。")
        if mode == "generate" and not instruction:
            raise ApiError("请先写一句你想生成的画面或剧情。")

        raw_context = payload.get("context")
        context = raw_context if isinstance(raw_context, dict) else {}
        canvas_prompt = bool(context.get("canvas_prompt"))
        drama_shot_only = bool(context.get("drama_shot_only"))
        workflow = str(payload.get("workflow") or "text").strip()
        if drama_shot_only:
            workflow = "drama-shot"
        elif canvas_prompt:
            workflow = "canvas"
        workflow_key = workflow.lower()
        reference_workflow = workflow_key in {"character", "reference"}
        frames_workflow = workflow_key == "frames"
        edit_workflow = workflow_key == "edit"
        image_workflow = workflow_key in {"image", "upscale", "storyboard", "canvas", "drama-shot"}
        is_video_prompt = not image_workflow
        canvas_target = str(context.get("target_type") or "image").strip().lower()
        still_image = workflow_key in {"image", "upscale"} or (
            (canvas_prompt or workflow_key == "canvas") and canvas_target != "video"
        )

        mention_tokens = [
            str(item.get("token") or "") if isinstance(item, dict) else str(item)
            for item in (context.get("canvas_mentions") or [])
            if isinstance(item, (dict, str))
        ]
        mention_tokens = [token for token in mention_tokens if token][:16]
        has_canvas_mentions = bool(mention_tokens)
        context_lines = [f"工作流：{AI_WORKFLOW_LABELS.get(workflow, workflow or '文生视频')}"]
        if context.get("aspect"):
            context_lines.append(f"画面比例：{context['aspect']}")
        if context.get("frames"):
            context_lines.append(f"计划时长：{context['frames']} 帧")
        seconds_value = 0.0
        if context.get("seconds"):
            try:
                seconds_value = float(context["seconds"])
            except (TypeError, ValueError):
                seconds_value = 0.0
            if seconds_value > 0:
                context_lines.append(f"约 {seconds_value:.2f} 秒")
        if seconds_value <= 0 and context.get("frames"):
            try:
                frames_value = float(context["frames"])
            except (TypeError, ValueError):
                frames_value = 0.0
            if frames_value > 0:
                seconds_value = frames_value / 24.0
        audio = str(context.get("audio") or "")
        if audio:
            context_lines.append(
                "音频："
                + {"generate": "自动生成声音", "forced": "沿用参考音频", "none": "静音"}.get(audio, audio)
            )
        raw_kinds = context.get("reference_kinds")
        reference_kinds: dict[str, int] = {}
        if isinstance(raw_kinds, dict):
            labels = {"image": "图片", "video": "视频", "audio": "音频"}
            parts: list[str] = []
            for kind, count in raw_kinds.items():
                try:
                    amount = int(count or 0)
                except (TypeError, ValueError):
                    amount = 0
                if amount > 0:
                    reference_kinds[str(kind)] = amount
                    parts.append(f"{labels.get(str(kind), str(kind))} {amount} 个")
            if parts:
                context_lines.append("已提供素材：" + "、".join(parts))
        if context.get("storyboard"):
            context_lines.append("当前使用分段故事板，请保持分段结构与镜头连续性。")
        if canvas_prompt:
            target_type = str(context.get("target_type") or "image").strip()
            context_lines.append(f"画布生成目标：{'视频' if target_type == 'video' else '图片'}，输出单段自然语言提示词。")
            video_mode = str(context.get("video_mode") or "").strip()
            if target_type == "video" and video_mode:
                context_lines.append(
                    "画布视频模式："
                    + {
                        "t2va": "文生视频，不依赖上游图片",
                        "fl2va": "首帧/首尾帧模式，第 1 张图是首帧，第 2 张图是尾帧",
                        "ref2va": "多图参考模式，图片分别承担参考角色，不要当成首尾帧",
                    }.get(video_mode, video_mode)
                )
            raw_roles = context.get("image_roles")
            if isinstance(raw_roles, list):
                role_lines: list[str] = []
                for index, item in enumerate(raw_roles[:12], 1):
                    if not isinstance(item, dict):
                        continue
                    role = str(item.get("role") or "").strip()
                    name = str(item.get("name") or "").strip()
                    if not role:
                        continue
                    suffix = f"（{name[:80]}）" if name else ""
                    role_lines.append(f"图片 {index}：{role}{suffix}")
                if role_lines:
                    context_lines.append("画布图片素材角色：" + "；".join(role_lines))
            upstream_text = str(context.get("upstream_text") or "").strip()[:4000]
            if upstream_text and upstream_text not in instruction:
                context_lines.append("上游文本素材：\n" + upstream_text)
            if has_canvas_mentions:
                context_lines.append("画布 @ 引用（必须原样保留且顺序不变）：" + "、".join(mention_tokens))
        if drama_shot_only:
            shot_index = context.get("shot_index")
            shot_total = context.get("shot_total")
            if shot_index and shot_total:
                context_lines.append(f"当前是第 {shot_index}/{shot_total} 镜的单镜描述。")
            if context.get("seconds"):
                context_lines.append(f"本镜时长：约 {context['seconds']} 秒")
            char_names = context.get("drama_characters") or []
            if isinstance(char_names, (list, tuple)) and char_names:
                context_lines.append("已绑定的出场角色：" + "、".join(str(name) for name in char_names))
            scene_names = context.get("drama_scenes") or []
            if isinstance(scene_names, (list, tuple)) and scene_names:
                context_lines.append("已绑定场景：" + "、".join(str(name) for name in scene_names))
            if context.get("state_carry"):
                context_lines.append("剧情状态承接：" + str(context["state_carry"])[:400])
            if context.get("prev_shot_prompt"):
                context_lines.append("上一镜结尾动作：" + str(context["prev_shot_prompt"])[:300])
            if context.get("next_shot_prompt"):
                context_lines.append("下一镜开头动作：" + str(context["next_shot_prompt"])[:300])

        frame_alignment = ""
        if frames_workflow:
            first_frame = bool(context.get("first_frame") or context.get("has_first_frame"))
            last_frame = bool(context.get("last_frame") or context.get("has_last_frame"))
            frame_images = reference_kinds.get("image", 0)
            if not first_frame and not last_frame and frame_images >= 2:
                first_frame = last_frame = True
            frame_alignment = _ai_frame_alignment_instruction(
                language=language,
                seconds=seconds_value,
                first_frame=first_frame,
                last_frame=last_frame,
            )
            context_lines.append("关键帧对齐要求：" + frame_alignment)

        source_names = ai_prompt_section_names(prompt)
        source_schema = ai_prompt_schema(prompt)
        explicit_segments = (
            requested_ai_segment_count(instruction) if mode == "generate" else None
        )
        flags = {
            "is_generate": mode == "generate",
            "is_optimize": mode == "optimize",
            "is_video_prompt": is_video_prompt,
            "reference_workflow": reference_workflow,
            "frames_workflow": frames_workflow,
            "edit_workflow": edit_workflow,
            "image_workflow": image_workflow,
            "storyboard_workflow": workflow_key == "storyboard",
            "has_frame_alignment": bool(frame_alignment),
            "has_explicit_segments": bool(explicit_segments),
            "source_has_sections": bool(source_names),
            "source_has_reference_sections": bool(
                {"subject_definitions", "summary", "retention_analysis", "detailed_description"}
                & set(source_names)
            ),
            "audio_forced": audio == "forced",
            "audio_none": audio == "none",
            "audio_generate": audio == "generate",
            "has_canvas_mentions": has_canvas_mentions,
            "canvas_prompt": canvas_prompt,
            "drama_shot_only": drama_shot_only,
            "still_image": still_image,
        }
        for key, value in list(flags.items()):
            flags["not_" + key] = not value
        return cls(
            mode=mode,
            language=language,
            language_label="English" if language == "en" else "简体中文",
            dialogue_language="English" if language == "en" else "Chinese",
            workflow=workflow,
            workflow_label=AI_WORKFLOW_LABELS.get(workflow, workflow or "文生视频"),
            prompt=prompt,
            instruction=instruction,
            context=context,
            is_video_prompt=is_video_prompt,
            reference_workflow=reference_workflow,
            frames_workflow=frames_workflow,
            edit_workflow=edit_workflow,
            image_workflow=image_workflow,
            source_segments=ai_prompt_segment_count(prompt),
            source_has_sections=bool(source_names),
            source_has_reference_sections=flags["source_has_reference_sections"],
            source_schema=source_schema,
            explicit_segments=explicit_segments,
            frame_alignment=frame_alignment,
            audio=audio,
            reference_kinds=reference_kinds,
            context_lines=tuple(context_lines),
            flags=flags,
        )

    @classmethod
    def _from_storyboard_split(cls, payload: dict[str, Any]) -> "PromptContext":
        """Normalize the drama script-splitting request into a skill context."""
        script = str(payload.get("script") or "").strip()
        if not script:
            raise ApiError("剧本内容为空，无法拆解。", 400)
        raw_context = payload.get("context")
        context = raw_context if isinstance(raw_context, dict) else {}
        context_lines = [f"目标镜头数：{context.get('shot_count', 8)} 个。"]
        style = str(context.get("style") or "").strip()
        if style:
            context_lines.append(f"统一影像风格：{style}")
        char_names = context.get("character_names") or []
        if isinstance(char_names, (list, tuple)) and char_names:
            context_lines.append("可用角色名单：" + "、".join(str(name) for name in char_names))
        scene_names = context.get("scene_names") or []
        if isinstance(scene_names, (list, tuple)) and scene_names:
            context_lines.append("可用场景名单：" + "、".join(str(name) for name in scene_names))
        context_lines.extend(["", "剧本：", script])
        return cls(
            mode="storyboard-split",
            language="zh",
            language_label="简体中文",
            dialogue_language="Chinese",
            workflow="storyboard",
            workflow_label=AI_WORKFLOW_LABELS["storyboard"],
            prompt="",
            instruction="",
            context=context,
            is_video_prompt=False,
            reference_workflow=False,
            frames_workflow=False,
            edit_workflow=False,
            image_workflow=True,
            source_segments=0,
            source_has_sections=False,
            source_has_reference_sections=False,
            source_schema=None,
            explicit_segments=None,
            frame_alignment="",
            audio="",
            reference_kinds={},
            context_lines=tuple(context_lines),
            flags={},
        )

    def variables(self) -> dict[str, Any]:
        values: dict[str, Any] = {
            "language": self.language,
            "language_label": self.language_label,
            "dialogue_language": self.dialogue_language,
            "workflow": self.workflow,
            "workflow_label": self.workflow_label,
            "mode": self.mode,
            "source_segments": self.source_segments,
            "explicit_segments": self.explicit_segments or 0,
            "frame_alignment": self.frame_alignment,
            "audio": self.audio,
        }
        values.update(self.flags)
        return values

    def guard(self, constraints: dict[str, Any]) -> dict[str, Any]:
        """Resolve guard switches for this request from selected skill constraints."""
        return guard_flags(
            constraints,
            source_has_sections=self.source_has_sections,
        )


@dataclass(frozen=True)
class Skill:
    id: str
    name: str
    version: str
    layer: str
    priority: int
    body: str
    enabled: bool = True
    auto_apply: bool = True
    modes: tuple[str, ...] = ()
    workflows: tuple[str, ...] = ()
    languages: tuple[str, ...] = ()
    when_all: tuple[str, ...] = ()
    when_any: tuple[str, ...] = ()
    constraints: dict[str, Any] = field(default_factory=dict)
    issue_messages: dict[str, str] = field(default_factory=dict)
    source: str = "builtin"
    path: str = ""
    overrides_builtin: bool = False
    deprecated: bool = False
    replacement: str = ""

    def matches(self, ctx: PromptContext) -> bool:
        if self.modes and ctx.mode not in self.modes:
            return False
        if self.workflows and ctx.workflow.lower() not in {w.lower() for w in self.workflows}:
            return False
        if self.languages and ctx.language not in self.languages:
            return False
        variables = ctx.variables()
        if any(not variables.get(flag) for flag in self.when_all):
            return False
        if self.when_any and not any(variables.get(flag) for flag in self.when_any):
            return False
        return True

    def public_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "layer": self.layer,
            "priority": self.priority,
            "enabled": self.enabled,
            "auto_apply": self.auto_apply,
            "modes": list(self.modes),
            "workflows": list(self.workflows),
            "languages": list(self.languages),
            "when_all": list(self.when_all),
            "when_any": list(self.when_any),
            "constraints": dict(self.constraints),
            "issue_messages": dict(self.issue_messages),
            "body": self.body,
            "source": self.source,
            "path": self.path,
            "overrides_builtin": self.overrides_builtin,
            "deprecated": self.deprecated,
            "replacement": self.replacement,
        }


def _parse_scalar(raw: str) -> Any:
    value = raw.strip()
    if value.startswith("[") and value.endswith("]"):
        inner = value[1:-1].strip()
        return [item.strip().strip("\"'") for item in inner.split(",") if item.strip()]
    if value.lower() in {"true", "false"}:
        return value.lower() == "true"
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    return value.strip("\"'")


def _parse_frontmatter(lines: list[str]) -> dict[str, Any]:
    data: dict[str, Any] = {}
    current_map: str | None = None
    for line in lines:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line.startswith("  ") and current_map:
            key, sep, raw = line.strip().partition(":")
            if not sep:
                raise ApiError(f"技能配置行无效：{line.strip()}")
            if not isinstance(data.get(current_map), dict):
                data[current_map] = {}
            data[current_map][key.strip()] = _parse_scalar(raw)
            continue
        current_map = None
        key, sep, raw = line.partition(":")
        if not sep:
            raise ApiError(f"技能配置行无效：{line.strip()}")
        clean_key = key.strip()
        if clean_key in {"constraints", "issue_messages"} and not raw.strip():
            data[clean_key] = {}
            current_map = clean_key
        else:
            data[clean_key] = _parse_scalar(raw)
    return data


def parse_skill_doc(raw: str, *, source: str = "builtin", path: str = "") -> Skill:
    text = str(raw or "").replace("\r\n", "\n").strip("\n")
    lines = text.split("\n")
    if not lines or lines[0].strip() != "---":
        raise ApiError(f"技能文件缺少 frontmatter：{path or '未命名'}")
    end = next((index for index in range(1, len(lines)) if lines[index].strip() == "---"), None)
    if end is None:
        raise ApiError(f"技能文件 frontmatter 未闭合：{path or '未命名'}")
    meta = _parse_frontmatter(lines[1:end])
    body = "\n".join(lines[end + 1 :]).strip()
    return build_skill(meta, body, source=source, path=path)


def build_skill(meta: dict[str, Any], body: str, *, source: str, path: str = "") -> Skill:
    skill_id = str(meta.get("id") or "").strip()
    if not SKILL_ID_PATTERN.fullmatch(skill_id):
        raise ApiError("技能 ID 只能包含字母、数字、点、下划线和连字符（2-64 字符）。")
    layer = str(meta.get("layer") or "").strip()
    if layer not in LAYER_ORDER:
        raise ApiError(f"技能层级无效：{layer}")
    try:
        priority = int(meta.get("priority", 50))
    except (TypeError, ValueError) as exc:
        raise ApiError("技能优先级必须是整数。") from exc
    if priority < 0 or priority > 999:
        raise ApiError("技能优先级必须在 0-999 之间。")
    body = str(body or "").replace("\r\n", "\n").strip()
    if not body:
        raise ApiError("技能正文不能为空。")
    if len(body) > MAX_SKILL_BODY_CHARS:
        raise ApiError(f"技能正文不能超过 {MAX_SKILL_BODY_CHARS} 字符。")
    lists: dict[str, tuple[str, ...]] = {}
    for key in APPLIES_LIST_KEYS:
        raw = meta.get(key, [])
        if isinstance(raw, str):
            raw = [raw] if raw.strip() else []
        if not isinstance(raw, (list, tuple)):
            raise ApiError(f"技能字段 {key} 必须是列表。")
        items = tuple(str(item).strip() for item in raw if str(item).strip())
        if len(items) > MAX_APPLIES_ITEMS:
            raise ApiError(f"技能字段 {key} 项目过多。")
        if key == "when_all" or key == "when_any":
            allowed_flags = set(FLAG_KEYS) | {"not_" + name for name in FLAG_KEYS}
            invalid = [item for item in items if item not in allowed_flags]
            if invalid:
                raise ApiError(f"技能条件标志无效：{'、'.join(invalid)}")
        lists[key] = items
    constraints_raw = meta.get("constraints", {})
    if not isinstance(constraints_raw, dict):
        raise ApiError("技能 constraints 必须是键值映射。")
    constraints: dict[str, Any] = {}
    for key, value in constraints_raw.items():
        if key not in CONSTRAINT_KEYS:
            raise ApiError(f"技能约束字段不支持：{key}")
        if key == "required_schema" and str(value) not in {"", "basic", "reference"}:
            raise ApiError("技能约束 required_schema 只能是 basic、reference 或空。")
        constraints[key] = value
    issue_messages_raw = meta.get("issue_messages", {})
    if not isinstance(issue_messages_raw, dict):
        raise ApiError("技能 issue_messages 必须是键值映射。")
    issue_messages: dict[str, str] = {}
    for key, value in issue_messages_raw.items():
        if key not in ISSUE_MESSAGE_KEYS:
            raise ApiError(f"技能 issue_messages 字段不支持：{key}")
        if not isinstance(value, str) or not value.strip():
            raise ApiError(f"技能 issue_messages 文案不能为空：{key}")
        issue_messages[key] = value.strip()
    enabled = meta.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ApiError("技能 enabled 必须是布尔值。")
    auto_apply = meta.get("auto_apply", True)
    if not isinstance(auto_apply, bool):
        raise ApiError("技能 auto_apply 必须是布尔值。")
    return Skill(
        id=skill_id,
        name=str(meta.get("name") or skill_id).strip(),
        version=str(meta.get("version") or "1.0.0").strip(),
        layer=layer,
        priority=priority,
        body=body,
        enabled=enabled,
        auto_apply=auto_apply,
        constraints=constraints,
        issue_messages=issue_messages,
        source=source,
        path=path,
        **lists,
    )


def _format_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(str(item) for item in value) + "]"
    return str(value)


def dump_skill_doc(skill: Skill) -> str:
    meta: list[tuple[str, Any]] = [
        ("id", skill.id),
        ("name", skill.name),
        ("version", skill.version),
        ("layer", skill.layer),
        ("priority", skill.priority),
        ("enabled", skill.enabled),
    ]
    if not skill.auto_apply:
        meta.append(("auto_apply", False))
    for key in APPLIES_LIST_KEYS:
        values = getattr(skill, key)
        if values:
            meta.append((key, list(values)))
    lines = ["---"]
    for key, value in meta:
        lines.append(f"{key}: {_format_value(value)}")
    if skill.constraints:
        lines.append("constraints:")
        for key, value in skill.constraints.items():
            lines.append(f"  {key}: {_format_value(value)}")
    if skill.issue_messages:
        lines.append("issue_messages:")
        for key, value in skill.issue_messages.items():
            lines.append(f"  {key}: {_format_value(value)}")
    lines.append("---")
    lines.append("")
    lines.append(skill.body)
    return "\n".join(lines).strip() + "\n"


def render_template(template: str, variables: dict[str, Any]) -> str:
    def replace_if(match: re.Match[str]) -> str:
        return match.group(2) if variables.get(match.group(1)) else ""

    text = IF_PATTERN.sub(replace_if, template)
    return VAR_PATTERN.sub(
        lambda match: str(variables.get(match.group(1), "")), text
    )


class SkillRegistry:
    """Thread-safe, mtime-cached discovery and composition of prompt skills."""

    def __init__(
        self,
        builtin_dir: Path | None = None,
        user_dir: Path | None = None,
    ) -> None:
        self.builtin_dir = Path(builtin_dir or BUILTIN_SKILLS_DIR)
        self.user_dir = Path(user_dir or USER_SKILLS_DIR)
        self.lock = threading.RLock()
        self._signature: tuple[Any, ...] | None = None
        self._skills: dict[str, Skill] = {}
        self._builtin_issue_messages: dict[str, str] | None = None

    @staticmethod
    def _iter_skill_files(directory: Path) -> list[Path]:
        """Recursively collect Markdown skill files in deterministic order."""
        if not directory.is_dir():
            return []
        try:
            entries = [
                entry for entry in directory.rglob("*.md") if entry.is_file()
            ]
        except OSError:
            return []
        return sorted(
            entries,
            key=lambda entry: entry.relative_to(directory).as_posix(),
        )

    def _dir_signature(self, directory: Path) -> tuple[Any, ...]:
        if not directory.is_dir():
            return ()
        try:
            return tuple(
                (
                    entry.relative_to(directory).as_posix(),
                    entry.stat().st_mtime_ns,
                    entry.stat().st_size,
                )
                for entry in self._iter_skill_files(directory)
            )
        except OSError:
            return ()

    def _load_builtin(self) -> dict[str, Skill]:
        combined: dict[str, Skill] = {}
        for entry in self._iter_skill_files(self.builtin_dir):
            try:
                raw = entry.read_text(encoding="utf-8")
                skill = parse_skill_doc(raw, source="builtin", path=str(entry))
            except (OSError, UnicodeDecodeError, ApiError):
                continue
            combined[skill.id] = skill
        return combined

    def _load(self) -> dict[str, Skill]:
        combined = self._load_builtin()
        if not self.user_dir.is_dir():
            return combined
        for entry in self._iter_skill_files(self.user_dir):
            try:
                raw = entry.read_text(encoding="utf-8")
                skill = parse_skill_doc(raw, source="user", path=str(entry))
            except (OSError, UnicodeDecodeError, ApiError):
                continue
            if skill.id in combined:
                skill = replace(skill, overrides_builtin=True)
            replacement = DEPRECATED_SKILL_REPLACEMENTS.get(skill.id)
            if replacement:
                skill = replace(skill, deprecated=True, replacement=replacement)
            combined[skill.id] = skill
        return combined

    def refresh(self, *, force: bool = False) -> None:
        with self.lock:
            signature = (
                self._dir_signature(self.builtin_dir),
                self._dir_signature(self.user_dir),
            )
            if not force and signature == self._signature:
                return
            self._skills = self._load()
            self._builtin_issue_messages = None
            self._signature = signature

    def version(self) -> str:
        """Stable short hash derived from the on-disk skill directory signature."""
        with self.lock:
            signature = (
                self._dir_signature(self.builtin_dir),
                self._dir_signature(self.user_dir),
            )
        digest = hashlib.sha256(repr(signature).encode("utf-8")).hexdigest()[:12]
        return f"skills-{digest}"

    def issue_messages(self, skills: list[Skill] | None = None) -> dict[str, str]:
        """Merge validation issue wording from selected skills or all built-ins."""
        if skills is None:
            with self.lock:
                if self._builtin_issue_messages is None:
                    merged: dict[str, str] = {}
                    ordered = sorted(
                        self._load_builtin().values(),
                        key=lambda item: (LAYER_ORDER[item.layer], item.priority, item.id),
                    )
                    for skill in ordered:
                        merged.update(skill.issue_messages)
                    self._builtin_issue_messages = merged
                return dict(self._builtin_issue_messages)
        merged = {}
        for skill in skills:
            merged.update(skill.issue_messages)
        return merged

    def list_skills(self) -> list[Skill]:
        self.refresh()
        with self.lock:
            skills = list(self._skills.values())
        return sorted(
            skills,
            key=lambda item: (LAYER_ORDER[item.layer], item.priority, item.id),
        )

    def get(self, skill_id: str) -> Skill | None:
        self.refresh()
        with self.lock:
            return self._skills.get(skill_id)

    def select(
        self,
        ctx: PromptContext,
        skill_ids: list[str] | None = None,
        *,
        layer: str | None = None,
        include_repair: bool = False,
        exclusive: bool = False,
    ) -> list[Skill]:
        """Resolve active skills.

        ``enabled`` is the master switch: disabled skills never take effect, even
        when explicitly picked. By default auto-applied skills form the base and
        explicitly picked skills are appended on top; ``exclusive=True`` uses only
        the picked skills.
        """
        catalog = [
            skill for skill in self.list_skills()
            if include_repair or skill.layer != "repair"
        ]
        by_id = {skill.id: skill for skill in catalog}
        requested = [str(item).strip() for item in (skill_ids or []) if str(item).strip()]
        unknown = [item for item in requested if item not in by_id]
        if unknown:
            raise ApiError(f"未知的提示词技能：{'、'.join(unknown)}")
        deprecated = [item for item in requested if by_id[item].deprecated]
        if deprecated:
            replacements = "、".join(
                f"{item} → {by_id[item].replacement}" for item in deprecated
            )
            raise ApiError(f"技能 ID 已弃用，请改用合并后的技能：{replacements}")
        disabled = [item for item in requested if not by_id[item].enabled]
        if disabled:
            raise ApiError(
                f"技能已禁用，请先在「设置 → 提示词技能（Skill）」中启用：{'、'.join(disabled)}"
            )
        active = [skill for skill in catalog if skill.enabled and not skill.deprecated]
        if exclusive and requested:
            selected = [by_id[item] for item in dict.fromkeys(requested)]
        else:
            picked = [by_id[item] for item in dict.fromkeys(requested)]
            picked_ids = {skill.id for skill in picked}
            selected = [
                skill for skill in active
                if skill.auto_apply and skill.matches(ctx) and skill.id not in picked_ids
            ] + picked
        if layer:
            selected = [skill for skill in selected if skill.layer == layer]
        return sorted(
            selected,
            key=lambda item: (LAYER_ORDER[item.layer], item.priority, item.id),
        )

    def render(self, ctx: PromptContext, skills: list[Skill]) -> str:
        variables = ctx.variables()
        parts = [render_template(skill.body, variables).strip() for skill in skills]
        rendered = "\n".join(part for part in parts if part)
        if len(rendered) > MAX_SYSTEM_CHARS:
            raise ApiError(
                f"生效的提示词技能总长度超过 {MAX_SYSTEM_CHARS} 字符，请精简自定义技能。"
            )
        return rendered

    def constraints(self, skills: list[Skill]) -> dict[str, Any]:
        merged: dict[str, Any] = {}
        for skill in skills:
            for key, value in skill.constraints.items():
                if key == "max_chars":
                    try:
                        merged[key] = min(int(merged.get(key, value)), int(value))
                    except (TypeError, ValueError):
                        continue
                else:
                    merged[key] = value
        return merged

    def save_user_skill(self, payload: dict[str, Any]) -> Skill:
        self.user_dir.mkdir(parents=True, exist_ok=True)
        skill_id = str(payload.get("id") or "").strip()
        if not SKILL_ID_PATTERN.fullmatch(skill_id):
            raise ApiError("技能 ID 只能包含字母、数字、点、下划线和连字符（2-64 字符）。")
        target = (self.user_dir / f"{skill_id}.md").resolve()
        if target.parent != self.user_dir.resolve():
            raise ApiError("技能文件路径无效。")
        builtin = self.get(skill_id)
        base_dict = builtin.public_dict() if builtin else {}
        meta = {
            "id": skill_id,
            "name": str(payload.get("name") or base_dict.get("name") or skill_id).strip(),
            "version": str(payload.get("version") or base_dict.get("version") or "1.0.0").strip(),
            "layer": str(payload.get("layer") or base_dict.get("layer") or "task").strip(),
            "priority": payload.get("priority", base_dict.get("priority", 50)),
            "enabled": payload.get("enabled", base_dict.get("enabled", True)),
            "auto_apply": payload.get("auto_apply", base_dict.get("auto_apply", True)),
            "modes": payload.get("modes", base_dict.get("modes", [])),
            "workflows": payload.get("workflows", base_dict.get("workflows", [])),
            "languages": payload.get("languages", base_dict.get("languages", [])),
            "when_all": payload.get("when_all", base_dict.get("when_all", [])),
            "when_any": payload.get("when_any", base_dict.get("when_any", [])),
            "constraints": payload.get("constraints", base_dict.get("constraints", {})),
            "issue_messages": payload.get(
                "issue_messages", base_dict.get("issue_messages", {})
            ),
        }
        body = payload.get("body")
        if body is None and builtin is not None:
            body = builtin.body
        skill = replace(
            build_skill(meta, str(body or ""), source="user", path=str(target)),
            overrides_builtin=builtin is not None,
        )
        content = dump_skill_doc(skill)
        if len(content) > MAX_SKILL_BODY_CHARS + 2000:
            raise ApiError("技能文件内容过大。")
        try:
            target.write_text(content, encoding="utf-8")
        except OSError as exc:
            raise ApiError(f"保存技能失败：{exc}") from exc
        self.refresh(force=True)
        return skill

    def delete_user_skill(self, skill_id: str) -> bool:
        skill_id = str(skill_id or "").strip()
        if not SKILL_ID_PATTERN.fullmatch(skill_id):
            raise ApiError("技能 ID 无效。")
        target = (self.user_dir / f"{skill_id}.md").resolve()
        if target.parent != self.user_dir.resolve() or not target.is_file():
            return False
        try:
            target.unlink()
        except OSError as exc:
            raise ApiError(f"删除技能失败：{exc}") from exc
        self.refresh(force=True)
        return True


REGISTRY = SkillRegistry()
