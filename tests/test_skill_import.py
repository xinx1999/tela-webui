import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

from webui.base.core import ApiError
from webui.server_parts.http import TelaHTTPServer
from webui.workspaces.prompt_skills import BUILTIN_SKILLS_DIR, PromptContext, SkillRegistry
from webui.workspaces.skill_import import (
    github_raw_url,
    import_skill,
    normalize_skill_markdown,
    resolve_skill_source,
)

CLAUDE_SKILL = """---
name: Camera Motion Craft
description: Make camera moves concrete
allowed-tools: Read
---
每个镜头运动写清「类型 + 幅度 + 速度 + 动机」。
"""

NATIVE_SKILL = """---
id: custom.already-native
name: 原生格式
version: 1.2.0
layer: constraint
priority: 42
when_all: [is_video_prompt]
---
保持画面连贯。
"""


class SkillImportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="tela-skill-import-")
        self.user_dir = Path(self.temp.name) / "skills"
        self.registry = SkillRegistry(BUILTIN_SKILLS_DIR, self.user_dir)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_github_url_conversion(self) -> None:
        self.assertEqual(
            github_raw_url("https://github.com/owner/repo/blob/main/skill/SKILL.md"),
            "https://raw.githubusercontent.com/owner/repo/main/skill/SKILL.md",
        )
        self.assertEqual(
            github_raw_url("https://github.com/owner/repo/tree/v1/skill"),
            "https://raw.githubusercontent.com/owner/repo/v1/skill/SKILL.md",
        )
        self.assertEqual(
            github_raw_url("https://raw.githubusercontent.com/owner/repo/main/SKILL.md"),
            "https://raw.githubusercontent.com/owner/repo/main/SKILL.md",
        )

    def test_rejects_non_github_urls(self) -> None:
        for bad in (
            "http://github.com/owner/repo/blob/main/SKILL.md",
            "https://evil.example/SKILL.md",
            "https://github.com/owner/repo/blob/main/../../etc/passwd",
            "https://github.com/owner/repo",
        ):
            with self.subTest(bad=bad), self.assertRaises(ApiError):
                github_raw_url(bad)

    def test_normalize_claude_skill(self) -> None:
        result = normalize_skill_markdown(CLAUDE_SKILL, url="https://raw.githubusercontent.com/liyue/demo/main/SKILL.md")
        payload = result["payload"]
        self.assertEqual(payload["id"], "custom.camera-motion-craft")
        self.assertEqual(payload["name"], "Camera Motion Craft")
        self.assertEqual(payload["layer"], "constraint")
        self.assertEqual(payload["priority"], 40)
        self.assertEqual(payload["when_all"], ["is_video_prompt"])
        self.assertIn("类型 + 幅度 + 速度 + 动机", payload["body"])
        self.assertTrue(any("description" in item for item in result["warnings"]))
        self.assertTrue(any("allowed-tools" in item for item in result["warnings"]))

    def test_normalize_native_skill_and_overrides(self) -> None:
        result = normalize_skill_markdown(NATIVE_SKILL, layer="task", priority=77, when_all=[])
        self.assertEqual(result["payload"]["id"], "custom.already-native")
        self.assertEqual(result["payload"]["version"], "1.2.0")
        self.assertEqual(result["payload"]["layer"], "task")
        self.assertEqual(result["payload"]["priority"], 77)
        self.assertEqual(result["payload"]["when_all"], [])

    def test_import_from_url_uses_fetcher_and_saves(self) -> None:
        seen = []

        def fetcher(url: str) -> str:
            seen.append(url)
            return CLAUDE_SKILL

        result = import_skill(
            "https://github.com/owner/repo/blob/main/SKILL.md",
            registry=self.registry,
            fetcher=fetcher,
            id_override="custom.camera",
        )
        self.assertEqual(seen, ["https://raw.githubusercontent.com/owner/repo/main/SKILL.md"])
        self.assertEqual(result["skill"]["id"], "custom.camera")
        self.assertIn("custom.camera", [skill.id for skill in self.registry.list_skills()])
        self.assertTrue((self.user_dir / "custom.camera.md").is_file())

    def test_import_pasted_text_and_meta_leak_warning(self) -> None:
        text = "---\nname: 测试规则\n---\n使用 negative_prompt: blur 清理画面。\n"
        result = import_skill(text, registry=self.registry, id_override="custom.meta-check")
        self.assertEqual(result["skill"]["id"], "custom.meta-check")
        self.assertTrue(any("H3 校验冲突" in item for item in result["warnings"]))

    def test_rejects_oversized_body_and_invalid_layer(self) -> None:
        with self.assertRaises(ApiError):
            normalize_skill_markdown("规则\n" * 3000)
        with self.assertRaises(ApiError):
            normalize_skill_markdown(NATIVE_SKILL, layer="invalid")

    def test_repo_root_url_discovers_skill_md(self) -> None:
        api_calls = []

        def api_fetcher(url: str) -> str:
            api_calls.append(url)
            if url.endswith("/repos/owner/repo"):
                return json.dumps({"default_branch": "main"})
            return json.dumps({"tree": [
                {"type": "blob", "path": "README.md"},
                {"type": "blob", "path": "skill/SKILL.md"},
            ]})

        raw = resolve_skill_source(
            "https://github.com/owner/repo", api_fetcher=api_fetcher
        )
        self.assertEqual(raw, "https://raw.githubusercontent.com/owner/repo/main/skill/SKILL.md")
        self.assertEqual(len(api_calls), 2)

        result = import_skill(
            "https://github.com/owner/repo",
            registry=self.registry,
            fetcher=lambda _url: CLAUDE_SKILL,
            api_fetcher=api_fetcher,
            id_override="custom.repo-root",
        )
        self.assertEqual(result["skill"]["id"], "custom.repo-root")

    def test_repo_without_skill_md_raises_clear_error(self) -> None:
        def api_fetcher(url: str) -> str:
            if url.endswith("/repos/owner/repo"):
                return json.dumps({"default_branch": "main"})
            return json.dumps({"tree": [{"type": "blob", "path": "README.md"}]})

        with self.assertRaisesRegex(ApiError, "未找到 SKILL.md"):
            resolve_skill_source(
                "https://github.com/owner/repo/tree/main", api_fetcher=api_fetcher
            )

    def test_folded_yaml_frontmatter_import(self) -> None:
        folded = """---
name: female-outfit-director
description: >
  多行说明
  第二行
metadata:
  version: "1.3"
  compatibility: Skills-compatible agents; a colon: inside
---
换装规则正文。
"""
        result = normalize_skill_markdown(folded)
        self.assertEqual(result["payload"]["id"], "custom.female-outfit-director")
        self.assertEqual(result["payload"]["body"], "换装规则正文。")
        self.assertTrue(any("metadata" in item for item in result["warnings"]))

    def test_imported_skill_is_opt_in_only(self) -> None:
        result = import_skill(CLAUDE_SKILL, registry=self.registry, id_override="custom.opt-in")
        self.assertFalse(result["skill"]["auto_apply"])
        ctx = PromptContext.from_payload({
            "mode": "generate", "instruction": "雨夜女孩撑伞", "language": "zh", "workflow": "text",
        })
        auto_ids = [skill.id for skill in self.registry.select(ctx)]
        self.assertNotIn("custom.opt-in", auto_ids)
        appended = [skill.id for skill in self.registry.select(ctx, ["custom.opt-in"])]
        self.assertIn("custom.opt-in", appended)
        self.assertTrue(set(auto_ids) <= set(appended))
        exclusive = [
            skill.id for skill in self.registry.select(ctx, ["custom.opt-in"], exclusive=True)
        ]
        self.assertEqual(exclusive, ["custom.opt-in"])
        self.assertTrue(any("手动勾选" in item for item in result["warnings"]))

    def test_import_can_opt_in_to_auto_apply(self) -> None:
        result = import_skill(
            CLAUDE_SKILL, registry=self.registry, id_override="custom.auto", auto_apply=True
        )
        self.assertTrue(result["skill"]["auto_apply"])
        ctx = PromptContext.from_payload({
            "mode": "generate", "instruction": "雨夜女孩撑伞", "language": "zh", "workflow": "text",
        })
        self.assertIn("custom.auto", [skill.id for skill in self.registry.select(ctx)])

    def test_http_import_endpoint(self) -> None:
        from webui.server import App

        app = object.__new__(App)
        app.prompt_skills = lambda: {"skills": [], "skill_version": "v0"}
        app.import_prompt_skill = lambda payload: {
            "ok": True,
            "skill": {"id": "custom.http", "name": "HTTP"},
            "warnings": [],
            **app.prompt_skills(),
        }
        server = TelaHTTPServer(("127.0.0.1", 0), app)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}/api/prompt/skills/import"
            request = urllib.request.Request(
                url,
                data=json.dumps({"source": "规则正文"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=5) as response:
                data = json.loads(response.read().decode("utf-8"))
            self.assertEqual(data["skill"]["id"], "custom.http")
            self.assertTrue(data["ok"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
