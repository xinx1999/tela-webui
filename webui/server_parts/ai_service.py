from __future__ import annotations

import re
import sys
from typing import Any

from webui.base.core import ApiError
from webui.workspaces.ai_prompts import (
    ai_generate_allows_segments,
    ai_prompt_validation_issues,
    build_ai_drama_episode_messages,
    build_ai_drama_plan_messages,
    build_ai_prompt_messages,
    build_ai_repair_message,
    build_ai_storyboard_messages,
    clean_ai_prompt,
    normalize_explicit_ai_segments,
    requested_ai_segment_count,
    resolve_episode_pacing,
    restore_canvas_mentions,
)
from webui.workspaces.drama import (
    _drama_text,
    _extract_ai_storyboard_missing_assets,
    _extract_json_array,
    _extract_json_object,
    _normalize_ai_drama_draft,
    _normalize_ai_drama_plan,
    _normalize_ai_storyboard,
)
from webui.workspaces.prompt_skills import (
    REGISTRY,
    PromptContext,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AiService:
    """AI 提示词、短剧起稿、分集扩写与 AI 拆解的后端封装。

    从 App 抽出；状态由宿主注入，测试 patch 的 call_ai_chat 走 _server 动态引用。
    """

    def __init__(self, *, settings: Any, drama_series: Any) -> None:
        self.settings = settings
        self.drama_series = drama_series

    def ai_prompt(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        raw_skill_ids = payload.get("skill_ids")
        if raw_skill_ids is None:
            skill_ids = None
        elif isinstance(raw_skill_ids, list):
            skill_ids = [str(item).strip() for item in raw_skill_ids if str(item).strip()]
        else:
            raise ApiError("skill_ids 必须是技能 ID 数组。")
        exclusive = bool(payload.get("skill_exclusive", False))
        ctx = PromptContext.from_payload(payload)
        if ctx.mode not in {"optimize", "generate"}:
            raise ApiError("AI 提示词模式无效。")
        selected_skills = REGISTRY.select(ctx, skill_ids, exclusive=exclusive)
        system_skills = [skill for skill in selected_skills if skill.layer != "repair"]
        guard_constraints = REGISTRY.constraints(system_skills)
        issue_messages = REGISTRY.issue_messages(system_skills)
        messages = build_ai_prompt_messages(payload, skill_ids, exclusive=exclusive)
        mode = ctx.mode
        language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
        instruction = str(payload.get("instruction") or "")
        source_prompt = (
            str(payload.get("prompt") or "") if mode == "optimize" else ""
        )
        explicit_segments = (
            requested_ai_segment_count(instruction)
            if mode == "generate"
            else None
        )
        allows_segments = (
            explicit_segments is not None
            or ai_generate_allows_segments(instruction)
        )
        canvas_mention_tokens = [
            str(item.get("token") or "") if isinstance(item, dict) else str(item)
            for item in (ctx.context.get("canvas_mentions") or [])
            if isinstance(item, (dict, str))
        ]
        canvas_mention_tokens = [
            token for token in dict.fromkeys(canvas_mention_tokens) if token
        ][:16]

        def prepare(
            raw_content: str,
            finish_reason: str,
            *,
            retry: bool = False,
        ) -> tuple[str, list[str]]:
            if finish_reason == "length":
                raise ApiError(
                    "AI 修正输出达到长度上限，提示词可能不完整。请重试，"
                    "或在「AI 模型」中更换支持更长输出的模型。"
                    if retry
                    else "AI 输出达到长度上限，提示词可能不完整。请重试，"
                    "或在「AI 模型」中更换支持更长输出的模型。",
                    502,
                )
            candidate = clean_ai_prompt(raw_content)
            if not candidate:
                raise ApiError(
                    "AI 修正后返回了空提示词，请重试或更换模型。"
                    if retry
                    else "AI 模型返回了空提示词，请重试，或在「AI 模型」中更换模型。",
                    502,
                )
            if canvas_mention_tokens:
                candidate = restore_canvas_mentions(
                    candidate,
                    canvas_mention_tokens,
                )
            if mode == "generate":
                if explicit_segments:
                    candidate = normalize_explicit_ai_segments(
                        candidate,
                        explicit_segments,
                    )
                elif not allows_segments and "||" in candidate:
                    candidate = re.sub(
                        r"\s*\|\|\s*",
                        "\n\n",
                        candidate,
                    ).strip()
            issues = ai_prompt_validation_issues(
                candidate,
                language=language,
                source_prompt=source_prompt,
                mode=mode,
                explicit_segments=explicit_segments,
                constraints=guard_constraints,
                issue_messages=issue_messages,
            )
            return candidate, issues

        content, usage, finish_reason = _server_module().call_ai_chat(
            settings,
            messages,
            temperature=0.55,
            max_tokens=4096,
            timeout=180,
        )
        prompt, issues = prepare(content, finish_reason)
        if issues:
            corrections = issues[:8]
            retry_content = build_ai_repair_message(payload, corrections, skill_ids, exclusive=exclusive)
            retry_messages = [
                *messages,
                {"role": "assistant", "content": content},
                {"role": "user", "content": retry_content},
            ]
            content, usage, finish_reason = _server_module().call_ai_chat(
                settings,
                retry_messages,
                temperature=0.35,
                max_tokens=4096,
                timeout=180,
            )
            prompt, remaining_issues = prepare(
                content,
                finish_reason,
                retry=True,
            )
            if remaining_issues:
                detail = "；".join(remaining_issues[:8])
                language_prefix = issue_messages.get("output_language_wrong", "").split("{", 1)[0]
                segments_prefix = issue_messages.get("explicit_segments_mismatch", "").split("{", 1)[0]
                if (
                    len(remaining_issues) == 1
                    and language_prefix
                    and remaining_issues[0].startswith(language_prefix)
                ):
                    message = (
                        "AI 连续两次未按要求输出目标语言，请重试或更换模型。"
                    )
                elif (
                    len(remaining_issues) == 1
                    and segments_prefix
                    and remaining_issues[0].startswith(segments_prefix)
                ):
                    message = (
                        f"AI 连续两次未按请求生成 {explicit_segments} 个 || 分段，"
                        "请重试或更换模型。"
                    )
                else:
                    message = (
                        f"AI 连续两次未按要求输出（{detail}），"
                        "请重试或更换模型。"
                    )
                raise ApiError(message, 502)
        return {
            "prompt": prompt,
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
            "skills": [skill.id for skill in system_skills],
            "skill_version": REGISTRY.version(),
        }

    def ai_drama_draft(self, payload: dict[str, Any]) -> dict[str, Any]:
        idea = _drama_text(payload.get("idea"), 2000)
        if not idea:
            raise ApiError("请先写一句故事创意。", 400)
        try:
            episode_count = int(payload.get("episode_count") or 1)
        except (TypeError, ValueError):
            episode_count = 1
        episode_count = min(30, max(1, episode_count))
        pacing = resolve_episode_pacing(
            payload.get("episode_seconds"),
            payload.get("shots_per_episode") or payload.get("shot_count"),
        )
        shot_count = pacing["shot_count"]
        episode_seconds = pacing["episode_seconds"]
        style = _drama_text(payload.get("style"), 600)
        genre = _drama_text(payload.get("genre"), 400)
        aspect = _drama_text(payload.get("aspect"), 20) or "9:16"
        plan_messages = build_ai_drama_plan_messages(
            {
                "idea": idea,
                "episode_count": episode_count,
                "shot_count": shot_count,
                "shots_per_episode": shot_count,
                "episode_seconds": episode_seconds,
                "style": style,
                "genre": genre,
                "aspect": aspect,
            }
        )
        settings = self.settings.snapshot()
        plan_content, plan_usage, plan_finish_reason = _server_module().call_ai_chat(
            settings,
            plan_messages,
            temperature=0.55,
            max_tokens=5000,
            timeout=240,
        )
        if plan_finish_reason == "length":
            raise ApiError("AI 分集规划达到长度上限，请减少集数后重试。", 502)
        raw_plan = _extract_json_object(plan_content)
        plan = _normalize_ai_drama_plan(
            raw_plan,
            fallback_idea=idea,
            max_shots=shot_count,
            episode_count=episode_count,
            fallback_style=style,
            fallback_genre=genre,
            fallback_aspect=aspect,
            episode_seconds=episode_seconds,
        )
        episode_messages = build_ai_drama_episode_messages(
            {
                "idea": idea,
                "plan": plan,
                "shot_count": shot_count,
                "episode_seconds": episode_seconds,
            }
        )
        episode_content, episode_usage, episode_finish_reason = _server_module().call_ai_chat(
            settings,
            episode_messages,
            temperature=0.55,
            max_tokens=5000,
            timeout=240,
        )
        if episode_finish_reason == "length":
            raise ApiError("AI 第一集分镜达到长度上限，请减少每集镜头数后重试。", 502)
        raw_episode = _extract_json_object(episode_content)
        draft = _normalize_ai_drama_draft(
            {
                **plan,
                "script": raw_episode.get("script"),
                "shots": raw_episode.get("shots"),
            },
            fallback_idea=idea,
            max_shots=shot_count,
            episode_count=episode_count,
            fallback_style=style,
            fallback_genre=genre,
            fallback_aspect=aspect,
            episode_seconds=episode_seconds,
        )
        return {
            "draft": draft,
            "model": str(settings.get("ai_model") or ""),
            "usage": {
                "plan": plan_usage,
                "episode": episode_usage,
                "total_tokens": (
                    int(plan_usage.get("total_tokens") or 0)
                    + int(episode_usage.get("total_tokens") or 0)
                ),
            },
        }

    def ai_drama_episode(self, payload: dict[str, Any]) -> dict[str, Any]:
        series_id = _drama_text(payload.get("series_id"), 120)
        if not series_id:
            raise ApiError("缺少短剧系列 ID，无法扩写本集。", 400)
        series = self.drama_series.get(series_id)
        episodes = series.get("episodes") if isinstance(series.get("episodes"), list) else []
        if not episodes:
            raise ApiError("当前短剧缺少分集规划，请先使用 AI 帮我起稿。", 409)
        try:
            episode_number = int(payload.get("episode_number") or 1)
        except (TypeError, ValueError):
            episode_number = 1
        if episode_number < 1 or episode_number > len(episodes):
            raise ApiError("当前集数不在短剧规划范围内。", 400)
        pacing = resolve_episode_pacing(
            payload.get("episode_seconds") or series.get("episode_seconds"),
            payload.get("shot_count") or series.get("shots_per_episode"),
        )
        shot_count = pacing["shot_count"]
        episode_seconds = pacing["episode_seconds"]
        episode = episodes[episode_number - 1]
        previous_episode = episodes[episode_number - 2] if episode_number > 1 else {}
        messages = build_ai_drama_episode_messages(
            {
                "idea": _drama_text(series.get("logline"), 2000),
                "plan": series,
                "episode": episode,
                "episode_number": episode_number,
                "previous_episode": previous_episode,
                "state_carry": _drama_text(
                    payload.get("state_carry") or series.get("state_carry"),
                    4000,
                ),
                "current_script": _drama_text(payload.get("script"), 12000),
                "shot_count": shot_count,
                "episode_seconds": episode_seconds,
            }
        )
        settings = self.settings.snapshot()
        content, usage, finish_reason = _server_module().call_ai_chat(
            settings,
            messages,
            temperature=0.55,
            max_tokens=6000,
            timeout=240,
        )
        if finish_reason == "length":
            raise ApiError("AI 本集扩写达到长度上限，请减少镜头数后重试。", 502)
        raw_episode = _extract_json_object(content)
        script = _drama_text(raw_episode.get("script"), 12000)
        if not script:
            raise ApiError("AI 没有返回可用的本集剧本，请重试或换模型。", 502)
        raw_shots = raw_episode.get("shots") if isinstance(raw_episode.get("shots"), list) else []
        shots = _normalize_ai_storyboard(
            raw_shots,
            series.get("characters") if isinstance(series.get("characters"), list) else [],
            series.get("scenes") if isinstance(series.get("scenes"), list) else [],
            max_shots=shot_count,
        )
        if not shots:
            raise ApiError("AI 没有返回可用的本集分镜，请重试或换模型。", 502)
        return {
            "episode_number": episode_number,
            "title": _drama_text(episode.get("title"), 80),
            "script": script,
            "shots": shots,
            "missing_assets": _extract_ai_storyboard_missing_assets(
                raw_shots,
                series.get("characters") if isinstance(series.get("characters"), list) else [],
                series.get("scenes") if isinstance(series.get("scenes"), list) else [],
            ),
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
        }

    def ai_storyboard(self, payload: dict[str, Any]) -> dict[str, Any]:
        script = _drama_text(payload.get("script"), 12000)
        if not script:
            raise ApiError("剧本内容为空，无法拆解。", 400)
        try:
            shot_count = int(payload.get("shot_count") or 8)
        except (TypeError, ValueError):
            shot_count = 8
        shot_count = min(24, max(1, shot_count))
        characters = payload.get("characters") if isinstance(payload.get("characters"), list) else []
        scenes = payload.get("scenes") if isinstance(payload.get("scenes"), list) else []
        char_names = [
            str(item.get("name", "")).strip()
            for item in characters if isinstance(item, dict) and item.get("name")
        ]
        scene_names = [
            str(item.get("name", "")).strip()
            for item in scenes if isinstance(item, dict) and item.get("name")
        ]
        style = _drama_text(payload.get("style"), 2000)
        raw_skill_ids = payload.get("skill_ids")
        if raw_skill_ids is None:
            skill_ids = ["task.storyboard-split"]
        elif isinstance(raw_skill_ids, list):
            skill_ids = [str(item).strip() for item in raw_skill_ids if str(item).strip()]
        else:
            raise ApiError("skill_ids 必须是技能 ID 数组。")
        exclusive = bool(payload.get("skill_exclusive", False))
        split_payload = {
            "mode": "storyboard-split",
            "script": script,
            "context": {
                "shot_count": shot_count,
                "style": style,
                "character_names": char_names,
                "scene_names": scene_names,
            },
        }
        messages = build_ai_storyboard_messages(split_payload, skill_ids, exclusive=exclusive)
        selected = REGISTRY.select(
            PromptContext.from_payload(split_payload), skill_ids, exclusive=exclusive
        )
        settings = self.settings.snapshot()
        content, usage, finish_reason = _server_module().call_ai_chat(
            settings, messages, temperature=0.4, max_tokens=6000, timeout=240,
        )
        if finish_reason == "length":
            raise ApiError("AI 输出达到长度上限，请减少镜头数后重试。", 502)
        raw_shots = _extract_json_array(content)
        shots = _normalize_ai_storyboard(raw_shots, characters, scenes, max_shots=shot_count)
        if not shots:
            raise ApiError("AI 没有返回可用的分镜，请重试或换模型。", 502)
        return {
            "shots": shots,
            "missing_assets": _extract_ai_storyboard_missing_assets(raw_shots, characters, scenes),
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
            "skills": [skill.id for skill in selected],
            "skill_version": REGISTRY.version(),
        }
