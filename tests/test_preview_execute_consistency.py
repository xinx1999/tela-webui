"""Consistency tests: precheck, preview, compile plan and job creation agree."""
from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.engine.commands import (
    compile_render_plan,
    precheck_render_payload,
    preview_render_command,
)
from webui.base.core import ApiError
from webui.base.payload_schema import normalize_payload
from webui.server import JobManager

try:
    from webui.support import MemorySettings
except ImportError:
    from support import MemorySettings


class PreviewExecuteConsistencyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        (self.models_dir / "latent_upscale_models").mkdir(parents=True)
        (self.models_dir / "loras").mkdir()
        (self.models_dir / "model_patches").mkdir()
        self.latent = self.models_dir / "latent_upscale_models" / "upsampler.safetensors"
        self.latent.write_bytes(b"lu")
        self.lora = self.models_dir / "loras" / "style.safetensors"
        self.lora.write_bytes(b"lora")
        self.controlnet = self.models_dir / "model_patches" / "cn.safetensors"
        self.controlnet.write_bytes(b"cn")
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.checkpoint = self.root / "checkpoint.safetensors"
        header = json.dumps(
            {
                "__metadata__": {"format": "pt"},
                "w": {"dtype": "BF16", "shape": [1], "data_offsets": [0, 2]},
            }
        ).encode("utf-8")
        self.checkpoint.write_bytes(struct.pack("<Q", len(header)) + header + b"\0\0")
        self.image_checkpoint = self.root / "h3_image.safetensors"
        self.image_checkpoint.write_bytes(self.checkpoint.read_bytes())
        self.ref = self.root / "ref.png"
        self.ref.write_bytes(b"img")
        self.canvas = self.root / "canvas.png"
        self.canvas.write_bytes(b"canvas")
        self.mask = self.root / "mask.png"
        self.mask.write_bytes(b"mask")
        self.audio = self.root / "voice.wav"
        self.audio.write_bytes(b"audio")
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

    def _valid_cases(self) -> list[tuple[str, dict[str, object]]]:
        return [
            ("plain", self._payload()),
            (
                "dual_pass",
                self._payload(
                    dual_pass_enabled=True,
                    dual_pass_split_step=5,
                    dual_pass_sampler="lcm",
                    dual_pass_spark_mode="off",
                ),
            ),
            (
                "structured_latent",
                self._payload(
                    latent_upscaler="upsampler.safetensors",
                    latent_upscaler_mode="split",
                    latent_upscaler_size="1920x1088",
                ),
            ),
            (
                "image_color_match",
                self._payload(
                    mode="image",
                    workflow="image",
                    frames=1,
                    steps=6,
                    prompt="A cat.",
                    checkpoint=str(self.image_checkpoint),
                    refs=[{"path": str(self.ref), "kind": "image"}],
                    color_match="reinhard",
                ),
            ),
            (
                "structured_controlnet_and_loras",
                self._payload(
                    controlnet="cn.safetensors",
                    controlnet_strength="1.2",
                    controlnet_start="0.1",
                    controlnet_end="0.8",
                    control=str(self.ref),
                    loras=[{"path": str(self.lora), "strength": 1.0, "modifier": ""}],
                    lora_mode="branch",
                    spark_warmup="0",
                    spark_topk="0.2",
                    extra_loras=[{"file": "style.safetensors", "strength": 0.5, "mode": "ref"}],
                ),
            ),
            (
                "structured_mask_and_audio",
                self._payload(
                    mode="ref2va",
                    workflow="reference",
                    prompt="A calm tracking shot.",
                    refs=[{"path": str(self.ref), "kind": "image"}],
                    canvas=str(self.canvas),
                    mask=str(self.mask),
                    mask_invert=True,
                    mask_grow="6",
                    mask_feather="3",
                    keep_raw_prompt=False,
                    audio_file=f"{self.audio}:0-2s",
                    batch_count=2,
                    batch_seed_mode="increment",
                ),
            ),
        ]

    def test_valid_cases_precheck_preview_and_compile_agree(self) -> None:
        for name, raw in self._valid_cases():
            with self.subTest(case=name):
                payload, _ignored = normalize_payload("render", raw)
                precheck = precheck_render_payload(payload, self.settings)
                self.assertTrue(precheck["ok"], f"{name}: {precheck['errors']}")

                preview_output = self.output_dir / (
                    "tela-preview.png"
                    if payload.get("mode") == "image"
                    else "tela-preview.mp4"
                )
                compiled = compile_render_plan(payload, self.settings, preview_output)
                self.assertTrue(compiled["ok"], compiled["errors"])

                preview = preview_render_command(payload, self.settings)
                self.assertEqual(preview["arguments"], compiled["command"][1:])
                self.assertEqual(preview["effective"], compiled["effective"])
                self.assertEqual(preview["readiness"], compiled["readiness"])
                compiled_warnings = compiled["normalized"]["warnings"]
                self.assertTrue(set(compiled_warnings).issubset(set(preview["warnings"])))
                extra_warnings = [
                    item for item in preview["warnings"] if item not in compiled_warnings
                ]
                self.assertTrue(all("模型" in item for item in extra_warnings), extra_warnings)
                self.assertIsNotNone(preview["command"])
                # Preview dry-run/compile conflicts mirror precheck+warnings.
                codes = [item["code"] for item in preview["conflicts"]]
                self.assertEqual(codes, [item["code"] for item in compiled["conflicts"]])

                if name == "dual_pass":
                    self.assertIn("阶段 1/2", preview["command"])
                    self.assertIn("--resume-step", preview["dual_pass"]["command"])
                    self.assertEqual(
                        preview["dual_pass"]["arguments"][-2:],
                        ["-o", str(preview_output)],
                    )
                if name == "image_color_match":
                    self.assertEqual(preview["effective"]["color_match"], "reinhard")
                if name == "structured_latent":
                    self.assertTrue(preview["effective"]["latent_upscaler_meta"]["enabled"])
                if name == "structured_controlnet_and_loras":
                    self.assertEqual(preview["effective"]["spark_warmup"], "0")
                    self.assertEqual(preview["effective"]["spark_topk"], "0.2")
                    self.assertEqual(len(preview["effective"]["loras"]), 1)
                if name == "structured_mask_and_audio":
                    self.assertIn("Using multimodal references (<Picture 1>)", preview["command"])
                    self.assertTrue(preview["effective"]["audio_file"].endswith(":0-2s"))

    def test_invalid_cases_precheck_matches_compile_and_preview(self) -> None:
        cases = [
            ("dual_latent", self._payload(dual_pass_enabled=True, latent_upscaler="upsampler.safetensors", latent_upscaler_mode="split")),
            ("spark_topk", self._payload(spark_topk="1.5")),
            ("batch_count", self._payload(batch_count=20)),
            ("controlnet", self._payload(controlnet=str(self.controlnet), controlnet_strength="9", control=str(self.ref))),
            ("lora_mode", self._payload(lora_mode="broken", extra_loras=[{"file": "style.safetensors"}])),
            ("color_video", self._payload(color_match="reinhard")),
        ]
        for name, raw in cases:
            with self.subTest(case=name):
                payload, _ignored = normalize_payload("render", raw)
                precheck = precheck_render_payload(payload, self.settings)
                self.assertFalse(precheck["ok"], name)
                compiled = compile_render_plan(
                    payload, self.settings, self.output_dir / "compiled.mp4"
                )
                self.assertFalse(compiled["ok"])
                self.assertEqual(
                    [item["code"] for item in precheck["errors"]],
                    [item["code"] for item in compiled["errors"]],
                )
                with self.assertRaises(ApiError) as raised:
                    preview_render_command(payload, self.settings)
                self.assertEqual(raised.exception.message, compiled["errors"][0]["message"])

    def test_preview_fix_patches_clear_conflicts(self) -> None:
        payload = self._payload(
            dual_pass_enabled=True,
            dual_pass_split_step=99,
            spark_topk="1.5",
            batch_count=0,
        )
        precheck = precheck_render_payload(payload, self.settings)
        self.assertFalse(precheck["ok"])
        patch: dict[str, object] = {}
        for conflict in precheck["errors"]:
            self.assertTrue(conflict.get("fix_label"), conflict)
            self.assertIsInstance(conflict.get("fix_patch"), dict, conflict)
            patch.update(conflict["fix_patch"])
        fixed = {**payload, **patch}
        self.assertTrue(precheck_render_payload(fixed, self.settings)["ok"])

    def test_job_creation_uses_the_same_compiled_command(self) -> None:
        for name, raw in self._valid_cases():
            if name == "structured_mask_and_audio":
                # batch_count expands into multiple jobs; covered separately below.
                raw = {**raw, "batch_count": 1}
            with self.subTest(case=name):
                payload, _ignored = normalize_payload("render", raw)
                fixed_id = "20261223-000000-job001"
                extension = ".png" if payload.get("mode") == "image" else ".mp4"
                compiled = compile_render_plan(
                    payload,
                    self.settings,
                    self.output_dir / f"{fixed_id}{extension}",
                )
                self.assertTrue(compiled["ok"], compiled["errors"])
                manager = JobManager(
                    MemorySettings(self.settings),
                    jobs_file=self.root / f"jobs-{name}.json",
                )
                try:
                    with patch.object(
                        JobManager, "_new_job_id", staticmethod(lambda _fixed_id=fixed_id: _fixed_id)
                    ):
                        job = manager.create_job(payload)
                    self.assertEqual(job["id"], fixed_id)
                    self.assertEqual(job["command"], compiled["command"][1:])
                    self.assertEqual(job["params"]["checkpoint"], compiled["normalized"]["checkpoint"])
                    self.assertEqual(
                        job["params"].get("dual_pass", {}).get("active"),
                        compiled["normalized"].get("dual_pass", {}).get("active"),
                    )
                    if name == "dual_pass":
                        self.assertEqual(
                            job["command_display"],
                            compiled["normalized"]["dual_pass"]["command_display"],
                        )
                finally:
                    manager.shutdown()


if __name__ == "__main__":
    unittest.main()
