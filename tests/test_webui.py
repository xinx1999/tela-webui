from __future__ import annotations

import hashlib
import json
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from webui.ai_prompts import (
    _ai_models_endpoint,
    _extract_ai_models,
    ai_output_language_ok,
    ai_prompt_invalid_retention_words,
    ai_prompt_schema,
    ai_prompt_segment_count,
    has_bare_ai_prompt_separator,
    parse_ai_prompt_sections,
    split_ai_prompt_beats,
)
from webui.core import H3_BASIC_SECTIONS, H3_PROMPT_MAX_CHARS, H3_REFERENCE_SECTIONS
from webui.media import _find_watermark_font, build_watermark_filter
from webui.models import scan_model_directory
from webui.render_flags import (
    _parse_controlnet,
    _parse_watermark_options,
    estimate_render_metrics,
    strip_prompt_placeholder_labels,
)
from webui.server import (
    App,
    ApiError,
    DramaProjectStore,
    DramaSeriesStore,
    JobManager,
    SettingsStore,
    _ai_settings_from_payload,
    ai_generate_allows_segments,
    ai_prompt_section_names,
    ai_prompt_validation_issues,
    apply_watermark_to_file,
    build_ai_prompt_messages,
    build_render_command,
    build_upscale_command,
    precheck_upscale_payload,
    preview_render_command,
    collect_drama_job_ids,
    clean_ai_prompt,
    diagnose_job_error,
    extract_video_frame,
    normalize_explicit_ai_segments,
    parse_presets,
    precheck_render_payload,
    requested_ai_segment_count,
)
from webui.settings import _validate_budget
from webui.model_files import compute_model_readiness
from webui.engine_upgrade import check_latest, select_windows_asset
from webui import engine_upgrade, tela_pull
from webui.tela_caps import (
    derive_capabilities,
    parse_version,
    supports_capability,
    supports_flag,
    version_at_least,
)


FFMPEG = shutil.which("ffmpeg")
WATERMARK_FONT = _find_watermark_font()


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
        from webui.render_flags import _align_h3_dit_quant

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

    def test_auto_ram_budget_resolves_to_conservative_value(self) -> None:
        from webui.commands import _effective_ram_budget

        self.assertEqual(_effective_ram_budget("4gb"), "4gb")
        with patch("webui.commands._physical_memory_gb", return_value=15.73):
            self.assertEqual(_effective_ram_budget(""), "8gb")
            self.assertEqual(_effective_ram_budget("auto"), "8gb")
        with patch("webui.commands._physical_memory_gb", return_value=31.8):
            self.assertEqual(_effective_ram_budget(""), "24gb")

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
        with patch("webui.commands._physical_memory_gb", return_value=15.73):
            command, _normalized = build_render_command(
                payload, self.settings, self.output_dir / "ram.mp4"
            )
        self.assertEqual(argument_after(command, "--ram-budget"), "8gb")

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
        self.assertIn("调低", diagnosis["hint"])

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
            "watermark_image": False,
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
        self.assertFalse(normalized["watermark"]["applies"])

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


class AiStoryboardTests(unittest.TestCase):
    def test_extract_json_array_tolerates_code_fence(self) -> None:
        from webui.server import _extract_json_array

        self.assertEqual(_extract_json_array('```json\n[{"prompt":"a"}]\n```'), [{"prompt": "a"}])
        self.assertEqual(_extract_json_array('前置说明\n[{"prompt":"a"}]\n后置'), [{"prompt": "a"}])
        with self.assertRaises(Exception):
            _extract_json_array("没有数组")

    def test_normalize_ai_storyboard_maps_names_and_fields(self) -> None:
        from webui.server import _normalize_ai_storyboard

        characters = [{"id": "character-ling", "name": "凌霜"}, {"id": "character-su", "name": "苏屿"}]
        scenes = [{"id": "scene-office", "name": "顶层办公室"}]
        raw = [
            {
                "prompt": "她蹲下与他平视",
                "dialogue": "胆子不小",
                "characters": ["凌霜", "苏屿"],
                "scene": "顶层办公室",
                "seconds": 6,
            },
            {
                "画面": "电梯门合拢",
                "台词": "别让我等",
                "角色": "凌霜",
                "场景": "办公室",
                "时长": 30,
            },
        ]
        shots = _normalize_ai_storyboard(raw, characters, scenes, max_shots=5)
        self.assertEqual(len(shots), 2)
        self.assertEqual(shots[0]["character_ids"], ["character-ling", "character-su"])
        self.assertEqual(shots[0]["scene_id"], "scene-office")
        self.assertIn("胆子不小", shots[0]["prompt"])
        self.assertEqual(shots[1]["character_ids"], ["character-ling"])
        self.assertEqual(shots[1]["scene_id"], "scene-office")
        self.assertEqual(shots[1]["seconds"], 15.0)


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

    def test_probe_gpus_stops_after_first_missing_device(self) -> None:
        from webui.models import ModelInspector

        inspector = ModelInspector(MemorySettings({"models_dir": "", "tela_path": "", "offline": True}))
        probed: list[int] = []

        def fake_doctor(tela, settings, device_index=None):
            probed.append(int(device_index or 0))
            return {
                "gpu": {
                    "ok": int(device_index or 0) == 0,
                    "name": "GPU-0",
                    "vram_total_mb": 8192,
                    "vram_free_mb": 4096,
                }
            }

        with patch("webui.models.run_doctor_json", side_effect=fake_doctor):
            devices = inspector._probe_gpus(
                Path("tela.exe"),
                {"models_dir": "", "output_dir": "", "offline": True},
                {"gpu": {"ok": True, "name": "GPU-0", "vram_total_mb": 8192, "vram_free_mb": 4096}},
            )
        self.assertEqual(len(devices), 1)
        self.assertEqual(probed, [1])

        probed.clear()

        def two_gpu_doctor(tela, settings, device_index=None):
            probed.append(int(device_index or 0))
            index = int(device_index or 0)
            return {
                "gpu": {
                    "ok": index in {0, 1},
                    "name": f"GPU-{index}",
                    "vram_total_mb": 8192,
                    "vram_free_mb": 4096,
                }
            }

        with patch("webui.models.run_doctor_json", side_effect=two_gpu_doctor):
            devices = inspector._probe_gpus(
                Path("tela.exe"),
                {"models_dir": "", "output_dir": "", "offline": True},
                {"gpu": {"ok": True, "name": "GPU-0", "vram_total_mb": 8192, "vram_free_mb": 4096}},
            )
        self.assertEqual([entry["index"] for entry in devices], [0, 1])
        self.assertEqual(probed, [1, 2])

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


