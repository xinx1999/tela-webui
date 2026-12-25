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
    def test_safe_line_scales_with_total_vram(self) -> None:
        self.assertEqual(vram_guard.compute_safe_vram_gb(0, 0), 0.0)
        # Hardware-scaled reserve-1GB rule: 8G -> 7gb, 16G -> 15gb, 12G -> 11gb.
        self.assertEqual(vram_guard.compute_safe_vram_gb(8.0, 7.2), 7.0)
        self.assertEqual(vram_guard.compute_safe_vram_gb(16.0, 15.0), 15.0)
        self.assertEqual(vram_guard.compute_safe_vram_gb(16.0, 15.5), 15.0)
        self.assertEqual(vram_guard.compute_safe_vram_gb(12.0, 11.0), 11.0)
        self.assertEqual(vram_guard.compute_safe_vram_gb(24.0, 0.0), 23.0)
        # idle fallback when free is below 45% of total
        self.assertEqual(vram_guard.compute_safe_vram_gb(8.0, 1.0), 7.0)
        # real compute occupancy still pulls the budget down
        self.assertEqual(vram_guard.compute_safe_vram_gb(8.0, 4.5), 4.1)

    def test_budget_formatting_tiers(self) -> None:
        self.assertEqual(vram_guard.format_vram_budget_gb(6.3, 8.0), "6gb")
        self.assertEqual(vram_guard.format_vram_budget_gb(7.0, 8.0), "7gb")
        self.assertEqual(vram_guard.format_vram_budget_gb(15.0, 15.99), "15gb")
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
        self.assertEqual(plan["budget"], "7gb")
        self.assertEqual(plan["source"], "auto_safe")
        self.assertEqual(plan["safe_gb"], 7.0)
        self.assertTrue(plan["low_vram"])
        self.assertEqual(vram_guard.resolve_vram_plan("auto", snapshot=low)["budget"], "7gb")
        card16 = {"index": 0, "name": "RTX 5070 Ti", "total_gb": 16.0, "free_gb": 14.5}
        plan16 = vram_guard.resolve_vram_plan("", snapshot=card16)
        self.assertEqual(plan16["budget"], "15gb")
        self.assertEqual(plan16["safe_gb"], 15.0)

        high = {"index": 0, "name": "RTX 4090", "total_gb": 24.0, "free_gb": 22.0}
        plan_high = vram_guard.resolve_vram_plan("", snapshot=high)
        self.assertEqual(plan_high["budget"], "23gb")
        self.assertFalse(plan_high["low_vram"])

    def test_auto_without_gpu_probe_passes_nothing(self) -> None:
        plan = vram_guard.resolve_vram_plan("auto", snapshot=None)
        self.assertEqual(plan["budget"], "")
        self.assertEqual(plan["source"], "auto")
        self.assertFalse(plan["low_vram"])

    def test_desktop_vram_jitter_does_not_cliff_8gb_to_5gb(self) -> None:
        # Regression for 2026-12-25 failure: 8.0 GB card with 6.41 GiB free
        # (normal desktop/browser footprint) produced safe_gb=5.9 -> floor 5gb,
        # forcing Tela to auto-window a single-pass-able 209f render.
        gpu = {"index": 0, "name": "RTX 4060 Laptop", "total_gb": 8.0, "free_gb": 6.41}
        plan = vram_guard.resolve_vram_plan("", snapshot=gpu)
        self.assertEqual(plan["budget"], "7gb")
        self.assertEqual(plan["safe_gb"], 7.0)
        # Real compute occupancy dropping well below idle_avail still lowers it.
        busy = {"index": 0, "name": "RTX 4060 Laptop", "total_gb": 8.0, "free_gb": 4.5}
        self.assertLess(vram_guard.resolve_vram_plan("", snapshot=busy)["safe_gb"], 7.0)
        # format_vram_budget_gb rounds to nearest GB instead of flooring.
        self.assertEqual(vram_guard.format_vram_budget_gb(5.9, 8.0), "6gb")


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
        self.assertEqual(argument_after(command, "--vram-budget"), "7gb")
        self.assertEqual(argument_after(command, "--preload-codecs"), "off")
        self.assertEqual(argument_after(command, "--qkv-chunk"), "auto")
        self.assertEqual(normalized["vram_budget_effective"], "7gb")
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
        self.assertEqual(argument_after(command, "--vram-budget"), "23gb")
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
        self.assertEqual(argument_after(command, "--vram-budget"), "7gb")
        # 超分阶段不加载 DiT，低显存渲染专用的 qkv/preload 参数会被 RelayVSR 拒绝。
        self.assertNotIn("--preload-codecs", command)
        self.assertNotIn("--qkv-chunk", command)
        self.assertEqual(normalized["preload_codecs"], "")
        self.assertEqual(normalized["qkv_chunk"], "")
        self.assertEqual(normalized["vram_budget_source"], "auto_safe")


