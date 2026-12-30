from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.settings import _validate_budget
from webui.engine.render_flags import (
    _parse_controlnet,
    estimate_render_metrics,
)
from webui.server import (
    ApiError,
    SettingsStore,
    build_render_command,
    diagnose_job_error,
)

try:
    from webui.support import argument_after, arguments_after
except ImportError:
    from support import argument_after, arguments_after


class RenderCommandTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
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
            "output_dir": str(self.output_dir.parent),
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

    def test_preset_precedes_schedule_flags_and_keeps_preset_lora(self) -> None:
        presets_dir = self.root / "presets"
        presets_dir.mkdir(exist_ok=True)
        (presets_dir / "four-step.txt").write_text(
            "lora=accel.safetensors:1.0:fold\n"
            "sampler=euler\nsteps=4\ncfg=1.0\nspark=on\n",
            encoding="utf-8",
        )
        payload = {
            "mode": "t2va",
            "prompt": "Preset ordering.",
            "negative_prompt": "",
            "checkpoint": str(self.checkpoint),
            "width": 736,
            "height": 1312,
            "frames": 73,
            "sampler": "lcm",
            "steps": 25,
            "cfg": 1.0,
            "seed": 42,
            "spark": True,
            "preset": "four-step",
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "preset.mp4"
        )
        self.assertEqual(command[command.index("--preset") + 1], "four-step")
        for flag in ("--sampler", "--steps", "--cfg", "--spark"):
            self.assertLess(command.index("--preset"), command.index(flag))
        self.assertNotIn("--lora", command)
        self.assertIn(
            "已选择预设，保留预设内置的 LoRA（不传 --lora none）。",
            normalized["warnings"],
        )

    def test_prequantized_checkpoint_aligns_dit_quant(self) -> None:
        from webui.engine.render_flags import _align_h3_dit_quant

        self.assertEqual(
            _align_h3_dit_quant(["dit=int8", "text=int8"], "x/nvfp4.safetensors"),
            (["dit=nvfp4", "text=int8"], "nvfp4"),
        )
        self.assertEqual(
            _align_h3_dit_quant(["dit=w4a8"], "x/int4.safetensors"),
            (["dit=w4a8"], ""),
        )
        int4_checkpoint = self.root / "minimax-h3-fl2va-int4.safetensors"
        int4_checkpoint.write_bytes(b"int4")
        payload = {
            "mode": "t2va",
            "prompt": "Prequantized INT4 model.",
            "checkpoint": str(int4_checkpoint),
            "text_encoder": str(self.encoder),
            "width": 736,
            "height": 1312,
            "frames": 73,
            "sampler": "euler",
            "steps": 4,
            "cfg": 1.0,
            "seed": -1,
            "quant": ["dit=int8", "text=int8"],
            "loras": [{"path": str(self.lora), "strength": 1.0, "modifier": "fold"}],
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "int4.mp4"
        )
        quants = arguments_after(command, "--quant")
        self.assertIn("dit=w4a8", quants)
        self.assertIn("text=int8", quants)
        self.assertNotIn("dit=int8", quants)
        self.assertTrue(command[command.index("--lora") + 1].endswith(":branch"))
        self.assertTrue(
            any("dit=w4a8" in warning for warning in normalized["warnings"]),
            normalized["warnings"],
        )

    def test_auto_ram_budget_never_caps_and_explicit_is_respected(self) -> None:
        from webui.engine.commands import _effective_ram_budget, resolve_ram_budget
        from webui.engine.memory_guard import GIB, HostMemory

        self.assertEqual(_effective_ram_budget("4gb"), "4gb")
        self.assertEqual(resolve_ram_budget("4gb"), ("4gb", "explicit"))
        healthy = HostMemory(16 * GIB, 8 * GIB, 40 * GIB, 20 * GIB, 2 * GIB, 6 * GIB, None)
        tight = HostMemory(16 * GIB, 1 * GIB, 26 * GIB, 1 * GIB, 2 * GIB, 0, None)
        # Auto never injects a budget even when headroom is tight: a cap would
        # clamp Tela to "budget - own committed memory" and fail final decode.
        with patch("webui.engine.memory_guard.host_memory_snapshot", return_value=healthy):
            self.assertEqual(_effective_ram_budget(""), "")
            self.assertEqual(_effective_ram_budget("auto"), "")
            self.assertEqual(resolve_ram_budget(""), ("", "auto"))
        with patch("webui.engine.memory_guard.host_memory_snapshot", return_value=tight):
            self.assertEqual(_effective_ram_budget(""), "")
            self.assertEqual(_effective_ram_budget("auto"), "")
            self.assertEqual(resolve_ram_budget("auto"), ("", "auto"))

        payload = {
            "mode": "t2va",
            "prompt": "Auto RAM budget.",
            "checkpoint": str(self.checkpoint),
            "width": 736,
            "height": 1312,
            "frames": 73,
            "sampler": "euler",
            "steps": 4,
            "cfg": 1.0,
            "seed": -1,
        }
        with patch("webui.engine.memory_guard.host_memory_snapshot", return_value=tight):
            command, _normalized = build_render_command(
                payload, self.settings, self.output_dir / "ram_tight.mp4"
            )
        self.assertNotIn("--ram-budget", command)
        explicit_settings = dict(self.settings, ram_budget="12gb")
        command, _normalized = build_render_command(
            payload, explicit_settings, self.output_dir / "ram_explicit.mp4"
        )
        self.assertEqual(argument_after(command, "--ram-budget"), "12gb")

    def test_host_ram_error_is_diagnosed_and_ram_budget_defaults_to_auto(self) -> None:
        diagnosis = diagnose_job_error(
            {
                "status": "failed",
                "error": "Tela 退出码：1",
                "error_detail": "needs 0.52 GiB host RAM, but only 0.00 GiB headroom",
            }
        )
        self.assertEqual(diagnosis["code"], "host_ram")
        self.assertIn("一键重试", diagnosis["hint"])
        # New Tela enforces require_host_ram before decode; advice must point at
        # freeing physical RAM / raising VRAM budget, never lowering ram budget.
        self.assertIn("显存预算", diagnosis["hint"])
        self.assertNotIn("调低到", diagnosis["hint"])

        with patch("webui.server.read_json", return_value={"ram_budget": ""}):
            migrated = SettingsStore()
        self.assertEqual(migrated.snapshot()["ram_budget"], "")
        with patch("webui.server.read_json", return_value={}):
            fresh = SettingsStore()
        self.assertEqual(fresh.snapshot()["ram_budget"], "")

    def test_cfg_above_one_requires_negative_prompt(self) -> None:
        base = {
            "mode": "t2va",
            "prompt": "CFG guard.",
            "width": 736,
            "height": 1312,
            "frames": 73,
            "cfg": 1.5,
            "seed": 42,
        }
        with self.assertRaises(ApiError):
            build_render_command(base, self.settings, self.output_dir / "x.mp4")
        command, _ = build_render_command(
            {**base, "negative_prompt": "blur"},
            self.settings,
            self.output_dir / "x.mp4",
        )
        self.assertEqual(argument_after(command, "--cfg"), "1.5")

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
            "shift": "12/3",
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
        self.assertEqual(argument_after(command, "--shift"), "12/3")
        # --steps 与 --knots 互斥：显式 knots 时不再传 --steps
        self.assertNotIn("--steps", command)
        self.assertEqual(
            argument_after(command, "--lora"),
            f"{self.lora.resolve()}:1.5:branch",
        )
        self.assertEqual(normalized["pins"], "f0,none")

    def test_image_mode_uses_auto_image_vae_and_no_audio(self) -> None:
        payload = {
            "mode": "image",
            "prompt": "Still image in 【场景与背景】.",
            "width": 1024,
            "height": 1024,
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "still.png"
        )
        self.assertEqual(argument_after(command, "--image-vae"), "auto")
        self.assertEqual(normalized["audio"], "none")
        self.assertNotIn("--audio", command)
        self.assertNotIn("【", argument_after(command, "--prompt"))
        self.assertNotIn("】", argument_after(command, "--prompt"))
        self.assertEqual(normalized["watermark_text"], "xin")
        self.assertTrue(normalized["watermark"]["applies"])

    def test_watermark_ignores_task_payload_and_follows_global_settings(self) -> None:
        payload = {
            "mode": "image",
            "prompt": "Still image.",
            "width": 1024,
            "height": 1024,
            "watermark_enabled": False,
            "watermark_text": "payload-mark",
            "watermark_image": False,
        }
        _, enabled = build_render_command(
            dict(payload, watermark_enabled=True),
            dict(self.settings, watermark_enabled=True, watermark_text="global-mark"),
            self.output_dir / "still.png",
        )
        self.assertTrue(enabled["watermark"]["applies"])
        self.assertEqual(enabled["watermark_text"], "global-mark")

        _, disabled = build_render_command(
            dict(payload, watermark_enabled=True, watermark_text="payload-mark"),
            dict(self.settings, watermark_enabled=False, watermark_text="global-mark"),
            self.output_dir / "still.png",
        )
        self.assertFalse(disabled["watermark"]["applies"])
        self.assertEqual(disabled["watermark_text"], "global-mark")

    def test_image_default_six_steps_use_builtin_schedule(self) -> None:
        image_checkpoint = self.root / "minimax-h3-image-int4.safetensors"
        image_checkpoint.write_bytes(b"checkpoint")
        payload = {
            "mode": "image",
            "prompt": "Still image.",
            "checkpoint": str(image_checkpoint),
            "sampler": "lcm",
            "steps": 6,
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

    def test_image_custom_steps_override_builtin_schedule(self) -> None:
        image_checkpoint = self.root / "minimax-h3-image-int4.safetensors"
        image_checkpoint.write_bytes(b"checkpoint")
        payload = {
            "mode": "image",
            "prompt": "Still image.",
            "checkpoint": str(image_checkpoint),
            "sampler": "euler",
            "steps": 8,
            "cfg": 1.0,
            "width": 1024,
            "height": 1024,
            "auto_schedule": True,
        }
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "image.png"
        )
        self.assertFalse(normalized["auto_schedule"])
        self.assertEqual(normalized["steps"], 8)
        self.assertEqual(argument_after(command, "--sampler"), "euler")
        self.assertEqual(argument_after(command, "--steps"), "8")

    def test_image_builtin_schedule_can_be_forced(self) -> None:
        image_checkpoint = self.root / "custom-pdd-checkpoint.safetensors"
        image_checkpoint.write_bytes(b"checkpoint")
        payload = {
            "mode": "image",
            "prompt": "Still image.",
            "checkpoint": str(image_checkpoint),
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1.0,
            "width": 1024,
            "height": 1024,
            "knots": "0.3,0.6",
            "shift": "12/3",
            "auto_schedule": True,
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
            "ref_tokens": "codec:0.7",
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
        self.assertEqual(argument_after(command, "--ref-tokens"), "codec:0.7")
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
            # tela 的 --shift 只接受 video/audio 两段数值，单值 vid/aud 会被引擎拒绝
            ("shift", "vid"),
            ("shift", "aud"),
            ("shift", "12"),
            ("window_rope", "sideways"),
            ("gpu_limit", "5"),
            ("quant", "dit"),
            ("refiner_residency", "gpu"),
        ):
            with self.assertRaises(ApiError):
                build_render_command({**base, key: value}, self.settings, self.output_dir / "x.mp4")

    def test_int4_checkpoint_rejects_fold_lora_preset(self) -> None:
        # tela 拒绝在自包含 INT4 checkpoint 上挂 :fold LoRA；Preset 内置的 fold
        # 无法被 WebUI 改写，必须在后端拦截。
        presets_dir = self.root / "presets"
        presets_dir.mkdir(exist_ok=True)
        (presets_dir / "fold-preset.txt").write_text(
            "lora=anyflow2_h3_t2va_33b_4step_bf16.safetensors:1.0:fold\n"
            "sampler=euler\nsteps=4\n",
            encoding="utf-8",
        )
        branch_preset = presets_dir / "branch-preset.txt"
        branch_preset.write_text(
            "lora=anyflow2_h3_t2va_33b_4step_bf16.safetensors:1.0:branch\n",
            encoding="utf-8",
        )
        int4_ckpt = self.root / "minimax-h3-fl2va-int4.safetensors"
        int4_ckpt.write_bytes(b"fake")
        base = {
            "mode": "t2va",
            "prompt": "A shot.",
            "checkpoint": str(int4_ckpt),
            "width": 736,
            "height": 1312,
            "frames": 73,
        }
        # preset 含 fold + INT4 checkpoint -> 拒绝
        with self.assertRaises(ApiError):
            build_render_command(
                {**base, "preset": "fold-preset"},
                self.settings,
                self.output_dir / "x.mp4",
            )
        # preset 含 branch -> 放行（不会触发 fold 冲突）
        cmd, _ = build_render_command(
            {**base, "preset": "branch-preset"},
            self.settings,
            self.output_dir / "x.mp4",
        )
        self.assertIn("--preset", cmd)

    def test_latent_upscaler_command_and_guards(self) -> None:
        latent_dir = self.models_dir / "latent_upscale_models"
        latent_dir.mkdir()
        latent = latent_dir / "upsampler.safetensors"
        latent.write_bytes(b"latent-upscaler")
        base = {
            "mode": "t2va",
            "prompt": "A shot.",
            "checkpoint": str(self.checkpoint),
            "width": 736,
            "height": 1312,
            "frames": 73,
            "sampler": "euler",
            "steps": 8,
        }
        # 6+2=8 步与 steps 匹配；裸文件名解析到 latent_upscale_models/
        command, normalized = build_render_command(
            {**base, "latent_upscaler": "upsampler.safetensors:6+2:size=1472x2624"},
            self.settings,
            self.output_dir / "x.mp4",
        )
        expected = f"{latent.resolve()}:6+2:size=1472x2624"
        self.assertEqual(argument_after(command, "--latent-upscaler"), expected)
        self.assertEqual(normalized["latent_upscaler"], expected)

        # 与像素超分互斥
        with self.assertRaises(ApiError):
            build_render_command(
                {**base, "latent_upscaler": "upsampler.safetensors:6+2", "upscaler": "relayvsr"},
                self.settings,
                self.output_dir / "x.mp4",
            )
        # split 步数必须等于 S1+S2
        with self.assertRaises(ApiError):
            build_render_command(
                {**base, "steps": 4, "latent_upscaler": "upsampler.safetensors:6+2"},
                self.settings,
                self.output_dir / "x.mp4",
            )
        # 与 Spectral 互斥
        with self.assertRaises(ApiError):
            build_render_command(
                {**base, "latent_upscaler": "upsampler.safetensors:6+2", "spectral": "on"},
                self.settings,
                self.output_dir / "x.mp4",
            )
        # 续写必须开启 :soft
        clip = self.root / "prev.mp4"
        clip.write_bytes(b"mp4")
        with self.assertRaises(ApiError):
            build_render_command(
                {**base, "latent_upscaler": "upsampler.safetensors:6+2", "extend_clip": str(clip)},
                self.settings,
                self.output_dir / "x.mp4",
            )
        cmd_soft, _ = build_render_command(
            {
                **base,
                "latent_upscaler": "upsampler.safetensors:6+2",
                "extend_clip": str(clip),
                "extend_soft": True,
            },
            self.settings,
            self.output_dir / "x.mp4",
        )
        self.assertIn("--latent-upscaler", cmd_soft)

    def test_storyboard_persists_per_shot_refs_and_chain(self) -> None:
        payload = {
            "mode": "t2va",
            "prompt": "first shot || second shot",
            "checkpoint": str(self.checkpoint),
            "width": 1280,
            "height": 736,
            "frames": 124,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1,
            "storyboard": [
                {
                    "prompt": "first shot",
                    "seconds": 3,
                    "chain": False,
                    "ref": [str(self.reference)],
                },
                {
                    "prompt": "second shot",
                    "seconds": 5,
                    "chain": True,
                    "seed": 42,
                },
            ],
        }
        output = self.output_dir / "drama.mp4"
        command, normalized = build_render_command(payload, self.settings, output)

        self.assertEqual(
            argument_after(command, "--shots"),
            f"@{output.with_name('drama.storyboard.json')}",
        )
        # Tela 拒绝 --shots 与 --prompt 同时出现（分镜提示词只走 storyboard.json）。
        self.assertNotIn("--prompt", command)
        self.assertIn("--frames", command)
        self.assertEqual(normalized["storyboard"][0]["ref"], [str(self.reference.resolve())])
        self.assertFalse(normalized["storyboard"][0]["chain"])
        self.assertTrue(normalized["storyboard"][1]["chain"])
        self.assertEqual(normalized["storyboard"][1]["seed"], 42)
        storyboard = json.loads(output.with_name("drama.storyboard.json").read_text(encoding="utf-8"))
        self.assertEqual(storyboard["shots"][0]["ref"], [str(self.reference.resolve())])

    def test_storyboard_cfg_guard_uses_per_shot_negative_prompt(self) -> None:
        base = {
            "mode": "t2va",
            "prompt": "shot1 || shot2",
            "checkpoint": str(self.checkpoint),
            "width": 1280,
            "height": 736,
            "frames": 124,
            "sampler": "euler",
            "steps": 25,
            "cfg": 4.5,
        }
        # 每镜自带负向提示词时，顶层 CFG > 1 不应被误杀。
        with_neg = {
            **base,
            "storyboard": [
                {"prompt": "shot1", "seconds": 5, "prompt_neg": "blurry"},
                {"prompt": "shot2", "seconds": 5, "prompt_neg": "blurry"},
            ],
        }
        build_render_command(
            with_neg, self.settings, self.output_dir / "ok.mp4"
        )
        # 某镜缺负向提示词时应拦截。
        missing_neg = {
            **base,
            "storyboard": [
                {"prompt": "shot1", "seconds": 5, "prompt_neg": "blurry"},
                {"prompt": "shot2", "seconds": 5},
            ],
        }
        with self.assertRaises(ApiError):
            build_render_command(
                missing_neg, self.settings, self.output_dir / "bad.mp4"
            )

    def test_storyboard_cfg_guard_ignores_top_level_negative_prompt(self) -> None:
        """--shots never forwards top-level negative_prompt, so it cannot satisfy
        the per-shot CFG > 1.0 requirement."""
        base = {
            "mode": "t2va",
            "prompt": "shot1 || shot2",
            "negative_prompt": "blurry",
            "checkpoint": str(self.checkpoint),
            "width": 1280,
            "height": 736,
            "frames": 240,
            "sampler": "euler",
            "steps": 25,
            "cfg": 4.5,
        }
        missing_neg = {
            **base,
            "storyboard": [
                {"prompt": "shot1", "seconds": 5, "prompt_neg": "blurry"},
                {"prompt": "shot2", "seconds": 5, "cfg": 2.5},
            ],
        }
        with self.assertRaisesRegex(ApiError, "第 2 镜"):
            build_render_command(
                missing_neg, self.settings, self.output_dir / "bad.mp4"
            )
        with_neg = {
            **base,
            "storyboard": [
                {"prompt": "shot1", "seconds": 5, "prompt_neg": "blurry"},
                {"prompt": "shot2", "seconds": 5, "cfg": 2.5, "prompt_neg": "blurry"},
            ],
        }
        build_render_command(
            with_neg, self.settings, self.output_dir / "ok.mp4"
        )

    def test_extension_uses_source_clip_and_anchor_frames(self) -> None:
        source = self.root / "previous.mp4"
        source.write_bytes(b"video")
        payload = {
            "mode": "t2va",
            "prompt": "Continue from the final frame.",
            "checkpoint": str(self.checkpoint),
            "width": 1280,
            "height": 736,
            "frames": 124,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1,
            "extend_clip": str(source),
            "extend_frames": 39,
        }
        command, normalized = build_render_command(
            payload,
            self.settings,
            self.output_dir / "continuation.mp4",
        )

        self.assertEqual(normalized["extend_clip"], str(source.resolve()))
        self.assertEqual(
            argument_after(command, "--extend"),
            f"{source.resolve()}:39",
        )

    def test_latent_extension_accepts_safetensors_and_side(self) -> None:
        latent = self.root / "previous.latent.safetensors"
        latent.write_bytes(b"latent")
        payload = {
            "mode": "t2va",
            "prompt": "Continue from the final frame.",
            "checkpoint": str(self.checkpoint),
            "width": 1280,
            "height": 736,
            "frames": 124,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1,
            "extend_clip": str(latent),
            "extend_frames": 39,
            "extend_at": 5,
            "extend_side": "tail",
            "extend_soft": True,
        }
        command, normalized = build_render_command(
            payload,
            self.settings,
            self.output_dir / "continuation.mp4",
        )

        self.assertEqual(normalized["extend_clip"], str(latent.resolve()))
        self.assertEqual(normalized["extend_side"], "tail")
        self.assertEqual(
            argument_after(command, "--extend"),
            f"{latent.resolve()}:39:at=5:tail:soft",
        )

        with self.assertRaises(ApiError):
            build_render_command(
                {**payload, "extend_side": "middle"},
                self.settings,
                self.output_dir / "continuation.mp4",
            )



class ExtraArgsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.checkpoint = self.root / "checkpoint.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _payload(self, **overrides: object) -> dict[str, object]:
        payload: dict[str, object] = {
            "mode": "t2va",
            "prompt": "A calm tracking shot.",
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
        }
        payload.update(overrides)
        return payload

    def test_extra_args_appended_before_output(self) -> None:
        command, normalized = build_render_command(
            self._payload(extra_args="--spark-tau 0.8 --video-preset p4"),
            self.settings,
            self.output_dir / "extra.mp4",
        )
        self.assertEqual(
            normalized["extra_args"], ["--spark-tau", "0.8", "--video-preset", "p4"]
        )
        self.assertEqual(argument_after(command, "--spark-tau"), "0.8")
        self.assertEqual(argument_after(command, "--video-preset"), "p4")
        self.assertLess(command.index("--spark-tau"), command.index("-o"))

    def test_extra_args_rejects_core_flags(self) -> None:
        for bad in (
            "--checkpoint other.safetensors",
            "-o other.mp4",
            "--models other",
            "--device 1",
            "--help",
            "--prompt override",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ApiError):
                    build_render_command(
                        self._payload(extra_args=bad),
                        self.settings,
                        self.output_dir / "bad.mp4",
                    )

    def test_extra_args_rejects_steps_knots_conflict(self) -> None:
        with self.assertRaises(ApiError):
            build_render_command(
                self._payload(extra_args="--knots 0.3,0.6"),
                self.settings,
                self.output_dir / "conflict.mp4",
            )

    def test_extra_args_warns_on_duplicate_and_unknown(self) -> None:
        caps = {"probed": True, "flags": ["--device", "--checkpoint", "--crf", "--spark-tau"]}
        command, normalized = build_render_command(
            self._payload(crf=18, extra_args="--crf 20 --mystery-flag 1"),
            self.settings,
            self.output_dir / "warn.mp4",
            capabilities=caps,
        )
        self.assertEqual(arguments_after(command, "--crf"), ["18", "20"])
        self.assertEqual(argument_after(command, "--mystery-flag"), "1")
        joined = " ".join(normalized["warnings"])
        self.assertIn("额外参数 --crf 与界面设置重复", joined)
        self.assertIn("--mystery-flag 不在当前 Tela 参数表中", joined)

    def test_extra_args_parses_quotes_and_rejects_unbalanced(self) -> None:
        command, _ = build_render_command(
            self._payload(extra_args='--name "my clip"'),
            self.settings,
            self.output_dir / "quoted.mp4",
        )
        self.assertEqual(argument_after(command, "--name"), "my clip")
        with self.assertRaises(ApiError):
            build_render_command(
                self._payload(extra_args='--name "oops'),
                self.settings,
                self.output_dir / "broken.mp4",
            )

    def test_declarative_flags_render_in_order(self) -> None:
        payload = self._payload(
            pins="f0",
            keyframe_until="0.5",
            guidance="apg:0.5",
            spectral="speed",
            quant=["dit=int8", "text=int8"],
            dials=["style:1.0"],
            crf=18,
            metadata="none",
            video_codec="libx264",
            cuda_graph="on",
            gpu_limit="85",
            refiner_residency="host",
        )
        command, _ = build_render_command(
            payload, self.settings, self.output_dir / "flags.mp4"
        )
        self.assertEqual(argument_after(command, "--pins"), "f0")
        self.assertEqual(argument_after(command, "--keyframe-until"), "0.5")
        self.assertEqual(argument_after(command, "--guidance"), "apg:0.5")
        self.assertEqual(argument_after(command, "--spectral"), "speed")
        self.assertEqual(arguments_after(command, "--quant"), ["dit=int8", "text=int8"])
        self.assertEqual(argument_after(command, "--crf"), "18")
        self.assertEqual(argument_after(command, "--metadata"), "none")
        self.assertEqual(argument_after(command, "--gpu-limit"), "85")
        self.assertEqual(argument_after(command, "--refiner-residency"), "host")
        self.assertLess(command.index("--quant"), command.index("--guidance"))
        self.assertEqual(command[-2], "-o")



class EngineParamsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.checkpoint = self.root / "checkpoint.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        self.reference = self.root / "reference.png"
        self.reference.write_bytes(b"png")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _payload(self, **overrides: object) -> dict[str, object]:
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

    def test_video_preset_and_preview_modes(self) -> None:
        payload = self._payload(
            video_codec="h264_nvenc", video_preset="p4", preview="off"
        )
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "preset.mp4"
        )
        self.assertEqual(argument_after(command, "--video-preset"), "p4")
        self.assertEqual(argument_after(command, "--preview"), "off")
        self.assertEqual(normalized["video_preset"], "p4")
        self.assertEqual(normalized["preview"], "off")
        self.assertIn("已关闭采样预览", " ".join(normalized["warnings"]))

        with self.assertRaises(ApiError):
            build_render_command(
                self._payload(video_preset="nope"),
                self.settings,
                self.output_dir / "bad-preset.mp4",
            )
        with self.assertRaises(ApiError):
            build_render_command(
                self._payload(preview="nope"),
                self.settings,
                self.output_dir / "bad-preview.mp4",
            )

    def test_preview_defaults_to_on(self) -> None:
        command, normalized = build_render_command(
            self._payload(), self.settings, self.output_dir / "default.mp4"
        )
        self.assertEqual(argument_after(command, "--preview"), "on")
        self.assertEqual(normalized["preview"], "")

    def test_remake_requires_character_workflow_and_emits_flag(self) -> None:
        with self.assertRaises(ApiError):
            build_render_command(
                self._payload(remake="on"),
                self.settings,
                self.output_dir / "remake-bad.mp4",
            )

        swap_checkpoint = self.root / "singularity_ref2va_int8.safetensors"
        swap_checkpoint.write_bytes(b"ckpt")
        video_ref = self.root / "guide.mp4"
        video_ref.write_bytes(b"mp4")
        payload = self._payload(
            mode="ref2va",
            workflow="character",
            checkpoint=str(swap_checkpoint),
            remake="on",
            pins="f0",
            keyframe_until="0.5",
            quant=["dit=int8"],
            prompt="<Subject 1> swaps identity. <Picture 1> is the person.",
            refs=[
                {"path": str(video_ref), "kind": "video"},
                {"path": str(self.reference), "kind": "image"},
            ],
        )
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "remake.mp4"
        )
        self.assertEqual(argument_after(command, "--remake"), "on")
        self.assertEqual(argument_after(command, "--pins"), "f0")
        self.assertEqual(argument_after(command, "--keyframe-until"), "0.5")
        self.assertEqual(normalized["remake"], "on")
        self.assertLess(command.index("--remake"), command.index("--quant"))

    def test_explicit_vae_paths_precede_quant(self) -> None:
        vae = self.root / "video_vae.safetensors"
        vae.write_bytes(b"vae")
        audio_vae = self.root / "audio_vae.safetensors"
        audio_vae.write_bytes(b"audio")
        payload = self._payload(
            video_vae=str(vae),
            video_vae_decode=str(vae),
            audio_vae=str(audio_vae),
            quant=["vae-video-dec=fp16", "dit=int8"],
        )
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "vae.mp4"
        )
        self.assertEqual(argument_after(command, "--video-vae"), str(vae.resolve()))
        self.assertEqual(argument_after(command, "--audio-vae"), str(audio_vae.resolve()))
        self.assertEqual(
            argument_after(command, "--video-vae-decode"), str(vae.resolve())
        )
        self.assertLess(command.index("--video-vae"), command.index("--quant"))
        self.assertLess(command.index("--video-vae-decode"), command.index("--quant"))
        self.assertLess(command.index("--audio-vae"), command.index("--quant"))
        self.assertEqual(normalized["video_vae"], str(vae.resolve()))

        with self.assertRaises(ApiError):
            build_render_command(
                self._payload(video_vae=str(self.root / "missing.safetensors")),
                self.settings,
                self.output_dir / "bad-vae.mp4",
            )

    def test_ref_tokens_codec_auto_mounts_codecopsd_lora(self) -> None:
        loras_dir = self.models_dir / "loras"
        loras_dir.mkdir()
        codec = loras_dir / "codecopsd_minimax_h3_ref2va.safetensors"
        codec.write_bytes(b"lora")
        payload = self._payload(
            mode="ref2va",
            workflow="reference",
            ref_tokens="codec",
            refs=[{"path": str(self.reference), "kind": "image"}],
        )
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "codec.mp4"
        )
        self.assertEqual(argument_after(command, "--ref-tokens"), "codec")
        self.assertEqual(
            arguments_after(command, "--lora"), [f"{codec.resolve()}:1:ref"]
        )
        self.assertIn("已自动挂载", " ".join(normalized["warnings"]))

    def test_ref_tokens_codec_without_lora_warns(self) -> None:
        payload = self._payload(
            mode="ref2va",
            workflow="reference",
            ref_tokens="codec",
            refs=[{"path": str(self.reference), "kind": "image"}],
        )
        _, normalized = build_render_command(
            payload, self.settings, self.output_dir / "codec-missing.mp4"
        )
        self.assertIn("未找到 CodecOPSD LoRA", " ".join(normalized["warnings"]))
