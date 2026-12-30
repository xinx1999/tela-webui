"""Tests for P1 feature-level parameters (batch, controlnet, loras, mask, spark, audio, color)."""
from __future__ import annotations

import json
import os
import struct
import tempfile
import time
import unittest
from pathlib import Path

from webui.base.core import ApiError
from webui.base.payload_schema import normalize_payload
from webui.engine.commands import (
    build_render_command,
    expand_batch_seeds,
    precheck_render_payload,
)
from webui.models.media import color_match_image
from webui.server import ApiError as ServerApiError
from webui.server import JobManager

try:
    from webui.support import MemorySettings, argument_after, arguments_after
except ImportError:
    from support import MemorySettings, argument_after, arguments_after


class P1BackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        (self.models_dir / "loras").mkdir(parents=True)
        (self.models_dir / "model_patches").mkdir()
        self.lora1 = self.models_dir / "loras" / "detail.safetensors"
        self.lora1.write_bytes(b"lora1")
        self.lora2 = self.models_dir / "loras" / "style.safetensors"
        self.lora2.write_bytes(b"lora2")
        self.controlnet = self.models_dir / "model_patches" / "controlnet_union.safetensors"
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
        self.mask = self.root / "mask.png"
        self.mask.write_bytes(b"mask")
        self.canvas = self.root / "canvas.png"
        self.canvas.write_bytes(b"canvas")
        self.audio = self.root / "voice.wav"
        self.audio.write_bytes(b"audio")
        self.reference = self.root / "ref.png"
        self.reference.write_bytes(b"image")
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

    def _build(self, **overrides: object):
        return build_render_command(
            self._payload(**overrides),
            self.settings,
            self.output_dir / "compiled.mp4",
        )

    def _codes(self, result: dict, severity: str = "error") -> list[str]:
        items = result["errors"] if severity == "error" else result["warnings"]
        return [item["code"] for item in items]

    def _find(self, result: dict, code: str) -> dict:
        for item in result["conflicts"]:
            if item["code"] == code:
                return item
        raise AssertionError(f"conflict {code} not found in {self._codes(result)}")

    # --- schema ---------------------------------------------------------
    def test_schema_keeps_p1_fields(self) -> None:
        fields = {
            "mode": "t2va",
            "prompt": "x",
            "controlnet_strength": "1.5",
            "controlnet_start": "0.1",
            "controlnet_end": "0.8",
            "control_media": "c.png",
            "lora2": "a.safetensors",
            "lora2_strength": "0.7",
            "extra_loras": [],
            "lora_mode": "branch",
            "batch_count": 3,
            "batch_seed_mode": "increment",
            "mask_invert": True,
            "mask_grow": 10,
            "mask_feather": 4,
            "spark_tau": "1.0",
            "spark_warmup": "0.1",
            "spark_min_rows": "0",
            "spark_topk": "0.15",
            "audio_file": "voice.wav",
            "keep_raw_prompt": False,
            "color_match": "reinhard",
        }
        clean, ignored = normalize_payload("render", fields)
        self.assertEqual(ignored, [])
        for key in fields:
            self.assertIn(key, clean)

    # --- controlnet -----------------------------------------------------
    def test_controlnet_structured_and_legacy(self) -> None:
        command, normalized = self._build(
            controlnet="controlnet_union.safetensors",
            controlnet_strength="1.5",
            controlnet_start="0.1",
            controlnet_end="0.8",
            control=str(self.canvas),
        )
        expected = f"{self.controlnet.resolve()}:1.5:0.1:0.8"
        self.assertEqual(argument_after(command, "--controlnet"), expected)
        self.assertEqual(normalized["controlnet"], expected)

        # Legacy composite string still parses (no structured fields sent).
        command, _ = self._build(
            controlnet=f"{self.controlnet}:0.7:0.2:0.9",
            control=str(self.canvas),
        )
        self.assertEqual(
            argument_after(command, "--controlnet"),
            f"{self.controlnet.resolve()}:0.7:0.2:0.9",
        )

        # control_media alias works as media input.
        command, _ = self._build(
            controlnet=str(self.controlnet),
            control_media=str(self.canvas),
        )
        self.assertEqual(argument_after(command, "--control"), str(self.canvas.resolve()))

    def test_controlnet_invalid_structured_raises_and_precheck_fixes(self) -> None:
        with self.assertRaises(ApiError):
            self._build(
                controlnet=str(self.controlnet),
                controlnet_strength="9",
                control=str(self.canvas),
            )
        result = precheck_render_payload(
            self._payload(
                controlnet=str(self.controlnet),
                controlnet_strength="9",
                control=str(self.canvas),
            ),
            self.settings,
        )
        conflict = self._find(result, "controlnet_invalid")
        self.assertEqual(conflict["fix_patch"]["controlnet"], "")
        self.assertEqual(conflict["fix_patch"]["controlnet_strength"], "")

    # --- loras ----------------------------------------------------------
    def test_lora_mode_lora2_and_extra_loras(self) -> None:
        with self.assertRaises(ApiError):
            self._build(
                extra_loras=[{"file": "missing.safetensors", "strength": 0.5}],
            )
        command, normalized = self._build(
            loras=[{"path": str(self.lora1), "strength": 1.0, "modifier": ""}],
            lora_mode="ref",
            lora2="style.safetensors",
            lora2_strength="0.6",
        )
        lora_args = arguments_after(command, "--lora")
        self.assertEqual(len(lora_args), 2)
        self.assertEqual(lora_args[0], f"{self.lora1.resolve()}:1:ref")
        self.assertEqual(lora_args[1], f"{self.lora2.resolve()}:0.6:ref")

        # Dedupe: extra lora already selected as primary is skipped; new mode applies.
        command, _ = self._build(
            loras=[{"path": str(self.lora1), "strength": 1.0, "modifier": "fold"}],
            lora_mode="branch",
            extra_loras=[
                {"file": "detail.safetensors", "strength": 0.3, "mode": "ref"},
                {"file": "style.safetensors", "strength": 0.4, "mode": "branch"},
            ],
        )
        lora_args = arguments_after(command, "--lora")
        self.assertEqual(len(lora_args), 2)
        self.assertEqual(lora_args[0], f"{self.lora1.resolve()}:1:fold")
        self.assertEqual(lora_args[1], f"{self.lora2.resolve()}:0.4:branch")

    def test_prequantized_checkpoint_forces_branch_for_extra_loras(self) -> None:
        int4 = self.root / "model_int4.safetensors"
        int4.write_bytes(self.checkpoint.read_bytes())
        command, _ = self._build(
            checkpoint=str(int4),
            lora2="style.safetensors",
            lora2_strength="1.0",
        )
        self.assertEqual(
            arguments_after(command, "--lora"),
            [f"{self.lora2.resolve()}:1:branch"],
        )

    def test_lora_precheck_errors_and_fixes(self) -> None:
        result = precheck_render_payload(
            self._payload(lora_mode="bogus"), self.settings
        )
        self.assertIn("lora_mode_invalid", self._codes(result))
        self.assertEqual(self._find(result, "lora_mode_invalid")["fix_patch"], {"lora_mode": ""})

        result = precheck_render_payload(
            self._payload(lora2="style.safetensors", lora2_strength="9"),
            self.settings,
        )
        conflict = self._find(result, "extra_loras_invalid")
        self.assertEqual(conflict["fix_patch"]["lora2_strength"], "")

    def test_lora_sigma_and_blocks_gating(self) -> None:
        command, normalized = self._build(
            loras=[
                {
                    "path": str(self.lora1),
                    "strength": 0.8,
                    "modifier": "branch",
                    "sigma": "0.76..1.0",
                    "blocks": "0..41",
                }
            ],
        )
        self.assertEqual(
            arguments_after(command, "--lora"),
            [f"{self.lora1.resolve()}:0.8:branch:sigma=0.76..1:blocks=0..41"],
        )
        self.assertEqual(normalized["loras"][0]["sigma"], "0.76..1")
        self.assertEqual(normalized["loras"][0]["blocks"], "0..41")

        command, _ = self._build(
            loras=[],
            extra_loras=[
                f"{self.lora1.name}:0.8:branch:sigma=0.76..1.0:blocks=0..41",
                f"{self.lora1.name}:0.3:branch:sigma=0.0..0.75",
                f"{self.lora1.name}:0.5:fold:blocks=0,5..12",
            ],
        )
        self.assertEqual(
            arguments_after(command, "--lora"),
            [
                f"{self.lora1.resolve()}:0.8:branch:sigma=0.76..1:blocks=0..41",
                f"{self.lora1.resolve()}:0.3:branch:sigma=0..0.75",
                f"{self.lora1.resolve()}:0.5:fold:blocks=0,5..12",
            ],
        )

        # Same file + identical gating dedupes; a different gate is kept.
        command, _ = self._build(
            loras=[
                {
                    "path": str(self.lora1),
                    "strength": 1.0,
                    "modifier": "branch",
                    "sigma": "0.76..1",
                }
            ],
            extra_loras=[
                f"{self.lora1.name}:0.5:branch:sigma=0.76..1",
                f"{self.lora1.name}:0.5:branch:sigma=0..0.75",
            ],
        )
        self.assertEqual(len(arguments_after(command, "--lora")), 2)

    def test_lora_gating_requires_matching_modifier(self) -> None:
        cases = (
            ({"modifier": "fold", "sigma": "0.5..1"}, "sigma"),
            ({"modifier": "ref", "blocks": "0..41"}, "blocks"),
            ({"modifier": "branch", "sigma": "1.0..0.5"}, "sigma"),
            ({"modifier": "branch", "sigma": "0..1.5"}, "sigma"),
            ({"modifier": "branch", "blocks": "12..3"}, "blocks"),
            ({"modifier": "branch", "blocks": "0..x"}, "blocks"),
        )
        for patch, expected in cases:
            with self.subTest(patch=patch):
                with self.assertRaises(ApiError) as caught:
                    self._build(
                        loras=[{"path": str(self.lora1), "strength": 1.0, **patch}]
                    )
                self.assertIn(expected, caught.exception.message)

    # --- mask -----------------------------------------------------------
    def test_mask_structured_and_legacy_pipe_normalization(self) -> None:
        command, _ = self._build(
            canvas=str(self.canvas),
            mask=str(self.mask),
            mask_invert=True,
            mask_grow="12",
            mask_feather="4",
        )
        self.assertEqual(
            argument_after(command, "--mask"),
            f"{self.mask.resolve()}:invert:grow=12:feather=4",
        )
        # Legacy pipe syntax is normalised to engine colon modifiers.
        command, _ = self._build(
            canvas=str(self.canvas),
            mask=f"{self.mask}:invert|grow=5:feather=2",
        )
        self.assertEqual(
            argument_after(command, "--mask"),
            f"{self.mask.resolve()}:invert:grow=5:feather=2",
        )
        # Structured fields win over raw suffix on the mask string.
        command, _ = self._build(
            canvas=str(self.canvas),
            mask=f"{self.mask}:invert",
            mask_grow="8",
        )
        self.assertEqual(
            argument_after(command, "--mask"),
            f"{self.mask.resolve()}:grow=8",
        )

    def test_mask_invalid_precheck_fix(self) -> None:
        result = precheck_render_payload(
            self._payload(mask=str(self.mask), mask_grow="-5"),
            self.settings,
        )
        conflict = self._find(result, "mask_invalid")
        self.assertEqual(conflict["fix_patch"]["mask_invert"], False)
        self.assertEqual(conflict["fix_patch"]["mask_grow"], "")

    # --- spark ----------------------------------------------------------
    def test_spark_tuning_flags_and_validation(self) -> None:
        command, normalized = self._build(
            spark_tau="1.5",
            spark_warmup="0.1",
            spark_min_rows="0",
            spark_topk="0.15",
        )
        self.assertEqual(argument_after(command, "--spark-tau"), "1.5")
        self.assertEqual(argument_after(command, "--spark-warmup"), "0.1")
        self.assertEqual(argument_after(command, "--spark-min-rows"), "0")
        self.assertEqual(argument_after(command, "--spark-topk"), "0.15")
        self.assertEqual(normalized["spark_topk"], "0.15")

        # warmup=0 is still emitted so the user can disable the dense warmup.
        command, _ = self._build(spark_warmup="0")
        self.assertEqual(argument_after(command, "--spark-warmup"), "0")

        for overrides in (
            {"spark_tau": "0"},
            {"spark_warmup": "1.5"},
            {"spark_min_rows": "-1"},
            {"spark_topk": "1"},
            {"spark_topk": "0"},
        ):
            with self.subTest(overrides=overrides):
                with self.assertRaises(ApiError):
                    self._build(**overrides)

        result = precheck_render_payload(self._payload(spark_topk="1.2"), self.settings)
        conflict = self._find(result, "spark_topk_invalid")
        self.assertEqual(conflict["fix_patch"], {"spark_topk": ""})

    # --- audio file -----------------------------------------------------
    def test_audio_file_overrides_audio_mode(self) -> None:
        command, normalized = self._build(audio_file=str(self.audio))
        self.assertEqual(argument_after(command, "--audio"), str(self.audio.resolve()))
        self.assertEqual(normalized["audio_mode"], "generate")
        self.assertEqual(normalized["audio_file"], str(self.audio.resolve()))

        command, _ = self._build(audio_file=f"{self.audio}:0.5s-2s")
        self.assertEqual(
            argument_after(command, "--audio"),
            f"{self.audio.resolve()}:0.5s-2s",
        )

        with self.assertRaises(ApiError):
            self._build(audio_file="missing.wav")
        with self.assertRaises(ApiError):
            self._build(audio="none", audio_file=str(self.audio))

        result = precheck_render_payload(
            self._payload(audio="none", audio_file=str(self.audio)), self.settings
        )
        conflict = self._find(result, "audio_file_mode_conflict")
        self.assertEqual(conflict["fix_patch"], {"audio_file": ""})

    # --- keep_raw_prompt ------------------------------------------------
    def test_keep_raw_prompt_controls_reference_tag_prefix(self) -> None:
        refs = [{"path": str(self.reference), "kind": "image"}]
        command, normalized = self._build(
            mode="ref2va",
            workflow="reference",
            prompt="A calm tracking shot.",
            refs=refs,
            keep_raw_prompt=False,
        )
        self.assertEqual(
            argument_after(command, "--prompt"),
            "Using multimodal references (<Picture 1>): A calm tracking shot.",
        )
        self.assertTrue(any("保留原始提示词" in item for item in normalized["warnings"]))

        # Explicit True and absent key both preserve the prompt byte-for-byte.
        for overrides in ({"keep_raw_prompt": True}, {}):
            command, _ = self._build(
                mode="ref2va",
                workflow="reference",
                prompt="A calm tracking shot.",
                refs=refs,
                **overrides,
            )
            self.assertEqual(argument_after(command, "--prompt"), "A calm tracking shot.")

        # Prompts that already reference tags are never prefixed.
        command, _ = self._build(
            mode="ref2va",
            workflow="reference",
            prompt="<Picture 1> walks forward.",
            refs=refs,
            keep_raw_prompt=False,
        )
        self.assertEqual(argument_after(command, "--prompt"), "<Picture 1> walks forward.")

    # --- color match ----------------------------------------------------
    def test_color_match_image_only(self) -> None:
        payload = self._payload(
            mode="image",
            workflow="image",
            frames=1,
            steps=6,
            refs=[{"path": str(self.reference), "kind": "image"}],
            color_match="reinhard",
            prompt="A cat.",
        )
        command, normalized = build_render_command(
            payload, self.settings, self.output_dir / "compiled.png"
        )
        self.assertEqual(normalized["color_match"], "reinhard")
        self.assertIn("--prompt", command)
        self.assertEqual(normalized["mode"], "image")

        result = precheck_render_payload(
            self._payload(color_match="reinhard"),
            self.settings,
        )
        self.assertIn("color_match_image_only", self._codes(result))
        self.assertEqual(
            self._find(result, "color_match_image_only")["fix_patch"],
            {"color_match": ""},
        )
        with self.assertRaises(ApiError):
            self._build(color_match="reinhard")

    def test_color_match_image_transfer(self) -> None:
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow not installed")
        out = self.root / "out.png"
        ref = self.root / "color_ref.png"
        Image.new("RGB", (8, 8), (220, 40, 40)).save(out)
        Image.new("RGB", (8, 8), (40, 40, 220)).save(ref)
        applied, error = color_match_image(out, ref, "reinhard")
        self.assertTrue(applied, error)
        with Image.open(out) as matched:
            red, green, blue = matched.convert("RGB").getpixel((0, 0))
        self.assertGreater(blue, red)

    # --- batch ----------------------------------------------------------
    def test_expand_batch_seeds(self) -> None:
        self.assertEqual(expand_batch_seeds(42, 1, "random"), [42])
        self.assertEqual(expand_batch_seeds(42, 3, "increment"), [42, 43, 44])
        self.assertEqual(expand_batch_seeds(42, 3, "same"), [42, 42, 42])
        self.assertEqual(expand_batch_seeds(-1, 3, "random"), [-1, -1, -1])
        same_random = expand_batch_seeds(-1, 3, "same")
        self.assertEqual(len(set(same_random)), 1)
        self.assertGreater(same_random[0], 0)
        inc_random = expand_batch_seeds(-1, 3, "increment")
        self.assertEqual(inc_random[1], inc_random[0] + 1)
        self.assertEqual(expand_batch_seeds(5, 99, "increment"), [5 + idx for idx in range(10)])

    def test_batch_precheck_errors_and_fixes(self) -> None:
        result = precheck_render_payload(
            self._payload(batch_count="0", batch_seed_mode="bogus"),
            self.settings,
        )
        self.assertIn("batch_count_invalid", self._codes(result))
        self.assertEqual(
            self._find(result, "batch_count_invalid")["fix_patch"], {"batch_count": 1}
        )
        self.assertIn("batch_seed_mode_invalid", self._codes(result))
        self.assertEqual(
            self._find(result, "batch_seed_mode_invalid")["fix_patch"],
            {"batch_seed_mode": "random"},
        )

    def test_batch_job_expansion_and_seeds(self) -> None:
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
            first = manager.create_job(
                self._payload(batch_count=3, batch_seed_mode="increment", seed=100)
            )
            self.assertEqual(first["batch_total"], 3)
            self.assertEqual(first["batch_index"], 1)
            self.assertEqual(len(first["batch_job_ids"]), 3)
            self.assertEqual(first["seed"], 100)
            self.assertIn("[1/3", first["title"])
            self.assertEqual(len(set(first["batch_job_ids"])), 3)

            all_jobs = manager.list_jobs(include_internal=True)
            batch_jobs = [job for job in all_jobs if job["id"] in first["batch_job_ids"]]
            self.assertEqual(len(batch_jobs), 3)
            self.assertEqual(sorted(job["seed"] for job in batch_jobs), [100, 101, 102])
            self.assertEqual({job["batch_group"] for job in batch_jobs}, {first["batch_group"]})
            self.assertEqual(sorted(job["batch_index"] for job in batch_jobs), [1, 2, 3])
            self.assertTrue(all(job["batch_total"] == 3 for job in batch_jobs))
            self.assertTrue(all(job["params"]["batch_total"] == 3 for job in batch_jobs))

            # random mode sends -1 so each job gets an independent engine seed.
            random_first = manager.create_job(
                self._payload(batch_count=2, batch_seed_mode="random", seed=7)
            )
            random_jobs = [
                manager.get_job(job_id) for job_id in random_first["batch_job_ids"]
            ]
            self.assertEqual([job["seed"] for job in random_jobs], [-1, -1])

            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                pending = [
                    manager.get_job(job_id)
                    for job_id in [*first["batch_job_ids"], *random_first["batch_job_ids"]]
                ]
                if all(job["status"] not in {"queued", "running"} for job in pending):
                    break
                time.sleep(0.05)
            final = [manager.get_job(job_id) for job_id in first["batch_job_ids"]]
            self.assertTrue(all(job["status"] == "completed" for job in final))
        finally:
            manager.shutdown()

    def test_batch_job_rejects_invalid_count(self) -> None:
        settings = MemorySettings(
            {
                "tela_path": str(self.executable),
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir.parent),
                "offline": True,
            }
        )
        manager = JobManager(settings, jobs_file=self.root / "jobs2.json")
        try:
            with self.assertRaises(ServerApiError):
                manager.create_job(self._payload(batch_count=11))
            with self.assertRaises(ServerApiError):
                manager.create_job(self._payload(batch_count=2, batch_seed_mode="bogus"))
        finally:
            manager.shutdown()


if __name__ == "__main__":
    unittest.main()
