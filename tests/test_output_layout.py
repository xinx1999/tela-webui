"""Classified output directories and library-delete linkage."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.core import (
    JOB_ORIGIN_CANVAS,
    JOB_ORIGIN_DRAMA,
    JOB_ORIGIN_STUDIO,
    ApiError,
    origin_output_dir,
    settings_output_root,
)
from webui.server import App, JobManager
from webui.workspaces.canvas import CanvasProjectStore
from webui.workspaces.drama import DramaProjectStore, DramaSeriesStore

try:
    from webui.support import MemorySettings
except ImportError:
    from support import MemorySettings


class ClassifiedOutputTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.output_root = self.root / "output"
        self.settings = MemorySettings({
            "tela_path": "",
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.output_root),
            "offline": True,
        })
        self.app = App.__new__(App)
        self.app.settings = self.settings
        self.app.jobs = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        self.app.drama = DramaProjectStore(self.root / "drama")
        self.app.drama_series = DramaSeriesStore(self.root / "series")
        self.app.canvas = CanvasProjectStore(self.root / "canvas")
        self.app._drama_ids_cache = None

    def tearDown(self) -> None:
        self.app.jobs.shutdown()
        self.temp.cleanup()

    def test_origin_directories(self) -> None:
        self.assertEqual(origin_output_dir(self.output_root, JOB_ORIGIN_STUDIO), self.output_root / "studio")
        self.assertEqual(origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA), self.output_root / "drama")
        self.assertEqual(origin_output_dir(self.output_root, JOB_ORIGIN_CANVAS), self.output_root / "canvas")
        self.assertEqual(origin_output_dir(self.output_root, "unknown"), self.output_root / "studio")
        self.assertEqual(settings_output_root({"output_dir": str(self.output_root)}), self.output_root)

    def test_delete_job_removes_linked_media_and_references(self) -> None:
        job_id = "20261223-000000-job001"
        drama_dir = origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA)
        drama_dir.mkdir(parents=True, exist_ok=True)
        output = drama_dir / f"{job_id}.mp4"
        output.write_bytes(b"render")
        log = drama_dir / f"{job_id}.log"
        log.write_text("log", encoding="utf-8")
        clip = drama_dir / f"asset-{job_id}.mp4"
        clip.write_bytes(b"clip")
        frame = drama_dir / f"asset-{job_id}-last.png"
        frame.write_bytes(b"frame")
        final = drama_dir / "asset-drama-proj-1-final.mp4"
        final.write_bytes(b"final")

        with self.app.jobs.lock:
            self.app.jobs.jobs[job_id] = {
                "id": job_id,
                "origin": "drama",
                "status": "completed",
                "output_path": str(output),
                "log_path": str(log),
                "delete_output": True,
                "params": {},
            }

        self.app.drama.create({
            "id": "proj-1",
            "title": "测试分集",
            "model": {"checkpoint": "m.safetensors"},
            "shots": [{
                "prompt": "镜一",
                "status": "rendered",
                "output_url": f"/api/output/drama/{clip.name}",
                "output_path": str(clip),
                "output_name": clip.name,
                "output_fingerprint": "fp-1",
                "source_job_id": job_id,
            }],
            "render_output_url": f"/api/output/drama/{final.name}",
            "render_job_id": job_id,
            "render_status": "completed",
        })
        canvas_project = self.app.canvas.create({
            "name": "画布",
            "nodes": [{
                "id": "node-1",
                "type": "image",
                "job_id": job_id,
                "asset": {
                    "source_job_id": job_id,
                    "url": f"/api/output/drama/{clip.name}",
                    "path": str(clip),
                    "name": clip.name,
                },
            }],
        })

        result = self.app.delete_job_with_links(job_id)
        self.assertTrue(result["ok"])
        self.assertGreater(result["linked_removed"], 0)
        for path in (output, log, clip, frame, final):
            self.assertFalse(path.exists(), f"应联动删除：{path}")

        saved = self.app.drama.get("proj-1")
        shot = saved["shots"][0]
        self.assertEqual(shot["output_url"], "")
        self.assertEqual(shot["output_path"], "")
        self.assertEqual(shot["output_fingerprint"], "")

        self.assertEqual(shot["status"], "draft")
        self.assertEqual(saved["render_output_url"], "")
        self.assertEqual(saved["render_job_id"], "")

        node = self.app.canvas.get(canvas_project["id"])["nodes"][0]
        self.assertEqual(node["asset"]["url"], "")
        self.assertEqual(node["asset"]["path"], "")
        self.assertEqual(node["job_id"], "")

    def test_delete_job_never_unlinks_paths_outside_output_roots(self) -> None:
        job_id = "20261223-000000-outside"
        outside_output = self.root / "outside.mp4"
        outside_log = self.root / "outside.log"
        outside_output.write_bytes(b"keep")
        outside_log.write_text("keep", encoding="utf-8")
        with self.app.jobs.lock:
            self.app.jobs.jobs[job_id] = {
                "id": job_id,
                "status": "completed",
                "output_path": str(outside_output),
                "log_path": str(outside_log),
                "delete_output": True,
                "params": {},
            }

        result = self.app.jobs.delete_job(job_id)
        self.assertEqual(result["removed"], [])
        self.assertTrue(outside_output.is_file())
        self.assertTrue(outside_log.is_file())


class DramaAssetDetachTests(ClassifiedOutputTests):
    """Deleting a job must also clear character/scene reference images in the
    shared series library and every episode project, without deleting the
    creative definitions (name, description, script, shots)."""

    def test_series_and_episode_assets_lose_generated_refs(self) -> None:
        job_id = "20261221-215217-e2208a"
        marker = f"asset-{job_id}"
        series = self.app.drama_series.create({
            "id": "series-longnight",
            "title": "长夜未关",
            "characters": [{
                "id": "character-luchen", "name": "陆沉",
                "description": "31岁成年男性，建筑师", "appearance": "骨骼清晰，深褐蓬松短发",
                "style": "写实电影感", "voice": "低沉",
                "ref_url": f"/api/output/drama/{marker}.png",
                "ref_path": str(origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA) / f"{marker}.png"),
                "refmod": "luchen-lora", "generation_job_id": job_id,
                "source_job_id": job_id, "status": "ready",
            }],
            "scenes": [{
                "id": "scene-room", "name": "主卧", "description": "冷白灯，落地窗",
                "ref_url": "/api/output/drama/asset-other.png",
                "generation_job_id": "20261221-other-job", "status": "ready",
            }],
        })
        project = self.app.drama.create({
            "id": "drama-e01", "title": "长夜未关·第一集",
            "script": "近景，从镜中倒影缓慢推近。",
            "characters": [{
                "id": "character-luchen", "name": "陆沉", "description": "31岁成年男性，建筑师",
                "ref_url": f"/api/output/drama/{marker}.png",
                "generation_job_id": job_id, "status": "ready",
            }],
            "scenes": [{"id": "scene-room", "name": "主卧", "description": "冷白灯"}],
            "shots": [{"prompt": "近景，从镜中倒影缓慢推近", "status": "draft"}],
            "render_status": "queued", "render_queue": ["s1"],
        })

        removed = self.app._detach_job_references(job_id)
        self.assertEqual(removed, [])

        saved_series = self.app.drama_series.get(series["id"])
        char = saved_series["characters"][0]
        self.assertEqual(char["ref_url"], "")
        self.assertEqual(char["ref_path"], "")
        self.assertEqual(char["generation_job_id"], "")
        self.assertEqual(char["source_job_id"], "")
        self.assertEqual(char["status"], "draft")
        # 创作设定必须完整保留。
        self.assertEqual(char["name"], "陆沉")
        self.assertEqual(char["description"], "31岁成年男性，建筑师")
        self.assertEqual(char["appearance"], "骨骼清晰，深褐蓬松短发")
        self.assertEqual(char["style"], "写实电影感")
        self.assertEqual(char["voice"], "低沉")
        self.assertEqual(char["refmod"], "luchen-lora")
        # 不相关的场景不受影响。
        self.assertEqual(saved_series["scenes"][0]["ref_url"], "/api/output/drama/asset-other.png")
        self.assertEqual(saved_series["scenes"][0]["status"], "ready")

        saved = self.app.drama.get(project["id"])
        self.assertEqual(saved["characters"][0]["ref_url"], "")
        self.assertEqual(saved["characters"][0]["status"], "draft")
        self.assertEqual(saved["characters"][0]["name"], "陆沉")
        self.assertEqual(saved["script"], "近景，从镜中倒影缓慢推近。")
        self.assertEqual(len(saved["shots"]), 1)
        # 只有资产命中时不应连带清空成片状态/队列。
        self.assertEqual(saved["render_status"], "queued")
        self.assertEqual(saved["render_queue"], ["s1"])

    def test_render_related_job_still_clears_film_state(self) -> None:
        job_id = "20261221-999999-render"
        project = self.app.drama.create({
            "id": "drama-e02", "title": "第二集",
            "shots": [{"prompt": "镜头", "job_id": job_id, "status": "queued"}],
            "render_job_id": job_id, "render_status": "running", "render_queue": ["s1"],
        })
        self.app._detach_job_references(job_id)
        saved = self.app.drama.get(project["id"])
        self.assertEqual(saved["shots"][0]["status"], "draft")
        self.assertEqual(saved["shots"][0]["job_id"], "")
        self.assertEqual(saved["render_status"], "")
        self.assertEqual(saved["render_queue"], [])


    def test_stale_client_save_cannot_restore_deleted_job_ref(self) -> None:
        """删除作品后，仍停留在旧状态的页面再次保存不能把失效参考图写回来。"""
        job_id = "20261225-233217-0cc4c6"
        drama_dir = origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA)
        drama_dir.mkdir(parents=True, exist_ok=True)
        upload = self.root / "uploads" / "suwan-ref.jpg"
        upload.parent.mkdir(parents=True, exist_ok=True)
        upload.write_bytes(b"jpg")
        valid_job_id = "20261225-233938-c9b8e9"
        valid_output = drama_dir / f"asset-{valid_job_id}.png"
        valid_output.write_bytes(b"png")
        with self.app.jobs.lock:
            self.app.jobs.jobs[valid_job_id] = {
                "id": valid_job_id, "status": "completed", "output_path": str(valid_output),
            }
        payload = {
            "title": "白夜微醺·第01集",
            "characters": [
                {  # 作品库已删除的任务：旧页面保存时仍带着 ready 引用
                    "id": "char-luchen", "name": "陆沉", "description": "投资律师",
                    "ref_path": str(drama_dir / f"asset-{job_id}.png"),
                    "ref_url": f"/api/output/drama/asset-{job_id}.png",
                    "generation_job_id": job_id, "source_job_id": job_id, "status": "ready",
                },
                {  # 已删除任务但走 source_job_id 的作品库采用图
                    "id": "char-fuyubai", "name": "傅逾白", "status": "ready",
                    "ref_path": str(drama_dir / "asset-gone.png"), "source_job_id": "20261225-gone",
                },
                {  # 上传图：无任务、文件存在，应保留
                    "id": "char-suwan", "name": "苏晚", "status": "ready",
                    "ref_path": str(upload), "ref_url": "/api/uploads/suwan-ref.jpg",
                    "generation_job_id": "", "source_job_id": "",
                },
                {
                    "id": "char-jiyan", "name": "季砚", "status": "ready",
                    "ref_path": str(valid_output), "ref_url": f"/api/output/drama/{valid_output.name}",
                    "generation_job_id": valid_job_id, "source_job_id": valid_job_id,
                },
                {  # 任务记录还在但文件已被删
                    "id": "char-xielin", "name": "谢临", "status": "ready",
                    "ref_path": str(drama_dir / "missing.png"),
                    "generation_job_id": valid_job_id,
                },
            ],
            "scenes": [
                {
                    "id": "scene-bedroom", "name": "二楼卧室", "status": "ready",
                    "ref_path": str(drama_dir / "asset-gone-scene.png"),
                    "generation_job_id": "20261225-gone-scene",
                },
            ],
        }
        cleaned = self.app.sanitize_drama_assets(payload)
        by_id = {item["id"]: item for item in cleaned["characters"]}
        for dead_id in ("char-luchen", "char-fuyubai", "char-xielin"):
            asset = by_id[dead_id]
            self.assertEqual(asset.get("ref_path", ""), "", dead_id)
            self.assertEqual(asset.get("ref_url", ""), "", dead_id)
            self.assertEqual(asset.get("generation_job_id", ""), "", dead_id)
            self.assertEqual(asset.get("source_job_id", ""), "", dead_id)
            self.assertEqual(asset["status"], "draft", dead_id)
        self.assertEqual(by_id["char-luchen"]["description"], "投资律师")
        self.assertEqual(by_id["char-suwan"]["ref_path"], str(upload))
        self.assertEqual(by_id["char-suwan"]["status"], "ready")
        self.assertEqual(by_id["char-jiyan"]["ref_path"], str(valid_output))
        self.assertEqual(by_id["char-jiyan"]["status"], "ready")
        scene = cleaned["scenes"][0]
        self.assertEqual(scene["ref_path"], "")
        self.assertEqual(scene["status"], "draft")
        # 不改写调用方传入的原对象，便于调用方比对是否发生变化。
        self.assertEqual(payload["characters"][0]["status"], "ready")

    def test_stale_series_save_is_sanitized_too(self) -> None:
        job_id = "20261225-233217-0cc4c6"
        saved = self.app.drama_series.create(self.app.sanitize_drama_assets({
            "id": "series-1", "title": "白夜微醺",
            "characters": [{
                "id": "char-luchen", "name": "陆沉", "status": "ready",
                "ref_path": str(self.root / "output" / "drama" / f"asset-{job_id}.png"),
                "ref_url": f"/api/output/drama/asset-{job_id}.png",
                "generation_job_id": job_id,
            }],
        }))
        char = saved["characters"][0]
        self.assertEqual(char["ref_path"], "")
        self.assertEqual(char["ref_url"], "")
        self.assertEqual(char["generation_job_id"], "")
        self.assertEqual(char["status"], "draft")


class EpisodeQueueTests(unittest.TestCase):
    """Whole-episode jobs are submitted at once into the FIFO worker queue."""

    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.output_root = self.root / "output"
        self.fake_tela = self.root / "fake-tela.exe"
        self.fake_tela.write_bytes(b"")
        self.settings = MemorySettings({
            "tela_path": str(self.fake_tela),
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.output_root),
            "offline": True,
        })
        self.app = App.__new__(App)
        self.app.settings = self.settings
        self.app.jobs = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        self.app.drama = DramaProjectStore(self.root / "drama")
        self.app._drama_ids_cache = None

    def tearDown(self) -> None:
        self.app.jobs.shutdown()
        self.temp.cleanup()

    def _base_payload(self) -> dict:
        return {
            "mode": "t2va",
            "prompt": "A very long prompt that should never become the library title",
            "width": 736,
            "height": 1312,
            "frames": 73,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1.0,
            "seed": 7,
            "spark": True,
            "audio": "generate",
        }

    def test_episode_metadata_becomes_the_library_title(self) -> None:
        payload = {
            **self._base_payload(),
            "origin": JOB_ORIGIN_DRAMA,
            "drama_project_id": "proj-1",
            "drama_label": "长夜未关·第一集",
            "drama_shot_index": 3,
            "drama_shot_total": 7,
            "first_frame_from_job": "20261223-000000-job002",
        }
        job = self.app.jobs.create_job(payload, capabilities={})
        self.assertEqual(job["title"], "长夜未关·第一集 · 第 3/7 镜")
        self.assertEqual(job["drama_label"], "长夜未关·第一集")
        self.assertEqual(job["drama_shot_index"], 3)
        self.assertEqual(job["drama_shot_total"], 7)
        self.assertEqual(job["drama_first_frame_job"], "20261223-000000-job002")
        log = (origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA) / f"{job['id']}.log")
        self.assertIn("[drama]", log.read_text(encoding="utf-8"))

    def test_canvas_display_title_becomes_the_library_title(self) -> None:
        payload = {
            **self._base_payload(),
            "origin": JOB_ORIGIN_CANVAS,
            "display_title": "《虞美人》短片 · 03｜视频 · 5秒",
        }
        job = self.app.jobs.create_job(payload, capabilities={})
        self.assertEqual(job["title"], "《虞美人》短片 · 03｜视频 · 5秒")
        self.assertEqual(job["display_title"], "《虞美人》短片 · 03｜视频 · 5秒")
        self.assertEqual(job["params"]["display_title"], "《虞美人》短片 · 03｜视频 · 5秒")

    def test_first_frame_is_patched_into_storyboard_right_before_the_shot_runs(self) -> None:
        dep_id = "20261223-000000-job002"
        shot_id = "20261223-000000-job003"
        drama_dir = origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA)
        drama_dir.mkdir(parents=True, exist_ok=True)
        source = drama_dir / f"{dep_id}.mp4"
        source.write_bytes(b"upstream-clip")
        board = drama_dir / f"{shot_id}.storyboard.json"
        board.write_text(json.dumps({"shots": [{"prompt": "第二镜", "seconds": 5}]}), encoding="utf-8")
        log = drama_dir / f"{shot_id}.log"
        log.write_text("", encoding="utf-8")
        job = {
            "id": shot_id,
            "status": "running",
            "output_path": str(drama_dir / f"{shot_id}.mp4"),
            "log_path": str(log),
            "params": {"storyboard_path": str(board), "storyboard": [{"prompt": "第二镜"}]},
            "drama_first_frame_job": dep_id,
            "drama_label": "长夜未关·第一集",
            "drama_shot_index": 2,
            "drama_shot_total": 7,
        }
        with self.app.jobs.lock:
            self.app.jobs.jobs[dep_id] = {
                "id": dep_id, "status": "completed", "output_path": str(source),
            }
            self.app.jobs.jobs[shot_id] = job

        def fake_extract(_src, target, *_args, **_kwargs):
            target.write_bytes(b"last-frame")

        with patch("webui.server.extract_video_frame", side_effect=fake_extract):
            self.app.jobs._resolve_drama_first_frame(job, self.settings.snapshot())
        frame = drama_dir / f"asset-{dep_id}-last.png"
        saved = json.loads(board.read_text(encoding="utf-8"))
        self.assertEqual(saved["shots"][0]["first_frame"], str(frame.resolve()))
        self.assertEqual(job["params"]["storyboard"][0]["first_frame"], str(frame.resolve()))
        self.assertIn("已衔接上一镜", log.read_text(encoding="utf-8"))

    def test_missing_upstream_degrades_to_an_independent_shot(self) -> None:
        shot_id = "20261223-000000-job004"
        drama_dir = origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA)
        drama_dir.mkdir(parents=True, exist_ok=True)
        board = drama_dir / f"{shot_id}.storyboard.json"
        board.write_text(json.dumps({"shots": [{"prompt": "第一镜"}]}), encoding="utf-8")
        log = drama_dir / f"{shot_id}.log"
        log.write_text("", encoding="utf-8")
        job = {
            "id": shot_id,
            "status": "running",
            "output_path": str(drama_dir / f"{shot_id}.mp4"),
            "log_path": str(log),
            "params": {"storyboard_path": str(board)},
            "drama_first_frame_job": "20261223-000000-missing",
            "drama_label": "长夜未关·第一集",
            "drama_shot_index": 2,
            "drama_shot_total": 7,
        }
        with self.app.jobs.lock:
            self.app.jobs.jobs[shot_id] = job
        self.app.jobs._resolve_drama_first_frame(job, self.settings.snapshot())
        self.assertNotIn("first_frame", json.loads(board.read_text(encoding="utf-8"))["shots"][0])
        self.assertIn("本镜改为独立生成", log.read_text(encoding="utf-8"))

    def test_project_persists_the_shot_to_job_mapping(self) -> None:
        created = self.app.drama.create({
            "title": "长夜未关·第一集",
            "model": {"checkpoint": "m.safetensors"},
            "render_job_ids": {"s1": "job-1", "s2": "job-2"},
            "render_queue": ["s1", "s2"],
        })
        self.assertEqual(created["render_job_ids"], {"s1": "job-1", "s2": "job-2"})
        self.assertEqual(self.app.drama.get(created["id"])["render_queue"], ["s1", "s2"])


class UploadCacheCleanupTests(ClassifiedOutputTests):
    """「清理素材缓存」必须覆盖分类目录，且只删未被引用的素材类文件。"""

    def setUp(self) -> None:
        super().setUp()
        # UPLOADS_DIR 是模块级常量，必须 patch 到临时目录，避免污染真实数据。
        self.uploads = self.root / "uploads"
        self.uploads.mkdir()
        self.patcher = patch("webui.server.UPLOADS_DIR", self.uploads)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def _media_dirs(self) -> dict[str, Path]:
        return {category: directory for category, directory in self.app._media_cache_dirs()}

    def _write(self, category: str, name: str, data: bytes = b"media") -> Path:
        path = self._media_dirs()[category] / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def test_candidates_cover_classified_dirs_but_not_job_outputs(self) -> None:
        used = self._write("drama", "asset-20261223-000000-job001.mp4")
        orphan = self._write("studio", "asset-20261223-000000-job002-last.png")
        self._write("canvas", "asset-drama-proj-1-final.mp4")
        # 任务输出本体、日志、参数快照都不算素材，绝不能被清理。
        output = self._write("drama", "20261223-000000-job001.mp4")
        log = self._write("drama", "20261223-000000-job001.log")
        sidecar = self._write("drama", "20261223-000000-job001.meta.json")
        board = self._write("drama", "20261223-000000-job001.storyboard.json")

        self.app.drama.create({
            "id": "proj-1",
            "title": "测试分集",
            "model": {"checkpoint": "m.safetensors"},
            "shots": [{
                "prompt": "镜一",
                "status": "rendered",
                "output_url": f"/api/output/drama/{used.name}",
                "output_name": used.name,
            }],
        })
        stats = self.app.uploads_stats()
        self.assertEqual(stats["count"], 3)  # 只有 3 个 asset-* 素材
        self.assertEqual(stats["used_count"], 1)
        self.assertEqual(stats["unused_count"], 2)
        # categories 只汇总未引用文件按分类的分布。
        self.assertEqual(stats["categories"], {"studio": {"count": 1, "bytes": 5}, "canvas": {"count": 1, "bytes": 5}})

        result = self.app.cleanup_uploads({})
        self.assertIn(orphan.name, result["removed"])
        self.assertNotIn(used.name, result["removed"])
        for path in (used, output, log, sidecar, board):
            self.assertTrue(path.is_file(), f"不应被删除：{path}")
        self.assertFalse(orphan.is_file())

    def test_reference_forms_are_all_recognized(self) -> None:
        """URL、Windows 反斜杠路径、纯文件名与带强度后缀的 refs 都算引用。"""
        cases = [
            ("api", "asset-url.png", {"output_url": "/api/output/studio/asset-url.png"}),
            ("path", "asset-path.png", {"output_path": str(self._media_dirs()["studio"] / "asset-path.png")}),
            ("name", "asset-name.png", {"output_name": "asset-name.png"}),
            ("ref", "asset-ref.png", {"params": {"refs": [{"path": "D:/data/output/studio/asset-ref.png:0.8"}]}}),
            ("upload", "asset-up.png", {"output_url": "/api/uploads/asset-up.png"}),
        ]
        for _label, name, job in cases:
            self._write("studio", name)
            with self.app.jobs.lock:
                self.app.jobs.jobs[name] = {"id": name, "status": "completed", **job}
        stats = self.app.uploads_stats()
        self.assertEqual(stats["unused_count"], 0, "所有引用形式都应识别为在用")
        self.assertEqual(self.app.cleanup_uploads({})["removed"], [])

    def test_names_filter_and_category_scoping(self) -> None:
        first = self._write("studio", "asset-a.mp4")
        second = self._write("drama", "asset-b.mp4")
        result = self.app.cleanup_uploads({"names": ["asset-a.mp4"]})
        self.assertEqual(result["removed"], ["asset-a.mp4"])
        self.assertFalse(first.is_file())
        self.assertTrue(second.is_file())

    def test_new_reference_between_stats_and_cleanup_is_not_deleted(self) -> None:
        path = self._write("studio", "asset-race.png")
        self.assertEqual(self.app.uploads_stats()["unused_count"], 1)
        # 弹窗打开期间用户采纳了该素材，删除前二次校验必须挡住。
        self.app.drama.create({
            "id": "proj-race",
            "title": "竞态",
            "model": {"checkpoint": "m.safetensors"},
            "shots": [{"prompt": "镜一", "output_url": f"/api/output/studio/{path.name}"}],
        })
        self.assertEqual(self.app.cleanup_uploads({})["removed"], [])
        self.assertTrue(path.is_file())

    def test_plain_uploads_cache_still_cleanupable(self) -> None:
        retained = self._write("uploads", "used.png")
        orphan = self._write("uploads", "unused.png")
        self.app.canvas.create({
            "title": "画布",
            "nodes": [{
                "id": "n1", "type": "image",
                "asset": {"kind": "upload", "url": f"/api/uploads/{retained.name}"},
            }],
        })
        result = self.app.cleanup_uploads({})
        self.assertEqual(result["removed"], ["unused.png"])
        self.assertTrue(retained.is_file())
        self.assertFalse(orphan.is_file())


class DramaDeleteCleanupTests(ClassifiedOutputTests):
    """删除分集 / 整部短剧要联动清理专属任务与文件，但共享资产必须保留。"""

    def setUp(self) -> None:
        super().setUp()
        self.uploads = self.root / "uploads"
        self.uploads.mkdir()
        self.patcher = patch("webui.server.UPLOADS_DIR", self.uploads)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def _drama_dir(self) -> Path:
        directory = origin_output_dir(self.output_root, JOB_ORIGIN_DRAMA)
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    def _media(self, name: str, data: bytes = b"media") -> Path:
        path = self._drama_dir() / name
        path.write_bytes(data)
        return path

    def _upload(self, name: str, data: bytes = b"upload") -> Path:
        path = self.uploads / name
        path.write_bytes(data)
        return path

    def _add_job(self, job_id: str, output: Path, **extra: object) -> dict:
        job = {
            "id": job_id,
            "origin": "drama",
            "status": "completed",
            "output_path": str(output),
            "log_path": str(output.with_suffix(".log")),
            "delete_output": True,
            "params": {},
        }
        job.update(extra)
        with self.app.jobs.lock:
            self.app.jobs.jobs[job_id] = job
        return job

    def test_delete_episode_cleans_exclusive_files_and_keeps_shared_assets(self) -> None:
        asset_job = "20261226-100000-aaaaaa"
        shot_job = "20261226-100001-bbbbbb"
        keyframe_job = "20261226-100002-cccccc"
        studio_job = "20261226-100003-dddddd"
        asset_file = self._media(f"asset-{asset_job}.png")
        shot_file = self._media(f"asset-{shot_job}.mp4")
        frame_file = self._media(f"asset-{shot_job}-last.png")
        keyframe_file = self._media(f"asset-{keyframe_job}.png")
        final_file = self._media("asset-drama-ep-1-final.mp4")
        upload_file = self._upload("ext-source.mp4")
        studio_output = origin_output_dir(self.output_root, JOB_ORIGIN_STUDIO) / "studio.mp4"
        studio_output.parent.mkdir(parents=True, exist_ok=True)
        studio_output.write_bytes(b"studio")

        self.app.drama_series.create({
            "id": "series-1",
            "title": "白夜微醺",
            "characters": [{
                "id": "char-1",
                "name": "苏晚",
                "ref_path": str(asset_file),
                "ref_url": f"/api/output/drama/{asset_file.name}",
                "generation_job_id": asset_job,
                "status": "ready",
            }],
        })
        for project_id, title in (("ep-1", "白夜微醺·第01集"), ("ep-2", "白夜微醺·第02集")):
            self.app.drama.create({
                "id": project_id,
                "series_id": "series-1",
                "title": title,
                "model": {"checkpoint": "m.safetensors"},
                "characters": [{
                    "id": "char-1",
                    "name": "苏晚",
                    "ref_path": str(asset_file),
                    "ref_url": f"/api/output/drama/{asset_file.name}",
                    "generation_job_id": asset_job,
                    "source_job_id": studio_job,
                    "status": "ready",
                }],
                "shots": [{
                    "id": "shot-1",
                    "prompt": "镜一",
                    "status": "rendered",
                    "job_id": shot_job,
                    "source_job_id": shot_job,
                    "output_path": str(shot_file),
                    "output_url": f"/api/output/drama/{shot_file.name}",
                    "keyframe_job_id": keyframe_job,
                    "keyframe_path": str(keyframe_file),
                }] if project_id == "ep-1" else [],
                "extensions": [{
                    "id": "ext-1",
                    "source_path": str(upload_file),
                    "source_url": f"/api/uploads/{upload_file.name}",
                    "status": "completed",
                }] if project_id == "ep-1" else [],
                "render_output_url": (
                    f"/api/output/drama/{final_file.name}" if project_id == "ep-1" else ""
                ),
            })

        self._add_job(asset_job, asset_file, params={"origin": "drama", "drama_project_id": "ep-1"})
        self._add_job(shot_job, shot_file, params={"origin": "drama", "drama_project_id": "ep-1"})
        self._add_job(
            keyframe_job, keyframe_file, params={"origin": "drama", "drama_project_id": "ep-1"}
        )
        self._add_job(studio_job, studio_output, origin="studio", params={"origin": "studio"})

        result = self.app.delete_drama_project("ep-1")

        self.assertEqual(result["deleted_projects"], ["ep-1"])
        self.assertEqual(result["deleted_series"], [])
        self.assertIn(shot_job, result["deleted_jobs"])
        self.assertIn(keyframe_job, result["deleted_jobs"])
        self.assertNotIn(asset_job, result["deleted_jobs"])
        self.assertNotIn(studio_job, result["deleted_jobs"])

        self.assertNotIn("ep-1", [item["id"] for item in self.app.drama.list()])
        self.assertIn("ep-2", [item["id"] for item in self.app.drama.list()])
        self.assertIn("series-1", [item["id"] for item in self.app.drama_series.list()])
        self.assertIn(asset_job, self.app.jobs.jobs)
        self.assertIn(studio_job, self.app.jobs.jobs)
        self.assertNotIn(shot_job, self.app.jobs.jobs)
        self.assertNotIn(keyframe_job, self.app.jobs.jobs)

        for path in (shot_file, frame_file, keyframe_file, final_file, upload_file):
            self.assertFalse(path.exists(), f"应随分集删除：{path}")
        for path in (asset_file, studio_output):
            self.assertTrue(path.is_file(), f"共享/外部作品不应被删除：{path}")

    def test_deleting_last_episode_cleans_series_and_shared_asset_jobs(self) -> None:
        asset_job = "20261226-110000-aaaaaa"
        asset_file = self._media(f"asset-{asset_job}.png")
        self.app.drama_series.create({
            "id": "series-1",
            "title": "白夜微醺",
            "characters": [{
                "id": "char-1",
                "name": "苏晚",
                "ref_path": str(asset_file),
                "generation_job_id": asset_job,
                "status": "ready",
            }],
        })
        self.app.drama.create({
            "id": "ep-only",
            "series_id": "series-1",
            "title": "白夜微醺·第01集",
            "model": {"checkpoint": "m.safetensors"},
            "characters": [{
                "id": "char-1",
                "name": "苏晚",
                "ref_path": str(asset_file),
                "generation_job_id": asset_job,
                "status": "ready",
            }],
        })
        self._add_job(asset_job, asset_file, params={"origin": "drama"})

        result = self.app.delete_drama_project("ep-only")

        self.assertIn("series-1", result["deleted_series"])
        self.assertEqual(result["deleted_jobs"], [asset_job])
        self.assertEqual(self.app.drama.list(), [])
        self.assertEqual(self.app.drama_series.list(), [])
        self.assertNotIn(asset_job, self.app.jobs.jobs)
        self.assertFalse(asset_file.exists())

    def test_delete_series_cleans_unreferenced_shared_assets_and_is_idempotent(self) -> None:
        asset_job = "20261226-120000-aaaaaa"
        asset_file = self._media(f"asset-{asset_job}.png")
        self.app.drama_series.create({
            "id": "series-1",
            "title": "白夜微醺",
            "characters": [{
                "id": "char-1",
                "name": "苏晚",
                "ref_path": str(asset_file),
                "generation_job_id": asset_job,
                "status": "ready",
            }],
        })
        self._add_job(asset_job, asset_file, params={"origin": "drama"})

        result = self.app.delete_drama_series("series-1")

        self.assertEqual(result["deleted_series"], ["series-1"])
        self.assertEqual(result["deleted_projects"], [])
        self.assertEqual(result["deleted_jobs"], [asset_job])
        self.assertEqual(self.app.drama.list(), [])
        self.assertEqual(self.app.drama_series.list(), [])
        self.assertNotIn(asset_job, self.app.jobs.jobs)
        self.assertFalse(asset_file.exists())

        again = self.app.delete_drama_series("series-1")
        self.assertTrue(again["ok"])
        self.assertEqual(again["deleted_projects"], [])
        self.assertEqual(again["deleted_series"], [])
        self.assertEqual(again["deleted_jobs"], [])

    def test_delete_is_blocked_while_a_task_is_running(self) -> None:
        shot_job = "20261226-130000-aaaaaa"
        shot_file = self._media(f"asset-{shot_job}.mp4")
        self.app.drama.create({
            "id": "ep-1",
            "title": "白夜微醺·第01集",
            "model": {"checkpoint": "m.safetensors"},
            "shots": [{
                "id": "shot-1",
                "prompt": "镜一",
                "status": "generating",
                "job_id": shot_job,
                "output_path": str(shot_file),
            }],
        })
        self._add_job(shot_job, shot_file, status="running", params={"origin": "drama", "drama_project_id": "ep-1"})

        with self.assertRaises(ApiError) as raised:
            self.app.delete_drama_project("ep-1")

        self.assertEqual(raised.exception.status, 409)
        self.assertIn("排队或运行", raised.exception.message)
        self.assertIn("ep-1", [item["id"] for item in self.app.drama.list()])
        self.assertIn(shot_job, self.app.jobs.jobs)
        self.assertTrue(shot_file.is_file())


if __name__ == "__main__":
    unittest.main()
