"""Tests for semantic-lock skills and prompt craft validation checks."""
from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.workspaces.ai_prompts import (
    ai_prompt_validation_issues,
    build_ai_prompt_messages,
    build_ai_repair_message,
)
from webui.workspaces.prompt_skills import (
    BUILTIN_SKILLS_DIR,
    CRAFT_ISSUE_KEYS,
    ISSUE_MESSAGE_KEYS,
    PromptContext,
    SkillRegistry,
)

VALID_ONE_TAKE = (
    "integrated_multimodal_description: [Shot 1] Live-action, 9:16 vertical, "
    "handheld smartphone first-person POV, 35mm film, 15 seconds long, "
    "one continuous unbroken take with no cuts. A woman in a red coat walks along "
    "a rainy street. She keeps her gaze on the shop window, through 00:15.000.\n"
    "overall_soundscape: Steady rain on the pavement and distant traffic.\n"
    "non_diegetic_music: N/A"
)

CRAFT_MESSAGES = SkillRegistry(BUILTIN_SKILLS_DIR, Path(tempfile.gettempdir()) / "unused-tela-user").issue_messages()


def _validation(text: str, *, language: str = "en", **kwargs) -> list[str]:
    return ai_prompt_validation_issues(
        text,
        language=language,
        issue_messages=CRAFT_MESSAGES,
        **kwargs,
    )


class SemanticLockSkillTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = Path(tempfile.mkdtemp(prefix="tela-craft-"))
        self.registry = SkillRegistry(BUILTIN_SKILLS_DIR, self.temp / "user")

    def tearDown(self) -> None:
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_semantic_lock_applies_to_optimize_and_generate(self) -> None:
        optimize = {
            "mode": "optimize",
            "prompt": "A cat sits by a rainy window.",
            "instruction": "只改光线",
            "language": "zh",
            "workflow": "text",
        }
        selected = {skill.id for skill in self.registry.select(PromptContext.from_payload(optimize))}
        self.assertIn("constraint.semantic-lock", selected)
        system = build_ai_prompt_messages(optimize, registry=self.registry)[0]["content"]
        self.assertIn("局部修改只改用户明确点名的维度", system)
        self.assertIn("不得原样写进最终提示词", system)

        optimize_skill = self.registry.get("task.optimize.base")
        self.assertNotIn("补全缺失的视觉与声音信息", optimize_skill.body)
        self.assertIn("不得新增动作、情绪、关系、角色、道具或场景", optimize_skill.body)
        self.assertIn("严格按最小改动保留其余内容", optimize_skill.body)

        for workflow in ("image", "reference", "frames"):
            payload = {
                "mode": "optimize",
                "prompt": "A cat sits by a rainy window.",
                "language": "zh",
                "workflow": workflow,
            }
            ids = {skill.id for skill in self.registry.select(PromptContext.from_payload(payload))}
            self.assertIn("constraint.semantic-lock", ids, workflow)

        generate = {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"}
        self.assertIn(
            "constraint.semantic-lock",
            {skill.id for skill in self.registry.select(PromptContext.from_payload(generate))},
        )

    def test_semantic_lock_can_be_disabled_by_user_skill(self) -> None:
        payload = {
            "mode": "optimize",
            "prompt": "A cat sits by a rainy window.",
            "language": "zh",
            "workflow": "text",
        }
        before = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("局部修改只改用户明确点名的维度", before)
        self.registry.save_user_skill({"id": "constraint.semantic-lock", "enabled": False})
        after = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertNotIn("局部修改只改用户明确点名的维度", after)
        self.assertTrue(self.registry.delete_user_skill("constraint.semantic-lock"))
        self.assertEqual(
            build_ai_prompt_messages(payload, registry=self.registry)[0]["content"],
            before,
        )

    def test_craft_and_repair_skills_are_wired(self) -> None:
        self.assertTrue(CRAFT_ISSUE_KEYS <= set(CRAFT_MESSAGES))
        self.assertTrue(CRAFT_ISSUE_KEYS <= set(ISSUE_MESSAGE_KEYS))
        video_ctx = PromptContext.from_payload(
            {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"}
        )
        video_skills = self.registry.select(video_ctx)
        self.assertIn("constraint.prompt-craft", {skill.id for skill in video_skills})
        self.assertTrue(CRAFT_ISSUE_KEYS <= set(self.registry.issue_messages(video_skills)))
        self.assertIn(
            "首句补齐画幅",
            build_ai_repair_message(
                {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"},
                ["结尾时间码 00:12.000 与开头声明的 00:15.000 秒不一致"],
            ),
        )
        for workflow in ("image", "storyboard", "canvas", "drama-shot"):
            payload = {
                "mode": "generate",
                "instruction": "雨夜街头",
                "language": "zh",
                "workflow": "image" if workflow in {"canvas", "drama-shot"} else workflow,
                "context": (
                    {"canvas_prompt": True}
                    if workflow == "canvas"
                    else {"drama_shot_only": True}
                    if workflow == "drama-shot"
                    else {}
                ),
            }
            ctx = PromptContext.from_payload(payload)
            self.assertNotIn(
                "constraint.prompt-craft",
                {skill.id for skill in self.registry.select(ctx)},
                workflow,
            )


class PromptCraftValidationTests(unittest.TestCase):
    def test_valid_one_take_prompt_has_no_issues(self) -> None:
        self.assertEqual(_validation(VALID_ONE_TAKE), [])

    def test_duration_out_of_range(self) -> None:
        for bad in ("3 seconds long", "16 seconds long"):
            with self.subTest(bad=bad):
                prompt = VALID_ONE_TAKE.replace("15 seconds long", bad)
                issues = _validation(prompt)
                self.assertTrue(any("4–15 秒" in item for item in issues), issues)
                self.assertFalse(any("结尾时间码" in item for item in issues), issues)

    def test_duration_closure_mismatch(self) -> None:
        prompt = VALID_ONE_TAKE.replace("through 00:15.000", "through 00:12.000")
        issues = _validation(prompt)
        self.assertIn("结尾时间码 00:12.000 与开头声明的 00:15.000 秒不一致", issues)

    def test_one_take_requires_unbroken_marker(self) -> None:
        prompt = VALID_ONE_TAKE.replace(
            "one continuous unbroken take with no cuts. ", ""
        )
        issues = _validation(prompt)
        self.assertTrue(any("one continuous unbroken take with no cuts" in item for item in issues), issues)
        self.assertNotIn("结尾时间码 00:12.000 与开头声明的 00:15.000 秒不一致", issues)

        multi_shot = (
            "integrated_multimodal_description: [Shot 1] Live-action, 16:9 widescreen, "
            "15 seconds long. At 00:00.000, a woman enters a cafe. "
            "[Shot 2] At 00:06.000, she sits by the window, through 00:15.000.\n"
            "overall_soundscape: Soft chair scrape and quiet room tone.\n"
            "non_diegetic_music: N/A"
        )
        self.assertFalse(
            any("one continuous unbroken take" in item for item in _validation(multi_shot)),
            _validation(multi_shot),
        )

    def test_aspect_ratio_required_in_opening(self) -> None:
        prompt = VALID_ONE_TAKE.replace("9:16 vertical, ", "")
        self.assertTrue(any("首句定调必须写明画幅" in item for item in _validation(prompt)), _validation(prompt))

    def test_visual_tier_mixed_rejected(self) -> None:
        prompt = VALID_ONE_TAKE.replace("35mm film,", "35mm film, 3DCG, ")
        self.assertTrue(any("视觉档位冲突" in item for item in _validation(prompt)), _validation(prompt))

    def test_meta_prompt_leak_rejected(self) -> None:
        prompt = VALID_ONE_TAKE.replace(
            "a rainy street.",
            "a rainy street with FACS AU1 markers, negative_prompt: blur.",
        )
        issues = _validation(prompt)
        self.assertTrue(any("FACS" in item and "AU1" in item and "negative_prompt" in item for item in issues), issues)

    def test_soundscape_duplication_rejected(self) -> None:
        copied = "A woman in a red coat walks along a rainy street."
        prompt = VALID_ONE_TAKE.replace(
            "overall_soundscape: Steady rain on the pavement and distant traffic.",
            f"overall_soundscape: {copied} Steady rain on the pavement.",
        )
        self.assertTrue(
            any("整句照抄" in item for item in _validation(prompt)),
            _validation(prompt),
        )

    def test_craft_checks_follow_skill_issue_messages(self) -> None:
        broken = (
            "integrated_multimodal_description: [Shot 1] Live-action, 3DCG, 16 seconds long. "
            "FACS AU1 appears.\n"
            "overall_soundscape: Rain.\n"
            "non_diegetic_music: N/A"
        )
        self.assertGreaterEqual(len(_validation(broken)), 5)
        without_craft = {
            key: value for key, value in CRAFT_MESSAGES.items()
            if key not in CRAFT_ISSUE_KEYS
        }
        self.assertEqual(
            ai_prompt_validation_issues(broken, language="en", issue_messages=without_craft),
            [],
        )

    def test_craft_checks_not_applied_to_image_workflow(self) -> None:
        ctx = PromptContext.from_payload(
            {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "image"}
        )
        registry = SkillRegistry(BUILTIN_SKILLS_DIR, Path(tempfile.gettempdir()) / "unused-tela-user")
        messages = registry.issue_messages(registry.select(ctx))
        self.assertFalse(CRAFT_ISSUE_KEYS & messages.keys())
        self.assertEqual(
            ai_prompt_validation_issues(
                "16 seconds long, 3DCG, FACS AU1",
                language="en",
                issue_messages=messages,
                constraints={"forbid_sections": True},
            ),
            [],
        )


class PromptCraftRetryTests(unittest.TestCase):
    def test_ai_prompt_retries_on_duration_closure_mismatch(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        bad = VALID_ONE_TAKE.replace("through 00:15.000", "through 00:12.000")
        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        with patch("webui.server.call_ai_chat", side_effect=[(bad, {}, "stop"), (VALID_ONE_TAKE, {}, "stop")]) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "a woman in a red coat on a rainy street",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(chat.call_count, 2)
        self.assertEqual(result["prompt"], VALID_ONE_TAKE)
        self.assertIn("结尾时间码 00:12.000 与开头声明的 00:15.000 秒不一致", chat.call_args.args[1][-1]["content"])


if __name__ == "__main__":
    unittest.main()
