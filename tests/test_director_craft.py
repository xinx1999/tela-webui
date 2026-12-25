"""Tests for director craft skills: physical causality, phase state machine, continuity ledger."""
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
    ISSUE_MESSAGE_KEYS,
    PHASE_ISSUE_KEYS,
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

MESSAGES = SkillRegistry(
    BUILTIN_SKILLS_DIR, Path(tempfile.gettempdir()) / "unused-tela-director"
).issue_messages()


def _validation(text: str, *, language: str = "en", **kwargs) -> list[str]:
    return ai_prompt_validation_issues(
        text, language=language, issue_messages=MESSAGES, **kwargs
    )


class DirectorCraftSkillTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = Path(tempfile.mkdtemp(prefix="tela-director-"))
        self.registry = SkillRegistry(BUILTIN_SKILLS_DIR, self.temp / "user")

    def tearDown(self) -> None:
        shutil.rmtree(self.temp, ignore_errors=True)

    def _system(self, payload: dict) -> str:
        return build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]

    def test_base_quality_carries_causality_camera_and_sound_formulas(self) -> None:
        skill = self.registry.get("base.quality")
        for phrase in ("物理因果链", "驱动力", "接触点", "镜头运动公式", "运动类型 + 幅度 + 速度 + 动机", "三层声音设计"):
            self.assertIn(phrase, skill.body)
        payload = {
            "mode": "generate",
            "instruction": "雨夜街头，女孩撑伞回头",
            "language": "zh",
            "workflow": "text",
        }
        system = self._system(payload)
        for phrase in ("物理因果链", "镜头运动公式", "三层声音设计"):
            self.assertIn(phrase, system)

    def test_phase_state_skill_owns_issue_message_and_applies_to_video(self) -> None:
        self.assertEqual(PHASE_ISSUE_KEYS, {"negative_constraint_pileup"})
        self.assertTrue(PHASE_ISSUE_KEYS <= set(ISSUE_MESSAGE_KEYS))
        self.assertTrue(PHASE_ISSUE_KEYS <= set(MESSAGES))
        payload = {
            "mode": "generate",
            "instruction": "雨夜街头，女孩撑伞回头",
            "language": "zh",
            "workflow": "text",
        }
        selected = self.registry.select(PromptContext.from_payload(payload))
        self.assertIn("constraint.phase-state", {skill.id for skill in selected})
        self.assertTrue(PHASE_ISSUE_KEYS <= set(self.registry.issue_messages(selected)))
        system = self._system(payload)
        self.assertIn("进入状态 → 正向动作集 → 结束条件", system)
        self.assertIn("阶段结束条件", MESSAGES["negative_constraint_pileup"])

    def test_phase_state_skill_can_be_disabled_by_user_skill(self) -> None:
        payload = {
            "mode": "generate",
            "instruction": "雨夜街头，女孩撑伞回头",
            "language": "zh",
            "workflow": "text",
        }
        self.assertIn("进入状态 → 正向动作集 → 结束条件", self._system(payload))
        self.registry.save_user_skill({"id": "constraint.phase-state", "enabled": False})
        self.assertNotIn("进入状态 → 正向动作集 → 结束条件", self._system(payload))
        self.assertTrue(self.registry.delete_user_skill("constraint.phase-state"))

    def test_continuity_ledger_applies_to_drama_shot_and_extend_only(self) -> None:
        skill = self.registry.get("constraint.continuity-ledger")
        for phrase in ("承接账本", "镜头控制", "输出前质量闸", "光线方向", "机位轴向"):
            self.assertIn(phrase, skill.body)
        for payload, expected in (
            (
                {
                    "mode": "generate",
                    "instruction": "她推门走出画面",
                    "language": "zh",
                    "workflow": "text",
                    "context": {"drama_shot_only": True},
                },
                True,
            ),
            (
                {
                    "mode": "generate",
                    "instruction": "她继续向前走",
                    "language": "zh",
                    "workflow": "extend",
                },
                True,
            ),
            (
                {
                    "mode": "generate",
                    "instruction": "雨夜街头，女孩撑伞回头",
                    "language": "zh",
                    "workflow": "text",
                },
                False,
            ),
        ):
            ctx = PromptContext.from_payload(payload)
            ids = {item.id for item in self.registry.select(ctx)}
            self.assertEqual("constraint.continuity-ledger" in ids, expected, ctx.workflow)
            self.assertEqual("承接账本" in self._system(payload), expected, ctx.workflow)

    def test_drama_shot_and_extend_declare_phase_handoff(self) -> None:
        drama = {
            "mode": "optimize",
            "prompt": "她推门走进办公室，镜头跟移。",
            "language": "zh",
            "workflow": "text",
            "context": {"drama_shot_only": True, "state_carry": "凌霜已拿到钥匙"},
        }
        self.assertIn("结束状态即为下一镜的进入状态", self._system(drama))
        extend = {
            "mode": "generate",
            "instruction": "她继续向前走",
            "language": "zh",
            "workflow": "extend",
        }
        self.assertIn("承接状态 → 新动作 → 结束状态", self._system(extend))
        self.assertIn("前一段结尾的物理结果", self._system(extend))

    def test_repair_message_includes_phase_guidance(self) -> None:
        message = build_ai_repair_message(
            {
                "mode": "generate",
                "instruction": "雨夜街头，女孩撑伞回头",
                "language": "zh",
                "workflow": "text",
            },
            ["否定约束堆砌（4 处）：改用「阶段结束条件 → 下一阶段正向动作」表达边界"],
        )
        self.assertIn("阶段结束条件", message)


