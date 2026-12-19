from __future__ import annotations

import tempfile
import time
import unittest
from pathlib import Path

from webui.server import (
    ApiError,
    JobManager,
    _parse_controlnet,
    _validate_budget,
    build_render_command,
    estimate_render_metrics,
    parse_presets,
    scan_model_directory,
)
from webui.model_files import compute_model_readiness


class MemorySettings:
    def __init__(self, values: dict[str, object]) -> None:
        self.values = values

    def snapshot(self) -> dict[str, object]:
        return dict(self.values)


def argument_after(arguments: list[str], flag: str) -> str:
    return arguments[arguments.index(flag) + 1]


def arguments_after(arguments: list[str], flag: str) -> list[str]:
    result: list[str] = []
    for index, argument in enumerate(arguments):
        if argument == flag:
            result.append(arguments[index + 1])
    return result


class RenderCommandTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs"
        self.output_dir.mkdir()
        self.checkpoint = self.root / "checkpoint.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        self.lora = self.root / "style.safetensors"
        self.lora.write_bytes(b"lora")
        self.reference = self.root / "reference.png"
        self.reference.write_bytes(b"png")
        self.encoder = self.root / "encoder.safetensors"
        self.encoder.write_bytes(b"encoder")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_ref2va_command_and_frame_alignment(self) -> None:
        payload = {
            "mode": "ref2va",
            "prompt": "A careful tracking shot.",
            "negative_prompt": "blur",
            "checkpoint": str(self.checkpoint),
            "width": 1056,
            "height": 1888,
            "frames": 120,
            "sampler": "euler",
            "steps": 6,
            "cfg": 1.5,
            "seed": 42,
            "spark": True,
            "audio": "generate",
            "refs": [
                {
                    "path": str(self.reference),
                    "name": "reference.png",
                    "kind": "image",
                }
            ],
            "loras": [{"path": str(self.lora), "strength": 1.25}],
            "text_encoder": str(self.encoder),
        }
        output = self.output_dir / "job.mp4"
        command, normalized = build_render_command(payload, self.settings, output)

        self.assertEqual(command[1:3], ["render", "--models"])
        self.assertEqual(normalized["frames"], 124)
        self.assertEqual(argument_after(command, "--size"), "1056x1888")
        self.assertEqual(argument_after(command, "--frames"), "124")
        self.assertEqual(argument_after(command, "--sampler"), "euler")
        self.assertEqual(argument_after(command, "--cfg"), "1.5")
        self.assertEqual(argument_after(command, "--ref"), str(self.reference.resolve()))
        self.assertEqual(argument_after(command, "--text-encoder"), str(self.encoder.resolve()))
        self.assertEqual(
            argument_after(command, "--lora"),
            f"{self.lora.resolve()}:1.25",
        )
        self.assertEqual(argument_after(command, "-o"), str(output))
        self.assertIn("--offline", command)
        self.assertEqual(argument_after(command, "--preview"), "on")

    def test_image_command_uses_single_frame_and_png(self) -> None:
        payload = {
            "mode": "image",
            "prompt": "Editorial portrait.",
            "width": 2656,
            "height": 1504,
            "frames": 362,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 0,
            "seed": -1,
            "spark": False,
            "audio": "forced",
        }
        command, normalized = build_render_command(
            payload,
            self.settings,
            self.output_dir / "job.png",
        )
        self.assertEqual(normalized["frames"], 1)
        self.assertEqual(normalized["audio"], "none")
        self.assertEqual(argument_after(command, "--frames"), "1")
        self.assertEqual(argument_after(command, "--lora"), "none")
        self.assertNotIn("--audio", command)
        self.assertTrue(command[-1].endswith("job.png"))

    def test_rejects_missing_prompt_and_ref2va_without_reference(self) -> None:
        base = {
            "mode": "t2va",
            "width": 1056,
            "height": 1888,
            "frames": 73,
        }
        with self.assertRaises(ApiError):
            build_render_command(base, self.settings, self.output_dir / "missing.mp4")

        payload = {
            **base,
            "mode": "ref2va",
            "prompt": "Needs a reference.",
        }
        with self.assertRaises(ApiError):
            build_render_command(payload, self.settings, self.output_dir / "missing.mp4")

    def test_lora_modifier_and_device_and_advanced_flags(self) -> None:
        payload = {
            "mode": "t2va",
            "prompt": "Advanced flags render.",
            "width": 1056,
            "height": 1888,
            "frames": 73,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1,
            "seed": 1,
            "pins": "f0,none",
            "keyframe_until": 0.5,
            "knots": "0.3,0.6",
            "shift": "vid",
            "loras": [
                {"path": str(self.lora), "strength": 1.5, "modifier": "branch"},
            ],
        }
        settings = {**self.settings, "device": "1"}
        command, normalized = build_render_command(
            payload, settings, self.output_dir / "advanced.mp4"
        )
        self.assertEqual(argument_after(command, "--device"), "1")
        self.assertEqual(argument_after(command, "--pins"), "f0,none")
        self.assertEqual(argument_after(command, "--keyframe-until"), "0.5")
        self.assertEqual(argument_after(command, "--knots"), "0.3,0.6")
        self.assertEqual(argument_after(command, "--shift"), "vid")
        self.assertEqual(
            argument_after(command, "--lora"),
            f"{self.lora.resolve()}:1.5:branch",
        )
        self.assertEqual(normalized["pins"], "f0,none")

    def test_image_mode_uses_auto_image_vae_and_no_audio(self) -> None:
        payload = {
            "mode": "image",
            "prompt": "Still image.",
            "width": 1024,
            "height": 1024,
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "still.png"
        )
        self.assertEqual(argument_after(command, "--image-vae"), "auto")
        self.assertEqual(normalized["audio"], "none")
        self.assertNotIn("--audio", command)

    def test_image_checkpoint_uses_builtin_schedule(self) -> None:
        image_checkpoint = self.root / "minimax-h3-image-int4.safetensors"
        image_checkpoint.write_bytes(b"checkpoint")
        payload = {
            "mode": "image",
            "prompt": "Still image.",
            "checkpoint": str(image_checkpoint),
            "sampler": "lcm",
            "steps": 4,
            "cfg": 1.0,
            "width": 1024,
            "height": 1024,
            "knots": "0.3,0.6",
            "shift": "12/3",
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "image.png"
        )
        self.assertTrue(normalized["auto_schedule"])
        self.assertNotIn("--sampler", command)
        self.assertNotIn("--steps", command)
        self.assertNotIn("--knots", command)
        self.assertNotIn("--shift", command)
        self.assertEqual(argument_after(command, "--cfg"), "1.0")
        self.assertEqual(argument_after(command, "--image-vae"), "auto")

    def test_controlnet_modifier_parsing(self) -> None:
        controlnet = self.root / "control.safetensors"
        controlnet.write_bytes(b"controlnet")
        parsed = _parse_controlnet(f"{controlnet}:1.5:0.2:0.8")
        self.assertEqual(parsed, f"{controlnet.resolve()}:1.5:0.2:0.8")
        self.assertEqual(_parse_controlnet(str(controlnet)), str(controlnet.resolve()))
        with self.assertRaises(ApiError):
            _parse_controlnet(f"{controlnet}:6")
        with self.assertRaises(ApiError):
            _parse_controlnet(f"{controlnet}:1:0.8:0.2")
        with self.assertRaises(ApiError):
            _parse_controlnet(f"{controlnet}:1:0:1:extra")

    def test_estimate_matches_measured_video(self) -> None:
        estimate = estimate_render_metrics(
            {
                "mode": "t2va",
                "width": 736,
                "height": 1280,
                "frames": 209,
                "steps": 4,
                "prompt": "A measured render.",
                "checkpoint": "minimax-h3-t2va-int8.safetensors",
            }
        )
        self.assertGreaterEqual(estimate["estimated_seconds"], 300)
        self.assertLessEqual(estimate["estimated_seconds"], 600)

    def test_local_editing_validation(self) -> None:
        base = {
            "mode": "t2va",
            "prompt": "Local edit.",
            "width": 1056,
            "height": 1888,
            "frames": 73,
        }
        # denoise < 1 requires canvas
        with self.assertRaises(ApiError):
            build_render_command(
                {**base, "denoise": 0.5}, self.settings, self.output_dir / "e.mp4"
            )
        # facefix requires canvas + mask
        canvas = self.root / "canvas.png"
        canvas.write_bytes(b"canvas")
        mask = self.root / "mask.png"
        mask.write_bytes(b"mask")
        payload = {
            **base,
            "canvas": str(canvas),
            "mask": f"{mask}:invert",
            "facefix": True,
        }
        command, _ = build_render_command(
            payload, self.settings, self.output_dir / "e.mp4"
        )
        self.assertIn("--facefix", command)
        self.assertIn("--canvas", command)
        self.assertIn(f"{mask.resolve()}:invert", command)

    def test_budget_settings_validation(self) -> None:
        self.assertTrue(_validate_budget("auto"))
        self.assertTrue(_validate_budget("8gb"))
        self.assertTrue(_validate_budget("12345mb"))
        self.assertFalse(_validate_budget("not-a-budget"))
        self.assertFalse(_validate_budget("8"))

    def test_p1_p2_advanced_flags(self) -> None:
        payload = {
            "mode": "t2va",
            "prompt": "Full feature render.",
            "width": 1056,
            "height": 1888,
            "frames": 73,
            "guidance": "apg:0.5",
            "slg": "off",
            "spectral": "on",
            "dials": ["style:1.2", "motion:0.8"],
            "refmods": ["face:1.0"],
            "quant": ["dit=int8", "attn=fp8"],
            "crf": 18,
            "pix_fmt": "yuv420p",
            "metadata": "embed",
            "name": "job-{seed}",
            "ref_tokens": "codec:2",
            "ref_mask": "off",
            "ref_vlm_drop": "on",
            "ref_cache": "dna:4",
            "window_frames": "8",
            "window_overlap": "2",
            "window_rope": "local",
            "window_blend": "average",
            "cuda_graph": "on",
            "swiglu_quant": "off",
            "spark_reblock_reuse": "on",
            "gpu_limit": "85%",
            "qkv_chunk": "256",
            "preload_codecs": "on",
            "refiner_residency": "host",
            "remake": "on",
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "full.mp4"
        )
        self.assertEqual(argument_after(command, "--guidance"), "apg:0.5")
        self.assertEqual(argument_after(command, "--slg"), "off")
        self.assertEqual(argument_after(command, "--spectral"), "on")
        self.assertEqual(arguments_after(command, "--dial"), ["style:1.2", "motion:0.8"])
        self.assertEqual(arguments_after(command, "--refmod"), ["face:1"])
        self.assertEqual(arguments_after(command, "--quant"), ["dit=int8", "attn=fp8"])
        self.assertEqual(argument_after(command, "--crf"), "18")
        self.assertEqual(argument_after(command, "--pix-fmt"), "yuv420p")
        self.assertEqual(argument_after(command, "--metadata"), "embed")
        self.assertEqual(argument_after(command, "--name"), "job-{seed}")
        self.assertEqual(argument_after(command, "--ref-tokens"), "codec:2")
        self.assertEqual(argument_after(command, "--ref-mask"), "off")
        self.assertEqual(argument_after(command, "--ref-vlm-drop"), "on")
        self.assertEqual(argument_after(command, "--ref-cache"), "dna:4")
        self.assertEqual(argument_after(command, "--window-frames"), "8")
        self.assertEqual(argument_after(command, "--window-overlap"), "2")
        self.assertEqual(argument_after(command, "--window-rope"), "local")
        self.assertEqual(argument_after(command, "--window-blend"), "average")
        self.assertEqual(argument_after(command, "--cuda-graph"), "on")
        self.assertEqual(argument_after(command, "--swiglu-quant"), "off")
        self.assertEqual(argument_after(command, "--spark-reblock-reuse"), "on")
        self.assertEqual(argument_after(command, "--gpu-limit"), "85%")
        self.assertEqual(argument_after(command, "--qkv-chunk"), "256")
        self.assertEqual(argument_after(command, "--preload-codecs"), "on")
        self.assertEqual(argument_after(command, "--refiner-residency"), "host")
        self.assertEqual(argument_after(command, "--remake"), "on")
        self.assertEqual(normalized["guidance"], "apg:0.5")

    def test_rejects_invalid_p1_p2_values(self) -> None:
        base = {
            "mode": "t2va",
            "prompt": "Validation.",
            "width": 1056,
            "height": 1888,
            "frames": 73,
        }
        for key, value in (
            ("guidance", "bogus"),
            ("spectral", "nope"),
            ("crf", 99),
            ("pix_fmt", "rgb"),
            ("metadata", "weird"),
            ("shift", "bad"),
            ("window_rope", "sideways"),
            ("gpu_limit", "5"),
            ("quant", "dit"),
            ("refiner_residency", "gpu"),
        ):
            with self.assertRaises(ApiError):
                build_render_command({**base, key: value}, self.settings, self.output_dir / "x.mp4")


