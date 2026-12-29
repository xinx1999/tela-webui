"""本次拆出服务的直测：验证服务可独立构造、动态依赖引用与共用清字段逻辑。"""
from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.server_parts import ai_service as ai_service_module
from webui.server_parts.drama_service import DramaService


class _FakeJobs:
    def __init__(self, job_ids: set[str]) -> None:
        self.lock = threading.RLock()
        self.jobs = {job_id: {} for job_id in job_ids}


class ServiceUnitsTests(unittest.TestCase):
    def test_ai_service_dynamic_patch_target(self) -> None:
        """AiService 必须通过 _server 动态引用 call_ai_chat，测试 patch 才能生效。"""
        with patch("webui.server.call_ai_chat", return_value=("ok", {}, "stop")) as chat:
            self.assertIs(ai_service_module._server_module().call_ai_chat, chat)

    def test_drama_service_sanitize_and_detach_share_clearing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            live_file = Path(temporary) / "asset-job-live.png"
            live_file.write_bytes(b"png")
            jobs = _FakeJobs({"job-live"})
            svc = DramaService(
                drama=None,
                drama_series=None,
                canvas=None,
                jobs=jobs,  # type: ignore[arg-type]
                settings=None,
            )
            dead_asset = {
                "id": "c1",
                "name": "A",
                "status": "ready",
                "ref_path": str(Path(temporary) / "missing.png"),
                "ref_url": "/api/output/drama/asset-job-dead.png",
                "generation_job_id": "job-dead",
                "source_job_id": "job-dead",
            }
            live_asset = {
                "id": "c2",
                "name": "B",
                "status": "ready",
                "ref_path": str(live_file),
                "ref_url": "/api/output/drama/asset-job-live.png",
                "generation_job_id": "job-live",
            }
            payload = {"characters": [dead_asset, live_asset]}

            cleaned = svc.sanitize_drama_assets(payload)
            c1, c2 = cleaned["characters"]
            self.assertEqual(c1["status"], "draft")
            for field in ("ref_path", "ref_url", "generation_job_id", "source_job_id"):
                self.assertEqual(c1[field], "")
            self.assertEqual(c1["name"], "A")
            self.assertEqual(c2["status"], "ready")
            # 不改写调用方原对象
            self.assertEqual(payload["characters"][0]["status"], "ready")

            detached, changed = DramaService.detach_asset_refs(
                payload["characters"], "job-live", "asset-job-live"
            )
            self.assertTrue(changed)
            self.assertEqual(detached[1]["status"], "draft")
            self.assertEqual(detached[1]["ref_path"], "")
            self.assertEqual(detached[0]["status"], "ready")


if __name__ == "__main__":
    unittest.main()
