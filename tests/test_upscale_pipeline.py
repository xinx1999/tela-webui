from __future__ import annotations

import json
import struct
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.server import (
    ApiError,
    App,
    JobManager,
    build_render_command,
    build_upscale_command,
    precheck_render_payload,
    precheck_upscale_payload,
    preview_render_command,
)

try:
    from webui.support import MemorySettings, write_fake_tela
except ImportError:
    from support import MemorySettings, write_fake_tela


class UpscalePipelineTests(unittest.TestCase):
    """Two-stage upscale (render -> upscale) and RelayVSR long-video chunking."""

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        (self.models_dir / "upscale_models").mkdir(parents=True)
        (self.models_dir / "vae").mkdir(parents=True)
        # 别名 relayvsr / seedvr2 在 Tela 中按文件名子串解析权重，预检也按此核对本地是否存在。
        for rel in (
            "upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors",
            "vae/relayvsr_flash_vae_x2_fp32.safetensors",
            "upscale_models/seedvr2_3b_int8_convrot.safetensors",
            "vae/seedvr2_ema_vae_fp16.safetensors",
        ):
            (self.models_dir / rel).write_bytes(b"weights")
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.checkpoint = self.root / "checkpoint.safetensors"
        header = json.dumps({
            "__metadata__": {"format": "pt"},
            "w": {"dtype": "BF16", "shape": [1], "data_offsets": [0, 2]},
        }).encode("utf-8")
        self.checkpoint.write_bytes(struct.pack("<Q", len(header)) + header + b"\0\0")
        self.source_video = self.root / "source.mp4"
        self.source_video.write_bytes(b"video")
        self.source_image = self.root / "source.png"
        self.source_image.write_bytes(b"png")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _render_payload(self, **overrides: object) -> dict[str, object]:
        payload: dict[str, object] = {
            "mode": "t2va",
            "workflow": "text",
            "prompt": "A calm tracking shot.",
            "negative_prompt": "",
            "checkpoint": str(self.checkpoint),
            "width": 736,
            "height": 1312,
            "frames": 73,
            "sampler": "euler",
            "steps": 8,
            "cfg": 1.0,
            "seed": 42,
            "spark": True,
            "audio": "generate",
            "refs": [],
            "refmods": [],
        }
        payload.update(overrides)
        return payload

    def test_chained_upscale_command_preview_and_precheck(self) -> None:
        chained = {
            "enabled": True,
            "upscaler": "relayvsr",
            "scale": "2",
            "upscaler_quant": "int8",
        }
        command, normalized = build_render_command(
            self._render_payload(chained_upscale=chained),
            self.settings,
            self.output_dir / "stage1.mp4",
        )
        self.assertEqual(normalized["chained_upscale"]["upscaler"], "relayvsr:x2:quant=int8")
        self.assertNotIn("--upscaler", command)
        self.assertTrue(any("两阶段超分" in warning for warning in normalized["warnings"]))

        preview = preview_render_command(
            self._render_payload(chained_upscale=chained), self.settings
        )
        self.assertIn("chained_stage", preview)
        self.assertIn("--upscaler", preview["chained_stage"]["arguments"])
        self.assertIn("x2", " ".join(preview["chained_stage"]["arguments"]))

        clean = precheck_render_payload(self._render_payload(), self.settings)
        self.assertTrue(clean["ok"])
        missing = precheck_render_payload(
            self._render_payload(chained_upscale={"enabled": True, "upscaler": ""}),
            self.settings,
        )
        self.assertFalse(missing["ok"])
        self.assertIn("chained_upscale_missing_model", [c["code"] for c in missing["conflicts"]])
        conflict = next(c for c in missing["conflicts"] if c["code"] == "chained_upscale_missing_model")
        self.assertEqual(conflict["fix_patch"], {"chained_upscale": {"enabled": False}})

        long_video = precheck_render_payload(
            self._render_payload(frames=1200, prompt="one || two || three || four || five", chained_upscale=chained),
            self.settings,
        )
        codes = [c["code"] for c in long_video["conflicts"]]
        self.assertIn("chained_upscale_chunked", codes)

    def test_upscale_seed_minus_one_is_omitted_and_explicit_negative_rejected(self) -> None:
        payload = {
            "source": str(self.source_image),
            "upscaler": "relayvsr",
            "scale": "2",
            "upscaler_seed": "-1",
            "watermark_enabled": False,
        }
        with patch(
            "webui.engine.commands.vram_guard.resolve_vram_plan",
            return_value={
                "budget": "5gb",
                "source": "auto_safe",
                "safe_gb": 4.3,
                "total_gb": 8.0,
                "low_vram": True,
            },
        ):
            command, normalized = build_upscale_command(
                payload, self.settings, self.output_dir / "out.png"
            )
        self.assertNotIn("seed=", normalized["upscaler"])
        self.assertNotIn("--qkv-chunk", command)
        self.assertNotIn("--preload-codecs", command)
        self.assertIn("--vram-budget", command)

        with self.assertRaises(ApiError):
            build_upscale_command(
                {**payload, "upscaler": "relayvsr:seed=-1"},
                self.settings,
                self.output_dir / "out2.png",
            )

    def test_chained_upscale_filters_modifiers_by_family(self) -> None:
        defaults = {
            "enabled": True,
            "scale": "2",
            "upscaler_quant": "auto",
            "upscaler_seed": "-1",
            "upscaler_detail": "1",
            "upscaler_interval": "15",
            "upscaler_color_fix": "lab",
            "upscaler_batch": "0",
            "upscaler_overlap": "2",
            "upscaler_tile": "0",
            "upscaler_tile_overlap": "64",
            "upscaler_noise": "1",
        }
        relay = dict(defaults, upscaler="relayvsr")
        _, normalized = build_render_command(
            self._render_payload(chained_upscale=relay),
            self.settings,
            self.output_dir / "relay_stage1.mp4",
        )
        relay_spec = normalized["chained_upscale"]["upscaler"]
        self.assertIn("detail=1", relay_spec)
        self.assertIn("interval=15", relay_spec)
        self.assertNotIn("color-fix", relay_spec)
        self.assertNotIn("batch=", relay_spec)
        self.assertNotIn("tile=", relay_spec)
        self.assertNotIn("noise=", relay_spec)

        seedvr = dict(defaults, upscaler="seedvr2")
        _, normalized = build_render_command(
            self._render_payload(chained_upscale=seedvr),
            self.settings,
            self.output_dir / "seedvr_stage1.mp4",
        )
        seed_spec = normalized["chained_upscale"]["upscaler"]
        self.assertIn("color-fix=lab", seed_spec)
        self.assertNotIn("detail=", seed_spec)
        self.assertNotIn("interval=", seed_spec)

    def test_upscale_chunk_options_validation_and_warnings(self) -> None:
        command, normalized = build_upscale_command(
            {
                "source": str(self.source_video),
                "upscaler": "relayvsr",
                "scale": "2",
                "watermark_enabled": False,
            },
            self.settings,
            self.output_dir / "upscaled.mp4",
        )
        self.assertEqual(normalized["chunking"]["enabled"], True)
        self.assertEqual(normalized["chunking"]["seconds"], 30.0)
        self.assertEqual(normalized["chunking"]["threshold"], 45.0)
        self.assertTrue(any("自动按 30 秒无损分块" in w for w in normalized["warnings"]))
        self.assertIn("--upscaler", command)

        with self.assertRaises(ApiError):
            build_upscale_command(
                {
                    "source": str(self.source_video),
                    "upscaler": "relayvsr",
                    "chunk_seconds": "1",
                },
                self.settings,
                self.output_dir / "bad.mp4",
            )

        precheck = precheck_upscale_payload(
            {
                "kind": "upscale",
                "source": str(self.source_video),
                "upscaler": "relayvsr",
                "chunk_enabled": False,
            },
            self.settings,
        )
        self.assertTrue(precheck["ok"])
        codes = [c["code"] for c in precheck["conflicts"]]
        self.assertIn("upscale_long_video_no_chunk", codes)
        fix = next(c for c in precheck["conflicts"] if c["code"] == "upscale_long_video_no_chunk")
        self.assertEqual(fix["fix_patch"], {"chunk_enabled": True})

        image_command, image_normalized = build_upscale_command(
            {"source": str(self.source_image), "upscaler": "relayvsr", "scale": "2"},
            self.settings,
            self.output_dir / "upscaled.png",
        )
        self.assertIn("--upscaler", image_command)
        self.assertEqual(image_normalized["chunking"]["enabled"], True)

    def test_command_with_io_swaps_input_and_output(self) -> None:
        args = ["tela", "render", "--models", "m", "-i", "a.mp4", "--upscaler", "relayvsr", "-o", "b.mp4"]
        swapped = JobManager._command_with_io(args, Path("chunk_0000.mp4"), Path("chunk_0000_out.mp4"))
        self.assertEqual(swapped[swapped.index("-i") + 1], "chunk_0000.mp4")
        self.assertEqual(swapped[swapped.index("-o") + 1], "chunk_0000_out.mp4")
        self.assertEqual(args[args.index("-i") + 1], "a.mp4")

    def test_chunk_stage_planning_and_worker_pipeline(self) -> None:
        fake_tela = write_fake_tela(
            self.root,
            "fake-tela",
            cmd=(
                "@echo off\r\n"
                "setlocal enabledelayedexpansion\r\n"
                "set \"out=\"\r\n"
                "set \"args=%*\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                "echo [tela:perf] step 1/2\r\n"
                "echo [tela:perf] step 2/2 100%%\r\n"
                "echo FAKE_RENDER_OK>\"%out%\"\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                '#!/bin/sh\n'
                'out=""\n'
                'upscale=0\n'
                'while [ $# -gt 0 ]; do\n'
                '  case "$1" in\n'
                '    -o) out="$2"; shift 2 ;;\n'
                '    *) shift ;;\n'
                '  esac\n'
                'done\n'
                'echo "[tela:perf] step 1/2"\n'
                'sleep 0.05\n'
                'echo "[tela:perf] step 2/2 100%"\n'
                'echo FAKE_RENDER_OK > "$out"\n'
                'exit 0\n'
            ),
        )
        self.settings["tela_path"] = str(fake_tela)
        settings_store = MemorySettings(self.settings)
        manager = JobManager(settings_store, jobs_file=self.root / "jobs.json")
        cleanup_statuses: list[str] = []
        original_cleanup = JobManager._cleanup_chunk_dir

        def record_cleanup(job_id: str, job: dict) -> None:
            cleanup_statuses.append(str(job.get("status") or ""))
            original_cleanup(job_id, job)

        manager._cleanup_chunk_dir = record_cleanup
        try:
            def fake_split(source, chunk_dir, seconds, settings, **kwargs):
                chunk_dir.mkdir(parents=True, exist_ok=True)
                chunks = []
                for index in range(2):
                    chunk = chunk_dir / f"chunk_{index:04d}.mp4"
                    chunk.write_bytes(b"chunk")
                    chunks.append(chunk)
                return chunks

            def fake_concat(chunks, output_path, settings, *, original_audio=None, **kwargs):
                self.assertEqual(len(chunks), 2)
                self.assertTrue(original_audio and Path(original_audio).is_file())
                output_path.parent.mkdir(parents=True, exist_ok=True)
                output_path.write_bytes(b"CONCAT_OK")

            with patch("webui.server.probe_media_duration", return_value=75.0), \
                    patch("webui.server.split_video_chunks", side_effect=fake_split), \
                    patch("webui.server.concat_video_chunks", side_effect=fake_concat):
                job = manager.create_job(
                    {
                        "kind": "upscale",
                        "source": str(self.source_video),
                        "upscaler": "relayvsr",
                        "scale": "2",
                        "watermark_enabled": False,
                    }
                )
                deadline = time.monotonic() + 15
                current = job
                while time.monotonic() < deadline:
                    current = manager.get_job(job["id"])
                    if current["status"] not in {"queued", "running"}:
                        break
                    time.sleep(0.05)
                self.assertEqual(current["status"], "completed", current.get("error"))
                self.assertEqual(current["params"]["chunking"]["segments"], 2)
                self.assertTrue(current["params"]["chunking"]["applied"])
                output = self.output_dir / f"{job['id']}.mp4"
                self.assertEqual(output.read_bytes(), b"CONCAT_OK")
                logs = manager.read_logs(job["id"])
                self.assertIn("长视频分块超分 1/2", logs["text"])
                self.assertIn("长视频分块超分 2/2", logs["text"])
                self.assertIn("无损拼接超分分段", logs["text"])
                self.assertFalse((self.output_dir / f"{job['id']}_chunks").exists())
                # 分块目录必须在状态落为 completed 之前清理，否则外部看到完成时目录还在。
                self.assertTrue(cleanup_statuses)
                self.assertNotEqual(cleanup_statuses[0], "completed")
        finally:
            manager.shutdown()

    def test_concat_stage_cancel_marks_job_canceled(self) -> None:
        fake_tela = write_fake_tela(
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
                "echo FAKE_CHUNK_OK>\"%out%\"\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                '#!/bin/sh\n'
                'out=""\n'
                'upscale=0\n'
                'while [ $# -gt 0 ]; do\n'
                '  case "$1" in\n'
                '    -o) out="$2"; shift 2 ;;\n'
                '    *) shift ;;\n'
                '  esac\n'
                'done\n'
                'echo FAKE_CHUNK_OK > "$out"\n'
                'exit 0\n'
            ),
        )
        self.settings["tela_path"] = str(fake_tela)
        manager = JobManager(MemorySettings(self.settings), jobs_file=self.root / "jobs.json")
        try:
            def fake_split(source, chunk_dir, seconds, settings, **kwargs):
                chunk_dir.mkdir(parents=True, exist_ok=True)
                chunks = []
                for index in range(2):
                    chunk = chunk_dir / f"chunk_{index:04d}.mp4"
                    chunk.write_bytes(b"chunk")
                    chunks.append(chunk)
                return chunks

            def fake_concat(chunks, output_path, settings, *, original_audio=None, should_cancel=None, **kwargs):
                for job in list(manager.jobs.values()):
                    job["cancel_requested"] = True
                raise ApiError("超分分段拼接已取消。", 409)

            with patch("webui.server.probe_media_duration", return_value=75.0), \
                    patch("webui.server.split_video_chunks", side_effect=fake_split), \
                    patch("webui.server.concat_video_chunks", side_effect=fake_concat):
                job = manager.create_job(
                    {
                        "kind": "upscale",
                        "source": str(self.source_video),
                        "upscaler": "relayvsr",
                        "scale": "2",
                        "watermark_enabled": False,
                    }
                )
                deadline = time.monotonic() + 15
                current = job
                while time.monotonic() < deadline:
                    current = manager.get_job(job["id"])
                    if current["status"] not in {"queued", "running"}:
                        break
                    time.sleep(0.05)
                self.assertEqual(current["status"], "canceled", current.get("error"))
                self.assertFalse((self.output_dir / f"{job['id']}.mp4").exists())
                self.assertFalse((self.output_dir / f"{job['id']}_chunks").exists())
        finally:
            manager.shutdown()

    def test_startup_cleans_all_orphan_chunk_dirs_after_restart(self) -> None:
        import os

        orphan = self.output_dir / "old-job_chunks"
        orphan.mkdir()
        (orphan / "chunk_0000.mp4").write_bytes(b"stale")
        active_id = "active-job"
        active = self.output_dir / f"{active_id}_chunks"
        active.mkdir()
        (active / "chunk_0000.mp4").write_bytes(b"needed")
        jobs_file = self.root / "jobs.json"
        jobs_file.write_text(
            json.dumps(
                [
                    {
                        "id": active_id,
                        "kind": "render",
                        "status": "running",
                        "pid": os.getpid(),
                        "output_path": str(self.output_dir / f"{active_id}.mp4"),
                        "created_at": "2026-01-01T00:00:00Z",
                    }
                ]
            ),
            encoding="utf-8",
        )
        manager = JobManager(MemorySettings(self.settings), jobs_file=jobs_file)
        try:
            self.assertFalse(orphan.exists())
            self.assertFalse(active.exists())
            self.assertEqual(manager.get_job(active_id)["status"], "interrupted")
        finally:
            manager.shutdown()

    def test_two_stage_job_completes_and_cleans_stage1(self) -> None:
        fake_tela = write_fake_tela(
            self.root,
            "fake-tela",
            cmd=(
                "@echo off\r\n"
                "setlocal\r\n"
                "set \"out=\"\r\n"
                "set \"upscale=0\"\r\n"
                "set \"args=%*\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "if /I \"%~1\"==\"--upscaler\" set \"upscale=1\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                "echo [tela:perf] step 1/1 100%%\r\n"
                "if \"%upscale%\"==\"1\" (\r\n"
                "  echo FAKE_UPSCALE_OK>\"%out%\"\r\n"
                ") else (\r\n"
                "  echo FAKE_STAGE1_OK>\"%out%\"\r\n"
                ")\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                '#!/bin/sh\n'
                'out=""\n'
                'upscale=0\n'
                'while [ $# -gt 0 ]; do\n'
                '  case "$1" in\n'
                '    -o) out="$2"; shift 2 ;;\n'
                '    --upscaler) upscale=1; shift ;;\n'
                '    *) shift ;;\n'
                '  esac\n'
                'done\n'
                'echo "[tela:perf] step 1/1 100%"\n'
                'if [ "$upscale" = "1" ]; then\n'
                '  echo FAKE_UPSCALE_OK > "$out"\n'
                'else\n'
                '  echo FAKE_STAGE1_OK > "$out"\n'
                'fi\n'
                'exit 0\n'
            ),
        )
        self.settings["tela_path"] = str(fake_tela)
        manager = JobManager(MemorySettings(self.settings), jobs_file=self.root / "jobs.json")
        try:
            job = manager.create_job(
                self._render_payload(
                    checkpoint="",
                    chained_upscale={
                        "enabled": True,
                        "upscaler": "relayvsr",
                        "scale": "2",
                        "upscaler_quant": "int8",
                    },
                )
            )
            deadline = time.monotonic() + 15
            current = job
            while time.monotonic() < deadline:
                current = manager.get_job(job["id"])
                if current["status"] not in {"queued", "running"}:
                    break
                time.sleep(0.05)
            self.assertEqual(current["status"], "completed", current.get("error"))
            final_output = self.output_dir / f"{job['id']}.mp4"
            self.assertEqual(final_output.read_text(encoding="ascii").strip(), "FAKE_UPSCALE_OK")
            self.assertFalse((self.output_dir / f"{job['id']}_stage1.mp4").exists())
            self.assertFalse(current["stage1_output_available"])
            logs = manager.read_logs(job["id"])
            self.assertIn("阶段 1/2 · 生成", logs["text"])
            self.assertIn("阶段 2/2 · 超分", logs["text"])
        finally:
            manager.shutdown()

    def test_stage1_output_route_checks_expose_and_existence(self) -> None:
        manager = JobManager(MemorySettings(self.settings), jobs_file=self.root / "jobs.json")
        try:
            saved = self.output_dir / "x_stage1_saved.mp4"
            saved.write_bytes(b"stage1")
            with manager.lock:
                job = {
                    "id": "route-test",
                    "kind": "render",
                    "origin": "studio",
                    "title": "route test",
                    "status": "failed",
                    "progress": 50.0,
                    "error": "stage2 failed",
                    "created_at": "2026-01-01T00:00:00Z",
                    "started_at": "",
                    "finished_at": "",
                    "elapsed_s": 1.0,
                    "params": {"mode": "t2va", "stage1_saved": str(saved)},
                    "command": ["render"],
                    "command_display": "render",
                    "output_path": str(self.output_dir / "route-test.mp4"),
                    "output_extension": ".mp4",
                    "log_path": str(self.output_dir / "route-test.log"),
                    "hud_lines": [],
                    "hud_status": "",
                    "expose_output": True,
                }
                manager.jobs[job["id"]] = job
                public = manager.get_job("route-test")
            self.assertTrue(public["stage1_output_available"])
            self.assertEqual(public["stage1_output_url"], "/api/jobs/route-test/output?stage=1")

            app = App.__new__(App)
            app.jobs = manager
            app.settings = MemorySettings(self.settings)

            from webui.server import WebUIHandler

            handler = WebUIHandler.__new__(WebUIHandler)
            fake_server = type("FakeServer", (), {"app": app})()
            object.__setattr__(handler, "server", fake_server)
            handler.path = "/api/jobs/route-test/output?stage=1"
            served: list[Path] = []

            def fake_serve(path, **kwargs):
                served.append(Path(path))

            handler._serve_path = fake_serve
            handler._handle_get(head_only=False)
            self.assertEqual(served, [saved])

            with manager.lock:
                manager.jobs["route-test"]["expose_output"] = False
            handler.path = "/api/jobs/route-test/output?stage=1"
            served.clear()
            with self.assertRaises(ApiError):
                handler._handle_get(head_only=False)
            self.assertEqual(served, [])

            with manager.lock:
                manager.jobs["route-test"]["expose_output"] = True
                manager.jobs["route-test"]["params"]["stage1_saved"] = str(self.root / "missing.mp4")
            handler.path = "/api/jobs/route-test/output?stage=1"
            with self.assertRaises(ApiError):
                handler._handle_get(head_only=False)

            handler.path = "/api/jobs/route-test/output"
            with self.assertRaises(ApiError):
                handler._handle_get(head_only=False)
        finally:
            manager.shutdown()

    def test_two_stage_failure_preserves_stage1_saved(self) -> None:
        fake_tela = write_fake_tela(
            self.root,
            "fake-tela",
            cmd=(
                "@echo off\r\n"
                "setlocal\r\n"
                "set \"out=\"\r\n"
                "set \"upscale=0\"\r\n"
                "set \"args=%*\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "if /I \"%~1\"==\"--upscaler\" set \"upscale=1\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                "if \"%upscale%\"==\"1\" exit /b 3\r\n"
                "echo FAKE_STAGE1_OK>\"%out%\"\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                '#!/bin/sh\n'
                'out=""\n'
                'upscale=0\n'
                'while [ $# -gt 0 ]; do\n'
                '  case "$1" in\n'
                '    -o) out="$2"; shift 2 ;;\n'
                '    --upscaler) upscale=1; shift ;;\n'
                '    *) shift ;;\n'
                '  esac\n'
                'done\n'
                'if [ "$upscale" = "1" ]; then exit 3; fi\n'
                'echo FAKE_STAGE1_OK > "$out"\n'
                'exit 0\n'
            ),
        )
        self.settings["tela_path"] = str(fake_tela)
        manager = JobManager(MemorySettings(self.settings), jobs_file=self.root / "jobs.json")
        try:
            job = manager.create_job(
                self._render_payload(
                    checkpoint="",
                    chained_upscale={"enabled": True, "upscaler": "seedvr2", "scale": "2"},
                )
            )
            deadline = time.monotonic() + 15
            current = job
            while time.monotonic() < deadline:
                current = manager.get_job(job["id"])
                if current["status"] not in {"queued", "running"}:
                    break
                time.sleep(0.05)
            self.assertEqual(current["status"], "failed")
            self.assertIn("阶段 2/2", current["error"])
            saved = self.output_dir / f"{job['id']}_stage1_saved.mp4"
            self.assertTrue(saved.is_file())
            self.assertEqual(saved.read_text(encoding="ascii").strip(), "FAKE_STAGE1_OK")
            self.assertTrue(current["stage1_output_available"])
            self.assertEqual(current["stage1_output_url"], f"/api/jobs/{job['id']}/output?stage=1")
        finally:
            manager.shutdown()

    def test_retry_stage2_only_reuses_saved_stage1(self) -> None:
        fail_marker = self.root / "fail_stage2"
        fail_marker.write_text("1", encoding="ascii")
        fake_tela = write_fake_tela(
            self.root,
            "fake-tela-retry",
            cmd=(
                "@echo off\r\n"
                "setlocal\r\n"
                "set \"out=\"\r\n"
                "set \"upscale=0\"\r\n"
                "set \"args=%*\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "if /I \"%~1\"==\"--upscaler\" set \"upscale=1\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                "if \"%upscale%\"==\"1\" (\r\n"
                f"  if exist \"{fail_marker}\" exit /b 3\r\n"
                "  echo FAKE_UPSCALE_OK>\"%out%\"\r\n"
                ") else (\r\n"
                "  echo FAKE_STAGE1_OK>\"%out%\"\r\n"
                ")\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                '#!/bin/sh\n'
                'out=""\n'
                'upscale=0\n'
                'while [ $# -gt 0 ]; do\n'
                '  case "$1" in\n'
                '    -o) out="$2"; shift 2 ;;\n'
                '    --upscaler) upscale=1; shift ;;\n'
                '    *) shift ;;\n'
                '  esac\n'
                'done\n'
                'if [ "$upscale" = "1" ]; then\n'
                f'  if [ -f "{fail_marker}" ]; then exit 3; fi\n'
                '  echo FAKE_UPSCALE_OK > "$out"\n'
                'else\n'
                '  echo FAKE_STAGE1_OK > "$out"\n'
                'fi\n'
                'exit 0\n'
            ),
        )
        self.settings["tela_path"] = str(fake_tela)
        manager = JobManager(MemorySettings(self.settings), jobs_file=self.root / "jobs.json")
        try:
            job = manager.create_job(
                self._render_payload(
                    checkpoint="",
                    chained_upscale={
                        "enabled": True,
                        "upscaler": "relayvsr",
                        "scale": "2",
                        "upscaler_quant": "int8",
                    },
                )
            )
            deadline = time.monotonic() + 15
            current = job
            while time.monotonic() < deadline:
                current = manager.get_job(job["id"])
                if current["status"] not in {"queued", "running"}:
                    break
                time.sleep(0.05)
            self.assertEqual(current["status"], "failed")
            self.assertTrue(current["stage2_retry_available"])
            saved = self.output_dir / f"{job['id']}_stage1_saved.mp4"
            self.assertTrue(saved.is_file())

            fail_marker.unlink()
            retried = manager.retry_stage2(job["id"])
            self.assertNotEqual(retried["id"], job["id"])
            deadline = time.monotonic() + 15
            current = retried
            while time.monotonic() < deadline:
                current = manager.get_job(retried["id"])
                if current["status"] not in {"queued", "running"}:
                    break
                time.sleep(0.05)
            self.assertEqual(current["status"], "completed", current.get("error"))
            self.assertTrue(current["params"]["stage2_only"])
            self.assertEqual(current["params"]["stage2_source_job_id"], job["id"])
            final_output = self.output_dir / f"{retried['id']}.mp4"
            self.assertEqual(final_output.read_text(encoding="ascii").strip(), "FAKE_UPSCALE_OK")
            logs = manager.read_logs(retried["id"])
            self.assertIn("超分", logs["text"])
            self.assertNotIn("阶段 1/2", logs["text"])

            # The original failure stays visible and its saved stage-1 remains.
            original = manager.get_job(job["id"])
            self.assertEqual(original["status"], "failed")
            self.assertTrue(original["stage1_output_available"])
        finally:
            manager.shutdown()

    def test_retry_stage2_rejects_ineligible_jobs(self) -> None:
        manager = JobManager(MemorySettings(self.settings), jobs_file=self.root / "jobs.json")
        try:
            with manager.lock:
                manager.jobs["plain"] = {
                    "id": "plain",
                    "kind": "render",
                    "status": "failed",
                    "params": {"mode": "t2va"},
                }
                manager.jobs["no-saved"] = {
                    "id": "no-saved",
                    "kind": "render",
                    "status": "failed",
                    "params": {
                        "mode": "t2va",
                        "chained_upscale": {"enabled": True, "upscaler": "relayvsr"},
                    },
                }
            with self.assertRaises(ApiError) as plain_error:
                manager.retry_stage2("plain")
            self.assertEqual(plain_error.exception.status, 409)
            with self.assertRaises(ApiError) as missing_error:
                manager.retry_stage2("no-saved")
            self.assertEqual(missing_error.exception.status, 409)
            with self.assertRaises(ApiError) as unknown_error:
                manager.retry_stage2("missing-job")
            self.assertEqual(unknown_error.exception.status, 404)
        finally:
            manager.shutdown()
