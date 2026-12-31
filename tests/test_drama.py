from __future__ import annotations

import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.core import ApiError
from webui.server import (
    DramaProjectStore,
    DramaSeriesStore,
)


class DramaProjectTests(unittest.TestCase):
    def test_project_and_series_updates_reject_stale_revisions(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            projects = DramaProjectStore(Path(temporary) / "projects")
            series = DramaSeriesStore(Path(temporary) / "series")
            project = projects.create({"title": "第一集", "model": {"checkpoint": "m"}})
            show = series.create({"title": "短剧"})
            self.assertEqual(project["rev"], 1)
            self.assertEqual(show["rev"], 1)

            saved_project = projects.update(
                project["id"], {**project, "title": "第一集 A"}
            )
            saved_show = series.update(show["id"], {**show, "style": "冷色"})
            self.assertEqual(saved_project["rev"], 2)
            self.assertEqual(saved_show["rev"], 2)

            with self.assertRaises(ApiError) as project_error:
                projects.update(project["id"], {**project, "title": "旧窗口覆盖"})
            self.assertEqual(project_error.exception.status, 409)
            with self.assertRaises(ApiError) as series_error:
                series.update(show["id"], {**show, "style": "旧窗口覆盖"})
            self.assertEqual(series_error.exception.status, 409)
            self.assertEqual(projects.get(project["id"])["title"], "第一集 A")
            self.assertEqual(series.get(show["id"])["style"], "冷色")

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

    def test_project_store_round_trip_keeps_chained_upscale_config(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            created = store.create({
                "title": "超分短剧",
                "model": {"checkpoint": "m.safetensors"},
                "chained_upscale": {
                    "enabled": True,
                    "upscaler": "relayvsr",
                    "scale": "4",
                    "upscaler_seed": "7",
                    "upscaler_detail": "0.8",
                    "chunk_enabled": False,
                    "chunk_seconds": "20",
                    "chunk_threshold": "50",
                },
            })
            self.assertTrue(created["chained_upscale"]["enabled"])
            self.assertEqual(created["chained_upscale"]["upscaler"], "relayvsr")
            self.assertEqual(created["chained_upscale"]["scale"], "4")
            self.assertEqual(created["chained_upscale"]["upscaler_seed"], "7")
            self.assertEqual(created["chained_upscale"]["upscaler_detail"], "0.8")
            self.assertFalse(created["chained_upscale"]["chunk_enabled"])
            self.assertEqual(created["chained_upscale"]["chunk_seconds"], "20")

            loaded = store.get(created["id"])
            self.assertEqual(loaded["chained_upscale"]["upscaler"], "relayvsr")
            legacy = store.create({"title": "旧项目", "model": {"checkpoint": "m.safetensors"}})
            self.assertFalse(legacy["chained_upscale"]["enabled"])
            self.assertEqual(legacy["chained_upscale"]["scale"], "2")

    def test_update_holds_store_lock_during_read_and_normalize(self) -> None:
        from webui.workspaces import drama as drama_module

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cases = (
                (DramaProjectStore(root / "projects"), "webui.workspaces.drama._normalize_drama_project", {"title": "ep"}),
                (DramaSeriesStore(root / "series"), "webui.workspaces.drama._normalize_drama_series", {"title": "show"}),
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

                def run(_started=started, _results=results, _store=store, _record=record):
                    _started.set()
                    _results["updated"] = _store.update(_record["id"], {"title": "renamed"})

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
                    "logline": "失忆律师追查自己的秘密委托",
                    "genre": "现代都市悬疑",
                    "style": "3DCG 精致动画短剧",
                    "aspect": "9:16",
                    "episode_count": 2,
                    "shots_per_episode": 8,
                    "episodes": [
                        {
                            "number": 1,
                            "title": "匿名委托",
                            "synopsis": "凌霜收到自己的委托书",
                            "hook": "签名日期来自明天",
                        },
                        {
                            "number": 2,
                            "title": "旧办公室",
                            "synopsis": "凌霜回到封存的办公室",
                            "hook": "录音里出现了她的声音",
                        },
                    ],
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
            self.assertEqual(created["logline"], "失忆律师追查自己的秘密委托")
            self.assertEqual(created["genre"], "现代都市悬疑")
            self.assertEqual(created["episode_count"], 2)
            self.assertEqual(created["shots_per_episode"], 8)
            self.assertEqual(len(created["episodes"]), 2)
            self.assertEqual(created["episodes"][1]["hook"], "录音里出现了她的声音")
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
            self.assertEqual(updated["episodes"][0]["title"], "匿名委托")
            self.assertEqual(updated["shots_per_episode"], 8)
            self.assertEqual(updated["created_at"], created["created_at"])
            self.assertEqual([item["title"] for item in store.list()], ["她的规则（改）"])
            self.assertTrue(store.delete(created["id"])["ok"])

    def test_project_normalize_accepts_series_id_and_legacy_without_it(self) -> None:
        from webui.workspaces.drama import _normalize_drama_project, _normalize_drama_series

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
    def test_chained_upscale_requires_a_model_when_enabled(self) -> None:
        from webui.workspaces.drama import validate_drama_project

        base = {
            "model": {"checkpoint": "m.safetensors"},
            "style": "统一风格",
            "shots": [{"prompt": "镜1"}],
            "extensions": [],
        }
        missing = validate_drama_project({
            **base,
            "chained_upscale": {"enabled": True, "upscaler": ""},
        })
        self.assertFalse(missing["ok"])
        self.assertTrue(any("超分模型" in error for error in missing["errors"]))

        ready = validate_drama_project({
            **base,
            "chained_upscale": {"enabled": True, "upscaler": "relayvsr"},
        })
        self.assertTrue(ready["ok"], ready["errors"])

        off = validate_drama_project({
            **base,
            "chained_upscale": {"enabled": False, "upscaler": ""},
        })
        self.assertTrue(off["ok"], off["errors"])

    def test_missing_refs_are_aggregated_not_repeated_per_shot(self) -> None:
        from webui.workspaces.drama import validate_drama_project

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



class PerShotRenderFieldTests(unittest.TestCase):
    def test_project_store_keeps_fingerprint_queue_and_state_carry(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            created = store.create({
                "title": "逐镜短剧",
                "state_carry": "上一集结尾在雨里",
                "model": {"checkpoint": "m.safetensors"},
                "render_queue": ["shot-2", "shot-3"],
                "render_fingerprints": {"shot-1": "fp-1", "shot-2": "fp-2"},
                "shots": [
                    {
                        "prompt": "镜一",
                        "chain": True,
                        "status": "rendered",
                        "output_path": "C:/uploads/asset-1.mp4",
                        "output_fingerprint": "fp-1",
                    },
                    {"prompt": "镜二"},
                ],
            })
            self.assertEqual(created["state_carry"], "上一集结尾在雨里")
            self.assertEqual(created["render_queue"], ["shot-2", "shot-3"])
            self.assertEqual(
                created["render_fingerprints"],
                {"shot-1": "fp-1", "shot-2": "fp-2"},
            )
            self.assertEqual(created["shots"][0]["output_fingerprint"], "fp-1")
            self.assertFalse(created["shots"][0]["chain"])
            self.assertEqual(created["shots"][1]["output_fingerprint"], "")
            loaded = store.get(created["id"])
            self.assertEqual(loaded["render_queue"], ["shot-2", "shot-3"])
            self.assertEqual(
                loaded["render_fingerprints"],
                {"shot-1": "fp-1", "shot-2": "fp-2"},
            )
            self.assertEqual(loaded["shots"][0]["output_fingerprint"], "fp-1")

    def test_assemble_requires_every_shot_clip(self) -> None:
        from types import SimpleNamespace

        from webui.server import App

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            uploads = root / "uploads"
            uploads.mkdir()
            store = DramaProjectStore(root)
            created = store.create({
                "title": "拼接检查",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [{"prompt": "镜一"}, {"prompt": "镜二"}],
            })
            fake = SimpleNamespace(
                drama=store,
                settings=SimpleNamespace(snapshot=lambda: {}),
            )
            with patch("webui.server.UPLOADS_DIR", uploads), patch(
                "webui.server.concat_video_chunks"
            ) as concat:
                result = App.assemble_drama_video(fake, created["id"])
                self.assertEqual(result["status"], "missing")
                self.assertEqual(len(result["missing"]), 2)
                self.assertIn("缺失", result["detail"])
                concat.assert_not_called()

    def test_assemble_concatenates_shot_clips_in_order(self) -> None:
        from types import SimpleNamespace

        from webui.server import App

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            drama_out = root / "output" / "drama"
            drama_out.mkdir(parents=True)
            clips = []
            for index in (1, 2):
                path = drama_out / f"asset-{index}.mp4"
                path.write_bytes(b"fake-mp4")
                clips.append(path)
            store = DramaProjectStore(root)
            created = store.create({
                "title": "拼接成片",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [
                    {"prompt": "镜一", "output_path": str(clips[0])},
                    {"prompt": "镜二", "output_path": str(clips[1])},
                ],
            })
            fake = SimpleNamespace(
                drama=store,
                settings=SimpleNamespace(snapshot=lambda: {"output_dir": str(root / "output")}),
            )

            def fake_concat(chunks, output_path, settings, **kwargs):
                self.assertEqual(chunks, clips)
                self.assertEqual(kwargs.get("label"), "短剧镜头")
                output_path.write_bytes(b"joined")

            with patch(
                "webui.server.concat_video_chunks", side_effect=fake_concat
            ):
                result = App.assemble_drama_video(fake, created["id"])
            self.assertEqual(result["shots"], 2)
            self.assertEqual(result["url"], "/api/output/drama/" + result["name"])
            self.assertTrue((drama_out / result["name"]).is_file())

    def test_assemble_excludes_skipped_shots(self) -> None:
        from types import SimpleNamespace

        from webui.server import App

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            drama_out = root / "output" / "drama"
            drama_out.mkdir(parents=True)
            clip = drama_out / "asset-1.mp4"
            clip.write_bytes(b"fake-mp4")
            store = DramaProjectStore(root)
            created = store.create({
                "title": "跳过拼接",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [
                    {"prompt": "镜一", "output_path": str(clip)},
                    {"prompt": "镜二", "skipped": True},
                ],
            })
            skipped_id = created["shots"][1]["id"]
            self.assertTrue(created["shots"][1]["skipped"])
            fake = SimpleNamespace(
                drama=store,
                settings=SimpleNamespace(snapshot=lambda: {"output_dir": str(root / "output")}),
            )

            def fake_concat(chunks, output_path, settings, **kwargs):
                self.assertEqual(len(chunks), 1)
                output_path.write_bytes(b"joined")

            with patch(
                "webui.server.concat_video_chunks", side_effect=fake_concat
            ):
                result = App.assemble_drama_video(
                    fake, created["id"], {"skip_shot_ids": [skipped_id]}
                )
            self.assertEqual(result["status"], "completed")
            self.assertEqual(result["shots"], 1)
            self.assertEqual(result["skipped"], 1)

    def test_assemble_rejects_when_every_shot_is_skipped(self) -> None:
        from types import SimpleNamespace

        from webui.server import App

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            store = DramaProjectStore(root)
            created = store.create({
                "title": "全部跳过",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [{"prompt": "镜一", "skipped": True}],
            })
            fake = SimpleNamespace(
                drama=store,
                settings=SimpleNamespace(snapshot=lambda: {"output_dir": str(root / "output")}),
            )
            with self.assertRaises(ApiError) as error:
                App.assemble_drama_video(
                    fake, created["id"], {"skip_shot_ids": [created["shots"][0]["id"]]}
                )
            self.assertEqual(error.exception.status, 409)

    def test_preflight_ignores_skipped_shot(self) -> None:
        from webui.workspaces.drama import validate_drama_project

        project = {
            "model": {"checkpoint": "m.safetensors"},
            "style": "冷色",
            "characters": [{"id": "c1", "name": "凌霜", "ref_path": ""}],
            "scenes": [],
            "shots": [
                {"id": "s1", "prompt": "正常镜", "character_ids": [], "status": "draft"},
                {"id": "s2", "prompt": "", "character_ids": ["c1"], "skipped": True, "status": "skipped"},
            ],
            "extensions": [],
        }
        result = validate_drama_project(project)
        self.assertTrue(result["ok"], result["errors"])

    def test_project_persists_skipped_and_preview_refine(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            created = store.create({
                "title": "持久化",
                "model": {"checkpoint": "m.safetensors"},
                "preview_refine": True,
                "shots": [{"prompt": "镜一"}, {"prompt": "镜二", "skipped": True}],
            })
            self.assertTrue(created["preview_refine"])
            self.assertFalse(created["shots"][0]["skipped"])
            self.assertTrue(created["shots"][1]["skipped"])
            loaded = store.get(created["id"])
            self.assertTrue(loaded["preview_refine"])
            self.assertTrue(loaded["shots"][1]["skipped"])


class KeyframeFieldTests(unittest.TestCase):
    def test_project_store_keeps_keyframe_fields(self) -> None:
        from webui.workspaces.drama import _drama_shot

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

    def test_drama_shot_keeps_keyframe_first_and_tri_state_chain(self) -> None:
        from webui.workspaces.drama import _drama_shot

        auto_shot = _drama_shot({
            "prompt": "自动衔接",
            "chain": None,
            "keyframe_first": True,
        }, 1)
        self.assertIsNone(auto_shot["chain"])
        self.assertTrue(auto_shot["keyframe_first"])

        independent = _drama_shot({
            "prompt": "独立镜头",
            "chain": False,
            "keyframe_first": False,
        }, 0)
        self.assertFalse(independent["chain"])
        self.assertFalse(independent["keyframe_first"])


class ShotBlueprintAndConsistencyTests(unittest.TestCase):
    def test_character_asset_and_shot_keep_consistency_fields(self) -> None:
        from webui.workspaces.drama import _drama_asset, _drama_shot

        character = _drama_asset({
            "name": "苏晚",
            "lock_fields": "左耳银耳钉；右膝绷带",
            "flex_fields": "表情、发丝",
            "wardrobe": "浅灰风衣",
            "identity_ref_path": "uploads/person.png",
            "identity_ref_url": "/api/uploads/person.png",
            "wardrobe_ref_path": "uploads/gown.png",
            "wardrobe_ref_url": "/api/uploads/gown.png",
            "looks": [{
                "id": "look-gown",
                "name": "礼服",
                "wardrobe": "香槟色露肩礼服",
                "wardrobe_ref_path": "uploads/gown2.png",
                "wardrobe_ref_url": "/api/uploads/gown2.png",
            }],
            "ref_views": {
                "front": {"path": "a.png", "url": "/api/a.png", "job_id": "j1"},
                "three_quarter": {"path": "b.png", "url": "/api/b.png", "job_id": "j2"},
                "invalid": {"path": "c.png"},
            },
        }, "character")
        self.assertEqual(character["lock_fields"], "左耳银耳钉；右膝绷带")
        self.assertEqual(character["flex_fields"], "表情、发丝")
        self.assertEqual(character["wardrobe"], "浅灰风衣")
        self.assertEqual(character["identity_ref_path"], "uploads/person.png")
        self.assertEqual(character["identity_ref_url"], "/api/uploads/person.png")
        self.assertEqual(character["wardrobe_ref_path"], "uploads/gown.png")
        self.assertEqual(character["wardrobe_ref_url"], "/api/uploads/gown.png")
        self.assertEqual(character["looks"][0]["wardrobe_ref_path"], "uploads/gown2.png")
        self.assertEqual(character["looks"][0]["wardrobe_ref_url"], "/api/uploads/gown2.png")
        self.assertEqual(set(character["ref_views"]), {"front", "three_quarter"})
        self.assertEqual(character["ref_views"]["front"]["job_id"], "j1")

        shot = _drama_shot({
            "prompt": "她推门",
            "anchor": True,
            "wardrobe": "黑色雨衣",
            "entry_state": "站在门外",
            "exit_state": "走进客厅",
            "transition": "动作接续",
            "risk_flags": ["多人同框", "手部特写"],
        }, 0)
        self.assertTrue(shot["anchor"])
        self.assertEqual(shot["wardrobe"], "黑色雨衣")
        self.assertEqual(shot["entry_state"], "站在门外")
        self.assertEqual(shot["exit_state"], "走进客厅")
        self.assertEqual(shot["transition"], "动作接续")
        self.assertEqual(shot["risk_flags"], ["多人同框", "手部特写"])

    def test_project_sheet_quality_normalization(self) -> None:
        from webui.workspaces.drama import _normalize_drama_project

        self.assertEqual(_normalize_drama_project({"title": "ep"})["sheet_quality"], "standard")
        self.assertEqual(_normalize_drama_project({"title": "ep", "sheet_quality": "hd"})["sheet_quality"], "hd")
        self.assertEqual(
            _normalize_drama_project({"title": "ep", "sheet_quality": "draft"})["sheet_quality"], "draft")
        self.assertEqual(
            _normalize_drama_project({"title": "ep", "sheet_quality": "ultra"})["sheet_quality"], "standard")

    def test_project_image_model_normalization(self) -> None:
        from webui.workspaces.drama import _normalize_drama_project

        self.assertEqual(
            _normalize_drama_project({"title": "ep"})["image_model"],
            {"checkpoint": "", "sampler": "", "steps": "", "cfg": ""},
        )
        normalized = _normalize_drama_project({
            "title": "ep",
            "image_model": {
                "checkpoint": "C:/models/h3-image-int8.safetensors",
                "sampler": "euler",
                "steps": 10,
                "cfg": 1.5,
            },
        })["image_model"]
        self.assertEqual(normalized["checkpoint"], "C:/models/h3-image-int8.safetensors")
        self.assertEqual(normalized["sampler"], "euler")
        self.assertEqual(normalized["steps"], "10")
        self.assertEqual(normalized["cfg"], "1.5")

    def test_ai_storyboard_normalization_keeps_blueprint_fields(self) -> None:
        from webui.workspaces.drama import _normalize_ai_storyboard

        shots = _normalize_ai_storyboard([{
            "prompt": "她转身",
            "entry_state": "背对镜头",
            "exit_state": "面向镜头",
            "transition": "尾帧延续",
            "risk_flags": ["侧脸或背面", "换装"],
            "wardrobe": "黑色雨衣",
        }], [], [])
        self.assertEqual(len(shots), 1)
        self.assertEqual(shots[0]["entry_state"], "背对镜头")
        self.assertEqual(shots[0]["exit_state"], "面向镜头")
        self.assertEqual(shots[0]["transition"], "尾帧延续")
        self.assertEqual(shots[0]["risk_flags"], ["侧脸或背面", "换装"])
        self.assertEqual(shots[0]["wardrobe"], "黑色雨衣")

    def test_preflight_blocks_unverified_keyframes_and_long_chain(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            saved = store.create({
                "title": "长链测试",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [{
                    "prompt": f"第 {i} 镜",
                    "chain": i > 1,
                    "risk_flags": ["多人同框"] if i == 1 else [],
                    "entry_state": "起点",
                    "exit_state": "终点",
                } for i in range(1, 7)],
            })
            result = store.preflight(saved["id"])
            self.assertFalse(result["ok"])
            self.assertTrue(any("试拍关键帧" in error for error in result["errors"]), result["errors"])
            self.assertTrue(any("尾帧衔接" in warning for warning in result["warnings"]), result["warnings"])
            self.assertEqual(result["qc"]["keyframe_pending"], 1)

            verified = dict(saved)
            verified["shots"] = [{
                **shot,
                "keyframe_path": "C:/uploads/kf.png" if i == 1 else "",
                "review": "approved" if i == 1 else "",
            } for i, shot in enumerate(saved["shots"], 1)]
            passed = store.preflight(saved["id"], verified)
            self.assertTrue(passed["ok"], passed["errors"])
            self.assertEqual(passed["qc"]["approved"], 1)
            self.assertEqual(passed["qc"]["keyframe_pending"], 0)

            disabled = dict(verified)
            disabled["qc_gate"] = False
            self.assertTrue(store.preflight(saved["id"], disabled)["ok"])

    def test_preflight_blocks_needs_fix_and_reports_rerun_stats(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = DramaProjectStore(Path(temporary))
            saved = store.create({
                "title": "审片关卡",
                "model": {"checkpoint": "m.safetensors"},
                "shots": [{
                    "prompt": "第一镜",
                    "output_url": "/api/output/clip.mp4",
                    "review": "needs_fix",
                    "qc_code": "hand_artifact",
                    "qc_note": "右手多指",
                    "rerun_count": 2,
                }],
            })
            result = store.preflight(saved["id"])
            self.assertFalse(result["ok"])
            self.assertTrue(any("需修改" in error for error in result["errors"]), result["errors"])
            self.assertEqual(result["qc"]["needs_fix"], 1)
            self.assertEqual(result["qc"]["reruns"], 2)
            self.assertEqual(result["qc"]["reason_counts"], {"hand_artifact": 1})
