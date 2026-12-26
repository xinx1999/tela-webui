"""Tests for declarative prompt skills and their guard constraints."""
from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.core import ApiError
from webui.workspaces.ai_prompts import (
    ai_prompt_validation_issues,
    build_ai_prompt_messages,
    build_ai_repair_message,
    build_ai_storyboard_messages,
)
from webui.workspaces.prompt_skills import (
    BUILTIN_SKILLS_DIR,
    DEPRECATED_SKILL_REPLACEMENTS,
    ISSUE_MESSAGE_KEYS,
    PromptContext,
    SkillRegistry,
    dump_skill_doc,
    parse_skill_doc,
    render_template,
)


class PromptSkillsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = Path(tempfile.mkdtemp(prefix="tela-skills-"))
        self.user_dir = self.temp / "user"
        self.registry = SkillRegistry(BUILTIN_SKILLS_DIR, self.user_dir)

    def tearDown(self) -> None:
        shutil.rmtree(self.temp, ignore_errors=True)

    def test_builtin_skills_load_and_roundtrip(self) -> None:
        skills = self.registry.list_skills()
        self.assertGreaterEqual(len(skills), 30)
        ids = {skill.id for skill in skills}
        for expected in (
            "base.role",
            "constraint.output-format",
            "schema.h3-reference-six",
            "schema.h3-video-basic",
            "schema.natural-language",
            "task.base",
            "task.canvas",
            "repair.base",
        ):
            self.assertIn(expected, ids)
        for skill in skills:
            parsed = parse_skill_doc(dump_skill_doc(skill))
            self.assertEqual(parsed.id, skill.id)
            self.assertEqual(parsed.body, skill.body)
            self.assertEqual(parsed.layer, skill.layer)
            self.assertEqual(parsed.constraints, skill.constraints)
            self.assertEqual(parsed.issue_messages, skill.issue_messages)

    def test_deprecated_skill_aliases_target_live_builtin_ids(self) -> None:
        ids = {skill.id for skill in self.registry.list_skills()}
        self.assertTrue(set(DEPRECATED_SKILL_REPLACEMENTS).isdisjoint(ids))
        for replacement in DEPRECATED_SKILL_REPLACEMENTS.values():
            self.assertIn(replacement, ids)

    def test_builtin_skills_discovered_in_subfolders(self) -> None:
        builtin_dir = BUILTIN_SKILLS_DIR
        self.assertEqual(list(builtin_dir.glob("*.md")), [])
        for skill_id, rel_path in (
            ("base.quality", "base/quality.md"),
            ("constraint.semantic-lock", "constraint/semantic-lock.md"),
            ("schema.h3-video-basic", "schema/h3-video-basic.md"),
            ("schema.natural-language", "schema/natural-language.md"),
            ("task.generate.video", "task/generate/video.md"),
            ("task.base", "task/shared/base.md"),
            ("task.storyboard-split", "task/storyboard/split.md"),
            ("repair.craft", "repair/craft.md"),
        ):
            skill = self.registry.get(skill_id)
            self.assertIsNotNone(skill, skill_id)
            self.assertEqual(
                Path(skill.path).relative_to(builtin_dir).as_posix(),
                rel_path,
            )

    def test_registry_cache_invalidates_when_skill_moves_folder(self) -> None:
        builtin_dir = self.temp / "builtin"
        builtin_dir.mkdir()
        skill_path = builtin_dir / "custom.test.md"
        skill_path.write_text(
            "---\nid: custom.test\nlayer: task\npriority: 50\n---\n原始正文。\n",
            encoding="utf-8",
        )
        registry = SkillRegistry(builtin_dir, self.user_dir)
        self.assertIsNotNone(registry.get("custom.test"))
        before_version = registry.version()

        target = builtin_dir / "task" / "generate" / "custom-test.md"
        target.parent.mkdir(parents=True)
        skill_path.rename(target)
        self.assertNotEqual(registry.version(), before_version)
        moved = registry.get("custom.test")
        self.assertIsNotNone(moved)
        self.assertEqual(Path(moved.path).resolve(), target.resolve())

    def test_selection_and_constraints_by_workflow(self) -> None:
        ctx = PromptContext.from_payload(
            {
                "mode": "generate",
                "instruction": "雨夜街头",
                "language": "zh",
                "workflow": "text",
            }
        )
        selected = self.registry.select(ctx)
        ids = {skill.id for skill in selected}
        self.assertTrue(ctx.flags["is_generate"])
        self.assertFalse(ctx.flags["is_optimize"])
        self.assertIn("schema.h3-video-basic", ids)
        self.assertNotIn("schema.h3-reference-six", ids)
        self.assertNotIn("repair.base", ids)
        constraints = self.registry.constraints(selected)
        self.assertEqual(
            constraints["required_sections"],
            ["integrated_multimodal_description", "overall_soundscape", "non_diegetic_music"],
        )
        self.assertEqual(constraints["max_chars"], 7000)
        self.assertFalse(constraints.get("forbid_sections", False))

        ref_ctx = PromptContext.from_payload(
            {
                "mode": "generate",
                "instruction": "换人",
                "language": "zh",
                "workflow": "character",
            }
        )
        ref_constraints = self.registry.constraints(self.registry.select(ref_ctx))
        self.assertIn("subject_definitions", ref_constraints["required_sections"])

        image_ctx = PromptContext.from_payload(
            {
                "mode": "generate",
                "instruction": "手冲咖啡",
                "language": "zh",
                "workflow": "image",
            }
        )
        image_constraints = self.registry.constraints(self.registry.select(image_ctx))
        self.assertTrue(image_constraints["forbid_sections"])

    def test_template_rendering(self) -> None:
        self.assertEqual(
            render_template("{{#if ok}}yes{{/if}}{{#if no}}no{{/if}} {{name}}", {"ok": True, "no": False, "name": "A"}),
            "yes A",
        )

    def test_user_override_and_delete(self) -> None:
        payload = {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"}
        original = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        saved = self.registry.save_user_skill(
            {
                "id": "base.role",
                "body": "你是专属提示词专家。只输出正文。",
            }
        )
        self.assertEqual(saved.source, "user")
        self.assertTrue(saved.overrides_builtin)
        updated = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("你是专属提示词专家。", updated)
        self.assertNotIn("MiniMax H3 / Tela 视频与图片提示词专家", updated)
        self.assertTrue(self.registry.delete_user_skill("base.role"))
        restored = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertEqual(restored, original)

    def test_disable_builtin_skill(self) -> None:
        ctx = PromptContext.from_payload(
            {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"}
        )
        self.registry.save_user_skill({"id": "constraint.output-format", "enabled": False})
        ids = {skill.id for skill in self.registry.select(ctx)}
        self.assertNotIn("constraint.output-format", ids)
        constraints = self.registry.constraints(self.registry.select(ctx))
        self.assertNotIn("max_chars", constraints)

    def test_skill_ids_append_by_default_and_exclusive_when_requested(self) -> None:
        payload = {"mode": "generate", "instruction": "雨夜街头", "workflow": "text"}
        role_body = "你是一名 MiniMax H3 / Tela 视频与图片提示词专家。\n只输出最终提示词正文，不要解释、不要标题、不要 Markdown 代码块、不要包在引号里。"
        appended = build_ai_prompt_messages(payload, ["base.role"], registry=self.registry)[0]["content"]
        self.assertIn(role_body, appended)
        self.assertGreater(len(appended), len(role_body))
        exclusive = build_ai_prompt_messages(
            payload, ["base.role"], registry=self.registry, exclusive=True
        )[0]["content"]
        self.assertEqual(exclusive, role_body)
        with self.assertRaises(ApiError):
            build_ai_prompt_messages(payload, ["does.not.exist"], registry=self.registry)
        self.registry.save_user_skill({"id": "base.role", "enabled": False})
        try:
            with self.assertRaises(ApiError) as caught:
                build_ai_prompt_messages(payload, ["base.role"], registry=self.registry)
            self.assertIn("已禁用", str(caught.exception))
        finally:
            self.registry.delete_user_skill("base.role")

    def test_guard_reads_constraints_from_skills(self) -> None:
        issues = ai_prompt_validation_issues(
            "x" * 7001,
            language="en",
            constraints={"max_chars": 7000},
        )
        self.assertTrue(any("7000" in item for item in issues))
        bad_token = "summary: <Picture 1> fully_copy from source."
        self.assertTrue(
            any("非标准保留词" in item for item in ai_prompt_validation_issues(bad_token, language="en"))
        )
        issues = ai_prompt_validation_issues(
            bad_token,
            language="en",
            constraints={"retention_tokens": ["fully_preserved", "weak_reference"]},
        )
        self.assertTrue(any("非标准保留词" in item for item in issues))
        allowed = ai_prompt_validation_issues(
            bad_token,
            language="en",
            constraints={"retention_tokens": ["fully_copy"]},
        )
        self.assertFalse(any("非标准保留词" in item for item in allowed))

    def test_repair_message_uses_repair_skills(self) -> None:
        payload = {"mode": "optimize", "prompt": "A shot.", "language": "en", "workflow": "text"}
        message = build_ai_repair_message(payload, ["缺少字段：overall_soundscape"])
        self.assertIn("缺少字段", message)
        self.assertIn("[Shot 1] 重新编号", message)
        self.assertIn("视频工作流写基础三段式", message)

    def _guard(self, payload: dict[str, object]) -> dict[str, object]:
        ctx = PromptContext.from_payload(payload)
        constraints = self.registry.constraints(self.registry.select(ctx))
        return ctx.guard(constraints)

    def test_guard_switches_come_from_skill_constraints(self) -> None:
        text = self._guard(
            {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"}
        )
        self.assertTrue(text["require_sections"])
        self.assertEqual(text["required_schema"], "basic")
        self.assertFalse(text["forbid_sections"])
        self.assertFalse(text["require_frame_alignment"])
        self.assertFalse(text["forbid_reference_tags"])

        ref = self._guard(
            {"mode": "generate", "instruction": "换人", "language": "zh", "workflow": "reference"}
        )
        self.assertEqual(ref["required_schema"], "reference")

        image = self._guard(
            {"mode": "generate", "instruction": "手冲咖啡", "language": "zh", "workflow": "image"}
        )
        self.assertFalse(image["require_sections"])
        self.assertTrue(image["forbid_sections"])

        edit = self._guard(
            {"mode": "generate", "instruction": "换伞", "language": "zh", "workflow": "edit"}
        )
        self.assertTrue(edit["require_nondiegetic_na"])

        frames = self._guard(
            {
                "mode": "generate",
                "instruction": "首尾帧衔接",
                "language": "zh",
                "workflow": "frames",
                "context": {"seconds": 5, "has_first_frame": True, "has_last_frame": True},
            }
        )
        self.assertTrue(frames["forbid_reference_tags"])
        self.assertTrue(frames["require_frame_alignment"])

        frames_plain = self._guard(
            {
                "mode": "generate",
                "instruction": "首尾帧衔接",
                "language": "zh",
                "workflow": "frames",
            }
        )
        self.assertTrue(frames_plain["forbid_reference_tags"])
        self.assertTrue(frames_plain["require_frame_alignment"])

    def test_disabling_skills_changes_guard_behavior(self) -> None:
        image_payload = {
            "mode": "generate",
            "instruction": "手冲咖啡",
            "language": "zh",
            "workflow": "image",
        }
        self.assertTrue(self._guard(image_payload)["forbid_sections"])
        self.registry.save_user_skill({"id": "schema.natural-language", "enabled": False})
        self.assertFalse(self._guard(image_payload)["forbid_sections"])
        self.registry.delete_user_skill("schema.natural-language")

        frames_payload = {
            "mode": "generate",
            "instruction": "首尾帧衔接",
            "language": "zh",
            "workflow": "frames",
        }
        self.assertTrue(self._guard(frames_payload)["forbid_reference_tags"])
        self.registry.save_user_skill({"id": "constraint.reference-syntax.frames", "enabled": False})
        self.assertFalse(self._guard(frames_payload)["forbid_reference_tags"])
        self.registry.delete_user_skill("constraint.reference-syntax.frames")

        ref_payload = {
            "mode": "generate",
            "instruction": "换人",
            "language": "zh",
            "workflow": "reference",
        }
        self.assertEqual(self._guard(ref_payload)["required_schema"], "reference")
        self.registry.save_user_skill({"id": "schema.h3-reference-six", "enabled": False})
        ref_guard = self._guard(ref_payload)
        self.assertEqual(ref_guard["required_schema"], "")
        self.assertFalse(ref_guard["require_sections"])
        self.registry.delete_user_skill("schema.h3-reference-six")

    def test_every_optimize_workflow_has_dedicated_task_skill(self) -> None:
        expected = {
            "text": "task.base",
            "frames": "task.frames",
            "reference": "task.reference",
            "character": "task.reference",
            "storyboard": "task.storyboard",
            "extend": "task.extend",
            "dub": "task.dub",
            "edit": "task.optimize.edit",
            "image": "task.optimize.image",
            "upscale": "task.optimize.image",
        }
        workflow_task_ids = {
            "task.optimize.image",
            "task.optimize.edit",
            "task.extend",
            "task.dub",
            "task.storyboard",
        }
        for workflow, skill_id in expected.items():
            payload = {
                "mode": "optimize",
                "prompt": "一只猫坐在窗边",
                "language": "zh",
                "workflow": workflow,
            }
            ctx = PromptContext.from_payload(payload)
            self.assertTrue(ctx.flags["is_optimize"], workflow)
            self.assertFalse(ctx.flags["is_generate"], workflow)
            ids = {skill.id for skill in self.registry.select(ctx)}
            self.assertIn(skill_id, ids, workflow)
            self.assertEqual(ids & workflow_task_ids, {skill_id} if skill_id in workflow_task_ids else set(), workflow)
            system = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
            rendered = render_template(
                self.registry.get(skill_id).body, ctx.variables()
            ).strip()
            self.assertTrue(rendered, workflow)
            self.assertIn(rendered, system, workflow)

    def test_optimize_workflow_skill_override_changes_system_prompt(self) -> None:
        payload = {
            "mode": "optimize",
            "prompt": "一只猫坐在窗边。",
            "language": "zh",
            "workflow": "extend",
        }
        before = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("从上一段结尾的动作", before)
        self.registry.save_user_skill(
            {"id": "task.extend", "body": "续写只写新动作，不重复旧剧情。"}
        )
        after = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("续写只写新动作，不重复旧剧情。", after)
        self.assertNotIn("从上一段结尾的动作", after)
        self.registry.delete_user_skill("task.extend")

    def test_ai_prompt_guard_follows_skill_ids_without_workflow_fallback(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        candidate = (
            "integrated_multimodal_description: [Shot 1] A cat sits by a rainy window.\n\n"
            "overall_soundscape: Steady rain and soft room tone.\n\n"
            "non_diegetic_music: N/A"
        )
        with patch("webui.server.call_ai_chat", return_value=(candidate, {}, "stop")) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "a cat by a rainy window",
                    "language": "en",
                    "workflow": "image",
                    "skill_ids": ["base.role", "task.base"],
                    "skill_exclusive": True,
                }
            )
        self.assertEqual(result["prompt"], candidate)
        self.assertEqual(chat.call_count, 1)

    def test_ai_prompt_append_vs_exclusive_modes_agree(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        candidate = "A cat sits by a rainy window, soft natural light, cinematic still."
        payload = {
            "mode": "generate",
            "instruction": "a cat by a rainy window",
            "language": "en",
            "workflow": "image",
            "skill_ids": ["base.role"],
        }
        with patch("webui.server.call_ai_chat", return_value=(candidate, {}, "stop")):
            appended = app.ai_prompt(payload)
        self.assertGreater(len(appended["skills"]), 1)
        self.assertIn("base.role", appended["skills"])
        with patch("webui.server.call_ai_chat", return_value=(candidate, {}, "stop")):
            exclusive = app.ai_prompt({**payload, "skill_exclusive": True})
        self.assertEqual(exclusive["skills"], ["base.role"])

    def test_storyboard_split_messages_come_from_skill(self) -> None:
        payload = {
            "mode": "storyboard-split",
            "script": "凌霜走进办公室，苏屿抬头看她。",
            "context": {
                "shot_count": 6,
                "style": "冷色调写实",
                "character_names": ["凌霜", "苏屿"],
                "scene_names": ["顶层办公室"],
            },
        }
        messages = build_ai_storyboard_messages(payload, registry=self.registry)
        self.assertIn(self.registry.get("task.storyboard-split").body, messages[0]["content"])
        exclusive = build_ai_storyboard_messages(
            payload, registry=self.registry, exclusive=True
        )
        self.assertEqual(exclusive[0]["content"], self.registry.get("task.storyboard-split").body)
        self.assertNotIn("MiniMax H3 / Tela 视频与图片提示词专家", exclusive[0]["content"])
        user = messages[1]["content"]
        for expected in (
            "目标镜头数：6 个",
            "统一影像风格：冷色调写实",
            "可用角色名单：凌霜、苏屿",
            "可用场景名单：顶层办公室",
            "剧本：\n凌霜走进办公室，苏屿抬头看她。",
        ):
            self.assertIn(expected, user)

    def test_ai_storyboard_uses_overridden_skill(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        from webui.workspaces.prompt_skills import REGISTRY

        saved = REGISTRY.save_user_skill(
            {
                "id": "task.storyboard-split",
                "body": "你是专属分镜师。只输出不超过 3 个镜头的 JSON 数组。",
            }
        )
        self.assertEqual(saved.source, "user")
        try:
            app = App.__new__(App)
            app.settings = MemorySettings({"ai_model": "test-model"})
            raw = '[{"prompt": "她走进办公室", "dialogue": "", "characters": ["凌霜"], "scene": "顶层办公室", "seconds": 5}]'
            with patch("webui.server.call_ai_chat", return_value=(raw, {}, "stop")) as chat:
                result = app.ai_storyboard(
                    {
                        "script": "凌霜走进办公室。",
                        "shot_count": 3,
                        "characters": [{"id": "character-ling", "name": "凌霜"}],
                        "scenes": [{"id": "scene-office", "name": "顶层办公室"}],
                        "style": "冷色调",
                        "skill_exclusive": True,
                    }
                )
            system = chat.call_args.args[1][0]["content"]
            self.assertIn("你是专属分镜师。", system)
            self.assertNotIn("你是短剧分镜师。", system)
            self.assertEqual(result["skills"], ["task.storyboard-split"])
            self.assertEqual(result["shots"][0]["character_ids"], ["character-ling"])
            self.assertEqual(result["shots"][0]["scene_id"], "scene-office")
        finally:
            REGISTRY.delete_user_skill("task.storyboard-split")

    def test_every_generate_workflow_has_dedicated_skill(self) -> None:
        expected = {
            "text": "task.generate.video",
            "frames": "task.frames",
            "reference": "task.reference",
            "character": "task.generate.character-swap",
            "storyboard": "task.storyboard",
            "extend": "task.extend",
            "dub": "task.dub",
            "edit": "schema.h3-edit",
            "image": "task.generate.image",
            "upscale": "task.generate.upscale",
        }
        workflow_task_ids = {
            "task.extend",
            "task.dub",
            "task.storyboard",
            "task.generate.upscale",
        }
        for workflow, skill_id in expected.items():
            payload = {
                "mode": "generate",
                "instruction": "雨夜霓虹街头，女孩撑伞回头",
                "language": "zh",
                "workflow": workflow,
            }
            ctx = PromptContext.from_payload(payload)
            ids = {skill.id for skill in self.registry.select(ctx)}
            self.assertIn(skill_id, ids, workflow)
            self.assertEqual(ids & workflow_task_ids, {skill_id} if skill_id in workflow_task_ids else set(), workflow)
            system = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
            rendered = render_template(
                self.registry.get(skill_id).body, ctx.variables()
            ).strip()
            self.assertTrue(rendered, workflow)
            self.assertIn(rendered, system, workflow)

    def test_generate_workflow_skill_override_changes_system_prompt(self) -> None:
        payload = {
            "mode": "generate",
            "instruction": "雨夜街头，男子推门走进便利店",
            "language": "zh",
            "workflow": "extend",
        }
        before = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("从上一段结尾的动作、朝向与情绪直接接续", before)
        self.registry.save_user_skill(
            {"id": "task.extend", "body": "续写只写下一秒的新动作。"}
        )
        after = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("续写只写下一秒的新动作。", after)
        self.assertNotIn("从上一段结尾的动作、朝向与情绪直接接续", after)
        self.registry.delete_user_skill("task.extend")

    def test_issue_messages_come_from_skills(self) -> None:
        default_messages = self.registry.issue_messages()
        self.assertEqual(set(default_messages), set(ISSUE_MESSAGE_KEYS))
        self.assertIn("提示词为空", default_messages["empty_prompt"])

        basic = (
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "overall_soundscape: Rain.\n\n"
            "non_diegetic_music: N/A"
        )
        numbered = basic.replace("[Shot 1]", "[Shot 1] [Shot 1]")
        self.assertTrue(
            any("编号重复" in item for item in ai_prompt_validation_issues(numbered, language="en"))
        )
        # Removing the timeline skill message keys disables that check group.
        without_timeline = {
            key: value for key, value in default_messages.items()
            if not key.startswith("timeline_")
        }
        self.assertFalse(
            any("编号重复" in item for item in ai_prompt_validation_issues(
                numbered, language="en", issue_messages=without_timeline
            ))
        )
        # Overriding a message directly changes the emitted issue text.
        custom = {**default_messages, "max_chars_exceeded": "长度超限 {max_chars}"}
        self.assertIn(
            "长度超限 10",
            ai_prompt_validation_issues("x" * 11, language="en", constraints={"max_chars": 10}, issue_messages=custom),
        )
        # Overriding a skill's frontmatter changes merged messages.
        self.registry.save_user_skill(
            {
                "id": "constraint.dialogue",
                "issue_messages": {"dialogue_empty": "自定义空对白提示"},
            }
        )
        self.assertEqual(
            self.registry.issue_messages(self.registry.select(PromptContext.from_payload(
                {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"}
            )))["dialogue_empty"],
            "自定义空对白提示",
        )

    def test_skill_version_tracks_directory_signature(self) -> None:
        builtin = self.temp / "builtin"
        user = self.temp / "user"
        builtin.mkdir()
        user.mkdir()
        (builtin / "base.role.md").write_text(
            "---\nid: base.role\nname: 角色\nlayer: base\n---\n输出正文。\n",
            encoding="utf-8",
        )
        registry = SkillRegistry(builtin, user)
        initial = registry.version()
        self.assertTrue(initial.startswith("skills-"))
        self.assertEqual(initial, registry.version())

        (user / "custom.rule.md").write_text(
            "---\nid: custom.rule\nname: 自定义\nlayer: task\n---\n只写动作。\n",
            encoding="utf-8",
        )
        changed = registry.version()
        self.assertNotEqual(initial, changed)
        self.assertEqual(changed, registry.version())

        (user / "custom.rule.md").unlink()
        self.assertEqual(initial, registry.version())

    def test_deprecated_user_skill_ids_are_visible_but_never_applied(self) -> None:
        builtin = self.temp / "builtin-alias"
        user = self.temp / "user-alias"
        builtin.mkdir()
        user.mkdir()
        (builtin / "task.base.md").write_text(
            "---\nid: task.base\nlayer: task\nmodes: [optimize]\n---\n新任务规则。\n",
            encoding="utf-8",
        )
        (user / "task.optimize.base.md").write_text(
            "---\nid: task.optimize.base\nlayer: task\nmodes: [optimize]\n---\n旧任务规则。\n",
            encoding="utf-8",
        )
        registry = SkillRegistry(builtin, user)
        ctx = PromptContext.from_payload(
            {"mode": "optimize", "prompt": "雨夜街头", "language": "zh", "workflow": "text"}
        )

        selected = registry.select(ctx)
        self.assertEqual([skill.id for skill in selected], ["task.base"])
        old = registry.get("task.optimize.base")
        self.assertIsNotNone(old)
        self.assertTrue(old.deprecated)
        self.assertEqual(old.replacement, "task.base")
        with self.assertRaisesRegex(ApiError, "task.optimize.base → task.base"):
            registry.select(ctx, ["task.optimize.base"])

    def test_ai_prompt_returns_signature_skill_version(self) -> None:
        from webui.workspaces.prompt_skills import REGISTRY
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        self.assertEqual(app.prompt_skills()["skill_version"], REGISTRY.version())
        candidate = (
            "integrated_multimodal_description: [Shot 1] A cat sits by a rainy window.\n\n"
            "overall_soundscape: Steady rain and soft room tone.\n\n"
            "non_diegetic_music: N/A"
        )
        with patch("webui.server.call_ai_chat", return_value=(candidate, {}, "stop")):
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "a cat by a rainy window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["skill_version"], REGISTRY.version())
        self.assertNotEqual(result["skill_version"], "1.0.0")

    def test_storyboard_uses_natural_schema_with_audio_allowed(self) -> None:
        for mode in ("generate", "optimize"):
            payload = {
                "mode": mode,
                "workflow": "storyboard",
                "language": "zh",
                "prompt": "雨夜便利店门口，女孩撑伞等车，自然环境声。",
                "instruction": "雨夜便利店门口，女孩撑伞等车",
            }
            ctx = PromptContext.from_payload(payload)
            ids = {skill.id for skill in self.registry.select(ctx)}
            self.assertIn("schema.natural-language", ids)
            self.assertNotIn("task.generate.image", ids)
            system = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
            self.assertIn("可以按任务要求写自然环境声", system)
            self.assertIn("在台词前用 (S1)", system)
            self.assertIn("<d>[Chinese]...", system)
            self.assertNotIn("不输出音频字段", system)
            guard = ctx.guard(self.registry.constraints(self.registry.select(ctx)))
            self.assertTrue(guard["forbid_sections"])
            self.assertFalse(guard["require_sections"])
            self.assertIn(
                "当前提示词不使用 MiniMax H3 字段",
                self.registry.issue_messages(self.registry.select(ctx))["forbid_sections"],
            )

        # 图片/超分仍保持禁音频描述
        payload = {"mode": "generate", "workflow": "image", "language": "zh", "instruction": "雨夜街头"}
        system = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("不要写声音、静音、配乐等音频描述", system)

        # 原文已带 H3 字段时保留结构，不强制自然语言
        payload = {
            "mode": "optimize",
            "workflow": "storyboard",
            "language": "zh",
            "prompt": "integrated_multimodal_description: 女孩撑伞。\noverall_soundscape: 雨声。\nnon_diegetic_music: N/A",
            "instruction": "加强光线",
        }
        ids = {skill.id for skill in self.registry.select(PromptContext.from_payload(payload))}
        self.assertIn("schema.preserve-image", ids)
        self.assertNotIn("schema.natural-language", ids)

    def test_optimize_image_with_h3_sections_keeps_sections_without_conflict(self) -> None:
        payload = {
            "mode": "optimize",
            "workflow": "image",
            "language": "zh",
            "prompt": (
                "integrated_multimodal_description: 女孩撑伞。\n"
                "overall_soundscape: N/A\n"
                "non_diegetic_music: N/A"
            ),
            "instruction": "加强光线",
        }
        ctx = PromptContext.from_payload(payload)
        ids = {skill.id for skill in self.registry.select(ctx)}
        self.assertIn("schema.preserve-image", ids)
        self.assertNotIn("schema.natural-language", ids)
        system = build_ai_prompt_messages(payload, registry=self.registry)[0]["content"]
        self.assertIn("原文已经包含 MiniMax H3 字段", system)
        self.assertNotIn("保持纯自然语言段落", system)

    def test_dialogue_constraint_skips_still_images(self) -> None:
        def selected_ids(payload: dict) -> set[str]:
            ctx = PromptContext.from_payload(payload)
            return {skill.id for skill in self.registry.select(ctx)}

        image = {
            "mode": "generate",
            "instruction": "清晨手冲咖啡",
            "language": "zh",
            "workflow": "image",
        }
        self.assertNotIn("constraint.dialogue", selected_ids(image))
        image_system = build_ai_prompt_messages(image, registry=self.registry)[0]["content"]
        self.assertNotIn("新写对白时使用", image_system)

        canvas_image = {
            **image,
            "context": {"canvas_prompt": True, "target_type": "image"},
        }
        self.assertNotIn("constraint.dialogue", selected_ids(canvas_image))
        self.assertTrue(PromptContext.from_payload(canvas_image).flags["still_image"])

        keep_dialogue = (
            {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "text"},
            {"mode": "generate", "instruction": "雨夜街头", "language": "zh", "workflow": "storyboard"},
            {
                "mode": "generate",
                "instruction": "雨夜街头",
                "language": "zh",
                "workflow": "image",
                "context": {"canvas_prompt": True, "target_type": "video"},
            },
            {
                "mode": "optimize",
                "prompt": "她推门走进办公室",
                "language": "zh",
                "workflow": "text",
                "context": {"drama_shot_only": True, "shot_index": 1, "shot_total": 3},
            },
        )
        for payload in keep_dialogue:
            ctx = PromptContext.from_payload(payload)
            self.assertFalse(ctx.flags["still_image"])
            self.assertIn("constraint.dialogue", selected_ids(payload))

    def test_schema_skills_do_not_repeat_constraint_rules(self) -> None:
        for skill_id in (
            "schema.h3-reference-six",
            "schema.h3-video-basic",
            "schema.preserve-image",
            "schema.natural-language",
        ):
            body = self.registry.get(skill_id).body
            self.assertNotIn("对白用 (S1)", body)
            self.assertNotIn("多个镜头或分段时", body)
            self.assertNotIn("未提供的素材不要虚构参考标签", body)

        system = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "雨夜街头",
                "language": "zh",
                "workflow": "text",
            },
            registry=self.registry,
        )[0]["content"]
        self.assertIn("新写对白时使用", system)
        self.assertIn("沿用原声时不要写说话人或对白标记", system)
        self.assertIn("编号在每个 || 分段内各自从 1", system)

    def test_canvas_and_drama_shot_workflows_use_dedicated_skills(self) -> None:
        canvas_payload = {
            "mode": "generate",
            "instruction": "雨夜女孩撑伞回头",
            "language": "zh",
            "workflow": "image",
            "context": {
                "canvas_prompt": True,
                "canvas_mentions": ["@图1", "@文1"],
                "target_type": "video",
                "video_mode": "fl2va",
                "image_roles": [
                    {"role": "首帧", "name": "角色图"},
                    {"role": "尾帧", "name": "动作尾帧"},
                ],
                "upstream_text": "上一镜她走进雨夜街道，霓虹映在积水中。",
            },
        }
        canvas_ctx = PromptContext.from_payload(canvas_payload)
        self.assertEqual(canvas_ctx.workflow, "canvas")
        self.assertTrue(canvas_ctx.flags["has_canvas_mentions"])
        canvas_selected = self.registry.select(canvas_ctx)
        canvas_ids = {skill.id for skill in canvas_selected}
        self.assertIn("constraint.canvas-mentions", canvas_ids)
        self.assertIn("task.canvas", canvas_ids)
        self.assertIn("画布 @ 引用（必须原样保留且顺序不变）：@图1、@文1", canvas_ctx.context_lines)
        self.assertIn("画布视频模式：首帧/首尾帧模式，第 1 张图是首帧，第 2 张图是尾帧", canvas_ctx.context_lines)
        self.assertIn("画布图片素材角色：图片 1：首帧（角色图）；图片 2：尾帧（动作尾帧）", canvas_ctx.context_lines)
        self.assertIn("上游文本素材：\n上一镜她走进雨夜街道，霓虹映在积水中。", canvas_ctx.context_lines)
        canvas_constraints = self.registry.constraints(canvas_selected)
        self.assertEqual(canvas_constraints["max_chars"], 4000)
        self.assertTrue(canvas_ctx.guard(canvas_constraints)["forbid_sections"])
        self.assertIn(
            "必须原样保留每个 token",
            build_ai_prompt_messages(canvas_payload, registry=self.registry)[0]["content"],
        )
        self.assertEqual(
            ai_prompt_validation_issues(
                "雨夜霓虹街头，@图1 中的女孩撑伞回头，@文1 的风声与雨声同步。",
                language="zh",
                constraints=canvas_constraints,
                issue_messages=self.registry.issue_messages(canvas_selected),
            ),
            [],
        )

        drama_payload = {
            "mode": "optimize",
            "prompt": "她推门走进办公室，镜头跟移。",
            "language": "zh",
            "workflow": "text",
            "context": {
                "drama_shot_only": True,
                "shot_index": 2,
                "shot_total": 6,
                "drama_characters": ["凌霜"],
                "drama_scenes": ["顶层办公室"],
                "state_carry": "凌霜已拿到钥匙",
                "prev_shot_prompt": "她走出电梯",
                "next_shot_prompt": "苏屿抬头看她",
            },
        }
        drama_ctx = PromptContext.from_payload(drama_payload)
        self.assertEqual(drama_ctx.workflow, "drama-shot")
        self.assertTrue(drama_ctx.flags["drama_shot_only"])
        drama_selected = self.registry.select(drama_ctx)
        drama_ids = {skill.id for skill in drama_selected}
        self.assertIn("constraint.drama-shot-consistency", drama_ids)
        self.assertIn("task.drama-shot", drama_ids)
        for expected in ("当前是第 2/6 镜的单镜描述。", "已绑定的出场角色：凌霜", "上一镜结尾动作：她走出电梯"):
            self.assertIn(expected, drama_ctx.context_lines)
        drama_constraints = self.registry.constraints(drama_selected)
        self.assertEqual(drama_constraints["max_chars"], 4000)
        self.assertTrue(drama_ctx.guard(drama_constraints)["forbid_sections"])
        self.assertIn(
            "统一风格、剧情状态承接、角色外貌与场景设定由渲染前自动拼装",
            build_ai_prompt_messages(drama_payload, registry=self.registry)[0]["content"],
        )
        self.assertEqual(
            ai_prompt_validation_issues(
                "她推门走进办公室，镜头跟移，脚步声在空旷走廊回响。",
                language="zh",
                constraints=drama_constraints,
                issue_messages=self.registry.issue_messages(drama_selected),
            ),
            [],
        )

    def test_ai_prompt_restores_canvas_mention_tokens(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.server import App

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        rewritten = "雨夜霓虹街头，@图2 女孩撑伞缓缓回头，冷暖对比的灯光氛围。"
        with patch("webui.server.call_ai_chat", return_value=(rewritten, {}, "stop")) as chat:
            result = app.ai_prompt({
                "mode": "generate",
                "instruction": "@图1 女孩撑伞回头，@文1 灯光氛围",
                "language": "zh",
                "workflow": "image",
                "context": {
                    "canvas_prompt": True,
                    "canvas_mentions": ["@图1", "@文1"],
                    "target_type": "video",
                },
            })
        self.assertEqual(chat.call_count, 1)
        self.assertIn("@图1", result["prompt"])
        self.assertIn("@文1", result["prompt"])
        self.assertNotIn("@图2", result["prompt"])
        self.assertIn("@图1 女孩撑伞缓缓回头", result["prompt"])
        self.assertLess(result["prompt"].index("@图1"), result["prompt"].index("@文1"))

    def test_ai_prompt_502_message_follows_skill_issue_wording(self) -> None:
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings
        from webui.base.core import ApiError
        from webui.server import App
        from webui.workspaces.prompt_skills import REGISTRY

        REGISTRY.save_user_skill({
            "id": "base.language",
            "issue_messages": {"output_language_wrong": "自定义语言错误：必须用 {language_label}"},
        })
        try:
            app = App.__new__(App)
            app.settings = MemorySettings({"ai_model": "test-model"})
            english_h3 = (
                "integrated_multimodal_description: [Shot 1] A cat sits by a rainy window.\n\n"
                "overall_soundscape: Steady rain and soft room tone.\n\n"
                "non_diegetic_music: N/A"
            )
            with patch("webui.server.call_ai_chat", return_value=(english_h3, {}, "stop")):
                with self.assertRaises(ApiError) as context:
                    app.ai_prompt({
                        "mode": "generate",
                        "instruction": "雨夜窗边的猫",
                        "language": "zh",
                        "workflow": "text",
                    })
            self.assertEqual(context.exception.status, 502)
            self.assertIn("未按要求输出目标语言", str(context.exception))
            self.assertNotIn("自定义语言错误", str(context.exception))
        finally:
            REGISTRY.delete_user_skill("base.language")
            REGISTRY.refresh(force=True)

    def test_invalid_skill_inputs_rejected(self) -> None:
        with self.assertRaises(ApiError):
            self.registry.save_user_skill({"id": "../escape", "body": "x"})
        with self.assertRaises(ApiError):
            self.registry.save_user_skill({"id": "bad.id", "layer": "unknown", "body": "x"})
        with self.assertRaises(ApiError):
            self.registry.save_user_skill({"id": "bad.id", "when_all": ["arbitrary_flag"], "body": "x"})
        with self.assertRaises(ApiError):
            self.registry.save_user_skill({"id": "bad.id", "body": "x" * 9000})


if __name__ == "__main__":
    unittest.main()
