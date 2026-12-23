from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.canvas import CanvasProjectStore, normalize_canvas_project
from webui.server import App, DramaProjectStore, DramaSeriesStore


class CanvasProjectTests(unittest.TestCase):
    def test_project_store_round_trip_keeps_nodes_edges_and_viewport(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            created = store.create(
                {
                    "title": "雨夜分镜探索",
                    "viewport": {"x": 120, "y": -40, "zoom": 0.8},
                    "nodes": [
                        {
                            "id": "node-a",
                            "type": "text",
                            "x": 10,
                            "y": 20,
                            "width": 320,
                            "height": 180,
                            "text": "雨夜中的咖啡馆",
                        },
                        {
                            "id": "node-b",
                            "type": "image",
                            "x": 420,
                            "y": 20,
                            "width": 360,
                            "height": 400,
                            "asset": {
                                "kind": "job",
                                "media": "image",
                                "url": "/api/jobs/job-1/output",
                                "name": "cafe.png",
                                "source_job_id": "job-1",
                            },
                            "job_id": "job-1",
                            "job_status": "completed",
                        },
                        {
                            "id": "node-c",
                            "type": "video",
                            "x": 800,
                            "y": 20,
                            "options": {
                                "aspect": "9:16",
                                "seconds": 8,
                                "video_mode": "fl2va",
                                "checkpoint": "C:/models/fl2va-int8.safetensors",
                                "steps": "8",
                            },
                        },
                    ],
                    "edges": [{"from": "node-a", "to": "node-b"}],
                }
            )

            self.assertEqual(created["title"], "雨夜分镜探索")
            self.assertEqual(created["viewport"]["zoom"], 0.8)
            self.assertEqual([item["type"] for item in created["nodes"]], ["text", "image", "video"])
            video = created["nodes"][2]
            self.assertEqual(video["options"]["checkpoint"], "C:/models/fl2va-int8.safetensors")
            self.assertEqual(video["options"]["steps"], "8")
            self.assertEqual(video["options"]["video_mode"], "fl2va")
            self.assertEqual(created["edges"][0]["from"], "node-a")
            self.assertEqual(created["edges"][0]["to"], "node-b")
            self.assertEqual(created["nodes"][1]["asset"]["url"], "/api/jobs/job-1/output")

            loaded = store.get(created["id"])
            loaded["title"] = "雨夜分镜探索 2"
            updated = store.update(created["id"], loaded)
            self.assertEqual(updated["title"], "雨夜分镜探索 2")
            self.assertEqual(updated["created_at"], created["created_at"])
            self.assertEqual([item["title"] for item in store.list()], ["雨夜分镜探索 2"])
            self.assertTrue(store.delete(created["id"])["ok"])
            self.assertEqual(store.list(), [])

    def test_normalize_drops_invalid_edges_nodes_and_unsafe_urls(self) -> None:
        project = normalize_canvas_project(
            {
                "title": "",
                "viewport": {"x": "bad", "y": 0, "zoom": 99},
                "nodes": [
                    {"id": "a", "type": "image", "asset": {"media": "image", "url": "javascript:alert(1)"}},
                    {"id": "b", "type": "video", "asset": {"media": "image", "url": "/api/uploads/pic.png"}},
                    {"id": "c", "type": "audio"},
                    "not-a-node",
                    {"id": "a", "type": "text", "x": float("inf")},
                ],
                "edges": [
                    {"from": "a", "to": "b"},
                    {"from": "a", "to": "a"},
                    {"from": "a", "to": "missing"},
                    {"from": "a", "to": "b"},
                ],
            }
        )

        self.assertEqual(project["title"], "未命名画布")
        self.assertEqual(project["viewport"]["zoom"], 4.0)
        # 非法步数回退为空（自动），未知选项不落盘
        self.assertEqual(project["nodes"][0]["options"]["steps"], "")
        self.assertEqual(project["nodes"][0]["options"]["checkpoint"], "")
        self.assertEqual(len(project["nodes"]), 3)
        self.assertEqual(len({node["id"] for node in project["nodes"]}), 3)
        # javascript: 链接被清掉；视频节点上的图片素材被清掉。
        self.assertEqual(project["nodes"][0]["asset"]["url"], "")
        self.assertEqual(project["nodes"][1]["asset"]["url"], "")
        self.assertEqual(project["nodes"][2]["x"], 0)
        self.assertEqual(len(project["edges"]), 1)
        self.assertEqual(project["edges"][0]["from"], "a")
        self.assertEqual(project["edges"][0]["to"], "b")

    def test_normalize_groups_keeps_valid_members_and_rejects_group_edges(self) -> None:
        project = normalize_canvas_project(
            {
                "title": "分组测试",
                "nodes": [
                    {"id": "a", "type": "text", "x": 10, "y": 20},
                    {"id": "b", "type": "image", "x": 360, "y": 20},
                    {
                        "id": "g1",
                        "type": "group",
                        "title": "第一组",
                        "group_members": ["a", "b", "missing", "a", "g1"],
                    },
                    {"id": "g2", "type": "group", "group_members": ["missing", "g1"]},
                    {"id": "g3", "type": "group", "group_members": ["g1", "g3"]},
                ],
                "edges": [
                    {"from": "a", "to": "b"},
                    {"from": "a", "to": "g1"},
                    {"from": "g1", "to": "b"},
                ],
            }
        )

        ids = [node["id"] for node in project["nodes"]]
        self.assertEqual(ids, ["a", "b", "g1"])
        group = project["nodes"][2]
        self.assertEqual(group["type"], "group")
        self.assertEqual(group["group_members"], ["a", "b"])
        # 成员全失效的分组、只包住分组的分组都应被丢掉。
        self.assertEqual([edge for edge in project["edges"]], [{"id": project["edges"][0]["id"], "from": "a", "to": "b"}])

    def test_update_holds_store_lock_during_read_and_normalize(self) -> None:
        import time

        from webui import canvas as canvas_module

        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            record = store.create({"title": "画布"})
            entered = threading.Event()
            started = threading.Event()
            original = canvas_module.normalize_canvas_project

            def wrapped(payload, *args, **kwargs):
                entered.set()
                return original(payload, *args, **kwargs)

            results = {}

            def run():
                started.set()
                results["updated"] = store.update(record["id"], {"title": "改名"})

            with patch.object(canvas_module, "normalize_canvas_project", side_effect=wrapped):
                with store.lock:
                    worker = threading.Thread(target=run)
                    worker.start()
                    started.wait(2)
                    time.sleep(0.25)
                    # update 必须在拿到锁之后才读取并归一化。
                    self.assertFalse(entered.is_set(), "update 必须在持锁后才读取并归一化")
                worker.join(timeout=5)
            self.assertEqual(results["updated"]["title"], "改名")

    def test_canvas_uploads_are_counted_as_referenced(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            uploads = root / "uploads"
            uploads.mkdir()
            (uploads / "used-by-canvas.png").write_bytes(b"png")
            (uploads / "unused.png").write_bytes(b"png")

            app = App.__new__(App)
            app.jobs = type("Jobs", (), {"lock": threading.RLock(), "jobs": {}})()
            app.drama = DramaProjectStore(root / "drama")
            app.drama_series = DramaSeriesStore(root / "drama_series")
            app.canvas = CanvasProjectStore(root / "canvas")
            app.canvas.create(
                {
                    "title": "画布",
                    "nodes": [
                        {
                            "id": "n1",
                            "type": "image",
                            "asset": {
                                "kind": "upload",
                                "media": "image",
                                "path": str(uploads / "used-by-canvas.png"),
                                "url": "/api/uploads/used-by-canvas.png",
                            },
                        }
                    ],
                }
            )

            with patch("webui.server.UPLOADS_DIR", uploads):
                stats = app.uploads_stats()
                self.assertEqual(stats["count"], 2)
                self.assertEqual(stats["used_count"], 1)
                self.assertEqual([item["name"] for item in stats["unused"]], ["unused.png"])
                removed = app.cleanup_uploads({})
                self.assertEqual(removed["removed"], ["unused.png"])
                self.assertTrue((uploads / "used-by-canvas.png").is_file())


if __name__ == "__main__":
    unittest.main()