class ModelScanTests(unittest.TestCase):
    def test_scans_expected_model_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            expected = {
                "checkpoints": [root / "diffusion_models" / "model.safetensors"],
                "loras": [root / "loras" / "style.safetensors"],
                "text_encoders": [root / "text_encoders" / "encoder.safetensors"],
                "vaes": [root / "vae" / "image_vae.safetensors"],
            }
            for files in expected.values():
                for path in files:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"weights")
            (root / "diffusion_models" / "ignore.txt").write_text("not a model", encoding="utf-8")
            result = scan_model_directory(root)
            for category, files in expected.items():
                self.assertEqual([item["name"] for item in result[category]], [files[0].name])

    def test_scans_non_safetensors_extensions(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            files = {
                "diffusion_models": ("base.pt", "checkpoint"),
                "upscale_models": ("upscaler.pth", "upscaler"),
                "model_patches": ("control.gguf", "controlnet"),
            }
            for directory, (name, content) in files.items():
                path = root / directory / name
                path.parent.mkdir(parents=True)
                path.write_bytes(content.encode("ascii"))
            result = scan_model_directory(root)
            self.assertEqual(
                [item["name"] for item in result["checkpoints"]],
                ["base.pt"],
            )
            self.assertEqual(
                [item["name"] for item in result["upscalers"]],
                ["upscaler.pth"],
            )
            self.assertEqual(
                [item["name"] for item in result["controlnet"]],
                ["control.gguf"],
            )

    def test_missing_encoder_blocks_readiness(self) -> None:
        models = {
            "checkpoints": [
                {
                    "valid": True,
                    "path": "base.safetensors",
                    "compatible_modes": ["t2va", "fl2va", "ref2va", "image"],
                }
            ],
            "text_encoders": [],
            "vaes": [
                {"valid": True, "kind": "image"},
                {"valid": True, "kind": "video"},
                {"valid": True, "kind": "audio"},
            ],
            "upscalers": [],
        }
        readiness = compute_model_readiness(models)
        self.assertFalse(readiness["t2va"]["ready"])
        self.assertTrue(any("文本编码器" in reason for reason in readiness["t2va"]["reasons"]))


class PresetTests(unittest.TestCase):
    def test_presets_are_found_next_to_tela_executable(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            executable = root / "bin" / "tela.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"fake")
            presets_dir = root / "presets"
            presets_dir.mkdir()
            (presets_dir / "default.txt").write_text(
                "--sampler euler\n--steps 6\nquality=high\n",
                encoding="utf-8",
            )
            settings = {
                "tela_path": str(executable),
                "models_dir": str(root / "models"),
            }
            presets = parse_presets(settings)
            self.assertEqual([item["name"] for item in presets], ["default"])
            self.assertEqual(presets[0]["values"]["sampler"], "euler")
            self.assertEqual(presets[0]["values"]["steps"], "6")
            self.assertEqual(presets[0]["values"]["quality"], "high")


class JobPipelineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs"
        self.output_dir.mkdir()
        self.fake_tela = self.root / "fake-tela.cmd"
        self.fake_tela.write_text(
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
            "exit /b 0\r\n",
            encoding="ascii",
        )
        self.settings = MemorySettings(
            {
                "tela_path": str(self.fake_tela),
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir),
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
        logs = self.manager.read_logs(job["id"])
        self.assertIn("step 1/2", logs["text"])
        self.assertIn("输出完成", logs["text"])
        self.assertTrue(self.jobs_file.is_file())


if __name__ == "__main__":
    unittest.main()
