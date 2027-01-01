from __future__ import annotations

import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.server import (
    ApiError,
    App,
    DramaProjectStore,
    DramaSeriesStore,
    JobManager,
    cleanup_orphan_spill_dirs,
    collect_drama_job_ids,
    extract_video_frame,
)
from webui.server_parts.jobs.completion import (
    completion_is_verified,
    completion_marker_path,
    write_completion_marker,
)

try:
    from webui.support import FFMPEG, MemorySettings, write_fake_tela
except ImportError:
    from support import FFMPEG, MemorySettings, write_fake_tela


class JobPipelineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.fake_tela = write_fake_tela(
            self.root,
            "fake-tela",
            cmd=(
                "@echo off\r\n"
                "setlocal\r\n"
                "set \"out=\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                "echo [tela:perf] step 1/2\r\n"
                "call ping -n 1 -w 30 127.0.0.1 >nul\r\n"
                "echo [tela:perf] step 2/2 100%%\r\n"
                "echo FAKE_RENDER_OK>\"%out%\"\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "while [ $# -gt 0 ]; do\n"
                "  case \"$1\" in\n"
                "    -o) out=\"$2\"; shift 2 ;;\n"
                "    *) shift ;;\n"
                "  esac\n"
                "done\n"
                "echo \"[tela:perf] step 1/2\"\n"
                "sleep 0.05\n"
                "echo \"[tela:perf] step 2/2 100%\"\n"
                "echo FAKE_RENDER_OK > \"$out\"\n"
                "exit 0\n"
            ),
        )
        self.settings = MemorySettings(
            {
                "tela_path": str(self.fake_tela),
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir.parent),
                "offline": True,
            }
        )
        self.jobs_file = self.root / "jobs.json"
        self.manager = JobManager(self.settings, jobs_file=self.jobs_file)

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def test_job_runs_to_completion_and_persists(self) -> None:
        job = self.manager.create_job(
            {
                "mode": "t2va",
                "prompt": "A test render.",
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
        )
        deadline = time.monotonic() + 12
        current = job
        while time.monotonic() < deadline:
            current = self.manager.get_job(job["id"])
            if current["status"] not in {"queued", "running"}:
                break
            time.sleep(0.05)

        self.assertEqual(current["status"], "completed", current.get("error"))
        self.assertEqual(current["progress"], 100.0)
        self.assertTrue(current["output_available"])
        self.assertEqual(current["output_url"], f"/api/jobs/{job['id']}/output")
        output_path = self.output_dir / f"{job['id']}.mp4"
        self.assertEqual(output_path.read_text(encoding="ascii").strip(), "FAKE_RENDER_OK")
        self.assertTrue(
            completion_is_verified({"id": job["id"], "output_path": str(output_path)})
        )
        logs = self.manager.read_logs(job["id"])
        self.assertIn("step 1/2", logs["text"])
        self.assertIn("输出完成", logs["text"])
        self.assertTrue(self.jobs_file.is_file())
        marker_path = completion_marker_path(output_path)
        self.assertTrue(marker_path.is_file())
        self.manager.delete_job(job["id"])
        self.assertFalse(output_path.exists())
        self.assertFalse(marker_path.exists())

    def test_retry_downscales_after_host_ram_failure(self) -> None:
        job = self.manager.create_job(
            {
                "mode": "t2va",
                "prompt": "Host RAM retry.",
                "width": 736,
                "height": 1312,
                "frames": 73,
                "sampler": "lcm",
                "steps": 6,
                "cfg": 1.0,
                "seed": 42,
                "spark": True,
                "audio": "generate",
            }
        )
        deadline = time.monotonic() + 12
        current = job
        while time.monotonic() < deadline:
            current = self.manager.get_job(job["id"])
            if current["status"] not in {"queued", "running"}:
                break
            time.sleep(0.05)
        with self.manager.lock:
            self.manager.jobs[job["id"]]["status"] = "failed"
            self.manager.jobs[job["id"]]["error"] = "needs host RAM headroom"
            self.manager.jobs[job["id"]]["error_detail"] = ""

        retried = self.manager.retry_job(job["id"])
        self.assertLess(retried["params"]["width"], 736)
        self.assertLess(retried["params"]["height"], 1312)
        self.assertLess(retried["params"]["frames"], 73)
        self.assertEqual(retried["params"]["width"] % 32, 0)
        self.assertEqual(retried["params"]["height"] % 32, 0)
        self.assertEqual(retried["params"]["seed"], 42)

    def test_retry_preserves_drama_label_without_stale_chain(self) -> None:
        source = {
            "status": "failed",
            "error": "",
            "error_detail": "",
            "params": {"origin": "drama", "prompt": "retry shot"},
            "drama_label": "白夜微醒·第01集",
            "drama_shot_index": 3,
            "drama_shot_total": 6,
            "drama_first_frame_job": "old-shot-2",
        }
        with self.manager.lock:
            self.manager.jobs["drama-retry-source"] = source
        captured: list[dict] = []
        with patch.object(
            self.manager,
            "create_job",
            side_effect=lambda payload, capabilities=None: captured.append(payload) or payload,
        ):
            self.manager.retry_job("drama-retry-source")

        self.assertEqual(captured[0]["drama_label"], "白夜微醒·第01集")
        self.assertEqual(captured[0]["drama_shot_index"], 3)
        self.assertEqual(captured[0]["drama_shot_total"], 6)
        self.assertNotIn("first_frame_from_job", captured[0])

    def test_sync_canvas_display_titles_only_updates_canvas_jobs(self) -> None:
        with self.manager.lock:
            self.manager.jobs["canvas-title-job"] = {
                "id": "canvas-title-job",
                "origin": "canvas",
                "title": "一段很长的视频提示词",
                "status": "completed",
                "created_at": "2026-01-01T00:00:00Z",
                "params": {"origin": "canvas", "prompt": "一段很长的视频提示词"},
            }
            self.manager.jobs["studio-title-job"] = {
                "id": "studio-title-job",
                "origin": "studio",
                "title": "创作台提示词",
                "status": "completed",
                "created_at": "2026-01-01T00:00:00Z",
                "params": {"origin": "studio", "prompt": "创作台提示词"},
            }
        self.manager.sync_canvas_display_titles(
            {
                "canvas-title-job": "《虞美人》短片 · 03｜视频 · 5秒",
                "studio-title-job": "不应改写",
            }
        )
        self.assertEqual(
            self.manager.jobs["canvas-title-job"]["title"],
            "《虞美人》短片 · 03｜视频 · 5秒",
        )
        self.assertEqual(
            self.manager.jobs["canvas-title-job"]["params"]["display_title"],
            "《虞美人》短片 · 03｜视频 · 5秒",
        )
        self.assertEqual(self.manager.jobs["studio-title-job"]["title"], "创作台提示词")



class JobListPaginationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = MemorySettings(
            {
                "models_dir": str(self.root / "models"),
                "output_dir": str(self.root / "outputs"),
                "offline": True,
            }
        )
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        with self.manager.lock:
            self.manager.jobs.clear()
            self.manager.jobs.update(
                {
                    "job-1": {
                        "id": "job-1",
                        "title": "文生视频",
                        "status": "completed",
                        "created_at": "2026-01-01T00:00:00Z",
                        "output_extension": ".mp4",
                        "params": {
                            "mode": "t2va",
                            "checkpoint": "C:/models/ckptA.safetensors",
                            "loras": [{"path": "C:/loras/lora1.safetensors"}],
                        },
                    },
                    "job-2": {
                        "id": "job-2",
                        "title": "图片",
                        "status": "completed",
                        "created_at": "2026-01-02T00:00:00Z",
                        "output_extension": ".png",
                        "params": {"mode": "image", "checkpoint": "C:/models/ckptB.safetensors"},
                    },
                    "job-3": {
                        "id": "job-3",
                        "title": "换人",
                        "status": "failed",
                        "created_at": "2026-01-03T00:00:00Z",
                        "output_extension": ".mp4",
                        "params": {"mode": "ref2va", "workflow": "character"},
                    },
                    "job-4": {
                        "id": "job-4",
                        "title": "超分",
                        "status": "completed",
                        "created_at": "2026-01-04T00:00:00Z",
                        "output_extension": ".png",
                        "params": {"kind": "upscale", "mode": "upscale", "source_kind": "image"},
                    },
                    "job-5": {
                        "id": "job-5",
                        "title": "首尾帧",
                        "status": "queued",
                        "created_at": "2026-01-05T00:00:00Z",
                        "params": {"mode": "fl2va"},
                    },
                    "job-refmod": {
                        "id": "job-refmod",
                        "title": "RefMod",
                        "kind": "refmod",
                        "status": "completed",
                        "created_at": "2026-01-06T00:00:00Z",
                        "params": {},
                    },
                }
            )

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def test_default_page_is_sorted_and_reports_counts_and_facets(self) -> None:
        page = self.manager.list_jobs_page()
        self.assertEqual([job["id"] for job in page["jobs"]], ["job-5", "job-4", "job-3", "job-2", "job-1"])
        self.assertEqual(page["total"], 5)
        self.assertFalse(page["has_more"])
        self.assertEqual(page["counts"], {"all": 5, "video": 3, "image": 2})
        self.assertEqual(
            page["facets"]["workflows"],
            sorted(["文生视频", "图片创作", "视频换人", "超分", "首尾帧"]),
        )
        self.assertEqual(page["facets"]["checkpoints"], ["ckptA.safetensors", "ckptB.safetensors"])
        self.assertEqual(page["facets"]["loras"], ["lora1.safetensors"])

    def test_offset_and_limit_slice_the_list(self) -> None:
        first = self.manager.list_jobs_page(offset=0, limit=2)
        self.assertEqual([job["id"] for job in first["jobs"]], ["job-5", "job-4"])
        self.assertTrue(first["has_more"])
        second = self.manager.list_jobs_page(offset=2, limit=2)
        self.assertEqual([job["id"] for job in second["jobs"]], ["job-3", "job-2"])
        self.assertTrue(second["has_more"])
        last = self.manager.list_jobs_page(offset=4, limit=2)
        self.assertEqual([job["id"] for job in last["jobs"]], ["job-1"])
        self.assertFalse(last["has_more"])
        self.assertEqual(last["total"], 5)

    def test_filters_apply_without_changing_global_counts(self) -> None:
        image = self.manager.list_jobs_page(category="image")
        self.assertEqual([job["id"] for job in image["jobs"]], ["job-4", "job-2"])
        self.assertEqual(image["total"], 2)
        self.assertEqual(image["counts"], {"all": 5, "video": 3, "image": 2})

        character = self.manager.list_jobs_page(workflow="视频换人")
        self.assertEqual([job["id"] for job in character["jobs"]], ["job-3"])

        by_checkpoint = self.manager.list_jobs_page(checkpoint="ckptA.safetensors")
        self.assertEqual([job["id"] for job in by_checkpoint["jobs"]], ["job-1"])

        by_lora = self.manager.list_jobs_page(lora="lora1.safetensors")
        self.assertEqual([job["id"] for job in by_lora["jobs"]], ["job-1"])

        failed = self.manager.list_jobs_page(status="failed")
        self.assertEqual([job["id"] for job in failed["jobs"]], ["job-3"])

        active = self.manager.list_jobs_page(status="active")
        self.assertEqual([job["id"] for job in active["jobs"]], ["job-5"])

        combined = self.manager.list_jobs_page(category="video", status="success")
        self.assertEqual([job["id"] for job in combined["jobs"]], ["job-1"])
        self.assertEqual(combined["total"], 1)

    def test_origin_classification_and_contextual_facets(self) -> None:
        with self.manager.lock:
            self.manager.jobs["job-drama"] = {
                "id": "job-drama",
                "title": "短剧场景图",
                "origin": "drama",
                "status": "completed",
                "created_at": "2026-01-07T00:00:00Z",
                "output_extension": ".png",
                "params": {
                    "mode": "image",
                    "origin": "drama",
                    "checkpoint": "C:/models/ckptD.safetensors",
                    "loras": [],
                },
            }
            self.manager.jobs["job-legacy-drama"] = {
                "id": "job-legacy-drama",
                "title": "旧短剧镜头",
                "status": "canceled",
                "created_at": "2026-01-08T00:00:00Z",
                "output_extension": ".mp4",
                "params": {"mode": "t2va", "checkpoint": "C:/models/ckptA.safetensors"},
            }
            # 旧任务没有 origin 字段时，由短剧项目引用反推。
            self.manager.drama_job_ids_provider = lambda: {"job-legacy-drama"}

        page = self.manager.list_jobs_page()
        self.assertEqual(
            page["origin_counts"],
            {"all": 7, "studio": 5, "canvas": 0, "drama": 2},
        )
        self.assertEqual(page["total_all"], 7)
        self.assertEqual(page["jobs"][0]["origin"], "drama")
        self.assertEqual(
            [job["id"] for job in page["jobs"] if job["origin"] == "studio"],
            ["job-5", "job-4", "job-3", "job-2", "job-1"],
        )

        drama = self.manager.list_jobs_page(origin="drama")
        self.assertEqual([job["id"] for job in drama["jobs"]], ["job-legacy-drama", "job-drama"])
        self.assertEqual(drama["total"], 2)
        # 切到短剧后，类型计数与筛选项只反映短剧作品。
        self.assertEqual(drama["counts"], {"all": 2, "video": 1, "image": 1})
        self.assertEqual(drama["facets"]["workflows"], ["图片创作", "文生视频"])
        self.assertEqual(
            drama["facets"]["checkpoints"],
            ["ckptA.safetensors", "ckptD.safetensors"],
        )
        self.assertEqual(drama["facets"]["loras"], [])
        # 来源计数不受当前来源筛选影响，方便直接切换分类。
        self.assertEqual(drama["origin_counts"], {"all": 7, "studio": 5, "canvas": 0, "drama": 2})

        studio_video = self.manager.list_jobs_page(origin="studio", category="video")
        self.assertEqual([job["id"] for job in studio_video["jobs"]], ["job-5", "job-3", "job-1"])
        self.assertEqual(studio_video["counts"], {"all": 5, "video": 3, "image": 2})

        canceled = self.manager.list_jobs_page(status="canceled")
        self.assertEqual([job["id"] for job in canceled["jobs"]], ["job-legacy-drama"])

    def test_query_search_and_sort_options(self) -> None:
        with self.manager.lock:
            self.manager.jobs["job-1"]["params"]["prompt"] = "雨夜 街道 霓虹"
            self.manager.jobs["job-1"]["elapsed_s"] = 42.5
            self.manager.jobs["job-2"]["elapsed_s"] = 120.0
            self.manager.jobs["job-3"]["elapsed_s"] = 8.0

        # 多个关键词需要同时命中（标题 / 提示词 / ID / 负向提示词）。
        search = self.manager.list_jobs_page(q="雨夜 霓虹")
        self.assertEqual([job["id"] for job in search["jobs"]], ["job-1"])
        self.assertEqual(search["total"], 1)
        self.assertEqual(search["counts"], {"all": 1, "video": 1, "image": 0})
        self.assertEqual(search["facets"]["workflows"], ["文生视频"])

        by_id = self.manager.list_jobs_page(q="JOB-3")
        self.assertEqual([job["id"] for job in by_id["jobs"]], ["job-3"])

        search_image = self.manager.list_jobs_page(q="图片")
        self.assertEqual([job["id"] for job in search_image["jobs"]], ["job-2"])
        self.assertEqual(search_image["counts"], {"all": 1, "video": 0, "image": 1})
        self.assertEqual(search_image["origin_counts"], {"all": 1, "studio": 1, "canvas": 0, "drama": 0})

        # 搜索无结果时返回空列表而不是报错。
        empty = self.manager.list_jobs_page(q="不存在的关键词")
        self.assertEqual(empty["jobs"], [])
        self.assertEqual(empty["total"], 0)

        oldest = self.manager.list_jobs_page(sort="oldest")
        self.assertEqual(
            [job["id"] for job in oldest["jobs"]],
            ["job-1", "job-2", "job-3", "job-4", "job-5"],
        )
        elapsed = self.manager.list_jobs_page(sort="elapsed")
        self.assertEqual(
            [job["id"] for job in elapsed["jobs"]],
            ["job-2", "job-1", "job-3", "job-5", "job-4"],
        )
        # 未知排序回退到最新优先。
        fallback = self.manager.list_jobs_page(sort="unknown")
        self.assertEqual(
            [job["id"] for job in fallback["jobs"]],
            ["job-5", "job-4", "job-3", "job-2", "job-1"],
        )

    def test_canvas_origin_is_separate_in_library(self) -> None:
        with self.manager.lock:
            self.manager.jobs["job-canvas-1"] = {
                "id": "job-canvas-1",
                "title": "画布多图参考",
                "origin": "canvas",
                "status": "completed",
                "created_at": "2026-01-09T00:00:00Z",
                "output_extension": ".png",
                "params": {
                    "mode": "image",
                    "origin": "canvas",
                    "checkpoint": "C:/models/ckptB.safetensors",
                },
            }
            # 早期画布任务只在 params 里记录 origin，顶层没有该字段。
            self.manager.jobs["job-canvas-legacy"] = {
                "id": "job-canvas-legacy",
                "title": "画布早期视频",
                "status": "completed",
                "created_at": "2026-01-10T00:00:00Z",
                "output_extension": ".mp4",
                "params": {"mode": "t2va", "origin": "canvas", "prompt": "画布镜头"},
            }

        page = self.manager.list_jobs_page()
        self.assertEqual(
            page["origin_counts"],
            {"all": 7, "studio": 5, "canvas": 2, "drama": 0},
        )
        self.assertEqual(page["total_all"], 7)

        canvas = self.manager.list_jobs_page(origin="canvas")
        self.assertEqual(
            [job["id"] for job in canvas["jobs"]],
            ["job-canvas-legacy", "job-canvas-1"],
        )
        self.assertTrue(all(job["origin"] == "canvas" for job in canvas["jobs"]))
        self.assertEqual(canvas["total"], 2)
        self.assertEqual(canvas["counts"], {"all": 2, "video": 1, "image": 1})
        # 来源计数不受当前来源筛选影响。
        self.assertEqual(
            canvas["origin_counts"],
            {"all": 7, "studio": 5, "canvas": 2, "drama": 0},
        )

        studio = self.manager.list_jobs_page(origin="studio")
        self.assertEqual(studio["total"], 5)
        self.assertNotIn("job-canvas-1", [job["id"] for job in studio["jobs"]])

    def test_drama_job_ids_ignore_library_source_references(self) -> None:
        projects = [
            {
                "render_job_id": "render-1",
                "characters": [{"generation_job_id": "gen-char", "source_job_id": "studio-pick"}],
                "scenes": [{"generation_job_id": "", "source_job_id": "studio-pick"}],
                "shots": [{"job_id": "shot-1", "keyframe_job_id": "key-1", "source_job_id": "studio-2"}],
                "extensions": [{"job_id": "ext-1"}],
            }
        ]
        series = [{"scenes": [{"generation_job_id": "gen-scene"}]}]
        self.assertEqual(
            collect_drama_job_ids(projects, series),
            {"render-1", "gen-char", "shot-1", "key-1", "ext-1", "gen-scene"},
        )



class FrameAdoptionTests(unittest.TestCase):
    @staticmethod
    def _make_color_video(path: Path) -> None:
        subprocess.run(
            [
                FFMPEG,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=160x120:r=10:d=1",
                "-f",
                "lavfi",
                "-i",
                "color=c=green:s=160x120:r=10:d=1",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=160x120:r=10:d=1",
                "-filter_complex",
                "[0:v][1:v][2:v]concat=n=3:v=1:a=0",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                str(path),
            ],
            check=True,
        )

    @staticmethod
    def _frame_pixel(path: Path) -> tuple[int, int, int]:
        completed = subprocess.run(
            [
                FFMPEG,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(path),
                "-vf",
                "crop=1:1:80:60,format=rgb24",
                "-f",
                "rawvideo",
                "-",
            ],
            capture_output=True,
            check=True,
        )
        return tuple(completed.stdout[:3])

    @unittest.skipUnless(FFMPEG, "ffmpeg is required")
    def test_extracts_first_and_last_frame_from_video(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            video = root / "source.mp4"
            self._make_color_video(video)
            first = root / "first.png"
            last = root / "last.png"
            extract_video_frame(video, first, "first", {"tela_path": ""})
            extract_video_frame(video, last, "last", {"tela_path": ""})
            first_red, first_green, first_blue = self._frame_pixel(first)
            last_red, last_green, last_blue = self._frame_pixel(last)
            self.assertGreater(first_red, 200)
            self.assertLess(first_green, 60)
            self.assertLess(first_blue, 60)
            self.assertLess(last_red, 60)
            self.assertLess(last_green, 60)
            self.assertGreater(last_blue, 200)
            with self.assertRaises(ApiError):
                extract_video_frame(video, root / "bad.png", "middle", {"tela_path": ""})

    @unittest.skipUnless(FFMPEG, "ffmpeg is required")
    def test_job_frame_adoption_handles_video_and_image(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            video = root / "source.mp4"
            self._make_color_video(video)
            image = root / "still.png"
            subprocess.run(
                [
                    FFMPEG,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=green:s=160x120",
                    "-frames:v",
                    "1",
                    str(image),
                ],
                check=True,
            )

            class FakeJobs:
                def __init__(self, jobs: dict[str, dict[str, object]]) -> None:
                    self.jobs = jobs
                    self.lock = threading.Lock()

            app = App.__new__(App)
            app.jobs = FakeJobs(
                {
                    "job-video": {
                        "id": "job-video",
                        "status": "completed",
                        "output_path": str(video),
                        "output_extension": ".mp4",
                        "expose_output": True,
                        "delete_output": True,
                    },
                    "job-image": {
                        "id": "job-image",
                        "status": "completed",
                        "output_path": str(image),
                        "output_extension": ".png",
                        "expose_output": True,
                        "delete_output": True,
                    },
                }
            )
            app.settings = MemorySettings({
                "tela_path": "",
                "output_dir": str(root / "outputs"),
            })
            uploads = root / "uploads"
            with patch("webui.server.UPLOADS_DIR", uploads):
                video_frame = app.adopt_job_frame("job-video", "last")
                image_frame = app.adopt_job_frame("job-image", "first")

            self.assertEqual(video_frame["name"], "asset-job-video-last.png")
            self.assertEqual(video_frame["kind"], "image")
            self.assertEqual(video_frame["source_kind"], "video")
            self.assertEqual(video_frame["frame_position"], "last")
            self.assertTrue(Path(video_frame["path"]).is_file())
            self.assertGreater(
                self._frame_pixel(Path(video_frame["path"]))[2],
                200,
            )
            self.assertEqual(image_frame["name"], "asset-job-image.png")
            self.assertEqual(image_frame["source_kind"], "image")
            self.assertTrue(Path(image_frame["path"]).is_file())



class SseEventTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.settings = MemorySettings(
            {
                "tela_path": "",
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir.parent),
                "offline": True,
            }
        )
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def test_event_bus_fanout_unsubscribe_and_eviction(self) -> None:
        from webui.base.events import EventBus, format_sse

        bus = EventBus(maxsize=2)
        first = bus.subscribe()
        second = bus.subscribe()
        self.assertEqual(bus.subscriber_count, 2)
        for index in range(5):
            bus.publish("log", {"n": index})
        self.assertEqual(first.qsize(), 2)
        self.assertEqual(first.get_nowait()["data"], {"n": 3})
        self.assertEqual(first.get_nowait()["data"], {"n": 4})
        bus.unsubscribe(first)
        self.assertEqual(bus.subscriber_count, 1)
        while not second.empty():
            second.get_nowait()
        bus.publish("jobs", {"ok": True})
        self.assertEqual(second.get_nowait(), {"event": "jobs", "data": {"ok": True}})
        frame = format_sse("log", {"line": "中文\n第二行"})
        self.assertTrue(frame.startswith(b"event: log\ndata: "))
        self.assertIn(b"\\n", frame)
        self.assertTrue(frame.endswith(b"\n\n"))

    def test_event_bus_never_evicts_critical_snapshots(self) -> None:
        from webui.base.events import EventBus, EventStreamClosed

        bus = EventBus(maxsize=2)
        subscriber = bus.subscribe()
        bus.publish("log", {"n": 1})
        bus.publish("jobs", {"n": 2})
        self.assertTrue(subscriber.push({"event": "shutdown", "data": {"ok": True}}, critical=True))
        self.assertEqual(subscriber.get_nowait()["event"], "jobs")
        self.assertEqual(subscriber.get_nowait()["event"], "shutdown")

        bus.publish("jobs", {"n": 3})
        bus.publish("jobs", {"n": 4})
        bus.publish("jobs", {"n": 5})
        self.assertTrue(subscriber.closed.is_set())
        self.assertEqual(bus.subscriber_count, 0)
        with self.assertRaises(EventStreamClosed):
            subscriber.get_nowait()

    def test_job_manager_publishes_snapshots_logs_and_progress(self) -> None:
        # Keep the worker idle so this test observes only its own events.
        self.manager.stop_event.set()
        subscriber = self.manager.events.subscribe()
        public = self.manager._create_command_job(
            ["--prompt", "SSE test"],
            {"mode": "t2va", "prompt": "SSE test"},
            title="SSE job",
            output_path=self.output_dir / "sse.mp4",
            output_extension=".mp4",
        )
        job = self.manager.jobs[public["id"]]
        with self.manager.lock:
            self.manager._append_log(job, "[test] progress 42%")
            self.manager._update_progress(job, "[test] progress 42%")
            self.manager._emit_progress(job, force=True)
        import queue as _queue

        events = []
        while True:
            try:
                events.append(subscriber.get_nowait())
            except _queue.Empty:
                break
        snapshot = next((e for e in events if e["event"] == "jobs"), None)
        self.assertIsNotNone(snapshot)
        self.assertEqual(snapshot["data"]["total"], 1)
        self.assertEqual(snapshot["data"]["jobs"][0]["id"], job["id"])
        log_event = next(
            (e for e in events if e["event"] == "log" and e["data"]["line"] == "[test] progress 42%"),
            None,
        )
        self.assertIsNotNone(log_event)
        progress_event = next(
            (e for e in events if e["event"] == "progress" and e["data"]["id"] == job["id"]),
            None,
        )
        self.assertIsNotNone(progress_event)
        self.assertGreaterEqual(progress_event["data"]["progress"], 42.0)

    def test_storyboard_progress_is_distributed_across_shots(self) -> None:
        job: dict[str, object] = {"progress": 0.0, "_stage_range": [1.0, 99.0]}
        with self.manager.lock:
            self.manager._update_hud_progress(job, ["→ shot_1_7  (enc -- · dit -- · dec --)"])
            self.manager._update_hud_progress(job, ["step 4/4   ██████████   139.0 s / ~178 s"])
            after_first = float(job["progress"])
            self.manager._update_progress(job, "shot i=1/7 frames=158 encode_ms=1 sample_ms=1 decode_ms=1")
            self.manager._update_hud_progress(job, ["→ shot_2_7  (enc -- · dit -- · dec --)"])
            after_second_start = float(job["progress"])
            self.manager._update_hud_progress(job, ["step 2/4   ██████▒░   66.2 s / ~207 s"])
            during_second = float(job["progress"])
        self.assertLess(after_first, 25.0)
        self.assertGreater(after_second_start, after_first)
        self.assertLess(after_second_start, 25.0)
        self.assertGreater(during_second, after_second_start)
        self.assertLess(during_second, 30.0)

    def test_http_events_endpoint_streams_snapshot_and_updates(self) -> None:
        import threading
        import urllib.request
        from types import SimpleNamespace

        from webui.server import TelaHTTPServer

        fake_app = SimpleNamespace(jobs=self.manager)
        server = TelaHTTPServer(("127.0.0.1", 0), fake_app)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with urllib.request.urlopen(
                f"http://127.0.0.1:{server.server_port}/api/events", timeout=5
            ) as response:
                self.assertEqual(response.status, 200)
                self.assertTrue(
                    response.headers.get("Content-Type", "").startswith("text/event-stream")
                )
                def read_frame() -> tuple[str, str]:
                    event_name = ""
                    data = ""
                    while True:
                        line = response.readline().decode("utf-8")
                        if line.startswith("event: "):
                            event_name = line[7:].strip()
                        elif line.startswith("data: "):
                            data = line[6:].strip()
                        elif line == "\n":
                            return event_name, data

                name, data = read_frame()
                self.assertEqual(name, "snapshot")
                self.assertIn('"jobs":[]', data)
                self.manager.events.publish("log", {"id": "abc", "line": "hello"})
                name, data = read_frame()
                self.assertEqual(name, "log")
                self.assertIn('"line":"hello"', data)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)



class BootstrapFastPathTests(unittest.TestCase):
    def test_bootstrap_skips_serve_probe(self) -> None:
        from types import SimpleNamespace

        calls: list[bool] = []
        job_calls: list[bool] = []
        fake = SimpleNamespace(
            inspector=SimpleNamespace(
                get=lambda force=False: {"system": {}, "models": {}, "checked_at": ""}
            ),
            settings=SimpleNamespace(public_snapshot=lambda: {}),
            jobs=SimpleNamespace(list_jobs=lambda: job_calls.append(True) or []),
            downloads=SimpleNamespace(list=lambda: {"downloads": [], "categories": []}),
            serve=SimpleNamespace(
                status=lambda probe=True: calls.append(probe) or {"running": False}
            ),
            refmods_info=lambda: {"directory": "", "exists": False, "refmods": []},
            presets=[],
        )
        payload = App.bootstrap(fake)
        self.assertEqual(calls, [False])
        self.assertFalse(payload["serve"]["running"])
        # bootstrap 不再顺带全量扫描任务列表：前端另有 /api/jobs 首屏请求。
        self.assertEqual(job_calls, [])
        self.assertNotIn("jobs", payload)

    def test_refmods_info_caches_until_directory_changes(self) -> None:
        from types import SimpleNamespace

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "refmods").mkdir()
            fake = SimpleNamespace(
                settings=MemorySettings({"models_dir": str(root)}),
                _refmods_cache=None,
            )
            with patch(
                "webui.server.scan_refmods",
                return_value={"directory": str(root / "refmods"), "exists": True, "refmods": []},
            ) as scan:
                first = App.refmods_info(fake)
                second = App.refmods_info(fake)
                self.assertEqual(scan.call_count, 1)
                self.assertIsNot(first, second)
                (root / "refmods" / "a.safetensors").write_bytes(b"x")
                App.refmods_info(fake)
                self.assertEqual(scan.call_count, 2)



