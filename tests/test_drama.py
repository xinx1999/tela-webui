from __future__ import annotations

import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from webui.server import (
    DramaProjectStore,
    DramaSeriesStore,
)


class DramaProjectTests(unittest.TestCase):
    def test_project_store_round_trip_keeps_model_and_output_fields(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            created = store.create(
                {
                    "title": "雨夜短剧",
                    "style": "统一冷色雨夜风格",
                    "precision": "int4",
                    "model": {
                        "checkpoint": "checkpoint.safetensors",
                        "steps": "6",
                        "sampler": "lcm",
                        "knots": "1,0",
                        "quant": ["dit=w4a8", "text=w4a8"],
                        "loras": [
                            {
                                "path": "pika.safetensors",
                                "strength": 1.2,
                                "modifier": "branch",
                            }
                        ],
                    },
                    "characters": [{"name": "林夏", "status": "ready"}],
                    "scenes": [{"name": "咖啡馆", "status": "ready"}],
                    "shots": [
                        {
                            "prompt": "她推门进入咖啡馆。",
                            "seconds": 5,
                            "chain": False,
                            "character_ids": ["character-1"],
                        }
                    ],
                    "extensions": [
                        {
                            "source_path": "source.mp4",
                            "source_url": "/api/uploads/source.mp4",
                            "output_path": "result.mp4",
                            "output_url": "/api/uploads/result.mp4",
                        }
                    ],
                }
            )

            self.assertEqual(created["model"]["steps"], "6")
            self.assertEqual(created["model"]["quant"], "dit=w4a8 text=w4a8")
            self.assertEqual(created["model"]["loras"][0]["modifier"], "branch")
            self.assertEqual(created["extensions"][0]["output_path"], "result.mp4")

            loaded = store.get(created["id"])
            loaded["title"] = "雨夜短剧 2"
            updated = store.update(created["id"], loaded)
            self.assertEqual(updated["title"], "雨夜短剧 2")
            self.assertEqual(updated["created_at"], created["created_at"])
            self.assertEqual([item["title"] for item in store.list()], ["雨夜短剧 2"])
            self.assertTrue(store.delete(created["id"])["ok"])

    def test_update_holds_store_lock_during_read_and_normalize(self) -> None:
        from webui import drama as drama_module

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cases = (
                (DramaProjectStore(root / "projects"), "webui.drama._normalize_drama_project", {"title": "ep"}),
                (DramaSeriesStore(root / "series"), "webui.drama._normalize_drama_series", {"title": "show"}),
            )
            for store, target, seed in cases:
                record = store.create(seed)
                entered = threading.Event()
                started = threading.Event()
                original = getattr(drama_module, target.rsplit(".", 1)[1])

                def wrapped(payload, *args, _original=original, _entered=entered, **kwargs):
                    _entered.set()
                    return _original(payload, *args, **kwargs)

                results = {}

                def run():
                    started.set()
                    results["updated"] = store.update(record["id"], {"title": "renamed"})

                with patch(target, side_effect=wrapped):
                    with store.lock:
                        thread = threading.Thread(target=run)
                        thread.start()
                        started.wait(2)
                        time.sleep(0.25)
                        self.assertFalse(entered.is_set(), "update 必须在持锁后才读取并归一化")
                    thread.join(timeout=5)
                self.assertEqual(results["updated"]["title"], "renamed")



class DramaSeriesTests(unittest.TestCase):
    def test_series_store_round_trip_and_asset_normalization(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaSeriesStore(Path(temporary))
            created = store.create(
                {
                    "title": "她的规则",
                    "style": "3DCG 精致动画短剧",
                    "aspect": "9:16",
                    "model": {
                        "checkpoint": "checkpoint.safetensors",
                        "steps": "6",
                        "quant": ["dit=w4a8"],
                        "loras": [{"path": "pika.safetensors", "strength": 1.2, "modifier": "branch"}],
                    },
                    "characters": [
                        {
                            "name": "凌霜",
                            "appearance": "黑长直红唇",
                            "ref_path": "/uploads/ling.png",
                            "refmod": "/mods/ling.refmod",
                            "status": "ready",
                        }
                    ],
                    "scenes": [{"name": "办公室", "ref_path": "/uploads/office.png"}],
                }
            )
            self.assertEqual(created["style"], "3DCG 精致动画短剧")
            self.assertEqual(created["aspect"], "9:16")
            self.assertEqual(created["model"]["quant"], "dit=w4a8")
            self.assertEqual(created["model"]["loras"][0]["modifier"], "branch")
            self.assertEqual(created["characters"][0]["ref_path"], "/uploads/ling.png")
            self.assertEqual(created["characters"][0]["refmod"], "/mods/ling.refmod")
            self.assertEqual(created["characters"][0]["appearance"], "黑长直红唇")
            self.assertEqual(created["scenes"][0]["ref_path"], "/uploads/office.png")

            loaded = store.get(created["id"])
            loaded["title"] = "她的规则（改）"
            updated = store.update(created["id"], loaded)
            self.assertEqual(updated["title"], "她的规则（改）")
            self.assertEqual(updated["created_at"], created["created_at"])
            self.assertEqual([item["title"] for item in store.list()], ["她的规则（改）"])
            self.assertTrue(store.delete(created["id"])["ok"])

    def test_project_normalize_accepts_series_id_and_legacy_without_it(self) -> None:
        from webui.drama import _normalize_drama_project, _normalize_drama_series

        series = _normalize_drama_series({"title": "剧名"})
        linked = _normalize_drama_project({"title": "剧名·第一集", "series_id": series["id"]})
        self.assertEqual(linked["series_id"], series["id"])

        legacy = _normalize_drama_project({"title": "旧短剧"})
        self.assertEqual(legacy["series_id"], "")

    def test_series_store_rejects_invalid_id(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaSeriesStore(Path(temporary))
            with self.assertRaises(Exception):
                store.get("../escape")



class PreflightAggregationTests(unittest.TestCase):
    def test_missing_refs_are_aggregated_not_repeated_per_shot(self) -> None:
        from webui.drama import validate_drama_project

        project = {
            "model": {"checkpoint": "m.safetensors"},
            "style": "统一风格",
            "characters": [
                {"id": "c1", "name": "凌霜", "ref_path": ""},
                {"id": "c2", "name": "苏屿", "ref_path": ""},
            ],
            "scenes": [{"id": "s1", "name": "办公室", "ref_path": ""}],
            "shots": [
                {"prompt": "镜1", "character_ids": ["c1", "c2"], "scene_id": "s1"}
                for _ in range(14)
            ],
            "extensions": [],
        }
        result = validate_drama_project(project)
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(len(result["errors"]), 2)
        self.assertIn("凌霜", result["errors"][0])
        self.assertIn("苏屿", result["errors"][0])
        self.assertIn("办公室", result["errors"][1])

    def test_preflight_uses_submitted_snapshot_over_stale_disk_copy(self) -> None:
        # 磁盘上留着未补齐提示词的旧版本；刚改完还没落盘时，预检必须用传入的当前版本。
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            saved = store.create({
                "title": "旧版本",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [{"prompt": ""}],
            })
            stale = store.preflight(saved["id"])
            self.assertFalse(stale["ok"])

            current = dict(saved)
            current["shots"] = [{"prompt": "刚补好的提示词"}]
            fresh = store.preflight(saved["id"], current)
            self.assertTrue(fresh["ok"], fresh["errors"])
            self.assertEqual(fresh["project"]["shots"][0]["prompt"], "刚补好的提示词")
            # 磁盘本身没被这次预检改动。
            self.assertEqual(store.get(saved["id"])["shots"][0]["prompt"], "")



class KeyframeFieldTests(unittest.TestCase):
    def test_project_store_keeps_keyframe_fields(self) -> None:
        from webui.drama import _drama_shot

        shot = _drama_shot({
            "prompt": "特写",
            "keyframe_url": "/api/uploads/kf.png",
            "keyframe_path": "/uploads/kf.png",
            "keyframe_job_id": "job-1",
            "keyframe_status": "completed",
        }, 0)
        self.assertEqual(shot["keyframe_url"], "/api/uploads/kf.png")
        self.assertEqual(shot["keyframe_job_id"], "job-1")
        self.assertEqual(shot["keyframe_status"], "completed")
