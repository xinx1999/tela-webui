"""Contract tests for lossless AV latent export and continuous decode."""
from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path

from webui.base.core import ApiError
from webui.engine import latent_chain
from webui.engine.tela_caps import BASELINE_RENDER_FLAGS, matrix_flags
from webui.server import App, JobManager

try:
    from webui.support import MemorySettings
except ImportError:
    from support import MemorySettings


_ALL_FLAGS = sorted(
    BASELINE_RENDER_FLAGS
    | matrix_flags()
    | {
        "--device",
        "--offline",
        "--vram-budget",
        "--ram-budget",
        "--spill-dir",
        "--video-codec",
        "--video-preset",
        "--pix-fmt",
        "--overlap",
    }
)
CAPABLE = {
    "probed": True,
    "version": "0.6.1",
    "flags": _ALL_FLAGS,
    "semantic": {"latent_chain": True},
}
LEGACY = {
    "probed": True,
    "version": "0.5.26",
    "flags": [flag for flag in _ALL_FLAGS if flag != "--overlap"],
    "semantic": {"latent_chain": False},
}


def _write_latent(
    path: Path,
    *,
    fmt: str = "tela_av_latent_v1",
    family: str = "h3",
    with_video: bool = True,
) -> Path:
    header: dict[str, object] = {
        "__metadata__": {
            "format": fmt,
            "family": family,
            "tela": {"frames": 22},
        }
    }
    if with_video:
        header["video"] = {
            "dtype": "F16",
            "shape": [1, 4, 6, 32, 32],
            "data_offsets": [0, 0],
        }
    raw = json.dumps(header).encode("utf-8")
    path.write_bytes(struct.pack("<Q", len(raw)) + raw)
    return path


class LatentChainTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.output_dir = self.root / "outputs"
        self.output_dir.mkdir()
        self.tela = self.root / "tela.exe"
        self.tela.write_bytes(b"fake")
        self.settings = MemorySettings(
            {
                "tela_path": str(self.tela),
                "models_dir": str(self.root / "models"),
                "output_dir": str(self.output_dir),
                "offline": True,
                "latent_chain_export": True,
            }
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_supports_latent_chain(self) -> None:
        self.assertTrue(latent_chain.supports_latent_chain(CAPABLE))
        self.assertFalse(latent_chain.supports_latent_chain(LEGACY))
        self.assertFalse(latent_chain.supports_latent_chain(None))
        self.assertFalse(
            latent_chain.supports_latent_chain({"probed": True, "version": "0.6.1"})
        )

    def test_phase_aligned_frames(self) -> None:
        for frames in (5, 22, 39, 56):
            self.assertTrue(latent_chain.phase_aligned_frames(frames), frames)
        for frames in (0, 1, 12, 24, "bad", None):
            self.assertFalse(latent_chain.phase_aligned_frames(frames), frames)

    def test_can_export_latent(self) -> None:
        eligible, reason = latent_chain.can_export_latent(
            {"mode": "t2va", "frames": 22}, {"mode": "t2va", "frames": 22}
        )
        self.assertTrue(eligible, reason)
        for blocked in (
            {"mode": "image", "frames": 22},
            {"mode": "t2va", "frames": 24},
            {"mode": "t2va", "frames": 22, "dual_pass": {"active": True}},
            {"mode": "t2va", "frames": 22, "chained_upscale": {"enabled": True}},
            {"mode": "t2va", "frames": 22, "chunking": {"segments": []}},
            {"mode": "t2va", "frames": 22, "color_match": "reinhard"},
        ):
            ok, _ = latent_chain.can_export_latent(blocked, blocked)
            self.assertFalse(ok, blocked)

    def test_render_latent_command_and_encoding_flags(self) -> None:
        command = [
            str(self.tela),
            "render",
            "--frames",
            "22",
            "--crf",
            "18",
            "--video-codec",
            "h264_nvenc",
            "-o",
            str(self.output_dir / "out.mp4"),
        ]
        latent = latent_chain.latent_path_for(self.output_dir / "out.mp4")
        self.assertEqual(latent.name, "out.latent.safetensors")
        rewritten = latent_chain.render_latent_command(command, latent)
        self.assertEqual(rewritten[-1], str(latent))
        self.assertEqual(command[-1], str(self.output_dir / "out.mp4"))
        self.assertEqual(
            latent_chain.encoding_flags_from_command(rewritten),
            ["--crf", "18", "--video-codec", "h264_nvenc"],
        )
        with self.assertRaises(ValueError):
            latent_chain.render_latent_command(["render", "--frames", "22"], latent)

    def test_build_decode_command(self) -> None:
        seg1 = self.root / "seg1.latent.safetensors"
        seg2 = self.root / "seg2.latent.safetensors"
        out = self.output_dir / "chain.mp4"
        command = latent_chain.build_decode_command(
            self.tela,
            {"models_dir": str(self.root / "models"), "device": "0"},
            [seg1, f"{seg2}:overlap=5"],
            out,
            encode_flags=["--crf", "18"],
        )
        self.assertEqual(
            command,
            [
                str(self.tela),
                "decode",
                "--models",
                str(self.root / "models"),
                "--device",
                "0",
                "--crf",
                "18",
                str(seg1),
                f"{seg2}:overlap=5",
                "--overlap",
                "auto",
                "-o",
                str(out),
            ],
        )
        with self.assertRaises(ValueError):
            latent_chain.build_decode_command(self.tela, {}, [], out)
        with self.assertRaises(ValueError):
            latent_chain.build_decode_command(
                self.tela, {}, [seg1], out, overlap="999x"
            )

    def test_decode_offline_flag_only_for_063_and_newer(self) -> None:
        """decode 的 --offline 是 0.6.3 新增；旧引擎不传。"""
        seg = self.root / "seg.latent.safetensors"
        out = self.output_dir / "out.mp4"
        settings = {"offline": True}
        legacy = latent_chain.build_decode_command(
            self.tela, settings, [seg], out, capabilities={"version": "0.5.26"}
        )
        self.assertNotIn("--offline", legacy)
        unknown = latent_chain.build_decode_command(self.tela, settings, [seg], out)
        self.assertNotIn("--offline", unknown)
        modern = latent_chain.build_decode_command(
            self.tela, settings, [seg], out, capabilities={"version": "0.6.3"}
        )
        self.assertIn("--offline", modern)
        self.assertLess(modern.index("--offline"), modern.index(str(seg)))
        off = latent_chain.build_decode_command(
            self.tela,
            {"offline": False},
            [seg],
            out,
            capabilities={"version": "0.6.3"},
        )
        self.assertNotIn("--offline", off)

    def test_inspect_latent(self) -> None:
        valid = _write_latent(self.root / "valid.safetensors")
        info = latent_chain.inspect_latent(valid)
        self.assertEqual(info["tela"]["frames"], 22)
        request_style = _write_latent(
            self.root / "request.safetensors", fmt="", family=""
        )
        with self.assertRaises(ValueError):
            latent_chain.inspect_latent(request_style)
        missing_video = _write_latent(
            self.root / "novideo.safetensors", with_video=False
        )
        with self.assertRaises(ValueError):
            latent_chain.inspect_latent(missing_video)

    def test_job_manager_plans_render_then_decode(self) -> None:
        manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        try:
            job = manager.create_job(
                {
                    "mode": "t2va",
                    "prompt": "a calm lake",
                    "frames": 22,
                    "width": 512,
                    "height": 512,
                    "checkpoint": "",
                },
                capabilities=CAPABLE,
            )
            params = job["params"]
            self.assertTrue(params["latent_chain_export"])
            latent = Path(params["latent_path"])
            self.assertEqual(latent.name, f"{job['id']}.latent.safetensors")
            self.assertEqual(job["command"][-1], str(latent))
            with manager.lock:
                stored = manager.jobs[job["id"]]
                stages = manager._plan_initial_stages(stored, self.settings.snapshot())
            self.assertEqual(len(stages), 2)
            self.assertEqual(stages[0]["role"], "generate_latent")
            self.assertEqual(stages[1]["role"], "decode")
            self.assertEqual(stages[1]["output"], Path(stored["output_path"]))
            self.assertIn("decode", stages[1]["command"])
            self.assertIn(str(latent), stages[1]["command"])
            self.assertNotIn("--offline", stages[1]["command"])
            manager.capabilities_provider = lambda: {"version": "0.6.3"}
            with manager.lock:
                modern = manager._plan_initial_stages(
                    stored, self.settings.snapshot()
                )
            self.assertIn("--offline", modern[1]["command"])
        finally:
            manager.shutdown()

    def test_job_manager_falls_back_on_legacy_engine(self) -> None:
        manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        try:
            job = manager.create_job(
                {
                    "mode": "t2va",
                    "prompt": "a calm lake",
                    "frames": 22,
                    "width": 512,
                    "height": 512,
                    "checkpoint": "",
                },
                capabilities=LEGACY,
            )
            self.assertFalse(job["params"].get("latent_chain_export"))
            self.assertTrue(job["command"][-1].endswith(".mp4"))
            with manager.lock:
                stored = manager.jobs[job["id"]]
                stages = manager._plan_initial_stages(stored, self.settings.snapshot())
            self.assertEqual(len(stages), 1)
            self.assertEqual(stages[0]["role"], "generate")
        finally:
            manager.shutdown()

    def test_app_create_latent_chain_job(self) -> None:
        app = App.__new__(App)
        app.settings = self.settings
        app.jobs = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        app.capabilities = lambda: CAPABLE
        try:
            latent = _write_latent(
                self.output_dir / "chain1.latent.safetensors"
            )
            job = app.create_latent_chain_job({"latents": [str(latent)]})
            self.assertEqual(job["params"]["kind"], "latent_chain")
            self.assertEqual(job["params"]["latents"], [str(latent.resolve())])
            self.assertIn("decode", job["command"])
            self.assertNotIn("--offline", job["command"])
            app.capabilities = lambda: {**CAPABLE, "version": "0.6.3"}
            offline_job = app.create_latent_chain_job({"latents": [str(latent)]})
            self.assertIn("--offline", offline_job["command"])
            app.capabilities = lambda: CAPABLE
            app.capabilities = lambda: LEGACY
            with self.assertRaises(ApiError):
                app.create_latent_chain_job({"latents": [str(latent)]})
            app.capabilities = lambda: CAPABLE
            with self.assertRaises(ApiError):
                app.create_latent_chain_job(
                    {"latents": [str(self.output_dir / "missing.safetensors")]}
                )
            bad = self.output_dir / "bad.safetensors"
            _write_latent(bad, fmt="", family="")
            with self.assertRaises(ApiError):
                app.create_latent_chain_job({"latents": [str(bad)]})
        finally:
            app.jobs.shutdown()

    def test_app_create_latent_chain_rejects_paths_outside_allowed_roots(self) -> None:
        app = App.__new__(App)
        app.settings = self.settings
        app.jobs = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        app.capabilities = lambda: CAPABLE
        try:
            outside = _write_latent(self.root / "outside.latent.safetensors")
            with self.assertRaises(ApiError) as caught:
                app.create_latent_chain_job({"latents": [str(outside)]})
            self.assertIn("目录", str(caught.exception))

            # Job IDs pointing at a sidecar outside the allowed roots are refused too.
            with app.jobs.lock:
                app.jobs.jobs["job-outside"] = {
                    "id": "job-outside",
                    "params": {"latent_path": str(outside)},
                }
            with self.assertRaises(ApiError):
                app.create_latent_chain_job({"latents": ["job-outside"]})

            inside = _write_latent(self.output_dir / "ok.latent.safetensors")
            job = app.create_latent_chain_job({"latents": [str(inside)]})
            self.assertIn(str(inside.resolve()), job["command"])
        finally:
            app.jobs.shutdown()

    def test_job_latent_download_respects_expose_output(self) -> None:
        import threading
        from types import SimpleNamespace

        from webui.server_parts.http import WebUIHandler

        latent = _write_latent(self.output_dir / "hidden.latent.safetensors")
        app = App.__new__(App)
        app.jobs = SimpleNamespace(
            lock=threading.Lock(),
            jobs={
                "j1": {
                    "id": "j1",
                    "expose_output": False,
                    "params": {"latent_path": str(latent)},
                },
                "j2": {
                    "id": "j2",
                    "expose_output": True,
                    "params": {"latent_path": str(latent)},
                },
            },
        )
        handler = WebUIHandler.__new__(WebUIHandler)
        handler.server = SimpleNamespace(app=app)
        served: list[Path] = []
        handler._serve_path = lambda path, **kw: served.append(Path(path))

        def ctx_for(job_id: str):
            return SimpleNamespace(
                match=SimpleNamespace(group=lambda _index, jid=job_id: jid),
                head_only=False,
            )

        with self.assertRaises(ApiError) as caught:
            handler._get_job_latent(ctx_for("j1"))
        self.assertEqual(caught.exception.status, 404)
        self.assertEqual(served, [])

        handler._get_job_latent(ctx_for("j2"))
        self.assertEqual(served, [latent])


if __name__ == "__main__":
    unittest.main()
