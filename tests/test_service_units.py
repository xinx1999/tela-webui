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

    def test_sanitize_and_detach_clean_deleted_character_ref_views(self) -> None:
        """作品库删除三视图任务后，角色卡不能继续保留坏图 ref_views。"""
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            front = root / "asset-job-front.png"
            back = root / "asset-job-back.png"
            front.write_bytes(b"png")
            back.write_bytes(b"png")
            jobs = _FakeJobs({"job-front", "job-back"})
            svc = DramaService(
                drama=None,
                drama_series=None,
                canvas=None,
                jobs=jobs,  # type: ignore[arg-type]
                settings=None,
            )
            # 作品库已清空三视图：主引用已清空，但 ref_views 仍留着失效链接
            stale = {
                "id": "c1",
                "name": "沈青梧",
                "status": "draft",
                "ref_path": "",
                "ref_url": "",
                "ref_views": {
                    "front": {"path": str(root / "gone-front.png"), "url": "/api/output/drama/gone-front.png", "job_id": "job-gone-front"},
                    "three_quarter": {"path": str(root / "gone-side.png"), "url": "/api/output/drama/gone-side.png", "job_id": "job-gone-side"},
                    "back": {"path": str(root / "gone-back.png"), "url": "/api/output/drama/gone-back.png", "job_id": "job-gone-back"},
                },
            }
            # 只删了侧面图，正面与背面仍有效
            partial = {
                "id": "c2",
                "name": "苏晚",
                "status": "ready",
                "ref_path": str(front),
                "ref_url": "/api/output/drama/asset-job-front.png",
                "generation_job_id": "job-front",
                "ref_views": {
                    "front": {"path": str(front), "url": "/api/output/drama/asset-job-front.png", "job_id": "job-front"},
                    "three_quarter": {"path": str(root / "gone-side.png"), "url": "/api/output/drama/gone-side.png", "job_id": "job-gone-side"},
                    "back": {"path": str(back), "url": "/api/output/drama/asset-job-back.png", "job_id": "job-back"},
                },
            }
            cleaned = svc.sanitize_drama_assets({"characters": [stale, partial]})
            c1, c2 = cleaned["characters"]
            self.assertEqual(c1["ref_views"], {})
            self.assertEqual(c1["status"], "draft")
            self.assertEqual(set(c2["ref_views"]), {"front", "back"})
            self.assertEqual(c2["ref_path"], str(front))
            self.assertEqual(c2["status"], "ready")
            # 原对象不被改写
            self.assertEqual(len(partial["ref_views"]), 3)

            detached, changed = DramaService.detach_asset_refs(
                [c2], "job-back", "asset-job-back"
            )
            self.assertTrue(changed)
            self.assertEqual(set(detached[0]["ref_views"]), {"front"})
            self.assertEqual(detached[0]["ref_path"], str(front))
            self.assertEqual(detached[0]["status"], "ready")

            detached_front, changed = DramaService.detach_asset_refs(
                [c2], "job-front", "asset-job-front"
            )
            self.assertTrue(changed)
            self.assertEqual(set(detached_front[0]["ref_views"]), {"back"})
            self.assertEqual(detached_front[0]["ref_path"], "")
            self.assertEqual(detached_front[0]["generation_job_id"], "")
            self.assertEqual(detached_front[0]["status"], "draft")


if __name__ == "__main__":
    unittest.main()