class NegativeConstraintPileupTests(unittest.TestCase):
    def test_valid_prompt_has_no_phase_issues(self) -> None:
        self.assertEqual(_validation(VALID_ONE_TAKE), [])

    def test_three_or_more_negative_clauses_flagged(self) -> None:
        zh = (
            "她推门走进办公室，不要切镜，不要出现新人物，不要添加文字，"
            "不要改变服装，镜头缓缓推近。"
        )
        issues = _validation(zh, language="zh", constraints={"forbid_sections": True})
        self.assertTrue(any("否定约束堆砌（4 处）" in item for item in issues), issues)

        en = VALID_ONE_TAKE.replace(
            "She keeps her gaze on the shop window,",
            "Do not cut, avoid new characters, do not add text, never change her coat,",
        )
        issues = _validation(en)
        self.assertTrue(any("否定约束堆砌" in item for item in issues), issues)

    def test_one_or_two_negative_clauses_allowed(self) -> None:
        text = VALID_ONE_TAKE.replace(
            "She keeps her gaze on the shop window,",
            "Do not cut, avoid new characters,",
        )
        self.assertEqual(_validation(text), [])

    def test_check_follows_skill_issue_messages(self) -> None:
        pileup = "不要切镜，不要加人物，不要改光线，不要出现文字。"
        issues = _validation(pileup, language="zh", constraints={"forbid_sections": True})
        self.assertTrue(any("否定约束堆砌" in item for item in issues), issues)
        without_phase = {key: value for key, value in MESSAGES.items() if key not in PHASE_ISSUE_KEYS}
        self.assertEqual(
            ai_prompt_validation_issues(
                pileup,
                language="zh",
                issue_messages=without_phase,
                constraints={"forbid_sections": True},
            ),
            [],
        )

    def test_check_not_applied_to_image_workflow(self) -> None:
        temp = Path(tempfile.mkdtemp(prefix="tela-director-img-"))
        try:
            registry = SkillRegistry(BUILTIN_SKILLS_DIR, temp / "user")
            ctx = PromptContext.from_payload(
                {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "image"}
            )
            messages = registry.issue_messages(registry.select(ctx))
            self.assertFalse(PHASE_ISSUE_KEYS & messages.keys())
            self.assertEqual(
                ai_prompt_validation_issues(
                    "不要切镜，不要加人物，不要改光线。",
                    language="zh",
                    issue_messages=messages,
                    constraints={"forbid_sections": True},
                ),
                [],
            )
        finally:
            shutil.rmtree(temp, ignore_errors=True)


class DirectorCraftRetryTests(unittest.TestCase):
    def test_ai_prompt_retries_on_negative_constraint_pileup(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        bad = VALID_ONE_TAKE.replace(
            "She keeps her gaze on the shop window,",
            "Do not cut, avoid new characters, do not add text, never change her coat,",
        )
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
        self.assertIn("否定约束堆砌", chat.call_args.args[1][-1]["content"])


if __name__ == "__main__":
    unittest.main()