class ShortVideoBeatWindowTests(unittest.TestCase):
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
            "device": "0",
            "vram_budget": "7gb",
        }
        self.payload = {
            "mode": "t2va",
            "workflow": "text",
            "prompt": "seg1 || seg2 || seg3 || seg4",
            "checkpoint": str(self.checkpoint),
            "width": 1312,
            "height": 736,
            "frames": 209,
            "sampler": "lcm",
            "steps": 6,
            "cfg": 1.0,
            "refs": [],
            "refmods": [],
            "window_frames": "",
            "window_overlap": "",
        }
        self.gpu = {"index": 0, "name": "RTX 4060", "total_gb": 8.0, "free_gb": 6.41}

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _precheck(self, payload: dict) -> dict:
        from webui.engine.precheck import precheck_render_payload

        return precheck_render_payload(payload, self.settings, None)

    def test_manual_windows_dropping_beats_fail_fast_and_offers_fix(self) -> None:
        # 124f window + 39f overlap on 209f gives 2 windows for 4 beats.
        payload = {**self.payload, "window_frames": "124", "window_overlap": "39"}
        result = self._precheck(payload)
        codes = [item["code"] for item in result["errors"]]
        self.assertIn("window_beats_mismatch", codes)
        item = next(i for i in result["errors"] if i["code"] == "window_beats_mismatch")
        self.assertEqual(item["fix_patch"], {"window_frames": "90", "window_overlap": "39"})
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=self.gpu):
            with self.assertRaisesRegex(Exception, "丢弃后 2 段"):
                build_render_command(payload, self.settings, self.output_dir / "bad.mp4")

    def test_one_click_fix_patch_produces_matching_windows(self) -> None:
        payload = {
            **self.payload,
            "window_frames": "90",
            "window_overlap": "39",
        }
        codes = [item["code"] for item in self._precheck(payload)["errors"]]
        self.assertNotIn("window_beats_mismatch", codes)
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=self.gpu):
            command, normalized = build_render_command(
                payload, self.settings, self.output_dir / "ok.mp4"
            )
        self.assertEqual(argument_after(command, "--window-frames"), "90")
        self.assertEqual(argument_after(command, "--window-overlap"), "39")
        self.assertFalse(
            any("末尾几段" in w for w in normalized.get("warnings", []))
        )

    def test_auto_window_with_multi_beats_warns_but_does_not_block(self) -> None:
        result = self._precheck(self.payload)
        warn_codes = [item["code"] for item in result["warnings"]]
        self.assertIn("short_video_beats_auto_window", warn_codes)
        settings_auto = {**self.settings, "vram_budget": ""}
        with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=self.gpu):
            command, normalized = build_render_command(
                self.payload, settings_auto, self.output_dir / "warn.mp4"
            )
        self.assertNotIn("--window-frames", command)
        self.assertTrue(any("末尾几段" in w for w in normalized.get("warnings", [])))
        self.assertEqual(normalized["vram_budget_effective"], "7gb")


if __name__ == "__main__":
    unittest.main()
