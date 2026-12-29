"""Tests for the offline structured Brief composer and its HTTP endpoints."""
from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from types import SimpleNamespace

from webui.base.core import ApiError
from webui.workspaces.ai_prompts import ai_prompt_validation_issues
from webui.workspaces.brief_composer import brief_options, compose_brief


class BriefComposerTests(unittest.TestCase):
    def test_catalog_integrity(self) -> None:
        catalog = brief_options()
        groups = catalog["groups"]
        group_ids = [group["id"] for group in groups]
        self.assertEqual(len(group_ids), len(set(group_ids)))
        self.assertGreaterEqual(len(groups), 10)
        for group in groups:
            values = [option["value"] for option in group["options"]]
            self.assertEqual(values[0], "auto")
            self.assertEqual(len(values), len(set(values)))
            for option in group["options"]:
                self.assertTrue(option["label_zh"])
                self.assertTrue(option["label_en"])
        by_id = {group["id"]: {option["value"] for option in group["options"]} for group in groups}
        for preset in catalog["presets"]:
            for key, value in (preset.get("selections") or {}).items():
                self.assertIn(key, by_id, preset["id"])
                self.assertIn(value, by_id[key], preset["id"])

    def test_compose_is_deterministic_and_omits_auto_axes(self) -> None:
        payload = {"story": "雨夜街头，女孩撑伞回头", "language": "zh"}
        first = compose_brief(payload)
        second = compose_brief(payload)
        self.assertEqual(first, second)
        self.assertIn("【原文】雨夜街头，女孩撑伞回头", first["brief"])
        self.assertIn("以下设定已定好", first["brief"])
        self.assertNotIn("【画幅】", first["brief"])
        self.assertNotIn("【时长】", first["brief"])
        self.assertEqual(first["selections"], {})

    def test_preset_then_explicit_selection_override(self) -> None:
        payload = {
            "story": "清晨厨房，手冲咖啡的蒸汽升起",
            "preset": "cinematic",
            "selections": {"aspect": "9:16", "visual_tier": "auto", "camera": "slow_push"},
        }
        result = compose_brief(payload)
        self.assertEqual(result["preset"], "cinematic")
        self.assertEqual(result["selections"]["aspect"], "9:16")
        self.assertEqual(result["selections"]["visual_tier"], "auto")
        self.assertEqual(result["selections"]["camera"], "slow_push")
        self.assertEqual(result["selections"]["duration"], "15")
        self.assertIn("【画幅】9:16 竖屏（9:16 vertical）", result["brief"])
        self.assertIn("【时长】15 秒（15 seconds long）", result["brief"])
        self.assertIn("【机位与运动】缓慢推近（slow push-in）", result["brief"])
        self.assertNotIn("【视觉档位】", result["brief"])

    def test_english_brief_and_extra_fields(self) -> None:
        result = compose_brief({
            "story": "A perfume bottle rotates on wet stone",
            "preset": "product_ad",
            "must_keep": ["logo placement", "wet stone surface"],
            "avoid": "no cuts",
            "extra": "keep the bottle centered",
            "language": "en",
        })
        self.assertIn("[Story] A perfume bottle rotates on wet stone", result["brief"])
        self.assertIn("[Aspect ratio] 16:9 widescreen", result["brief"])
        self.assertIn("[Duration] 5 seconds long", result["brief"])
        self.assertIn("[Must keep] logo placement；wet stone surface", result["brief"])
        self.assertIn("[Avoid] no cuts", result["brief"])
        self.assertIn("[Extra] keep the bottle centered", result["brief"])
        self.assertNotIn("【", result["brief"])

    def test_random_preset_is_seed_deterministic(self) -> None:
        first = compose_brief({"story": "雨夜", "preset": "random", "seed": 42})
        second = compose_brief({"story": "雨夜", "preset": "random", "seed": 42})
        self.assertEqual(first, second)
        self.assertGreaterEqual(len(first["selections"]), 10)
        values = {opt["value"] for opt in brief_options()["groups"][0]["options"]}
        self.assertIn(first["selections"]["visual_tier"], values)

    def test_composed_brief_does_not_trigger_prompt_craft_validator(self) -> None:
        from pathlib import Path

        from webui.workspaces.prompt_skills import BUILTIN_SKILLS_DIR, CRAFT_ISSUE_KEYS, SkillRegistry

        result = compose_brief({
            "story": "雨夜街头，女孩撑伞回头",
            "preset": "cinematic",
        })
        registry = SkillRegistry(BUILTIN_SKILLS_DIR, Path(tempfile.gettempdir()) / "unused-tela-user")
        craft_messages = {
            key: value for key, value in registry.issue_messages().items()
            if key in CRAFT_ISSUE_KEYS
        }
        self.assertEqual(
            ai_prompt_validation_issues(
                result["brief"],
                language="zh",
                issue_messages=craft_messages,
            ),
            [],
        )

    def test_invalid_inputs_rejected(self) -> None:
        cases = [
            {"story": ""},
            {"story": "雨" * 3001},
            {"story": "雨夜", "preset": "does-not-exist"},
            {"story": "雨夜", "selections": {"unknown": "x"}},
            {"story": "雨夜", "selections": {"aspect": "21:9"}},
            {"story": "雨夜", "preset": "random", "seed": "abc"},
            {"story": "雨夜", "extra": "x" * 1001},
            {"story": "雨夜", "must_keep": {"not": "a list"}},
        ]
        for payload in cases:
            with self.subTest(payload=payload), self.assertRaises(ApiError):
                compose_brief(payload)


class BriefComposerHttpTests(unittest.TestCase):
    def test_brief_options_and_compose_endpoints(self) -> None:
        from webui.server import TelaHTTPServer

        app = SimpleNamespace(
            brief_options=brief_options,
            compose_brief=compose_brief,
        )
        server = TelaHTTPServer(("127.0.0.1", 0), app)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            with urllib.request.urlopen(f"{base}/api/prompt/brief-options", timeout=5) as response:
                self.assertEqual(response.status, 200)
                catalog = json.loads(response.read().decode("utf-8"))
            self.assertIn("groups", catalog)
            self.assertIn("presets", catalog)

            body = json.dumps({"story": "雨夜街头", "preset": "cinematic"}).encode("utf-8")
            request = urllib.request.Request(
                f"{base}/api/prompt/brief-compose",
                data=body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=5) as response:
                self.assertEqual(response.status, 200)
                composed = json.loads(response.read().decode("utf-8"))
            self.assertIn("【原文】雨夜街头", composed["brief"])

            bad = urllib.request.Request(
                f"{base}/api/prompt/brief-compose",
                data=json.dumps({"story": ""}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(bad, timeout=5)
            self.assertEqual(caught.exception.code, 400)
            caught.exception.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