class AIPromptTests(unittest.TestCase):
    BASIC_PROMPT = (
        "integrated_multimodal_description: [Shot 1] A cat sits by a rainy window.\n\n"
        "overall_soundscape: Steady rain and soft room tone.\n\n"
        "non_diegetic_music: N/A"
    )
    REFERENCE_PROMPT = (
        "subject_definitions:\n"
        "<Picture 1> is a cat with grey fur.\n\n"
        "summary:\n"
        "[reference generation] The cat from <Picture 1> sits by a window.\n\n"
        "retention_analysis:\n"
        "<Subject 1> (throughout [Shot 1]): fur pattern and eye color "
        "fully_preserved from <Picture 1>.\n\n"
        "detailed_description:\n"
        "[Shot 1] The cat watches rain slide down the glass.\n\n"
        "overall_soundscape: Steady rain and soft room tone.\n\n"
        "non_diegetic_music: N/A"
    )

    def test_generate_prompt_uses_requested_language(self) -> None:
        chinese = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "雨夜街头，女孩撑伞回头",
                "language": "zh",
                "workflow": "text",
                "context": {"aspect": "16:9", "frames": 124, "audio": "generate"},
            }
        )
        english = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "A woman turns under a transparent umbrella",
                "language": "en",
                "workflow": "text",
            }
        )
        self.assertIn("简体中文", chinese[0]["content"])
        self.assertIn("English", english[0]["content"])
        self.assertIn("<d>[Chinese]...", chinese[0]["content"])
        self.assertIn("<d>[English]...", english[0]["content"])
        self.assertIn("雨夜街头", chinese[1]["content"])
        self.assertIn("16:9", chinese[1]["content"])

    def test_generate_prompt_honors_requested_segment_count(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "请严格用 || 分成两个镜头：街头回头，推门进店",
                "language": "zh",
                "workflow": "text",
            }
        )
        self.assertIn("恰好 2 个非空分段", messages[0]["content"])
        self.assertIn("只能使用 || 分隔", messages[0]["content"])
        self.assertEqual(requested_ai_segment_count("分成两个镜头"), 2)
        self.assertEqual(requested_ai_segment_count("please use 3 segments"), 3)
        self.assertIsNone(requested_ai_segment_count("一个连续长镜头"))

    def test_ai_prompt_language_and_segment_normalization(self) -> None:
        self.assertTrue(ai_output_language_ok("A cinematic street shot.", "en"))
        self.assertFalse(ai_output_language_ok("一条电影感街头镜头。", "en"))
        self.assertTrue(
            ai_output_language_ok(
                'Keep the line <d>[Chinese]我知道了</d> unchanged.',
                "en",
            )
        )
        self.assertTrue(ai_output_language_ok("一条电影感街头镜头。", "zh"))
        self.assertFalse(ai_output_language_ok("A cinematic street shot.", "zh"))
        self.assertEqual(ai_prompt_segment_count("first || second"), 2)
        self.assertEqual(
            normalize_explicit_ai_segments("first shot\n\nsecond shot", 2),
            "first shot || second shot",
        )
        self.assertEqual(
            normalize_explicit_ai_segments("first shot || second shot", 2),
            "first shot || second shot",
        )

    def test_ai_prompt_messages_enforce_h3_rules_and_prompt_limit(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "Rainy street",
                "language": "en",
                "workflow": "text",
            }
        )
        system = messages[0]["content"]
        for keyword in (
            "integrated_multimodal_description",
            "subject_definitions",
            "retention_analysis",
            "fully_preserved",
            "partially_preserved",
            "attribute_transfer",
            "weak_reference",
            "fully_copy",
            "7000",
            "00:06.000",
            "[Segment N]",
            "前后必须有空格或换行",
        ):
            self.assertIn(keyword, system)
        with self.assertRaises(ApiError) as context:
            build_ai_prompt_messages(
                {
                    "mode": "optimize",
                    "prompt": "a" * (H3_PROMPT_MAX_CHARS + 1),
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertIn("7000", context.exception.message)

    def test_ai_output_language_strips_all_dialogue_tags(self) -> None:
        self.assertTrue(
            ai_output_language_ok("A shot. <d>[Chinese]你好</d>", "en")
        )
        self.assertTrue(
            ai_output_language_ok("A shot. <d>[Japanese]こんにちは</d>", "en")
        )
        self.assertFalse(
            ai_output_language_ok("A shot. <d>[Chinese]你好</d>", "zh")
        )
        self.assertTrue(
            ai_output_language_ok("一条镜头。<d>[English]hello</d>", "zh")
        )
        self.assertTrue(
            ai_output_language_ok("一条镜头。<d>[Chinese]你好</d>", "zh")
        )

    def test_ai_prompt_segment_semantics_require_surrounding_whitespace(self) -> None:
        self.assertEqual(ai_prompt_segment_count("first || second"), 2)
        self.assertEqual(ai_prompt_segment_count("first||second"), 1)
        self.assertEqual(ai_prompt_segment_count("first\n||\nsecond"), 2)
        self.assertEqual(
            split_ai_prompt_beats("a || b || c"),
            ["a", "b", "c"],
        )
        self.assertTrue(has_bare_ai_prompt_separator("a||b"))
        self.assertTrue(has_bare_ai_prompt_separator("a ||b"))
        self.assertFalse(has_bare_ai_prompt_separator("a || b"))
        self.assertTrue(ai_generate_allows_segments("分成两个镜头"))
        self.assertTrue(ai_generate_allows_segments("please use 3 shots"))
        self.assertFalse(ai_generate_allows_segments("雨夜街头女孩撑伞"))
        self.assertEqual(
            ai_prompt_segment_count(
                self.BASIC_PROMPT + "||" + self.BASIC_PROMPT
            ),
            1,
        )

    def test_ai_prompt_structure_accepts_basic_reference_and_fullwidth_colons(
        self,
    ) -> None:
        self.assertEqual(
            parse_ai_prompt_sections(self.BASIC_PROMPT)[0][0],
            "integrated_multimodal_description",
        )
        self.assertEqual(ai_prompt_schema(self.BASIC_PROMPT), H3_BASIC_SECTIONS)
        self.assertEqual(
            ai_prompt_schema(self.REFERENCE_PROMPT),
            H3_REFERENCE_SECTIONS,
        )
        self.assertIsNone(ai_prompt_schema("plain prose"))
        self.assertEqual(
            ai_prompt_section_names(self.REFERENCE_PROMPT),
            list(H3_REFERENCE_SECTIONS),
        )
        self.assertEqual(
            ai_prompt_validation_issues(self.BASIC_PROMPT, language="en"),
            [],
        )
        self.assertEqual(
            ai_prompt_validation_issues(self.REFERENCE_PROMPT, language="en"),
            [],
        )
        fullwidth = self.BASIC_PROMPT.replace(": ", "：")
        self.assertEqual(
            ai_prompt_validation_issues(fullwidth, language="en"),
            [],
        )
        self.assertEqual(
            ai_prompt_schema(self.REFERENCE_PROMPT.replace(": ", "：")),
            H3_REFERENCE_SECTIONS,
        )

    def test_ai_prompt_structure_reports_missing_duplicate_order_and_empty_fields(
        self,
    ) -> None:
        missing = (
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "non_diegetic_music: N/A"
        )
        missing_issues = ai_prompt_validation_issues(missing, language="en")
        self.assertTrue(
            any(
                "缺少字段" in item and "overall_soundscape" in item
                for item in missing_issues
            )
        )
        duplicate_issues = ai_prompt_validation_issues(
            self.BASIC_PROMPT + "\n\noverall_soundscape: Rain again.",
            language="en",
        )
        self.assertTrue(
            any(
                "字段重复" in item and "overall_soundscape" in item
                for item in duplicate_issues
            )
        )
        order = (
            "overall_soundscape: Rain.\n\n"
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "non_diegetic_music: N/A"
        )
        order_issues = ai_prompt_validation_issues(order, language="en")
        self.assertTrue(any("字段顺序错误" in item for item in order_issues))
        empty = self.BASIC_PROMPT.replace(
            "overall_soundscape: Steady rain and soft room tone.",
            "overall_soundscape:   ",
        )
        empty_issues = ai_prompt_validation_issues(empty, language="en")
        self.assertTrue(
            any(
                "字段内容为空" in item and "overall_soundscape" in item
                for item in empty_issues
            )
        )
        plain = ai_prompt_validation_issues(
            "A cat sits by a window.",
            language="en",
        )
        self.assertTrue(any("缺少 MiniMax H3 字段" in item for item in plain))
        multi_beat = self.BASIC_PROMPT + " || " + self.BASIC_PROMPT
        self.assertEqual(
            ai_prompt_validation_issues(
                multi_beat,
                language="en",
                mode="generate",
            ),
            [],
        )
        mixed_beats = self.BASIC_PROMPT + " || " + self.REFERENCE_PROMPT
        mixed_issues = ai_prompt_validation_issues(
            mixed_beats,
            language="en",
            mode="generate",
        )
        self.assertTrue(
            any("各分段的字段结构必须一致" in item for item in mixed_issues)
        )

    def test_ai_prompt_timeline_and_shot_numbering_validation(self) -> None:
        zh_reference = (
            "subject_definitions:\n<Picture 1> 是一只灰猫。\n\n"
            "summary:\n[reference generation] 让 <Picture 1> 的猫坐在窗边。\n\n"
            "retention_analysis:\n"
            "<Subject 1>（贯穿 [Shot 1]）：毛色 fully_preserved from <Picture 1>。\n\n"
            "detailed_description:\n[Shot 1] 猫看着窗外的雨。\n\n"
            "overall_soundscape: 雨声。\n\n"
            "non_diegetic_music: N/A"
        )
        self.assertEqual(
            ai_prompt_validation_issues(zh_reference, language="zh"),
            [],
        )
        timeline = self.REFERENCE_PROMPT.replace(
            "[Shot 1] The cat watches rain slide down the glass.",
            "[Shot 1] The cat watches rain slide down the glass.\n"
            "[Shot 2] At 00:04.000, the cat jumps onto the sill.\n"
            "[Shot 3] At 00:08.500, the cat settles down.",
        )
        self.assertEqual(
            ai_prompt_validation_issues(timeline, language="en"),
            [],
        )
        duplicate = timeline.replace(
            "[Shot 3] At 00:08.500",
            "[Shot 2] At 00:08.500",
        )
        self.assertTrue(
            any(
                "[Shot N] 编号重复" in item
                for item in ai_prompt_validation_issues(
                    duplicate,
                    language="en",
                )
            )
        )
        backwards = timeline.replace(
            "[Shot 3] At 00:08.500",
            "[Shot 3] At 00:04.000",
        )
        self.assertTrue(
            any(
                "时间轴重叠或未递增" in item
                for item in ai_prompt_validation_issues(
                    backwards,
                    language="en",
                )
            )
        )
        not_zero = timeline.replace(
            "[Shot 1] The cat watches rain slide down the glass.",
            "[Shot 1] At 00:02.000, the cat watches rain slide down the glass.",
        )
        self.assertTrue(
            any(
                "时间轴必须从 00:00.000 开始" in item
                for item in ai_prompt_validation_issues(
                    not_zero,
                    language="en",
                )
            )
        )
        ranges = self.BASIC_PROMPT.replace(
            "[Shot 1] A cat sits by a rainy window.",
            "[Shot 1] 00:00.000-00:04.000, a cat sits by a rainy window. "
            "00:04.000-00:08.000, the cat jumps down.",
        )
        self.assertEqual(
            ai_prompt_validation_issues(ranges, language="en"),
            [],
        )
        overlap = ranges.replace(
            "00:04.000-00:08.000",
            "00:03.000-00:08.000",
        )
        self.assertTrue(
            any(
                "时间码区间重叠" in item
                for item in ai_prompt_validation_issues(
                    overlap,
                    language="en",
                )
            )
        )
        gap = ranges.replace(
            "00:04.000-00:08.000",
            "00:05.000-00:08.000",
        )
        self.assertTrue(
            any(
                "时间码区间不连续" in item
                for item in ai_prompt_validation_issues(gap, language="en")
            )
        )
        segments = self.BASIC_PROMPT.replace(
            "[Shot 1] A cat sits by a rainy window.",
            "[Segment 1] A cat sits by a rainy window.\n"
            "[Segment 2] At 00:04.000, the cat jumps down.",
        )
        self.assertEqual(
            ai_prompt_validation_issues(segments, language="en"),
            [],
        )
        segment_duplicate = segments.replace(
            "[Segment 2]",
            "[Segment 1]",
        )
        self.assertTrue(
            any(
                "[Segment N] 编号重复" in item
                for item in ai_prompt_validation_issues(
                    segment_duplicate,
                    language="en",
                )
            )
        )

    def test_ai_prompt_rejects_nonstandard_retention_and_bare_separator(
        self,
    ) -> None:
        self.assertEqual(
            ai_prompt_invalid_retention_words(
                "fully_preserved partially_preserved attribute_transfer weak_reference"
            ),
            [],
        )
        bad = self.BASIC_PROMPT.replace(
            "overall_soundscape: Steady rain and soft room tone.",
            "overall_soundscape: <Audio 1> original rain fully_copy from <Audio 1>.",
        )
        retention_issues = ai_prompt_validation_issues(bad, language="en")
        self.assertTrue(
            any(
                "fully_copy" in item and "非标准保留词" in item
                for item in retention_issues
            )
        )
        bare = self.BASIC_PROMPT.replace(
            "[Shot 1] A cat sits by a rainy window.",
            "[Shot 1] A cat sits||then jumps.",
        )
        bare_issues = ai_prompt_validation_issues(bare, language="en")
        self.assertTrue(
            any("前后必须有空格或换行" in item for item in bare_issues)
        )
        self.assertEqual(normalize_explicit_ai_segments("a||b", 2), "a||b")

    @staticmethod
    def make_ai_prompt_app() -> App:
        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        return app

    def test_ai_prompt_retries_structure_failure_once(self) -> None:
        missing = (
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "non_diegetic_music: N/A"
        )
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[
                (missing, {}, "stop"),
                (self.BASIC_PROMPT, {}, "stop"),
            ],
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "optimize",
                    "prompt": self.BASIC_PROMPT,
                    "instruction": "",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], self.BASIC_PROMPT)
        self.assertEqual(chat.call_count, 2)
        retry_messages = chat.call_args_list[1].args[1]
        self.assertIn("缺少字段", retry_messages[-1]["content"])
        self.assertIn("overall_soundscape", retry_messages[-1]["content"])

    def test_ai_prompt_raises_502_after_two_invalid_outputs(self) -> None:
        bad = self.BASIC_PROMPT.replace(
            "overall_soundscape: Steady rain and soft room tone.",
            "overall_soundscape: fully_copy rain.",
        )
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            return_value=(bad, {}, "stop"),
        ) as chat:
            with self.assertRaises(ApiError) as context:
                app.ai_prompt(
                    {
                        "mode": "optimize",
                        "prompt": self.BASIC_PROMPT,
                        "instruction": "",
                        "language": "en",
                        "workflow": "text",
                    }
                )
        self.assertEqual(context.exception.status, 502)
        self.assertIn("fully_copy", context.exception.message)
        self.assertEqual(chat.call_count, 2)

    def test_ai_prompt_rejects_overlong_output_after_retry(self) -> None:
        long_prompt = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "A cat sits by a rainy window. " + ("rain " * 1400),
        )
        self.assertGreater(len(long_prompt), H3_PROMPT_MAX_CHARS)
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            return_value=(long_prompt, {}, "stop"),
        ) as chat:
            with self.assertRaises(ApiError) as context:
                app.ai_prompt(
                    {
                        "mode": "generate",
                        "instruction": "Rainy window",
                        "language": "en",
                        "workflow": "text",
                    }
                )
        self.assertEqual(context.exception.status, 502)
        self.assertIn("7000", context.exception.message)
        self.assertEqual(chat.call_count, 2)

    def test_ai_prompt_generate_segment_handling(self) -> None:
        with_pipe = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "A cat sits by a window || then jumps down.",
        )
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            return_value=(with_pipe, {}, "stop"),
        ):
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "A quiet rainy window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertNotIn("||", result["prompt"])
        self.assertIn(
            "A cat sits by a window\n\nthen jumps down.",
            result["prompt"],
        )
        self.assertEqual(
            ai_prompt_validation_issues(result["prompt"], language="en"),
            [],
        )
        two_beats = self.BASIC_PROMPT + " || " + self.BASIC_PROMPT
        with patch(
            "webui.server.call_ai_chat",
            return_value=(two_beats, {}, "stop"),
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "please use 2 segments for a cat by a window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], two_beats)
        self.assertEqual(chat.call_count, 1)

    def test_ai_prompt_retries_bare_separator_in_generated_segments(self) -> None:
        bare = self.BASIC_PROMPT + "||" + self.BASIC_PROMPT
        spaced = self.BASIC_PROMPT + " || " + self.BASIC_PROMPT
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[(bare, {}, "stop"), (spaced, {}, "stop")],
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "please use 2 segments for a cat by a window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], spaced)
        self.assertEqual(chat.call_count, 2)
        self.assertIn("||", chat.call_args_list[1].args[1][-1]["content"])

    def test_ai_models_helpers_normalize_standard_responses(self) -> None:
        self.assertEqual(
            _ai_models_endpoint("http://127.0.0.1:3425/v1"),
            "http://127.0.0.1:3425/v1/models",
        )
        self.assertEqual(
            _ai_models_endpoint("http://127.0.0.1:3425/v1/chat/completions"),
            "http://127.0.0.1:3425/v1/models",
        )
        models = _extract_ai_models(
            {
                "data": [
                    {"id": "group/ds", "owned_by": "gateway"},
                    {"id": "group/ds"},
                    {"name": "auto/glm"},
                    "plain/model",
                ]
            }
        )
        self.assertEqual(
            models,
            [
                {"id": "auto/glm", "owned_by": ""},
                {"id": "group/ds", "owned_by": "gateway"},
                {"id": "plain/model", "owned_by": ""},
            ],
        )

    def test_optimize_requires_existing_prompt(self) -> None:
        with self.assertRaises(ApiError):
            build_ai_prompt_messages(
                {
                    "mode": "optimize",
                    "prompt": "",
                    "language": "zh",
                }
            )
        messages = build_ai_prompt_messages(
            {
                "mode": "optimize",
                "prompt": "女孩回头看向镜头。",
                "instruction": "补全光线和环境声",
                "language": "zh",
            }
        )
        self.assertIn("女孩回头看向镜头", messages[1]["content"])
        self.assertIn("补全光线和环境声", messages[1]["content"])

    def test_clean_ai_prompt_removes_fence_and_prefix(self) -> None:
        self.assertEqual(clean_ai_prompt("```\n提示词：测试内容\n```"), "测试内容")
        self.assertEqual(clean_ai_prompt('"A cinematic shot."'), "A cinematic shot.")

    def test_ai_settings_normalize_base_url_and_aliases(self) -> None:
        settings = _ai_settings_from_payload(
            {
                "base_url": "127.0.0.1:3425/v1/",
                "api_key": "sk-test",
                "model": "group/ds",
            }
        )
        self.assertEqual(settings["ai_base_url"], "http://127.0.0.1:3425/v1")
        self.assertEqual(settings["ai_api_key"], "sk-test")
        self.assertEqual(settings["ai_model"], "group/ds")
        with self.assertRaises(ApiError):
            SettingsStore._normalize_ai_base_url("ftp://example.com")


class PromptTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not shutil.which("node"):
            raise unittest.SkipTest("node is required for template tests")
        cls.root = Path(__file__).resolve().parents[1]
        cls.script = r"""
import fs from "node:fs";
import { WORKFLOW_PROMPT_TEMPLATES, promptFromTemplate } from "./webui/frontend/src/storyboard.js";

const errors = [];
const source = fs.readFileSync("./webui/frontend/src/storyboard.js", "utf8");
const start = source.indexOf("const PROMPT_PLACEHOLDER_DEFAULTS = {");
const end = source.indexOf("export function neutralizeTemplatePlaceholders");
const chunk = source.slice(start, end);
const zhStart = chunk.indexOf("const PROMPT_PLACEHOLDER_DEFAULTS_ZH");
const enBlock = chunk.slice(0, zhStart);
const zhBlock = chunk.slice(zhStart);
const keys = (block) => [...block.matchAll(/^\s*"([^"]+)":/gm)].map((match) => match[1]);
const enKeys = keys(enBlock);
const zhKeys = keys(zhBlock);
const duplicates = (items) => [...new Set(items.filter((item, index) => items.indexOf(item) !== index))];
if (duplicates(enKeys).length) errors.push(`EN duplicate keys: ${duplicates(enKeys)}`);
if (duplicates(zhKeys).length) errors.push(`ZH duplicate keys: ${duplicates(zhKeys)}`);
if (enKeys.some((key) => !zhKeys.includes(key))) errors.push("EN keys missing in ZH");
if (zhKeys.some((key) => !enKeys.includes(key))) errors.push("ZH keys missing in EN");

const opts = {
  hasFirstFrame: true,
  hasLastFrame: true,
  hasPicture: true,
  hasRefmod: false,
  hasVideo: true,
  audioMode: "forced",
  frames: 124,
  seconds: 5.17,
};
for (const template of WORKFLOW_PROMPT_TEMPLATES) {
  if (!template.build) continue;
  for (const language of ["zh", "en"]) {
    const output = promptFromTemplate(template.id, "", { ...opts, language });
    if (output.length > 7000) errors.push(`${template.id} ${language} length ${output.length}`);
    if (/【[^】]*】/.test(output)) errors.push(`${template.id} ${language} literal placeholder`);
    if (/fully_copy|partially_copy/.test(output)) errors.push(`${template.id} ${language} nonstandard retention`);
    if (language === "en" && /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(output)) {
      errors.push(`${template.id} en contains CJK`);
    }
  }
}
for (const templateId of ["text", "text-long", "extend", "dub"]) {
  for (const language of ["en", "zh"]) {
    const output = promptFromTemplate(templateId, "", { language, frames: 5000 });
    const beats = output.split(" || ").filter(Boolean);
    if (beats.length !== 30) errors.push(`long video ${templateId} ${language} beats ${beats.length}`);
    if (output.length > 7000) errors.push(`long video ${templateId} ${language} length ${output.length}`);
    if (output.replaceAll(" || ", "").includes("||")) {
      errors.push(`long video ${templateId} ${language} invalid separator spacing`);
    }
    for (const beat of beats) {
      for (const field of ["integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:"]) {
        if (!beat.includes(field)) errors.push(`long video ${templateId} ${language} beat missing ${field}`);
      }
    }
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
"""

    def test_templates_follow_h3_rules_and_long_video_budget(self) -> None:
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", self.script],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr or completed.stdout,
        )
        self.assertIn("ok", completed.stdout)


class MegapixelOptionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not shutil.which("node"):
            raise unittest.SkipTest("node is required for megapixel option tests")
        cls.root = Path(__file__).resolve().parents[1]

    def test_mode_specific_options_defaults_and_normalization(self) -> None:
        script = r"""
import {
  VIDEO_MEGAPIXELS,
  IMAGE_MEGAPIXELS,
  DEFAULT_VIDEO_MEGAPIXELS,
  DEFAULT_IMAGE_MEGAPIXELS,
  megapixelOptionsForMode,
  defaultMegapixelsForMode,
  normalizeMegapixels,
} from "./webui/frontend/src/api.js";

const errors = [];
const values = (items) => items.map(([value]) => value);
const equal = (actual, expected, label) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    errors.push(`${label}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
};

equal(values(VIDEO_MEGAPIXELS), ["1", "1.5", "2", "4", "8", "16"], "video options");
equal(values(IMAGE_MEGAPIXELS), ["2", "4", "6", "8", "16"], "image options");
equal(DEFAULT_VIDEO_MEGAPIXELS, "1", "video default");
equal(DEFAULT_IMAGE_MEGAPIXELS, "4", "image default");
equal(defaultMegapixelsForMode("image"), "4", "image mode default");
equal(defaultMegapixelsForMode("t2va"), "1", "video mode default");
equal(megapixelOptionsForMode("image"), IMAGE_MEGAPIXELS, "image mode options");
equal(megapixelOptionsForMode("ref2va"), VIDEO_MEGAPIXELS, "video mode options");

equal(normalizeMegapixels("video", "1.5"), "1.5", "video 1.5");
equal(normalizeMegapixels("video", 2), "2", "numeric video value");
equal(normalizeMegapixels("video", "0.5"), "1", "removed video value");
equal(normalizeMegapixels("video", "6"), "1", "image-only video value");
equal(normalizeMegapixels("image", "4.0"), "4", "image numeric alias");
equal(normalizeMegapixels("image", "6"), "6", "image 6");
equal(normalizeMegapixels("image", "1.5"), "4", "video-only image value");
equal(normalizeMegapixels("image", ""), "4", "empty image value");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
"""
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr or completed.stdout,
        )
        self.assertIn("ok", completed.stdout)


class ImageSchedulePayloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not shutil.which("node"):
            raise unittest.SkipTest("node is required for image schedule tests")
        cls.root = Path(__file__).resolve().parents[1]

    def test_current_steps_decide_builtin_schedule(self) -> None:
        script = r"""
import { usesImageBuiltinSchedule } from "./webui/frontend/src/api.js";

const errors = [];
const equal = (actual, expected, label) => {
  if (actual !== expected) errors.push(`${label}: ${actual} !== ${expected}`);
};

equal(usesImageBuiltinSchedule("image", 6), true, "image default");
equal(usesImageBuiltinSchedule("image", "6"), true, "image string default");
equal(usesImageBuiltinSchedule("image", 25), false, "image custom steps");
equal(usesImageBuiltinSchedule("image", ""), true, "image empty defaults to 6");
equal(usesImageBuiltinSchedule("t2va", 6), false, "video is never image builtin");
equal(usesImageBuiltinSchedule("image", 6, "lcm"), false, "custom sampler");
equal(usesImageBuiltinSchedule("image", 6, "euler", "0.3,0.6"), false, "custom knots");
equal(usesImageBuiltinSchedule("image", 6, "euler", "", "12/3"), false, "custom shift");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
"""
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr or completed.stdout,
        )
        self.assertIn("ok", completed.stdout)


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


