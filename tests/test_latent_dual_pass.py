"""Contract tests for the structured latent-upscaler and dual-pass wrapper."""
from __future__ import annotations

import json
import os
import struct
import tempfile
import time
import unittest
from pathlib import Path

from webui.engine.commands import (
    build_render_command,
    compile_render_plan,
    precheck_render_payload,
    preview_render_command,
)
from webui.base.core import ApiError
from webui.base.payload_schema import normalize_payload
from webui.server import JobManager

try:
    from webui.support import MemorySettings, argument_after, arguments_after
except ImportError:
    from support import MemorySettings, argument_after, arguments_after


class LatentDualPassTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        latent_dir = self.models_dir / "latent_upscale_models"
        latent_dir.mkdir(parents=True)
        self.latent = latent_dir / "upsampler.safetensors"
        self.latent.write_bytes(b"latent-upscaler")
        lora_dir = self.models_dir / "loras"
        lora_dir.mkdir()
        self.lora = lora_dir / "detail.safetensors"
        self.lora.write_bytes(b"lora")
        self.lora2 = lora_dir / "extra.safetensors"
        self.lora2.write_bytes(b"lora2")
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self._write_checkpoint()
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _write_checkpoint(self) -> None:
        self.checkpoint = self.root / "checkpoint.safetensors"
        header = json.dumps(
            {
                "__metadata__": {"format": "pt"},
                "w": {"dtype": "BF16", "shape": [1], "data_offsets": [0, 2]},
            }
        ).encode("utf-8")
        self.checkpoint.write_bytes(struct.pack("<Q", len(header)) + header + b"\0\0")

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

    def _build(self, **overrides: object):
        return build_render_command(
            self._payload(**overrides),
            self.settings,
            self.output_dir / "compiled.mp4",
        )

    # --- structured latent upscaler -------------------------------------
    def test_schema_keeps_structured_fields(self) -> None:
        clean, ignored = normalize_payload(
            "render",
            {
                "mode": "t2va",
                "prompt": "x",
                "latent_upscaler_mode": "refine",
                "latent_upscaler_s1": "3",
                "dual_pass_enabled": True,
                "dual_pass_split_step": "4",
                "dual_pass_sampler": "euler",
                "dual_pass_extra_loras": [],
            },
        )
        self.assertEqual(ignored, [])
        self.assertEqual(clean["latent_upscaler_mode"], "refine")
        self.assertTrue(clean["dual_pass_enabled"])
        self.assertEqual(clean["dual_pass_split_step"], "4")

    def test_structured_split_auto_allocates_steps(self) -> None:
        command, normalized = self._build(
            latent_upscaler="upsampler.safetensors",
            latent_upscaler_mode="split",
        )
        expected = f"{self.latent.resolve()}:6+2"
        self.assertEqual(argument_after(command, "--latent-upscaler"), expected)
        meta = normalized["latent_upscaler_meta"]
        self.assertTrue(meta["enabled"])
        self.assertTrue(meta["structured"])
        self.assertEqual((meta["mode"], meta["s1"], meta["s2"]), ("split", 6, 2))

    def test_structured_split_explicit_with_sigma_and_size(self) -> None:
        command, normalized = self._build(
            latent_upscaler="upsampler.safetensors",
            latent_upscaler_mode="split",
            latent_upscaler_s1=5,
            latent_upscaler_s2=3,
            latent_upscaler_split_sigma=0.5,
            latent_upscaler_size="1920x1088",
        )
        expected = f"{self.latent.resolve()}:5+3:split=0.5:size=1920x1088"
        self.assertEqual(argument_after(command, "--latent-upscaler"), expected)
        self.assertEqual(normalized["latent_upscaler_meta"]["size"], "1920x1088")

    def test_structured_refine_and_upscale_only(self) -> None:
        command, normalized = self._build(
            latent_upscaler="upsampler.safetensors",
            latent_upscaler_mode="refine",
            latent_upscaler_denoise=0.55,
            latent_upscaler_steps=2,
        )
        self.assertEqual(
            argument_after(command, "--latent-upscaler"),
            f"{self.latent.resolve()}:denoise=0.55:steps=2",
        )
        self.assertEqual(normalized["latent_upscaler_meta"]["mode"], "refine")

        command, _ = self._build(
            latent_upscaler="upsampler.safetensors",
            latent_upscaler_mode="upscale_only",
            latent_upscaler_scale=4,
        )
        self.assertEqual(
            argument_after(command, "--latent-upscaler"),
            f"{self.latent.resolve()}:x4",
        )

    def test_structured_same_size_refine_uses_none_model(self) -> None:
        command, normalized = self._build(
            latent_upscaler="none",
            latent_upscaler_mode="refine",
            latent_upscaler_denoise=0.5,
        )
        self.assertEqual(
            argument_after(command, "--latent-upscaler"), "none:denoise=0.5"
        )
        self.assertEqual(normalized["latent_upscaler_meta"]["base"], "none")

    def test_legacy_raw_spec_still_supported(self) -> None:
        command, normalized = self._build(
            latent_upscaler="upsampler.safetensors:5+3:size=1472x2624"
        )
        expected = f"{self.latent.resolve()}:5+3:size=1472x2624"
        self.assertEqual(argument_after(command, "--latent-upscaler"), expected)
        self.assertFalse(normalized["latent_upscaler_meta"]["structured"])
        self.assertEqual(normalized["latent_upscaler_meta"]["s1"], 5)

        # The updated UI always sends the default mode with empty options;
        # a saved legacy raw spec must keep its modifiers in that case.
        command, normalized = self._build(
            latent_upscaler="upsampler.safetensors:5+3",
            latent_upscaler_mode="split",
            latent_upscaler_s1="",
            latent_upscaler_s2="",
            latent_upscaler_split_sigma="",
            latent_upscaler_denoise="",
            latent_upscaler_scale="",
            latent_upscaler_size="",
            latent_upscaler_steps="",
        )
        self.assertEqual(
            argument_after(command, "--latent-upscaler"),
            f"{self.latent.resolve()}:5+3",
        )
        self.assertFalse(normalized["latent_upscaler_meta"]["structured"])
        self.assertEqual(normalized["latent_upscaler_meta"]["s1"], 5)

    def test_structured_latent_invalid_values_raise(self) -> None:
        for overrides in (
            {"latent_upscaler_mode": "bogus"},
            {"latent_upscaler_denoise": 1.5},
            {"latent_upscaler_size": "1000x1000"},
            {"latent_upscaler_split_sigma": 1.2},
            {"latent_upscaler_steps": 3},
            {"latent_upscaler_scale": 1.0},
            {"latent_upscaler_mode": "upscale_only", "latent_upscaler": "none"},
            # explicit S1+S2 must equal steps
            {"latent_upscaler_s1": 5, "latent_upscaler_s2": 2},
        ):
            with self.subTest(overrides=overrides):
                data = {"latent_upscaler": "upsampler.safetensors"}
                data.update(overrides)
                with self.assertRaises(ApiError):
                    self._build(**data)

    def test_precheck_structured_latent_offers_step_fix(self) -> None:
        result = precheck_render_payload(
            self._payload(
                latent_upscaler="upsampler.safetensors",
                latent_upscaler_mode="split",
                latent_upscaler_s1=5,
                latent_upscaler_s2=2,
            ),
            self.settings,
        )
        self.assertFalse(result["ok"])
        conflict = next(
            item for item in result["errors"] if item["code"] == "latent_upscaler_conflict"
        )
        self.assertEqual(conflict.get("fix_label"), "步数设为 7")
        self.assertEqual(conflict.get("fix_patch"), {"steps": 7})

    # --- dual-pass wrapper ----------------------------------------------
    def test_dual_pass_builds_paired_commands(self) -> None:
        command, normalized = self._build(dual_pass_enabled=True)
        meta = normalized["dual_pass"]
        self.assertTrue(meta["active"])
        self.assertEqual((meta["split_step"], meta["total_steps"]), (5, 8))
        latent_path = normalized["dual_pass_latent_path"]
        self.assertTrue(latent_path.endswith("compiled_p1_latent.safetensors"))
        self.assertEqual(latent_path, meta["latent_path"])

        dual_command = normalized["dual_pass_command"]
        self.assertEqual(argument_after(command, "--stop-after-step"), "5")
        self.assertEqual(argument_after(command, "-o"), latent_path)
        self.assertNotIn("--resume-step", command)
        self.assertNotIn("--canvas", command)
        self.assertNotIn("--upscaler", command)

        self.assertEqual(argument_after(dual_command, "--canvas"), latent_path)
        self.assertEqual(argument_after(dual_command, "--resume-step"), "5")
        self.assertEqual(argument_after(dual_command, "--denoise"), "1")
        self.assertEqual(argument_after(dual_command, "-o"), str(self.output_dir / "compiled.mp4"))
        self.assertNotIn("--stop-after-step", dual_command)
        # Shared sampling/prompt flags appear in both passes.
        for flag in ("--checkpoint", "--prompt", "--steps", "--seed"):
            self.assertIn(flag, command)
            self.assertIn(flag, dual_command)
        self.assertIn("阶段 1/2", meta["command_display"])
        self.assertIn("阶段 2/2", meta["command_display"])

    def test_dual_pass_pass2_overrides_sampler_spark_and_lora(self) -> None:
        command, normalized = self._build(
            dual_pass_enabled=True,
            dual_pass_split_step=4,
            dual_pass_sampler="lcm",
            dual_pass_spark_mode="off",
            dual_pass_lora="none",
            loras=[{"path": str(self.lora), "strength": 1.0, "modifier": ""}],
            upscaler="relayvsr",
        )
        dual_command = normalized["dual_pass_command"]
        self.assertEqual(argument_after(command, "--sampler"), "euler")
        self.assertEqual(argument_after(dual_command, "--sampler"), "lcm")
        self.assertEqual(argument_after(command, "--spark"), "on")
        self.assertEqual(argument_after(dual_command, "--spark"), "off")
        self.assertIn(str(self.lora.resolve()), arguments_after(command, "--lora")[0])
        self.assertEqual(arguments_after(dual_command, "--lora"), ["none"])
        # Pixel upscaler runs only after the latent handoff (pass 2).
        self.assertNotIn("--upscaler", command)
        self.assertIn("--upscaler", dual_command)
        self.assertNotIn("--stop-after-step", dual_command)

    def test_dual_pass_lora_override_and_extra_loras(self) -> None:
        command, normalized = self._build(
            dual_pass_enabled=True,
            dual_pass_lora="detail.safetensors",
            dual_pass_lora_strength=0.7,
            dual_pass_extra_loras=[{"path": str(self.lora2), "strength": 0.5, "modifier": "branch"}],
            loras=[{"path": str(self.lora2), "strength": 1.0, "modifier": ""}],
        )
        dual_loras = arguments_after(normalized["dual_pass_command"], "--lora")
        self.assertEqual(len(dual_loras), 2)
        self.assertIn(str(self.lora.resolve()), dual_loras[0])
        self.assertTrue(dual_loras[0].endswith(":0.7"))
        self.assertIn(str(self.lora2.resolve()), dual_loras[1])
        self.assertTrue(dual_loras[1].endswith(":0.5:branch"))
        # Pass 1 keeps the primary LoRA list untouched.
        self.assertEqual(len(arguments_after(command, "--lora")), 1)

    def test_dual_pass_default_split_and_knots_sigma(self) -> None:
        _, normalized = self._build(
            dual_pass_enabled=True,
            steps=10,
            knots="0.1,0.3,0.5,0.7,0.9",
            dual_pass_split_step=2,
        )
        meta = normalized["dual_pass"]
        self.assertEqual(meta["total_steps"], 4)
        self.assertEqual(meta["split_step"], 2)
        self.assertAlmostEqual(meta["split_sigma"], 0.5)

    def test_dual_pass_conflicts_build_and_precheck_agree(self) -> None:
        cases = [
            ("image_mode", {"mode": "image", "workflow": "image", "frames": 1}),
            ("storyboard", {"storyboard": [{"prompt": "shot", "seconds": 5}], "prompt": "shot"}),
            ("canvas", {"canvas": str(self.checkpoint)}),
            ("latent_upscaler", {"latent_upscaler": "upsampler.safetensors", "latent_upscaler_mode": "split"}),
            ("spectral", {"spectral": "on"}),
            ("window", {"window_frames": "73", "window_overlap": "22"}),
            ("manual_handoff", {"stop_after_step": "4"}),
            ("decode_off", {"decode": "off"}),
            ("split_step", {"dual_pass_split_step": 8}),
            ("sampler", {"dual_pass_sampler": "bogus"}),
            ("long_video", {"frames": 600}),
        ]
        for code, overrides in cases:
            with self.subTest(code=code):
                payload = self._payload(dual_pass_enabled=True, **overrides)
                pre = precheck_render_payload(payload, self.settings)
                self.assertFalse(pre["ok"], pre)
                with self.assertRaises(ApiError):
                    self._build(dual_pass_enabled=True, **overrides)
                compiled = compile_render_plan(
                    payload, self.settings, self.output_dir / "compiled.mp4"
                )
                self.assertFalse(compiled["ok"])
                messages = [item["message"] for item in compiled["errors"]]
                self.assertTrue(messages)

    def test_dual_pass_precheck_fix_patches(self) -> None:
        result = precheck_render_payload(
            self._payload(dual_pass_enabled=True, dual_pass_split_step=8),
            self.settings,
        )
        conflict = next(
            item for item in result["errors"] if item["code"] == "dual_pass_invalid_split_step"
        )
        self.assertEqual(conflict.get("fix_patch"), {"dual_pass_split_step": 5})
        self.assertIn("5", conflict.get("fix_label", ""))

        result = precheck_render_payload(
            self._payload(dual_pass_enabled=True, latent_upscaler="upsampler.safetensors", latent_upscaler_mode="split"),
            self.settings,
        )
        conflict = next(
            item
            for item in result["errors"]
            if item["code"] == "dual_pass_latent_upscaler_mutex"
        )
        self.assertEqual(conflict.get("fix_patch"), {"latent_upscaler": ""})

    def test_dual_pass_preview_exposes_both_stages(self) -> None:
        preview = preview_render_command(
            self._payload(dual_pass_enabled=True),
            self.settings,
        )
        self.assertIn("阶段 1/2", preview["command"])
        self.assertIn("阶段 2/2", preview["command"])
        self.assertIsNotNone(preview["dual_pass"])
        self.assertIn("--resume-step", preview["dual_pass"]["command"])
        self.assertTrue(preview["effective"]["dual_pass"]["active"])

        plan = compile_render_plan(
            self._payload(dual_pass_enabled=True), self.settings, self.output_dir / "compiled.mp4"
        )
        self.assertTrue(plan["ok"], plan["errors"])
        self.assertEqual(
            plan["effective"]["dual_pass"]["split_step"],
            preview["effective"]["dual_pass"]["split_step"],
        )

    def test_dual_pass_job_runs_two_stages_and_cleans_latent(self) -> None:
        if os.name == "nt":
            fake = self.root / "fake-tela.cmd"
            fake.write_text(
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
                "echo FAKE_RENDER_OK>\"%out%\"\r\n"
                "exit /b 0\r\n",
                encoding="ascii",
            )
        else:
            fake = self.root / "fake-tela.sh"
            fake.write_text(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "while [ $# -gt 0 ]; do\n"
                "  if [ \"$1\" = \"-o\" ]; then out=\"$2\"; shift 2; else shift; fi\n"
                "done\n"
                "echo FAKE_RENDER_OK > \"$out\"\n",
                encoding="utf-8",
            )
            fake.chmod(0o755)
        settings = MemorySettings(
            {
                "tela_path": str(fake),
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir.parent),
                "offline": True,
            }
        )
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            job = manager.create_job(
                self._payload(dual_pass_enabled=True, dual_pass_split_step=5)
            )
            deadline = time.monotonic() + 15
            current = job
            while time.monotonic() < deadline:
                current = manager.get_job(job["id"])
                if current["status"] not in {"queued", "running"}:
                    break
                time.sleep(0.05)
            self.assertEqual(current["status"], "completed", current.get("error"))
            self.assertTrue(current["output_url"].endswith("/output"))
            output_path = self.output_dir / f"{job['id']}.mp4"
            self.assertTrue(output_path.is_file())
            latent = Path(current["params"]["dual_pass_latent_path"])
            # 清理在 worker 的 finally 中执行，可能略晚于状态落盘，等一小段时间避免竞态。
            cleanup_deadline = time.monotonic() + 5
            while latent.exists() and time.monotonic() < cleanup_deadline:
                time.sleep(0.05)
            self.assertFalse(latent.exists(), "pass-1 latent should be cleaned up")
            logs = manager.read_logs(job["id"], tail=200)["text"]
            self.assertIn("双采阶段 1/2", logs)
            self.assertIn("双采阶段 2/2", logs)
            self.assertTrue(current["params"]["dual_pass"]["active"])
        finally:
            manager.shutdown()


if __name__ == "__main__":
    unittest.main()
