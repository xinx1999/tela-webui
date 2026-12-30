"""Contract tests for the unified render/upscale plan compiler."""
from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path

from webui.base.core import ApiError
from webui.base.payload_schema import normalize_payload
from webui.engine.commands import (
    compile_render_plan,
    compile_upscale_plan,
    preview_render_command,
)


class PayloadSchemaTests(unittest.TestCase):
    def test_unknown_fields_are_dropped_and_reported(self) -> None:
        clean, ignored = normalize_payload(
            "render",
            {"mode": "t2va", "prompt": "x", "spark": True, "bogus": 1, "typo_fild": 2},
        )
        self.assertEqual(clean, {"mode": "t2va", "prompt": "x", "spark": True})
        self.assertEqual(ignored, ["bogus", "typo_fild"])

    def test_upscale_and_render_whitelists_stay_separate(self) -> None:
        upscale_clean, _ = normalize_payload(
            "upscale",
            {"kind": "upscale", "source": "a.mp4", "upscaler": "relayvsr", "storyboard": []},
        )
        self.assertEqual(
            upscale_clean,
            {"kind": "upscale", "source": "a.mp4", "upscaler": "relayvsr"},
        )
        render_clean, _ = normalize_payload(
            "render",
            {"mode": "t2va", "prompt": "x", "upscaler_detail": 0.5},
        )
        self.assertEqual(render_clean, {"mode": "t2va", "prompt": "x"})


class PlanCompilerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        (self.models_dir / "upscale_models").mkdir(parents=True)
        (self.models_dir / "vae").mkdir(parents=True)
        (self.models_dir / "upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors").write_bytes(b"weights")
        (self.models_dir / "vae/relayvsr_flash_vae_x2_fp32.safetensors").write_bytes(b"vae")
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
        self.source = self.root / "source.mp4"
        self.source.write_bytes(b"video")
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

    def _compile(self, payload: dict[str, object], **kwargs: object) -> dict:
        return compile_render_plan(
            payload,
            self.settings,
            self.output_dir / "compiled.mp4",
            **kwargs,
        )

    def test_clean_payload_compiles_with_effective_and_readiness(self) -> None:
        result = self._compile(self._payload())
        self.assertTrue(result["ok"], result["errors"])
        self.assertIn("--prompt", result["command"])
        self.assertIn("--checkpoint", result["command"])
        self.assertEqual(result["ignored_fields"], [])

        effective = result["effective"]
        self.assertEqual(effective["mode"], "t2va")
        self.assertEqual(effective["width"], 736)
        self.assertEqual(effective["steps"], 8)
        self.assertEqual(effective["sampler"], "euler")
        self.assertEqual(effective["frames"], 73)
        self.assertEqual(effective["checkpoint"], "checkpoint.safetensors")
        self.assertTrue(result["readiness"]["ready"], result["readiness"])

    def test_precheck_conflict_blocks_command(self) -> None:
        result = self._compile(self._payload(cfg=2.0))
        self.assertFalse(result["ok"])
        self.assertIsNone(result["command"])
        codes = [item["code"] for item in result["errors"]]
        self.assertIn("cfg_requires_negative", codes)
        self.assertEqual(result["effective"], {})
        self.assertFalse(result["readiness"]["ready"])

    def test_build_only_errors_become_build_error_conflicts(self) -> None:
        cases = (
            {"width": 100},
            {"sampler": "not-a-sampler"},
            {"audio": "weird"},
        )
        for overrides in cases:
            with self.subTest(overrides=overrides):
                result = self._compile(self._payload(**overrides))
                self.assertFalse(result["ok"])
                self.assertIsNone(result["command"])
                error = result["errors"][0]
                self.assertEqual(error["code"], "build_error")
                self.assertEqual(error["severity"], "error")
                with self.assertRaises(ApiError) as caught:
                    preview_render_command(self._payload(**overrides), self.settings)
                self.assertEqual(caught.exception.message, error["message"])

    def test_preview_reports_effective_readiness_and_ignored_fields(self) -> None:
        payload = self._payload(typo_field=123)
        preview = preview_render_command(payload, self.settings)
        self.assertIn("--prompt", preview["arguments"])
        self.assertEqual(preview["effective"]["width"], 736)
        self.assertTrue(preview["readiness"]["ready"])
        self.assertEqual(preview["ignored_fields"], ["typo_field"])
        self.assertIsInstance(preview["conflicts"], list)

    def test_legacy_save_dtype_field_is_ignored(self) -> None:
        result = self._compile(self._payload(save_dtype="bf16"))
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(result["ignored_fields"], ["save_dtype"])
        self.assertNotIn("--save-dtype", result["command"])

    def test_preview_raises_same_message_as_compiler(self) -> None:
        payload = self._payload(width=100)
        compiled = self._compile(payload)
        with self.assertRaises(ApiError) as caught:
            preview_render_command(payload, self.settings)
        self.assertEqual(caught.exception.message, compiled["errors"][0]["message"])

    def test_dry_run_does_not_write_storyboard_file(self) -> None:
        payload = self._payload(
            storyboard=[
                {"prompt": "Shot one.", "seconds": 2},
                {"prompt": "Shot two.", "seconds": 2},
            ]
        )
        result = self._compile(payload, dry_run=True)
        self.assertTrue(result["ok"], result["errors"])
        self.assertFalse(list(self.output_dir.glob("*.storyboard.json")))

    def test_readiness_reports_missing_tela(self) -> None:
        settings = dict(self.settings)
        settings["tela_path"] = str(self.root / "missing-tela.exe")
        result = compile_render_plan(
            self._payload(), settings, self.output_dir / "compiled.mp4", dry_run=True
        )
        self.assertTrue(result["ok"])
        self.assertFalse(result["readiness"]["ready"])
        self.assertTrue(any("Tela" in reason for reason in result["readiness"]["reasons"]))

    def test_upscale_plan_compiles_and_reports_effective(self) -> None:
        result = compile_upscale_plan(
            {"kind": "upscale", "source": str(self.source), "upscaler": "relayvsr:x2", "scale": "2"},
            self.settings,
            self.output_dir / "upscaled.mp4",
        )
        self.assertTrue(result["ok"], result["errors"])
        self.assertIn("--upscaler", result["command"])
        self.assertEqual(result["effective"]["mode"], "upscale")
        self.assertEqual(result["effective"]["source_kind"], "video")
        self.assertEqual(result["effective"]["output_extension"], ".mp4")
        self.assertTrue(result["readiness"]["ready"], result["readiness"])

    def test_upscale_plan_reports_precheck_errors(self) -> None:
        result = compile_upscale_plan(
            {"kind": "upscale", "source": "", "upscaler": ""},
            self.settings,
            self.output_dir / "upscaled.mp4",
        )
        self.assertFalse(result["ok"])
        self.assertIsNone(result["command"])
        codes = [item["code"] for item in result["errors"]]
        self.assertIn("upscale_source_missing", codes)
        self.assertIn("upscale_model_missing", codes)


if __name__ == "__main__":
    unittest.main()