class DramaJobIdCacheTests(unittest.TestCase):
    def test_drama_job_ids_cache_invalidates_on_store_mutation(self) -> None:
        from types import SimpleNamespace

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            fake = SimpleNamespace(
                drama=DramaProjectStore(root / "projects"),
                drama_series=DramaSeriesStore(root / "series"),
                _drama_ids_cache=None,
            )
            with patch(
                "webui.server.collect_drama_job_ids", wraps=collect_drama_job_ids
            ) as collect:
                self.assertEqual(App._drama_job_ids(fake), set())
                self.assertEqual(App._drama_job_ids(fake), set())
                self.assertEqual(collect.call_count, 1)
                fake.drama.create({"title": "ep", "render_job_id": "job-123"})
                self.assertEqual(App._drama_job_ids(fake), {"job-123"})
                self.assertEqual(collect.call_count, 2)
                ids = App._drama_job_ids(fake)
                ids.add("mutated")
                self.assertNotIn("mutated", App._drama_job_ids(fake))


class StartupOrphanRenderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.jobs_file = self.root / "jobs.json"
        self.settings = MemorySettings(
            {
                "tela_path": str(self.root / "tela.exe"),
                "models_dir": str(self.root / "models"),
                "offline": True,
            }
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _write_jobs(self, *jobs: dict) -> None:
        import json

        self.jobs_file.write_text(json.dumps(list(jobs)), encoding="utf-8")

    def test_startup_interrupts_orphan_render_and_terminates_tela_pid(self) -> None:
        output = self.root / "out.mp4"
        self._write_jobs(
            {
                "id": "orphan-1",
                "status": "running",
                "pid": 6488,
                "output_path": str(output),
            }
        )
        with patch("webui.server._pid_alive", return_value=True), patch(
            "webui.server.terminate_tela_pid", return_value=True
        ) as terminate:
            manager = JobManager(self.settings, jobs_file=self.jobs_file)
            try:
                terminate.assert_called_once_with(6488)
                job = manager.get_job("orphan-1")
                self.assertEqual(job["status"], "interrupted")
                self.assertIn("尚未完成", job["error"])
                self.assertTrue(job["finished_at"])
            finally:
                manager.shutdown()

    def test_startup_keeps_verified_completion_without_terminating(self) -> None:
        output = self.root / "out.mp4"
        output.write_bytes(b"done")
        job = {
            "id": "finished-1",
            "status": "running",
            "pid": 6488,
            "output_path": str(output),
        }
        write_completion_marker(job)
        self._write_jobs(job)
        with patch("webui.server._pid_alive", return_value=True), patch(
            "webui.server.terminate_tela_pid"
        ) as terminate:
            manager = JobManager(self.settings, jobs_file=self.jobs_file)
            try:
                terminate.assert_not_called()
                self.assertEqual(manager.get_job("finished-1")["status"], "completed")
            finally:
                manager.shutdown()

    def test_startup_rejects_nonempty_output_without_completion_marker(self) -> None:
        output = self.root / "out.mp4"
        output.write_bytes(b"partial video bytes")
        self._write_jobs(
            {
                "id": "partial-1",
                "status": "running",
                "pid": 6488,
                "output_path": str(output),
            }
        )
        with patch("webui.server._pid_alive", return_value=True), patch(
            "webui.server.terminate_tela_pid", return_value=True
        ) as terminate:
            manager = JobManager(self.settings, jobs_file=self.jobs_file)
            try:
                terminate.assert_called_once_with(6488)
                job = manager.get_job("partial-1")
                self.assertEqual(job["status"], "interrupted")
                self.assertIn("尚未完成", job["error"])
            finally:
                manager.shutdown()

    def test_completion_marker_is_invalidated_when_output_changes(self) -> None:
        output = self.root / "out.mp4"
        output.write_bytes(b"complete")
        job = {"id": "changed-1", "output_path": str(output)}
        write_completion_marker(job)
        self.assertTrue(completion_is_verified(job))
        output.write_bytes(b"truncated")
        self.assertFalse(completion_is_verified(job))

    def test_reconcile_promotes_interrupted_job_only_with_valid_marker(self) -> None:
        output = self.root / "finished-after-restart.mp4"
        output.write_bytes(b"verified output")
        job = {
            "id": "interrupted-finished-1",
            "title": "Finished after restart",
            "status": "interrupted",
            "output_path": str(output),
            "log_path": str(self.root / "interrupted-finished-1.log"),
        }
        write_completion_marker(job)
        self._write_jobs(job)
        manager = JobManager(self.settings, jobs_file=self.jobs_file)
        try:
            current = manager.get_job(job["id"])
            self.assertEqual(current["status"], "completed")
        finally:
            manager.shutdown()

    def test_orphan_queued_job_is_interrupted(self) -> None:
        self._write_jobs(
            {
                "id": "queued-1",
                "status": "queued",
                "pid": 0,
                "output_path": str(self.root / "missing.mp4"),
            }
        )
        with patch("webui.server.terminate_tela_pid") as terminate:
            manager = JobManager(self.settings, jobs_file=self.jobs_file)
            try:
                terminate.assert_not_called()
                self.assertEqual(manager.get_job("queued-1")["status"], "interrupted")
            finally:
                manager.shutdown()


class SpillCleanupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.spill = Path(self.temporary.name) / "spill"
        self.spill.mkdir()

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_removes_dead_pid_spill_and_keeps_live_pid(self) -> None:
        dead = self.spill / "run_1111_0_1"
        live = self.spill / "run_2222_0_2"
        dead.mkdir()
        live.mkdir()
        (dead / "shard_0.spill").write_bytes(b"stale")
        (live / "shard_0.spill").write_bytes(b"active")
        with patch("webui.server._pid_alive", side_effect=lambda pid: pid == 2222):
            removed = cleanup_orphan_spill_dirs({"spill_dir": str(self.spill)})
        self.assertEqual(removed, ["run_1111_0_1"])
        self.assertFalse(dead.exists())
        self.assertTrue((live / "shard_0.spill").is_file())

    def test_ignores_unrelated_entries(self) -> None:
        other = self.spill / "other_dir"
        invalid = self.spill / "run_unknown"
        dead = self.spill / "run_3333_0_3"
        for path in (other, invalid, dead):
            path.mkdir()
        with patch("webui.server._pid_alive", return_value=False):
            removed = cleanup_orphan_spill_dirs({"spill_dir": str(self.spill)})
        self.assertEqual(removed, ["run_3333_0_3"])
        self.assertTrue(other.exists())
        self.assertTrue(invalid.exists())
        self.assertFalse(dead.exists())

    def test_no_spill_dir_returns_empty(self) -> None:
        with patch.dict("os.environ", {"TELA_CACHE": str(Path(self.temporary.name) / "missing")}):
            self.assertEqual(cleanup_orphan_spill_dirs({"spill_dir": ""}), [])


class RenderHostMemoryWatchTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = MemorySettings({
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.root / "output"),
            "offline": True,
        })
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        self.job = {"id": "watch-job", "log_path": str(self.root / "watch.log")}
        self.need = int(0.56 * (1 << 30))

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def _snapshot(self, headroom_gib: float):
        from webui.engine import memory_guard

        gib = 1 << 30
        return memory_guard.HostMemory(
            physical_total_bytes=int(15.8 * gib),
            physical_available_bytes=int(2.0 * gib),
            commit_limit_bytes=int(90 * gib),
            commit_available_bytes=int(78 * gib),
            reserve_bytes=int(1.97 * gib),
            headroom_bytes=int(headroom_gib * gib),
            budget_bytes=None,
        )

    def test_low_headroom_triggers_cleanup_and_recovery_log(self) -> None:
        stop = threading.Event()
        snapshots = [self._snapshot(0.34), self._snapshot(2.5)]
        with patch("webui.server.memory_guard.host_memory_snapshot", side_effect=snapshots), \
                patch("webui.server.auto_cleanup_for_memory", return_value=["卸载本地 LLM 模型 1 个"]):
            thread = threading.Thread(
                target=self.manager._watch_render_host_memory,
                args=(self.job, self.settings.snapshot(), {"command": []}, self.need, stop),
                kwargs={"interval": 0.01},
            )
            thread.start()
            deadline = time.monotonic() + 3.0
            text = ""
            while time.monotonic() < deadline:
                log = Path(self.job["log_path"])
                if log.is_file():
                    text = log.read_text(encoding="utf-8", errors="replace")
                    if "恢复至" in text:
                        break
                time.sleep(0.02)
            stop.set()
            thread.join(timeout=3.0)
        self.assertIn("已自动清理", text)
        self.assertIn("卸载本地 LLM 模型 1 个", text)
        self.assertIn("恢复至", text)

    def test_unrecoverable_low_headroom_logs_early_warning(self) -> None:
        stop = threading.Event()
        with patch("webui.server.memory_guard.host_memory_snapshot", return_value=self._snapshot(0.34)), \
                patch("webui.server.auto_cleanup_for_memory", return_value=[]):
            thread = threading.Thread(
                target=self.manager._watch_render_host_memory,
                args=(self.job, self.settings.snapshot(), {"command": []}, self.need, stop),
                kwargs={"interval": 0.01},
            )
            thread.start()
            deadline = time.monotonic() + 3.0
            text = ""
            while time.monotonic() < deadline:
                log = Path(self.job["log_path"])
                if log.is_file():
                    text = log.read_text(encoding="utf-8", errors="replace")
                    if "警告" in text:
                        break
                time.sleep(0.02)
            stop.set()
            thread.join(timeout=3.0)
        self.assertIn("[mem] 警告", text)
        self.assertIn("解码阶段失败", text)


class SamplingDoneCleanupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = MemorySettings({
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.root / "output"),
            "offline": True,
        })
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        self.job = {"id": "watch-job", "log_path": str(self.root / "watch.log")}
        self.need = int(0.56 * (1 << 30))

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def _snapshot(self, headroom_gib: float):
        from webui.engine import memory_guard

        gib = 1 << 30
        return memory_guard.HostMemory(
            physical_total_bytes=int(15.8 * gib),
            physical_available_bytes=int(2.0 * gib),
            commit_limit_bytes=int(90 * gib),
            commit_available_bytes=int(78 * gib),
            reserve_bytes=int(1.97 * gib),
            headroom_bytes=int(headroom_gib * gib),
            budget_bytes=None,
        )

    def test_hud_lines_detect_sampling_completion(self) -> None:
        from webui.server import _hud_marks_sampling_done

        self.assertFalse(_hud_marks_sampling_done("step 3/12  ██ 100.0 s"))
        self.assertFalse(_hud_marks_sampling_done("encode     0.0 s"))
        self.assertFalse(_hud_marks_sampling_done(""))
        self.assertTrue(_hud_marks_sampling_done("step 12/12  ██ 413.8 s"))
        self.assertTrue(_hud_marks_sampling_done("step 6/6  ██ 382.4 s"))
        self.assertTrue(_hud_marks_sampling_done("decode  ██ 431.3 s"))
        self.assertTrue(_hud_marks_sampling_done("done 3/3"))

    def _run_sampling_done(self, snapshots, cleanup_result):
        stop = threading.Event()
        sampling_done = threading.Event()
        seq = snapshots if isinstance(snapshots, list) else [snapshots]
        state = {"index": 0}

        def snap(*_args, **_kwargs):
            index = min(state["index"], len(seq) - 1)
            state["index"] += 1
            return seq[index]

        with patch("webui.server.memory_guard.host_memory_snapshot", side_effect=snap), \
                patch("webui.server.auto_cleanup_for_memory", return_value=cleanup_result) as cleanup:
            thread = threading.Thread(
                target=self.manager._watch_render_host_memory,
                args=(self.job, self.settings.snapshot(), {"command": []}, self.need, stop),
                kwargs={"sampling_done": sampling_done, "interval": 30.0},
            )
            thread.start()
            time.sleep(0.05)
            self.assertFalse(cleanup.called)
            sampling_done.set()
            deadline = time.monotonic() + 3.0
            text = ""
            while time.monotonic() < deadline:
                log = Path(self.job["log_path"])
                if log.is_file():
                    text = log.read_text(encoding="utf-8", errors="replace")
                    if "（解码前）" in text:
                        break
                time.sleep(0.02)
            stop.set()
            thread.join(timeout=3.0)
        return text, cleanup

    def test_sampling_done_event_runs_pre_decode_cleanup(self) -> None:
        text, cleanup = self._run_sampling_done(
            [self._snapshot(0.34), self._snapshot(2.5)], ["卸载本地 LLM 模型 1 个"]
        )
        self.assertEqual(cleanup.call_count, 1)
        self.assertIn("实时清理（解码前）", text)
        self.assertIn("卸载本地 LLM 模型 1 个", text)
        self.assertIn("满足解码安全线", text)

    def test_sampling_done_skips_cleanup_when_headroom_is_comfortable(self) -> None:
        text, cleanup = self._run_sampling_done(
            self._snapshot(2.5), ["卸载本地 LLM 模型 1 个"]
        )
        self.assertEqual(cleanup.call_count, 0)
        self.assertIn("实时清理（解码前）", text)
        self.assertIn("无需清理", text)

    def test_sampling_done_with_insufficient_headroom_logs_warning(self) -> None:
        text, cleanup = self._run_sampling_done(self._snapshot(0.34), [])
        self.assertEqual(cleanup.call_count, 1)
        self.assertIn("实时清理（解码前）仍不足", text)
        self.assertIn("请立即关闭浏览器", text)


class PreLaunchMemoryCleanupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = MemorySettings({
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.root / "output"),
            "offline": True,
            "ram_auto_clean": True,
        })
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        self.job = {
            "id": "prelaunch-job",
            "log_path": str(self.root / "prelaunch.log"),
            "params": {"frames": 209, "width": 1312, "height": 736},
        }

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def _snapshot(self, avail_gib: float, headroom_gib: float):
        from webui.engine import memory_guard

        gib = 1 << 30
        return memory_guard.HostMemory(
            physical_total_bytes=int(15.73 * gib),
            physical_available_bytes=int(avail_gib * gib),
            commit_limit_bytes=int(93.73 * gib),
            commit_available_bytes=int(77.83 * gib),
            reserve_bytes=int(1.97 * gib),
            headroom_bytes=int(headroom_gib * gib),
            budget_bytes=None,
        )

    def test_low_available_physical_triggers_prelaunch_cleanup(self) -> None:
        before = self._snapshot(1.90, 1.50)
        after = self._snapshot(10.30, 8.34)
        stage = {"role": "generate", "command": ["tela", "render"]}
        with patch("webui.server.memory_guard.host_memory_snapshot", side_effect=[before, after]), \
                patch("webui.server.auto_cleanup_for_memory", return_value=["卸载本地 LLM 模型 1 个"]) as cleanup:
            canceled = self.manager._wait_for_host_memory(self.job, self.settings.snapshot(), stage)
        self.assertFalse(canceled)
        self.assertEqual(cleanup.call_count, 1)
        text = Path(self.job["log_path"]).read_text(encoding="utf-8", errors="replace")
        self.assertIn("渲染前可用物理内存偏低", text)
        self.assertIn("已预先清理：卸载本地 LLM 模型 1 个", text)
        self.assertIn("清理后可用物理 10.30 GiB", text)

    def test_comfortable_headroom_skips_prelaunch_cleanup(self) -> None:
        snapshot = self._snapshot(8.30, 6.34)
        stage = {"role": "generate", "command": ["tela", "render"]}
        with patch("webui.server.memory_guard.host_memory_snapshot", return_value=snapshot), \
                patch("webui.server.auto_cleanup_for_memory", return_value=["卸载本地 LLM 模型 1 个"]) as cleanup:
            canceled = self.manager._wait_for_host_memory(self.job, self.settings.snapshot(), stage)
        self.assertFalse(canceled)
        self.assertEqual(cleanup.call_count, 0)

    def test_high_available_physical_skips_prelaunch_cleanup(self) -> None:
        snapshot = self._snapshot(14.0, 12.0)
        stage = {"role": "generate", "command": ["tela", "render"]}
        with patch("webui.server.memory_guard.host_memory_snapshot", return_value=snapshot), \
                patch("webui.server.auto_cleanup_for_memory", return_value=["卸载本地 LLM 模型 1 个"]) as cleanup:
            canceled = self.manager._wait_for_host_memory(self.job, self.settings.snapshot(), stage)
        self.assertFalse(canceled)
        self.assertEqual(cleanup.call_count, 0)
