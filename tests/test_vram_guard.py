"""Tests for auto VRAM safety line and low-VRAM flag injection."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.engine import vram_guard
from webui.engine.commands import build_render_command, build_upscale_command
from tests.support import argument_after, arguments_after


class VramGuardUnitTests(unittest.TestCase):
    def test_safe_line_matches_studio_formula(self) -> None:
        self.assertEqual(vram_guard.compute_safe_vram_gb(0, 0), 0.0)
        # 8 GB card with 7.2 GB free: (8 - 1.2 desktop) - 0.5 cushion = 6.3
        self.assertEqual(vram_guard.compute_safe_vram_gb(8.0, 7.2), 6.3)
        # idle fallback when free is below 45% of total
        self.assertEqual(vram_guard.compute_safe_vram_gb(8.0, 1.0), 6.3)
        self.assertEqual(vram_guard.compute_safe_vram_gb(16.0, 15.0), 13.0)
        self.assertEqual(vram_guard.compute_safe_vram_gb(24.0, 0.0), 20.4)

    def test_budget_formatting_tiers(self) -> None:
        self.assertEqual(vram_guard.format_vram_budget_gb(6.3, 8.0), "6gb")
        self.assertEqual(vram_guard.format_vram_budget_gb(4.5, 6.0), "4600mb")
        self.assertEqual(vram_guard.format_vram_budget_gb(4.2, 6.0), "4gb")
        self.assertEqual(vram_guard.format_vram_budget_gb(13.0, 16.0), "13gb")
        self.assertEqual(vram_guard.format_vram_budget_gb(20.4, 24.0), "20gb")
        self.assertEqual(vram_guard.format_vram_budget_gb(0.0, 8.0), "")

    def test_explicit_budget_wins(self) -> None:
        gpu = {"index": 0, "name": "GPU", "total_gb": 8.0, "free_gb": 7.2}
        plan = vram_guard.resolve_vram_plan("8gb", snapshot=gpu)
        self.assertEqual(plan["budget"], "8gb")
        self.assertEqual(plan["source"], "explicit")
        self.assertTrue(plan["low_vram"])

    def test_auto_plan_uses_safe_line_and_marks_low_vram(self) -> None:
        low = {"index": 0, "name": "RTX 5060", "total_gb": 8.0, "free_gb": 7.2}
        plan = vram_guard.resolve_vram_plan("", snapshot=low)
        self.assertEqual(plan["budget"], "6gb")
        self.assertEqual(plan["source"], "auto_safe")
        self.assertEqual(plan["safe_gb"], 6.3)
        self.assertTrue(plan["low_vram"])
        self.assertEqual(vram_guard.resolve_vram_plan("auto", snapshot=low)["budget"], "6gb")

        high = {"index": 0, "name": "RTX 4090", "total_gb": 24.0, "free_gb": 22.0}
        plan_high = vram_guard.resolve_vram_plan("", snapshot=high)
        self.assertEqual(plan_high["budget"], "20gb")
        self.assertFalse(plan_high["low_vram"])

    def test_auto_without_gpu_probe_passes_nothing(self) -> None:
        plan = vram_guard.resolve_vram_plan("auto", snapshot=None)
        self.assertEqual(plan["budget"], "")
        self.assertEqual(plan["source"], "auto")
        self.assertFalse(plan["low_vram"])


class VramCommandIntegrationTests(unittest.TestCase):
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
        self.source = self.root / "source.mp4"
        self.source.write_bytes(b"video")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
            "device": "0",
        }
        self.payload = {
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

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_auto_injects_safe_line_and_low_vram_codec_flags(self) -> None:
        gpu = {"index": 0, "name": "RTX 5060", "total_gb": 8.0, "free_gb": 7.2}
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=gpu):
            command, normalized = build_render_command(
                self.payload, self.settings, self.output_dir / "auto.mp4"
            )
        self.assertEqual(argument_after(command, "--vram-budget"), "6gb")
        self.assertEqual(argument_after(command, "--preload-codecs"), "off")
        self.assertEqual(argument_after(command, "--qkv-chunk"), "auto")
        self.assertEqual(normalized["vram_budget_effective"], "6gb")
        self.assertEqual(normalized["vram_budget_source"], "auto_safe")
        self.assertEqual(normalized["preload_codecs"], "off")
        self.assertEqual(normalized["qkv_chunk"], "auto")

    def test_explicit_budgets_and_codec_flags_are_not_overridden(self) -> None:
        gpu = {"index": 0, "name": "RTX 5060", "total_gb": 8.0, "free_gb": 7.2}
        settings = {**self.settings, "vram_budget": "7gb"}
        payload = {**self.payload, "preload_codecs": "on", "qkv_chunk": "256"}
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=gpu):
            command, normalized = build_render_command(
                payload, settings, self.output_dir / "explicit.mp4"
            )
        self.assertEqual(argument_after(command, "--vram-budget"), "7gb")
        self.assertEqual(argument_after(command, "--preload-codecs"), "on")
        self.assertEqual(argument_after(command, "--qkv-chunk"), "256")
        self.assertEqual(normalized["vram_budget_source"], "explicit")

    def test_high_vram_auto_does_not_force_low_vram_flags(self) -> None:
        gpu = {"index": 0, "name": "RTX 4090", "total_gb": 24.0, "free_gb": 22.0}
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=gpu):
            command, normalized = build_render_command(
                self.payload, self.settings, self.output_dir / "high.mp4"
            )
        self.assertEqual(argument_after(command, "--vram-budget"), "20gb")
        self.assertNotIn("--preload-codecs", command)
        self.assertNotIn("--qkv-chunk", command)
        self.assertEqual(normalized["preload_codecs"], "")
        self.assertEqual(normalized["qkv_chunk"], "")

    def test_ideogram_never_emits_qkv_chunk_even_on_low_vram(self) -> None:
        # Ideogram 4.6 rejects --qkv-chunk (allowed: vae, snapback, canvas, mask,
        # denoise, diff-diffusion, facefix); both auto VRAM override and explicit
        # payload values must be stripped before assembling the command.
        ideogram_checkpoint = self.root / "ideogram_4.6_int8_convrot.safetensors"
        ideogram_checkpoint.write_bytes(b"checkpoint")
        text_encoder = self.root / "qwen3vl_8b_int8_convrot.safetensors"
        text_encoder.write_bytes(b"encoder")
        gpu = {"index": 0, "name": "RTX 5060", "total_gb": 8.0, "free_gb": 7.2}
        base = {
            **self.payload,
            "mode": "image",
            "checkpoint": str(ideogram_checkpoint),
            "text_encoder": str(text_encoder),
            "width": 512,
            "height": 512,
            "frames": 1,
            "steps": 12,
        }
        for extra in ({}, {"qkv_chunk": "auto"}, {"qkv_chunk": "256"}):
            with self.subTest(extra=extra), patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=gpu):
                command, normalized = build_render_command(
                    {**base, **extra}, self.settings, self.output_dir / "ideogram.png"
                )
            self.assertNotIn("--qkv-chunk", command)
            self.assertEqual(normalized["qkv_chunk"], "")

    def test_upscale_auto_uses_same_safe_line(self) -> None:
        gpu = {"index": 0, "name": "RTX 5060", "total_gb": 8.0, "free_gb": 7.2}
        payload = {
            "kind": "upscale",
            "source": str(self.source),
            "upscaler": "relayvsr",
        }
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=gpu):
            command, normalized = build_upscale_command(
                payload, self.settings, self.output_dir / "up.mp4"
            )
        self.assertEqual(argument_after(command, "--vram-budget"), "6gb")
        # 超分阶段不加载 DiT，低显存渲染专用的 qkv/preload 参数会被 RelayVSR 拒绝。
        self.assertNotIn("--preload-codecs", command)
        self.assertNotIn("--qkv-chunk", command)
        self.assertEqual(normalized["preload_codecs"], "")
        self.assertEqual(normalized["qkv_chunk"], "")
        self.assertEqual(normalized["vram_budget_source"], "auto_safe")


if __name__ == "__main__":
    unittest.main()