class PromptAndWatermarkTests(unittest.TestCase):
    def test_placeholder_labels_are_removed(self) -> None:
        cleaned, count = strip_prompt_placeholder_labels(
            "A portrait in 【场景与背景】, lit by 【光线方向与色调】."
        )
        self.assertEqual(count, 2)
        self.assertNotIn("【", cleaned)
        self.assertNotIn("】", cleaned)
        self.assertEqual(cleaned, "A portrait in, lit by.")

    def test_watermark_defaults_and_target_switches(self) -> None:
        defaults = _parse_watermark_options({}, "image")
        self.assertTrue(defaults["enabled"])
        self.assertTrue(defaults["image"])
        self.assertTrue(defaults["video"])
        self.assertTrue(defaults["applies"])
        self.assertEqual(defaults["text"], "xin")

        image_off = _parse_watermark_options({"watermark_image": False}, "image")
        self.assertFalse(image_off["applies"])
        self.assertTrue(image_off["video"])

        video_off = _parse_watermark_options(
            {"watermark_image": True, "watermark_video": False},
            "video",
        )
        self.assertFalse(video_off["applies"])
        self.assertTrue(video_off["image"])

        disabled = _parse_watermark_options({"watermark_enabled": False}, "video")
        self.assertFalse(disabled["applies"])

    def test_watermark_text_defaults_and_validation(self) -> None:
        self.assertEqual(
            _parse_watermark_options({"watermark_text": "  "}, "video")["text"],
            "xin",
        )
        self.assertEqual(
            _parse_watermark_options({"watermark_text": "测试 xin"}, "video")["text"],
            "测试 xin",
        )
        with self.assertRaises(ApiError):
            _parse_watermark_options({"watermark_text": "字" * 41}, "video")

    def test_watermark_filter_uses_gray_bottom_right_text(self) -> None:
        value = build_watermark_filter(
            Path("C:/Windows/Fonts/msyh.ttc"),
            Path("C:/temp/watermark.txt"),
        )
        self.assertIn("fontcolor=0x9AA0A6@0.72", value)
        self.assertIn("x=w-tw-24", value)
        self.assertIn("y=h-th-24", value)
        self.assertIn("textfile=", value)

    def test_missing_ffmpeg_returns_warning_without_failing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "image.png"
            output.write_bytes(b"not-a-real-image")
            watermark = _parse_watermark_options({}, "image")
            with patch("webui.server._find_ffmpeg", return_value=""):
                applied, error = apply_watermark_to_file(
                    output,
                    watermark,
                    {"tela_path": ""},
                )
            self.assertFalse(applied)
            self.assertIn("ffmpeg", error)
            self.assertTrue(output.is_file())

    @unittest.skipUnless(FFMPEG and WATERMARK_FONT, "ffmpeg and a watermark font are required")
    def test_ffmpeg_applies_image_watermark(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.png"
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
                    "color=c=black:s=320x240",
                    "-frames:v",
                    "1",
                    str(source),
                ],
                check=True,
            )
            before = self._raw_rgb(source)
            applied, error = apply_watermark_to_file(
                source,
                _parse_watermark_options({"watermark_text": "测试 xin"}, "image"),
                {"tela_path": ""},
            )
            self.assertTrue(applied, error)
            after = self._raw_rgb(source)
            self.assertEqual(len(before), len(after))
            self.assertNotEqual(before, after)
            changed_in_bottom_right = any(
                after[(y * 320 + x) * 3] > 20
                for y in range(180, 240)
                for x in range(140, 320)
            )
            self.assertTrue(changed_in_bottom_right)

    @unittest.skipUnless(FFMPEG and WATERMARK_FONT, "ffmpeg and a watermark font are required")
    def test_ffmpeg_applies_video_watermark_and_preserves_audio(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.mp4"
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
                    "color=c=black:s=160x120:r=12:d=1",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:sample_rate=44100:duration=1",
                    "-shortest",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    str(source),
                ],
                check=True,
            )
            applied, error = apply_watermark_to_file(
                source,
                _parse_watermark_options({"watermark_text": "xin"}, "video"),
                {"tela_path": ""},
            )
            self.assertTrue(applied, error)
            probe = subprocess.run(
                [FFMPEG, "-hide_banner", "-i", str(source)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertIn("Video:", probe.stderr)
            self.assertIn("Audio:", probe.stderr)

    @staticmethod
    def _raw_rgb(path: Path) -> bytes:
        completed = subprocess.run(
            [
                FFMPEG,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(path),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ],
            capture_output=True,
            check=True,
        )
        return completed.stdout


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
            app.settings = MemorySettings({"tela_path": ""})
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
            {"all": 7, "studio": 5, "drama": 2},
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
        self.assertEqual(drama["origin_counts"], {"all": 7, "studio": 5, "drama": 2})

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
        self.assertEqual(search_image["origin_counts"], {"all": 1, "studio": 1, "drama": 0})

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


class BootstrapFastPathTests(unittest.TestCase):
    def test_bootstrap_skips_serve_probe(self) -> None:
        from types import SimpleNamespace

        calls: list[bool] = []
        fake = SimpleNamespace(
            inspector=SimpleNamespace(
                get=lambda force=False: {"system": {}, "models": {}, "checked_at": ""}
            ),
            settings=SimpleNamespace(public_snapshot=lambda: {}),
            jobs=SimpleNamespace(list_jobs=lambda: []),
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


class EngineUpgradeStreamHashTests(unittest.TestCase):
    def test_sha256_file_streams_without_read_bytes(self) -> None:
        from webui.engine_upgrade import _sha256_file

        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "archive.zip"
            payload = b"0123456789abcdef" * 200000  # 3.2 MB，跨多个读取分块
            path.write_bytes(payload)
            expected = hashlib.sha256(payload).hexdigest()
            with patch.object(Path, "read_bytes", side_effect=AssertionError("read_bytes used")):
                self.assertEqual(_sha256_file(path), expected)


class EngineUpgradeAssetTests(unittest.TestCase):
    ASSETS = {
        "tela-windows-x86_64-cu134.zip": {"url": "u134", "size": 1, "digest": "sha256:" + "a" * 64},
        "tela-windows-x86_64-cu128.zip": {"url": "u128", "size": 1, "digest": "sha256:" + "b" * 64},
        "tela-windows-x86_64.zip": {"url": "u0", "size": 1, "digest": "sha256:" + "c" * 64},
    }

    def test_driver_version_selects_cuda_archive(self) -> None:
        # CUDA 13.0+ 驱动选 cu134；低于 CUDA 13 选 cu128。
        self.assertEqual(select_windows_asset(self.ASSETS, 13000), "tela-windows-x86_64-cu134.zip")
        self.assertEqual(select_windows_asset(self.ASSETS, 13040), "tela-windows-x86_64-cu134.zip")
        self.assertEqual(select_windows_asset(self.ASSETS, 12080), "tela-windows-x86_64-cu128.zip")
        self.assertEqual(select_windows_asset(self.ASSETS, 0), "tela-windows-x86_64-cu128.zip")

    def test_fallback_when_suffixed_assets_missing(self) -> None:
        only_default = {"tela-windows-x86_64.zip": self.ASSETS["tela-windows-x86_64.zip"]}
        self.assertEqual(select_windows_asset(only_default, 13000), "tela-windows-x86_64.zip")
        no_cu134 = {k: v for k, v in self.ASSETS.items() if "cu134" not in k}
        self.assertEqual(select_windows_asset(no_cu134, 13000), "tela-windows-x86_64-cu128.zip")

    def test_check_latest_picks_asset_by_driver(self) -> None:
        fake_release = {
            "ok": True,
            "tag": "v0.5.26",
            "version": "0.5.26",
            "assets": self.ASSETS,
            "release_url": "https://example/release",
            "notes": "",
        }
        with patch("webui.engine_upgrade._fetch_release", return_value=fake_release):
            cu134 = check_latest(driver_version=13000)
            cu128 = check_latest(driver_version=12080)
        self.assertEqual(cu134["asset"], "tela-windows-x86_64-cu134.zip")
        self.assertEqual(cu134["url"], "u134")
        self.assertEqual(cu134["sha256"], "a" * 64)
        self.assertEqual(cu128["asset"], "tela-windows-x86_64-cu128.zip")
        self.assertEqual(cu128["url"], "u128")
        self.assertEqual(cu128["sha256"], "b" * 64)


class EngineUpgradeCleanupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / "bin").mkdir()
        self.exe = self.root / "bin" / "tela.exe"
        self.exe.write_bytes(b"old engine")
        self.backup = self.root / "bin" / "tela.exe.bak"
        self.archive = self.root / "release.zip"
        with zipfile.ZipFile(self.archive, "w") as bundle:
            bundle.writestr("bin/tela.exe", b"new engine")
        self.sha256 = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        engine_upgrade._set(status="idle", error="")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _upgrade(self, **probe_kwargs: object) -> dict[str, object]:
        def download(url: str, destination: Path, total: int) -> None:
            shutil.copyfile(self.archive, destination)

        with patch("webui.engine_upgrade._download", side_effect=download), patch(
            "webui.engine_upgrade.probe_tela_capabilities", **probe_kwargs
        ):
            engine_upgrade._run("https://example/release.zip", self.sha256, 0, self.root, self.exe)
        return engine_upgrade.status()

    def test_success_removes_old_backup(self) -> None:
        result = self._upgrade(return_value={"version": "0.5.27"})
        self.assertEqual(result["status"], "done")
        self.assertEqual(self.exe.read_bytes(), b"new engine")
        self.assertFalse(self.backup.exists())
        self.assertIn("旧版已清理", str(result["message"]))

    def test_failure_keeps_old_backup(self) -> None:
        result = self._upgrade(side_effect=RuntimeError("new engine failed to start"))
        self.assertEqual(result["status"], "error")
        self.assertEqual(self.backup.read_bytes(), b"old engine")


class TelaPullTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / "bin").mkdir()
        self.exe = self.root / "bin" / "tela.exe"
        self.exe.write_bytes(b"fake")
        presets = self.root / "presets"
        presets.mkdir()
        (presets / "recipes.json").write_text(
            json.dumps(
                {
                    "recipes": {
                        "demo": {
                            "description": "demo recipe",
                            "license": {"name": "Demo License", "url": "https://example/license"},
                            "components": [
                                {
                                    "name": "dit",
                                    "default": "int8",
                                    "auto": {"ada": "w4a8"},
                                    "variants": [
                                        {
                                            "format": "int8",
                                            "repo": "o/r",
                                            "path": "a.safetensors",
                                            "dest": "diffusion_models/a.safetensors",
                                            "bytes": 100,
                                            "sha256": "a" * 64,
                                        },
                                        {
                                            "format": "w4a8",
                                            "repo": "o/r",
                                            "path": "b.safetensors",
                                            "dest": "diffusion_models/b.safetensors",
                                            "bytes": 50,
                                            "sha256": "b" * 64,
                                        },
                                    ],
                                }
                            ],
                        }
                    }
                }
            ),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_list_recipes_reads_presets(self) -> None:
        info = tela_pull.list_recipes(str(self.exe))
        self.assertTrue(info["ok"])
        self.assertEqual([item["name"] for item in info["recipes"]], ["demo"])
        recipe = info["recipes"][0]
        self.assertEqual(recipe["license"]["name"], "Demo License")
        self.assertEqual(recipe["components"][0]["variants"][1]["format"], "w4a8")

    def test_plan_pull_uses_arch_pack_when_auto(self) -> None:
        recipe = tela_pull.list_recipes(str(self.exe))["recipes"][0]
        auto = tela_pull.plan_pull(recipe, "auto", cc=89)
        self.assertEqual(auto[0]["format"], "w4a8")
        self.assertEqual(auto[0]["bytes"], 50)
        default = tela_pull.plan_pull(recipe, "off", cc=89)
        self.assertEqual(default[0]["format"], "int8")
        self.assertEqual(tela_pull.arch_class(120), "blackwell")
        self.assertEqual(tela_pull.arch_class(121), "blackwell")
        self.assertEqual(tela_pull.arch_class(86), "ampere")
        self.assertEqual(tela_pull.arch_class(75), "turing")
        self.assertEqual(tela_pull.arch_class(0), "")

    def test_list_recipes_reports_missing_presets(self) -> None:
        info = tela_pull.list_recipes(str(self.root / "nope" / "bin" / "missing.exe"))
        self.assertFalse(info["ok"])
        self.assertTrue(info["error"])

    def test_heavy_bf16_variant_is_hidden_and_never_planned(self) -> None:
        """40g 档（BF16 / >32GB）必须在配方展示与下载计划中都被排除。"""
        presets = self.root / "presets" / "recipes.json"
        doc = json.loads(presets.read_text(encoding="utf-8"))
        doc["recipes"]["demo"]["components"][0]["variants"].extend([
            {
                "format": "bf16", "repo": "o/r", "path": "heavy.safetensors",
                "dest": "diffusion_models/heavy.safetensors", "bytes": 40 * 1024**3,
                "sha256": "c" * 64,
            },
            {
                "format": "huge", "repo": "o/r", "path": "huge.safetensors",
                "dest": "diffusion_models/huge.safetensors", "bytes": 36 * 1024**3,
                "sha256": "d" * 64,
            },
        ])
        presets.write_text(json.dumps(doc), encoding="utf-8")
        info = tela_pull.list_recipes(str(self.exe))
        recipe = info["recipes"][0]
        formats = [item["format"] for item in recipe["components"][0]["variants"]]
        self.assertEqual(formats, ["int8", "w4a8"])  # 未变异：仍拒绝 bf16 与 >32GB
        self.assertEqual(set(recipe["components"][0]["hidden_formats"]), {"bf16", "huge"})
        plan = tela_pull.plan_pull(recipe, "off", cc=89, quant={"dit": "bf16"})
        self.assertEqual(plan[0]["format"], "int8")  # 即便 quant 指定 bf16 也回落

    def test_recipe_component_purpose_and_local_status(self) -> None:
        """每个组件带用途说明，本地已有文件被标记 installed。"""
        models = self.root / "models"
        (models / "diffusion_models").mkdir(parents=True)
        (models / "diffusion_models" / "a.safetensors").write_bytes(b"weights")
        info = tela_pull.list_recipes(str(self.exe), models_dir=str(models))
        comp = info["recipes"][0]["components"][0]
        self.assertIn("主模型", comp["purpose"])
        self.assertTrue(comp["variants"][0]["installed"])
        self.assertFalse(comp["variants"][1]["installed"])

    def test_scan_local_and_project_status(self) -> None:
        """本地文件按角色归类，项目模型按文件名匹配安装状态。"""
        models = self.root / "models"
        (models / "text_encoders").mkdir(parents=True)
        (models / "text_encoders" / "qwen3vl_32b_minimax_h3_int8.safetensors").write_bytes(b"x")
        local = tela_pull.scan_local_models(str(models))
        self.assertEqual(len(local), 1)
        self.assertEqual(local[0]["role"], "文本编码器")
        project = tela_pull.project_model_status(local)
        self.assertTrue(any(item["key"] == "h3-fl2va-int8" and not item["installed"] for item in project))
        self.assertTrue(all(item["purpose"] and item["source"] for item in project))

    def test_quant_bf16_is_rejected_by_start_pull(self) -> None:
        """即使绕过前端，命令行指定的 bf16 也必须被拒绝。"""
        with patch.object(tela_pull, "list_recipes", return_value={
            "ok": True,
            "recipes": [{"name": "demo", "components": [{"name": "dit", "default": "int8", "auto": {}, "variants": [
                {"format": "int8", "dest": "diffusion_models/a.safetensors", "bytes": 100},
            ]}]}],
        }):
            with self.assertRaises(RuntimeError) as ctx:
                tela_pull.start_pull({"recipe": "demo", "quant": {"dit": "bf16"}}, str(self.exe), str(self.root))
        self.assertIn("40g", str(ctx.exception))


class TelaCapabilitiesTests(unittest.TestCase):
    def test_parse_version_and_compare(self) -> None:
        self.assertEqual(parse_version("sfumato tela v0.5.25"), (0, 5, 25))
        self.assertEqual(parse_version("0.5.21-beta"), (0, 5, 21))
        self.assertIsNone(parse_version("unknown"))
        self.assertTrue(version_at_least("0.5.21", "0.5.21"))
        self.assertFalse(version_at_least("0.5.20", "0.5.21"))
        self.assertTrue(version_at_least(None, "0.5.21"))

    def test_derive_capabilities_probed_uses_flags(self) -> None:
        caps = derive_capabilities(
            {"probed": True, "flags": ["--guidance", "--metadata"], "version": ""},
            {"tela_version": "0.5.21"},
        )
        self.assertTrue(caps["semantic"]["guidance"])
        self.assertTrue(caps["semantic"]["metadata"])
        self.assertFalse(caps["semantic"]["slg"])
        self.assertFalse(caps["semantic"]["video_codec_nvenc"])

    def test_derive_capabilities_version_gate_on_old_engine(self) -> None:
        caps = derive_capabilities(
            {"probed": True, "flags": ["--guidance", "--video-codec"], "version": ""},
            {"tela_version": "0.5.20"},
        )
        self.assertFalse(caps["semantic"]["guidance"])
        self.assertFalse(caps["semantic"]["video_codec_nvenc"])

    def test_derive_capabilities_probe_failed_falls_back_to_version(self) -> None:
        old = derive_capabilities(
            {"probed": False, "flags": [], "version": ""},
            {"tela_version": "0.5.20"},
        )
        self.assertFalse(old["semantic"]["guidance"])
        self.assertFalse(old["semantic"]["video_codec_nvenc"])
        self.assertTrue(old["semantic"]["pins"])
        new = derive_capabilities(
            {"probed": False, "flags": []}, {"tela_version": "0.5.25"}
        )
        self.assertTrue(new["semantic"]["guidance"])
        self.assertTrue(new["semantic"]["video_codec_nvenc"])
        unknown = derive_capabilities({"probed": False, "flags": []}, {})
        self.assertTrue(unknown["semantic"]["guidance"])

    def test_supports_flag_respects_version_when_probe_failed(self) -> None:
        self.assertFalse(
            supports_flag({"probed": False, "flags": [], "version": "0.5.20"}, "--guidance")
        )
        self.assertTrue(
            supports_flag({"probed": False, "flags": [], "version": "0.5.25"}, "--guidance")
        )
        self.assertFalse(supports_flag({"probed": True, "flags": ["--crf"]}, "--guidance"))
        self.assertTrue(supports_capability({"semantic": {"guidance": False}}, "guidance") is False)
        self.assertTrue(supports_capability({"semantic": {"guidance": True}}, "guidance"))


class ExtraArgsTests(unittest.TestCase):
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
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir),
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
        self.output_dir = self.root / "outputs"
        self.output_dir.mkdir()
        self.checkpoint = self.root / "checkpoint.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        self.reference = self.root / "reference.png"
        self.reference.write_bytes(b"png")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir),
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


