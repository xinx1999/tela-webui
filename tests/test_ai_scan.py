import unittest
from unittest.mock import patch

from webui.base.core import ApiError
from webui.workspaces.ai_prompts import scan_ai_models


class AiScanTests(unittest.TestCase):
    def test_scan_collects_current_endpoint_and_local_runtimes(self):
        def fake_fetch(settings, timeout=30):
            base = settings["ai_base_url"]
            if "11434" in base:
                return [{"id": "qwen3:latest", "owned_by": "library"}]
            if "1234" in base:
                raise ApiError("无法连接 AI 接口：未运行", 502)
            if "3425" in base:
                return [{"id": "group/ds", "owned_by": "gateway"}]
            return []

        with patch("webui.workspaces.ai_prompts.fetch_ai_models", side_effect=fake_fetch):
            result = scan_ai_models({"ai_base_url": "http://127.0.0.1:3425/v1", "ai_api_key": ""})

        self.assertTrue(result["ok"])
        by_id = {source["id"]: source for source in result["sources"]}
        self.assertEqual(by_id["configured"]["models"], ["group/ds"])
        self.assertEqual(by_id["ollama"]["base_url"], "http://127.0.0.1:11434/v1")
        self.assertEqual(by_id["ollama"]["models"], ["qwen3:latest"])
        self.assertFalse(by_id["lmstudio"]["ok"])
        self.assertEqual(by_id["lmstudio"]["models"], [])

    def test_scan_dedupes_configured_url_equal_to_ollama(self):
        def fake_fetch(settings, timeout=30):
            if "11434" in settings["ai_base_url"]:
                return [{"id": "qwen3:latest"}]
            raise ApiError("无法连接 AI 接口：未运行", 502)

        with patch("webui.workspaces.ai_prompts.fetch_ai_models", side_effect=fake_fetch):
            result = scan_ai_models({"ai_base_url": "http://127.0.0.1:11434/v1"})

        self.assertEqual(len(result["sources"]), 2)
        self.assertEqual(result["sources"][0]["id"], "configured")
        self.assertTrue(result["ok"])


if __name__ == "__main__":
    unittest.main()