class PrecheckTests(unittest.TestCase):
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
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir),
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

    def _codes(self, result: dict, severity: str = "error") -> list[str]:
        items = result["errors"] if severity == "error" else result["warnings"]
        return [item["code"] for item in items]

    def _find(self, result: dict, code: str) -> dict:
        for item in result["conflicts"]:
            if item["code"] == code:
                return item
        self.fail(f"conflict {code} not found in {result['conflicts']}")

    def test_clean_payload_has_no_conflicts(self) -> None:
        result = precheck_render_payload(self._payload(), self.settings, None)
        self.assertTrue(result["ok"])
        self.assertEqual(result["errors"], [])
        self.assertEqual(result["warnings"], [])

    def test_cfg_without_negative_fix_resolves(self) -> None:
        payload = self._payload(cfg=2.0, guidance="apg:0.5")
        result = precheck_render_payload(payload, self.settings, None)
        self.assertFalse(result["ok"])
        item = self._find(result, "cfg_requires_negative")
        self.assertEqual(item["fix_patch"], {"cfg": 1.0, "guidance": "", "slg": ""})
        fixed = {**payload, **item["fix_patch"]}
        self.assertTrue(precheck_render_payload(fixed, self.settings, None)["ok"])

    def test_facefix_and_denoise_fixes(self) -> None:
        payload = self._payload(facefix=True, denoise="0.5")
        result = precheck_render_payload(payload, self.settings, None)
        facefix = self._find(result, "facefix_needs_canvas_mask")
        denoise = self._find(result, "denoise_needs_canvas")
        self.assertEqual(facefix["fix_patch"], {"facefix": False})
        self.assertEqual(denoise["fix_patch"], {"denoise": ""})
        fixed = {**payload, **facefix["fix_patch"], **denoise["fix_patch"]}
        self.assertTrue(precheck_render_payload(fixed, self.settings, None)["ok"])

    def test_extend_conflicts_and_fixes(self) -> None:
        payload = self._payload(
            extend_clip="D:/clips/prev.mp4",
            canvas="D:/clips/canvas.png",
        )
        result = precheck_render_payload(payload, self.settings, None)
        self.assertIn("extend_canvas_soft", self._codes(result))
        soft = self._find(result, "extend_canvas_soft")
        self.assertEqual(soft["fix_patch"], {"extend_soft": True})
        fixed = {**payload, **soft["fix_patch"]}
        self.assertTrue(precheck_render_payload(fixed, self.settings, None)["ok"])

        orphan = self._payload(extend_soft=True)
        orphan_result = precheck_render_payload(orphan, self.settings, None)
        item = self._find(orphan_result, "extend_options_without_clip")
        self.assertTrue(
            precheck_render_payload({**orphan, **item["fix_patch"]}, self.settings, None)["ok"]
        )

    def test_storyboard_conflicts(self) -> None:
        payload = self._payload(
            storyboard=[{"prompt": "shot", "seconds": 5}],
            extend_clip="D:/clips/prev.mp4",
        )
        result = precheck_render_payload(payload, self.settings, None)
        self.assertIn("extend_storyboard", self._codes(result))
        item = self._find(result, "extend_storyboard")
        self.assertEqual(item["fix_patch"], {"extend_clip": ""})

        image = self._payload(mode="image", storyboard=[{"prompt": "shot", "seconds": 5}])
        image_result = precheck_render_payload(image, self.settings, None)
        self.assertIn("storyboard_image", self._codes(image_result))

    def test_long_video_conflicts(self) -> None:
        payload = self._payload(frames=700, cfg=1.5, negative_prompt="blur")
        result = precheck_render_payload(payload, self.settings, None)
        self.assertIn("long_video_beats_missing", self._codes(result))
        self.assertIn("long_video_cfg_gt1", self._codes(result))
        cfg_fix = self._find(result, "long_video_cfg_gt1")
        self.assertEqual(cfg_fix["fix_patch"], {"cfg": 1})

        window = self._payload(frames=700, prompt="a || b", window_frames="90", window_overlap="")
        window_result = precheck_render_payload(window, self.settings, None)
        self.assertIn("window_half_filled", self._codes(window_result))
        item = self._find(window_result, "window_half_filled")
        fixed = {**window, **item["fix_patch"]}
        self.assertNotIn(
            "window_half_filled",
            self._codes(precheck_render_payload(fixed, self.settings, None)),
        )

    def test_ref2va_missing_refs_fix_switches_to_t2va(self) -> None:
        payload = self._payload(mode="ref2va", workflow="reference")
        result = precheck_render_payload(payload, self.settings, None)
        self.assertIn("ref2va_refs_missing", self._codes(result))
        item = self._find(result, "ref2va_refs_missing")
        self.assertEqual(item["fix_patch"], {"mode": "t2va", "workflow": "text"})
        self.assertTrue(
            precheck_render_payload({**payload, **item["fix_patch"]}, self.settings, None)["ok"]
        )

    def test_latent_upscaler_conflict_fix(self) -> None:
        payload = self._payload(latent_upscaler="none:denoise=0.5", upscaler="relayvsr")
        result = precheck_render_payload(payload, self.settings, None)
        self.assertIn("latent_upscaler_conflict", self._codes(result))
        item = self._find(result, "latent_upscaler_conflict")
        self.assertEqual(item["fix_patch"], {"latent_upscaler": ""})
        self.assertTrue(
            precheck_render_payload({**payload, **item["fix_patch"]}, self.settings, None)["ok"]
        )

    def test_unsupported_critical_flag_fix(self) -> None:
        caps = {"probed": True, "flags": ["--checkpoint", "--device", "--canvas", "--mask"]}
        payload = self._payload(
            facefix=True,
            canvas="D:/clips/canvas.png",
            mask="D:/clips/mask.png",
        )
        result = precheck_render_payload(payload, self.settings, caps)
        self.assertIn("unsupported_facefix", self._codes(result))
        item = self._find(result, "unsupported_facefix")
        self.assertEqual(item["fix_patch"], {"facefix": False})
        fixed = {**payload, **item["fix_patch"]}
        self.assertTrue(precheck_render_payload(fixed, self.settings, caps)["ok"])

    def test_ref_video_audio_generate_warning_fix(self) -> None:
        payload = self._payload(
            mode="ref2va",
            workflow="reference",
            refs=[{"path": "D:/refs/guide.mp4", "kind": "video"}],
            audio="generate",
        )
        result = precheck_render_payload(payload, self.settings, None)
        self.assertTrue(result["ok"])
        self.assertIn("ref_video_audio_generate", self._codes(result, "warning"))
        item = self._find(result, "ref_video_audio_generate")
        self.assertEqual(item["fix_patch"], {"audio": "forced"})
        fixed = {**payload, **item["fix_patch"]}
        self.assertNotIn(
            "ref_video_audio_generate",
            self._codes(precheck_render_payload(fixed, self.settings, None), "warning"),
        )

    def test_prequant_preset_fold_fix(self) -> None:
        presets_dir = self.root / "presets"
        presets_dir.mkdir(exist_ok=True)
        (presets_dir / "four-step.txt").write_text(
            "lora=accel.safetensors:1.0:fold\nsampler=euler\nsteps=4\n",
            encoding="utf-8",
        )
        int4_checkpoint = self.root / "model_int4.safetensors"
        int4_checkpoint.write_bytes(b"int4")
        payload = self._payload(checkpoint=str(int4_checkpoint), preset="four-step")
        result = precheck_render_payload(payload, self.settings, None)
        self.assertIn("prequant_preset_fold", self._codes(result))
        item = self._find(result, "prequant_preset_fold")
        self.assertEqual(item["fix_patch"], {"preset": ""})
        self.assertTrue(
            precheck_render_payload({**payload, **item["fix_patch"]}, self.settings, None)["ok"]
        )

    def test_remake_and_preset_preview_validation(self) -> None:
        payload = self._payload(remake="on")
        result = precheck_render_payload(payload, self.settings, None)
        item = self._find(result, "remake_requires_swap")
        self.assertEqual(item["fix_patch"], {"remake": ""})
        self.assertTrue(
            precheck_render_payload({**payload, **item["fix_patch"]}, self.settings, None)["ok"]
        )

        bad = self._payload(video_preset="nope", preview="nope")
        bad_result = precheck_render_payload(bad, self.settings, None)
        self.assertIn("video_preset_invalid", self._codes(bad_result))
        self.assertIn("preview_invalid", self._codes(bad_result))
        self.assertTrue(
            precheck_render_payload(
                {**bad, "video_preset": "", "preview": ""}, self.settings, None
            )["ok"]
        )


class SseEventTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs"
        self.output_dir.mkdir()
        self.settings = MemorySettings(
            {
                "tela_path": "",
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir),
                "offline": True,
            }
        )
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def test_event_bus_fanout_unsubscribe_and_eviction(self) -> None:
        from webui.events import EventBus, format_sse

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


if __name__ == "__main__":
    unittest.main()


class UpscalePipelineTests(unittest.TestCase):
    """Two-stage upscale (render -> upscale) and RelayVSR long-video chunking."""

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
            "output_dir": str(self.output_dir),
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
        fake_tela = self.root / "fake-tela.cmd"
        fake_tela.write_text(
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
            "exit /b 0\r\n",
            encoding="ascii",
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
        fake_tela = self.root / "fake-tela.cmd"
        fake_tela.write_text(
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
            "exit /b 0\r\n",
            encoding="ascii",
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

    def test_startup_cleans_orphan_chunk_dirs_but_keeps_running_job_chunks(self) -> None:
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
            self.assertTrue((active / "chunk_0000.mp4").is_file())
        finally:
            manager.shutdown()

    def test_two_stage_job_completes_and_cleans_stage1(self) -> None:
        fake_tela = self.root / "fake-tela.cmd"
        fake_tela.write_text(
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
            "exit /b 0\r\n",
            encoding="ascii",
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
        fake_tela = self.root / "fake-tela.cmd"
        fake_tela.write_text(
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
            "exit /b 0\r\n",
            encoding="ascii",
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


class ApiKeySecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings_file = self.root / "settings.json"
        self.patcher = patch("webui.settings.SETTINGS_FILE", self.settings_file)
        self.patcher.start()
        self.store = SettingsStore()

    def tearDown(self) -> None:
        self.patcher.stop()
        self.temporary.cleanup()

    def test_api_key_is_encrypted_or_keyring_and_round_trips(self) -> None:
        self.store.update_ai({"ai_api_key": "sk-secret-test", "ai_model": "m"})
        raw_text = self.settings_file.read_text(encoding="utf-8")
        raw = json.loads(raw_text)
        self.assertNotIn("sk-secret-test", raw_text)
        self.assertIn(raw.get("ai_api_key_storage"), {"dpapi", "keyring"})
        self.assertEqual(self.store.snapshot()["ai_api_key"], "sk-secret-test")
        public = self.store.public_snapshot()
        self.assertEqual(public["ai_api_key"], "")
        self.assertTrue(public["ai_api_key_set"])

        restarted = SettingsStore()
        self.assertEqual(restarted.snapshot()["ai_api_key"], "sk-secret-test")

    def test_empty_key_keeps_existing_and_clear_flag_removes_it(self) -> None:
        self.store.update_ai({"ai_api_key": "sk-keep"})
        self.store.update_ai({"ai_api_key": ""})
        self.assertEqual(self.store.snapshot()["ai_api_key"], "sk-keep")
        self.store.update_ai({"ai_api_key_clear": True})
        self.assertEqual(self.store.snapshot()["ai_api_key"], "")
        raw = json.loads(self.settings_file.read_text(encoding="utf-8"))
        self.assertNotIn("ai_api_key_enc", raw)
        self.assertNotIn("ai_api_key", raw)

    def test_ai_payload_empty_key_falls_back_to_stored_secret(self) -> None:
        self.store.update_ai({"ai_api_key": "sk-fallback"})
        settings = _ai_settings_from_payload(
            {"ai_base_url": "http://127.0.0.1:3425/v1", "ai_api_key": "", "ai_model": "m"},
            self.store.snapshot(),
        )
        self.assertEqual(settings["ai_api_key"], "sk-fallback")


class PowerAndNotifySettingsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = MemorySettings(
            {
                "tela_path": "",
                "models_dir": str(self.root / "models"),
                "output_dir": str(self.root / "outputs"),
                "auto_shutdown": "",
            }
        )
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def _job(self, status: str = "completed") -> dict[str, Any]:
        log_path = self.root / "job.log"
        log_path.write_text("", encoding="utf-8")
        return {
            "id": "power-test",
            "status": status,
            "title": "power test",
            "log_path": str(log_path),
            "params": {},
            "started_epoch": time.time(),
        }

    def test_disabled_by_default_does_not_call_shutdown(self) -> None:
        job = self._job()
        self.manager.jobs[job["id"]] = job
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(job)
        run.assert_not_called()
        self.assertIsNone(self.manager.shutdown_info)

    def test_success_mode_schedules_only_when_queue_is_empty(self) -> None:
        self.settings.values.update({"auto_shutdown": "success", "shutdown_delay_s": "30"})
        job = self._job("completed")
        blocking = self._job("queued")
        blocking["id"] = "blocking"
        self.manager.jobs[job["id"]] = job
        self.manager.jobs[blocking["id"]] = blocking
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(job)
            run.assert_not_called()
            self.assertIsNone(self.manager.shutdown_info)

            blocking["status"] = "canceled"
            self.manager._maybe_schedule_shutdown(job)
            run.assert_called_once()
            self.assertIsNotNone(self.manager.shutdown_info)
            self.assertEqual(self.manager.shutdown_info["delay_s"], 30)

    def test_failure_does_not_schedule_in_success_mode_but_does_in_always_mode(self) -> None:
        self.settings.values.update({"auto_shutdown": "success"})
        failed = self._job("failed")
        self.manager.jobs[failed["id"]] = failed
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(failed)
            run.assert_not_called()
        self.settings.values.update({"auto_shutdown": "always"})
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(failed)
            run.assert_called_once()
            self.assertIsNotNone(self.manager.shutdown_info)

    def test_cancel_shutdown_clears_state_and_calls_os_cancel(self) -> None:
        self.settings.values.update({"auto_shutdown": "always"})
        job = self._job()
        self.manager.jobs[job["id"]] = job
        with patch("webui.server.subprocess.run"):
            self.manager._maybe_schedule_shutdown(job)
        self.assertIsNotNone(self.manager.shutdown_info)
        with patch("webui.server.subprocess.run") as run:
            result = self.manager.cancel_shutdown()
        run.assert_called_once()
        self.assertTrue(result["ok"])
        self.assertIsNone(self.manager.shutdown_info)

    def test_settings_validate_shutdown_options(self) -> None:
        settings_file = self.root / "settings.json"
        tela = self.root / "tela.exe"
        tela.write_bytes(b"fake")
        with patch("webui.settings.SETTINGS_FILE", settings_file):
            store = SettingsStore()
            store.update({"tela_path": str(tela), "models_dir": str(self.root / "models"),
                          "output_dir": str(self.root / "outputs")})
            with self.assertRaises(ApiError):
                store.update({"auto_shutdown": "nope"})
            with self.assertRaises(ApiError):
                store.update({"shutdown_delay_s": "5"})
            updated = store.update({"auto_shutdown": "always", "shutdown_delay_s": "120"})
        self.assertEqual(updated["auto_shutdown"], "always")
        self.assertEqual(updated["shutdown_delay_s"], "120")
        self.assertTrue(updated["desktop_notify"])
        self.assertTrue(updated["notify_sound"])


class LocalLlmVramTests(unittest.TestCase):
    def test_normalize_and_parse_helpers(self) -> None:
        from webui.llm_vram import (
            is_local_url,
            normalize_service_base,
            parse_lmstudio_models,
            parse_ollama_ps,
        )

        self.assertEqual(
            normalize_service_base("http://127.0.0.1:11434/v1/chat/completions"),
            "http://127.0.0.1:11434",
        )
        self.assertTrue(is_local_url("http://127.0.0.1:1234"))
        self.assertFalse(is_local_url("https://api.openai.com/v1"))

        loaded = parse_ollama_ps(
            {"models": [{"name": "qwen3:8b", "size_vram": 4096}, {"model": "llama3"}]}
        )
        self.assertEqual([item["name"] for item in loaded], ["qwen3:8b", "llama3"])
        self.assertEqual(loaded[0]["vram_bytes"], 4096)

        models = parse_lmstudio_models(
            {
                "data": [
                    {"id": "a/loaded", "state": "loaded"},
                    {"id": "b/idle", "state": "not-loaded"},
                    {"key": "c/instances", "loaded_instances": [{"id": "i1"}]},
                ]
            }
        )
        self.assertTrue(models[0]["loaded"])
        self.assertFalse(models[1]["loaded"])
        self.assertEqual(models[2]["id"], "c/instances")
        self.assertEqual(models[2]["instance_ids"], ["i1"])
        self.assertTrue(models[2]["loaded"])

    def test_status_detects_ollama_and_lmstudio(self) -> None:
        from webui.llm_vram import status_local_llms

        def fake_http(method, url, payload=None, *, timeout=1.2):
            if url == "http://127.0.0.1:11434/api/ps":
                return {"models": [{"name": "qwen3:8b", "size_vram": 4096}]}
            if url == "http://127.0.0.1:1234/api/v1/models":
                return {"models": [{"key": "lm/model", "loaded_instances": [{"id": "i1"}]}]}
            raise OSError("connection refused")

        with patch("webui.llm_vram._http_json", side_effect=fake_http):
            data = status_local_llms({"ai_base_url": "http://127.0.0.1:3425/v1"})
        self.assertTrue(data["ok"])
        self.assertEqual(data["loaded_count"], 2)
        self.assertEqual(data["vram_bytes"], 4096)
        ollama = next(item for item in data["services"] if item["id"] == "ollama")
        lmstudio = next(item for item in data["services"] if item["id"] == "lmstudio")
        self.assertEqual(ollama["loaded"][0]["name"], "qwen3:8b")
        self.assertEqual(lmstudio["loaded"][0]["name"], "lm/model")

    def test_unload_ollama_posts_keep_alive_zero(self) -> None:
        from webui.llm_vram import unload_local_llms

        calls = []

        def fake_http(method, url, payload=None, *, timeout=1.2):
            calls.append((method, url, payload))
            if method == "GET" and url == "http://127.0.0.1:11434/api/ps":
                return {"models": [{"name": "qwen3:8b", "size_vram": 2_000_000_000}]}
            if method == "POST" and url == "http://127.0.0.1:11434/api/generate":
                return {"done": True}
            raise OSError("connection refused")

        with patch("webui.llm_vram._http_json", side_effect=fake_http), patch(
            "webui.llm_vram.shutil.which", return_value=None
        ):
            result = unload_local_llms({"ai_base_url": "http://127.0.0.1:3425/v1"})
        self.assertTrue(result["ok"])
        self.assertEqual(result["unloaded_count"], 1)
        self.assertEqual(result["freed_bytes"], 2_000_000_000)
        self.assertIn(
            (
                "POST",
                "http://127.0.0.1:11434/api/generate",
                {"model": "qwen3:8b", "keep_alive": 0},
            ),
            calls,
        )
        self.assertIn("1.9 GB", result["message"])

    def test_unload_lmstudio_falls_back_to_cli(self) -> None:
        from webui.llm_vram import unload_local_llms

        state = {"loaded": True}

        def fake_http(method, url, payload=None, *, timeout=1.2):
            if method == "GET" and url == "http://127.0.0.1:1234/api/v1/models":
                models = (
                    [{"key": "lm/model", "loaded_instances": [{"id": "i1"}]}]
                    if state["loaded"]
                    else []
                )
                return {"models": models}
            raise OSError("connection refused")

        def fake_run(args, **kwargs):
            self.assertEqual(args, ["lms", "unload", "--all"])
            state["loaded"] = False
            return subprocess.CompletedProcess(args, 0, "", "")

        with patch("webui.llm_vram._http_json", side_effect=fake_http), patch(
            "webui.llm_vram.shutil.which",
            side_effect=lambda name: "lms" if name == "lms" else None,
        ), patch("webui.llm_vram.subprocess.run", side_effect=fake_run):
            result = unload_local_llms({"ai_base_url": "http://127.0.0.1:3425/v1"})
        self.assertTrue(result["ok"])
        self.assertEqual(result["unloaded_count"], 1)
        self.assertEqual(result["results"][0]["method"], "cli")
        self.assertEqual(result["results"][0]["unloaded"], ["lm/model"])

    def test_auto_unload_respects_setting(self) -> None:
        from webui.llm_vram import auto_unload_local_llms

        with patch(
            "webui.llm_vram.unload_local_llms",
            return_value={"unloaded_count": 1, "message": "ok"},
        ) as unload:
            self.assertIsNone(auto_unload_local_llms({"ai_auto_unload": False}))
            self.assertIsNone(auto_unload_local_llms({}))
            unload.assert_not_called()
            self.assertEqual(
                auto_unload_local_llms({"ai_auto_unload": True})["unloaded_count"],
                1,
            )
            unload.assert_called_once()
        with patch(
            "webui.llm_vram.unload_local_llms",
            side_effect=RuntimeError("boom"),
        ):
            self.assertIsNone(auto_unload_local_llms({"ai_auto_unload": True}))

    def test_ai_request_hook_unloads_even_on_failure(self) -> None:
        from webui.server import _run_ai_request

        settings = {"ai_auto_unload": True}

        def failing(payload):
            raise RuntimeError("boom")

        with patch("webui.server.auto_unload_local_llms") as unload:
            with self.assertRaises(RuntimeError):
                _run_ai_request(failing, {}, settings)
        unload.assert_called_once_with(settings)

    def test_ai_auto_unload_setting_round_trips(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            settings_file = Path(temporary) / "settings.json"
            with patch("webui.settings.SETTINGS_FILE", settings_file):
                store = SettingsStore()
                self.assertFalse(store.snapshot()["ai_auto_unload"])
                public = store.update_ai({"ai_auto_unload": True})
                self.assertTrue(public["ai_auto_unload"])
                saved = json.loads(settings_file.read_text(encoding="utf-8"))
                self.assertTrue(saved["ai_auto_unload"])
                self.assertTrue(SettingsStore().snapshot()["ai_auto_unload"])


class IdeogramSupportTests(unittest.TestCase):
    """Ideogram 4.6 family: 12-step CFG-free Euler, snapback, Flux.2 VAE."""

    def setUp(self) -> None:
        from webui.model_files import (
            ROLE_LABELS,
            _checkpoint_role,
            _compatible_modes,
            _vae_kind,
        )
        from webui.tela_caps import SEMANTIC_CAPABILITY_RULES

        self.ROLE_LABELS = ROLE_LABELS
        self._checkpoint_role = _checkpoint_role
        self._compatible_modes = _compatible_modes
        self._vae_kind = _vae_kind
        self.SEMANTIC_CAPABILITY_RULES = SEMANTIC_CAPABILITY_RULES
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs"
        self.output_dir.mkdir()
        self.checkpoint = self.root / "ideogram_4.6_int8_convrot.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        self.reference = self.root / "portrait.png"
        self.reference.write_bytes(b"png")
        self.second_ref = self.root / "outfit.png"
        self.second_ref.write_bytes(b"png")
        self.flux_vae = self.root / "flux2-vae.safetensors"
        self.flux_vae.write_bytes(b"vae")
        self.encoder_32b = self.root / "qwen3vl_32b.safetensors"
        self.encoder_32b.write_bytes(b"encoder")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir),
            "offline": True,
        }
        self.base_payload = {
            "mode": "image",
            "prompt": "Minimalist Swiss typographic poster reading MILANO DESIGN WEEK.",
            "checkpoint": str(self.checkpoint),
            "width": 1024,
            "height": 1024,
            "cfg": 1.0,
            "sampler": "euler",
            "watermark_image": False,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _build(self, **overrides: object) -> tuple[list[str], dict[str, object]]:
        payload = dict(self.base_payload)
        payload.update(overrides)
        return build_render_command(
            payload, self.settings, self.output_dir / "out.png"
        )

    def test_scanner_recognizes_ideogram_and_flux2_vae(self) -> None:
        self.assertEqual(
            self._checkpoint_role("ideogram_4.6_int8_convrot.safetensors"),
            "ideogram",
        )
        self.assertEqual(
            self._checkpoint_role("ideogram_4.6_bf16.safetensors"), "ideogram"
        )
        self.assertEqual(self.ROLE_LABELS["ideogram"], "Ideogram 4.6")
        self.assertEqual(
            self._compatible_modes("checkpoints", "ideogram", ""), ["image"]
        )
        self.assertEqual(self._vae_kind("flux2-vae.safetensors", []), "image")
        self.assertEqual(
            self._checkpoint_role("minimax-h3-image-int8.safetensors"), "image"
        )

    def test_capability_rules_include_snapback_and_vae(self) -> None:
        self.assertIn("snapback", self.SEMANTIC_CAPABILITY_RULES)
        self.assertIn("vae", self.SEMANTIC_CAPABILITY_RULES)
        self.assertIn("--snapback", self.SEMANTIC_CAPABILITY_RULES["snapback"][1])
        self.assertIn("--vae", self.SEMANTIC_CAPABILITY_RULES["vae"][1])
        self.assertFalse(
            supports_flag({"probed": False, "version": "0.5.25"}, "--snapback")
        )
        self.assertTrue(
            supports_flag({"probed": False, "version": "0.5.26"}, "--snapback")
        )
        self.assertFalse(
            supports_flag({"probed": False, "version": "0.5.25"}, "--vae")
        )

    def test_t2i_defaults_to_twelve_step_euler_and_snapback_on(self) -> None:
        command, normalized = self._build()
        self.assertEqual(normalized["steps"], 12)
        self.assertEqual(normalized["sampler"], "euler")
        self.assertFalse(normalized["auto_schedule"])
        self.assertEqual(normalized["snapback"], "on")
        self.assertEqual(argument_after(command, "--steps"), "12")
        self.assertEqual(argument_after(command, "--sampler"), "euler")
        self.assertEqual(argument_after(command, "--snapback"), "on")
        self.assertEqual(argument_after(command, "--size"), "1024x1024")
        self.assertEqual(argument_after(command, "--lora"), "none")
        self.assertNotIn("--image-vae", command)
        self.assertNotIn("--vae", command)

    def test_single_ref_edit_omits_size_and_uses_explicit_vae(self) -> None:
        command, normalized = self._build(
            refs=[{"path": str(self.reference), "kind": "image"}],
            image_vae=str(self.flux_vae),
            snapback="on",
        )
        self.assertNotIn("--size", command)
        self.assertEqual(argument_after(command, "--vae"), str(self.flux_vae.resolve()))
        self.assertEqual(argument_after(command, "--ref"), str(self.reference.resolve()))
        self.assertEqual(argument_after(command, "--snapback"), "on")
        self.assertNotIn("--image-vae", command)
        self.assertTrue(any("省略 --size" in item for item in normalized["warnings"]))

    def test_multi_ref_edit_disables_snapback_and_keeps_size(self) -> None:
        command, normalized = self._build(
            refs=[
                {"path": str(self.reference), "kind": "image"},
                {"path": str(self.second_ref), "kind": "image"},
            ]
        )
        self.assertEqual(normalized["snapback"], "off")
        self.assertEqual(argument_after(command, "--snapback"), "off")
        self.assertEqual(argument_after(command, "--size"), "1024x1024")
        self.assertEqual(arguments_after(command, "--ref"), [
            str(self.reference.resolve()),
            str(self.second_ref.resolve()),
        ])

    def test_explicit_snapback_off_and_steps_are_respected(self) -> None:
        command, normalized = self._build(snapback="off", steps=20)
        self.assertEqual(normalized["snapback"], "off")
        self.assertEqual(normalized["steps"], 20)
        self.assertEqual(argument_after(command, "--snapback"), "off")
        self.assertEqual(argument_after(command, "--steps"), "20")

    def test_auto_corrects_sampler_encoder_and_dit_quant(self) -> None:
        command, normalized = self._build(
            sampler="lcm",
            text_encoder=str(self.encoder_32b),
            quant=["dit=w4a8", "text=int8"],
        )
        self.assertEqual(argument_after(command, "--sampler"), "euler")
        self.assertNotIn("--text-encoder", command)
        self.assertEqual(arguments_after(command, "--quant"), ["text=int8"])
        self.assertTrue(any("仅支持 euler" in item for item in normalized["warnings"]))
        self.assertTrue(any("Qwen3-VL-8B" in item for item in normalized["warnings"]))
        self.assertTrue(any("dit 量化仅支持 int8 或 bf16" in item for item in normalized["warnings"]))

    def test_rejects_cfg_negative_prompt_preset_and_video_mode(self) -> None:
        with self.assertRaises(ApiError):
            self._build(cfg=2.0)
        with self.assertRaises(ApiError):
            self._build(negative_prompt="blur")
        with self.assertRaises(ApiError):
            self._build(mode="t2va")
        presets_dir = self.root / "presets"
        presets_dir.mkdir(exist_ok=True)
        (presets_dir / "four-step.txt").write_text(
            "sampler=euler\nsteps=4\ncfg=1.0\n", encoding="utf-8"
        )
        with self.assertRaises(ApiError):
            self._build(preset="four-step")

    def test_accepts_16_pixel_alignment_only(self) -> None:
        command, _ = self._build(width=1024, height=1296)
        self.assertEqual(argument_after(command, "--size"), "1024x1296")
        with self.assertRaises(ApiError):
            self._build(width=1024, height=1297)

    def test_precheck_ideogram_fixes_and_default_steps(self) -> None:
        result = precheck_render_payload(
            {
                **self.base_payload,
                "steps": None,
                "cfg": 2.0,
                "negative_prompt": "blur",
                "sampler": "lcm",
                "quant": ["dit=w4a8"],
            },
            self.settings,
        )
        codes = {item["code"] for item in result["conflicts"]}
        self.assertIn("ideogram_cfg_gt1", codes)
        self.assertIn("ideogram_negative_prompt", codes)
        self.assertIn("ideogram_sampler_euler", codes)
        self.assertIn("ideogram_dit_quant", codes)
        self.assertNotIn("steps_range", codes)
        fixes = {
            item["code"]: item["fix_patch"]
            for item in result["conflicts"]
            if item.get("fix_patch")
        }
        self.assertEqual(fixes["ideogram_cfg_gt1"]["cfg"], 1.0)
        self.assertEqual(fixes["ideogram_negative_prompt"]["negative_prompt"], "")
        self.assertEqual(fixes["ideogram_sampler_euler"]["sampler"], "euler")

    def test_non_ideogram_image_does_not_emit_snapback_or_vae(self) -> None:
        h3_checkpoint = self.root / "minimax-h3-image-int8.safetensors"
        h3_checkpoint.write_bytes(b"checkpoint")
        command, _ = self._build(
            checkpoint=str(h3_checkpoint),
            snapback="on",
            image_vae=str(self.flux_vae),
        )
        self.assertNotIn("--snapback", command)
        self.assertNotIn("--vae", command)
        self.assertEqual(argument_after(command, "--image-vae"), str(self.flux_vae.resolve()))


class RequestGuardTests(unittest.TestCase):
    """Localhost WebUI must reject DNS-rebinding Host headers and cross-site writes."""

    def setUp(self) -> None:
        import http.client  # noqa: F401
        from types import SimpleNamespace

        from webui.server import TelaHTTPServer

        self.calls: list[str] = []

        def serve_start() -> dict:
            self.calls.append("serve_start")
            return {"running": True}

        def precheck(payload: dict) -> dict:
            self.calls.append("precheck")
            return {"ok": True, "received": payload}

        def drama_delete(project_id: str) -> dict:
            self.calls.append("drama_delete")
            return {"ok": True, "id": project_id}

        app = SimpleNamespace(
            serve_start=serve_start,
            serve_status=lambda: {"running": False},
            precheck_command=precheck,
            drama=SimpleNamespace(delete=drama_delete),
        )
        self.server = TelaHTTPServer(("127.0.0.1", 0), app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def _request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict]:
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            raw = response.read()
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                payload = {"raw": raw.decode("utf-8", "replace")}
            return response.status, payload
        finally:
            connection.close()

    def test_foreign_or_mismatched_host_header_is_rejected(self) -> None:
        status, payload = self._request(
            "GET", "/api/serve/status", headers={"Host": f"evil.example:{self.port}"}
        )
        self.assertEqual(status, 403)
        self.assertIn("Host", payload["error"])
        status, payload = self._request(
            "GET", "/api/serve/status", headers={"Host": "127.0.0.1:1"}
        )
        self.assertEqual(status, 403)
        status, payload = self._request(
            "GET", "/api/serve/status", headers={"Host": f"localhost:{self.port}"}
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["running"])

    def test_cross_origin_post_is_rejected_before_dispatch(self) -> None:
        status, payload = self._request(
            "POST",
            "/api/serve/start",
            body=b"{}",
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(status, 403)
        self.assertIn("来源", payload["error"])
        status, _ = self._request(
            "POST", "/api/serve/start", body=b"{}", headers={"Origin": "null"}
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.calls, [])

        status, payload = self._request(
            "POST",
            "/api/serve/start",
            body=b"{}",
            headers={"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["running"])
        self.assertEqual(self.calls, ["serve_start"])

        # Non-browser clients (curl / urllib) do not send Origin and stay usable.
        status, _ = self._request("POST", "/api/serve/start", body=b"{}")
        self.assertEqual(status, 200)
        self.assertEqual(self.calls, ["serve_start", "serve_start"])

    def test_cross_site_fetch_metadata_without_origin_is_rejected(self) -> None:
        for site in ("cross-site", "same-site"):
            status, payload = self._request(
                "POST",
                "/api/serve/start",
                body=b"{}",
                headers={"Sec-Fetch-Site": site},
            )
            self.assertEqual(status, 403, site)
            self.assertIn("来源", payload["error"])
        self.assertEqual(self.calls, [])
        status, _ = self._request(
            "POST",
            "/api/serve/start",
            body=b"{}",
            headers={"Sec-Fetch-Site": "same-origin"},
        )
        self.assertEqual(status, 200)

    def test_json_endpoints_require_application_json(self) -> None:
        status, payload = self._request(
            "POST",
            "/api/precheck",
            body=b'{"mode":"t2va"}',
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(status, 415)
        self.assertIn("application/json", payload["error"])
        self.assertEqual(self.calls, [])
        status, payload = self._request(
            "POST",
            "/api/precheck",
            body=b'{"mode":"t2va"}',
            headers={"Content-Type": "application/json; charset=utf-8"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["received"], {"mode": "t2va"})
        self.assertEqual(self.calls, ["precheck"])

    def test_cross_origin_delete_is_rejected(self) -> None:
        status, _ = self._request(
            "DELETE",
            "/api/drama/projects/demo",
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.calls, [])
        status, payload = self._request(
            "DELETE",
            "/api/drama/projects/demo",
            headers={"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["id"], "demo")
        self.assertEqual(self.calls, ["drama_delete"])
