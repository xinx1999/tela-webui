"""Tests for engine alignment: reproducible/latent/fine-sampling chain,
capability matrix, tensor-signature model probing, and named engine presets."""
from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path

from webui.base.core import (
    RENDER_FLAG_SPECS,
    RENDER_REPEATED_FLAG_SPECS,
    RENDER_TAIL_FLAG_SPECS,
    ApiError,
)
from webui.engine.commands import build_render_command, precheck_render_payload
from webui.engine.render_flags import (
    ENGINE_PRESETS,
    engine_preset_family,
    parse_presets,
)
from webui.engine.tela_caps import (
    SEMANTIC_CAPABILITY_RULES,
    audit_render_flag_coverage,
    derive_capabilities,
    supports_flag,
)
from webui.models.model_files import (
    inspect_model_entry,
    probe_tensor_family,
    read_safetensors_header,
)


class _CommandCase(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models = self.root / "models"
        self.models.mkdir()
        self.output = self.root / "outputs"
        self.output.mkdir()
        self.checkpoint = self.root / "model.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        for name in ("hero.png", "req.safetensors", "out.safetensors", "preview.mp4", "guides.txt"):
            (self.root / name).write_bytes(b"placeholder")
        self.hero = str(self.root / "hero.png")
        self.request = str(self.root / "req.safetensors")
        self.save_request = str(self.root / "out.safetensors")
        self.preview = str(self.root / "preview.mp4")
        self.guides = str(self.root / "guides.txt")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models),
            "output_dir": str(self.output),
            "offline": True,
        }
        self.presets_dir = self.root / "presets"
        self.presets_dir.mkdir()
        for name in ENGINE_PRESETS:
            (self.presets_dir / f"{name}.txt").write_text(
                "# native preset\n" + (
                    "steps=12\nsampler=euler\n" if name == "ideogram4.6" else "sampler=euler\n"
                ),
                encoding="utf-8",
            )
        self.settings["tela_path"] = str(self.executable)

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

    def _command(self, **overrides: object) -> list[str]:
        command, _ = build_render_command(
            self._payload(**overrides),
            self.settings,
            self.output / "out.mp4",
        )
        return command

    @staticmethod
    def _after(command: list[str], flag: str) -> str | None:
        return command[command.index(flag) + 1] if flag in command else None


class ReproducibleChainTests(_CommandCase):
    """Item 2: reproducible / latent / fine-sampling flags reach the command."""

    def test_reproducibility_flags_render(self) -> None:
        command = self._command(
            from_path=self.hero,
            save_request=self.request,
            decode="on",
            save_dtype="bf16",
        )
        self.assertEqual(self._after(command, "--from"), self.hero)
        self.assertEqual(self._after(command, "--save-request"), self.request)
        self.assertEqual(self._after(command, "--decode"), "on")
        self.assertEqual(self._after(command, "--save-dtype"), "bf16")

    def test_request_replay_renders(self) -> None:
        command = self._command(request_path=self.request)
        self.assertEqual(self._after(command, "--request"), self.request)

    def test_latent_handoff_flags_render(self) -> None:
        command = self._command(
            stop_after_step="4",
            stop_preview=self.preview,
            decode="off",
        )
        self.assertEqual(self._after(command, "--stop-after-step"), "4")
        self.assertEqual(self._after(command, "--stop-preview"), self.preview)
        self.assertEqual(self._after(command, "--decode"), "off")

    def test_fine_sampling_flags_render(self) -> None:
        command = self._command(
            step_cache_thresh="0.3",
            step_cache_alpha="-0.15",
            reuse="on",
            reuse_blocks="24",
            reuse_anchor="2",
            reuse_schedule="adaptive",
            prefix_noise_aug="0.05",
            strict_fastpath="on",
            guides=self.guides,
        )
        self.assertEqual(self._after(command, "--step-cache-thresh"), "0.3")
        self.assertEqual(self._after(command, "--step-cache-alpha"), "-0.15")
        self.assertEqual(self._after(command, "--reuse"), "on")
        self.assertEqual(self._after(command, "--reuse-blocks"), "24")
        self.assertEqual(self._after(command, "--reuse-anchor"), "2")
        self.assertEqual(self._after(command, "--reuse-schedule"), "adaptive")
        self.assertEqual(self._after(command, "--prefix-noise-aug"), "0.05")
        self.assertIn("--strict-fastpath", command)
        self.assertEqual(self._after(command, "--guides"), self.guides)

    def test_from_and_request_are_mutually_exclusive(self) -> None:
        with self.assertRaises(ApiError):
            self._command(from_path=self.hero, request_path=self.request)

    def test_request_and_save_request_are_mutually_exclusive(self) -> None:
        with self.assertRaises(ApiError):
            self._command(request_path=self.request, save_request=self.save_request)

    def test_stop_preview_requires_stop_after_step(self) -> None:
        with self.assertRaises(ApiError):
            self._command(stop_preview=self.preview)

    def test_stop_after_step_must_be_less_than_total(self) -> None:
        with self.assertRaises(ApiError):
            self._command(stop_after_step="9", steps=8)

    def test_resume_step_requires_latent_canvas(self) -> None:
        with self.assertRaises(ApiError):
            self._command(resume_step="4")

    def test_prefix_noise_aug_rejects_canvas(self) -> None:
        with self.assertRaises(ApiError):
            self._command(prefix_noise_aug="0.05", canvas=str(self.checkpoint))

    def test_invalid_numeric_values_rejected(self) -> None:
        for field, value in (
            ("step_cache_thresh", "0"),
            ("step_cache_alpha", "9"),
            ("prefix_noise_aug", "0.9"),
        ):
            with self.subTest(field=field), self.assertRaises(ApiError):
                self._command(**{field: value})

    def test_precheck_reports_chain_conflicts(self) -> None:
        result = precheck_render_payload(
            self._payload(from_path=self.hero, request_path=self.request),
            self.settings,
        )
        self.assertFalse(result["ok"])
        codes = {item["code"] for item in result["errors"]}
        self.assertIn("replay_mutex", codes)


class CapabilityMatrixTests(unittest.TestCase):
    """Item 3: flag coverage + capability evidence labels."""

    def test_all_declarative_render_flags_are_gated_or_baseline(self) -> None:
        declared = [
            spec.flag
            for spec in (*RENDER_FLAG_SPECS, *RENDER_REPEATED_FLAG_SPECS, *RENDER_TAIL_FLAG_SPECS)
        ]
        audit = audit_render_flag_coverage(declared)
        self.assertEqual(audit["missing"], [])
        self.assertEqual(audit["duplicates"], [])
        self.assertTrue(audit["ok"])

    def test_new_capabilities_in_matrix(self) -> None:
        for name in (
            "from", "request", "save_request", "decode", "stop_after_step",
            "stop_preview", "resume_step", "save_dtype", "step_cache_thresh",
            "reuse", "guides", "canvas", "dwd_adapter",
        ):
            self.assertIn(name, SEMANTIC_CAPABILITY_RULES)

    def test_evidence_labels_by_resolution_path(self) -> None:
        cli_only = derive_capabilities(
            {"probed": True, "flags": ["--canvas"], "version": ""}, {}
        )
        self.assertEqual(cli_only["evidence"]["canvas"], "cli")
        version_only = derive_capabilities(
            {"probed": False, "flags": [], "version": ""}, {"tela_version": "0.5.25"}
        )
        self.assertEqual(version_only["evidence"]["guidance"], "version")
        both = derive_capabilities(
            {"probed": True, "flags": ["--guidance"], "version": ""},
            {"tela_version": "0.5.25"},
        )
        self.assertEqual(both["evidence"]["guidance"], "version+cli")
        self.assertTrue(both["semantic"]["guidance"])
        self.assertFalse(
            derive_capabilities(
                {"probed": True, "flags": ["--guidance"], "version": ""},
                {"tela_version": "0.5.20"},
            )["semantic"]["guidance"]
        )
        unknown = derive_capabilities({"probed": False, "flags": []}, {})
        self.assertEqual(unknown["evidence"]["canvas"], "none")

    def test_new_flags_respect_probe(self) -> None:
        self.assertFalse(
            supports_flag({"probed": True, "flags": ["--seed"]}, "--decode")
        )
        self.assertTrue(
            supports_flag({"probed": True, "flags": ["--decode"]}, "--decode")
        )


def _safetensors(tensors: dict[str, dict]) -> bytes:
    header = json.dumps(tensors, separators=(",", ":")).encode("utf-8")
    padding = (-len(header)) % 8
    header += b" " * padding
    data = b""
    for meta in tensors.values():
        offsets = meta["data_offsets"]
        data += b"\0" * max(0, offsets[1] - offsets[0])
    return struct.pack("<Q", len(header)) + header + data


class TensorProbeTests(unittest.TestCase):
    """Item 4: deep safetensors header parsing and signature-based roles."""

    def test_ideogram_signature_with_out_of_range_filename(self) -> None:
        tensors = {
            "embed_image_indicator.weight": {"dtype": "BF16", "shape": [2, 3072], "data_offsets": [0, 12288]},
            "input_proj.weight": {"dtype": "BF16", "shape": [3072, 64], "data_offsets": [12288, 16384]},
            "final_layer.linear.weight": {"dtype": "BF16", "shape": [16, 3072], "data_offsets": [16384, 20480]},
        }
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "renamed_weights.safetensors"
            path.write_bytes(_safetensors(tensors))
            item = inspect_model_entry(path, "checkpoints")
        self.assertTrue(item["valid"])
        self.assertEqual(item["family"], "ideogram4")
        self.assertEqual(item["role"], "ideogram")

    def test_h3_image_signature_has_no_audio(self) -> None:
        tensors = {
            "blocks.0.attn.qkv_proj.weight": {"dtype": "I8", "shape": [64, 64], "data_offsets": [0, 4096]},
            "blocks.0.mlp.w1.weight": {"dtype": "I8", "shape": [64, 64], "data_offsets": [4096, 8192]},
        }
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "generic_model.safetensors"
            path.write_bytes(_safetensors(tensors))
            item = inspect_model_entry(path, "checkpoints")
        self.assertEqual(item["family"], "h3-image")
        self.assertEqual(item["role"], "image")
        self.assertFalse(item["has_audio"])

    def test_h3_video_signature_has_audio(self) -> None:
        tensors = {
            "model.diffusion_model.blocks.0.attn.qkv_proj.weight": {"dtype": "I8", "shape": [64, 64], "data_offsets": [0, 4096]},
            "model.diffusion_model.audio_patch_proj.weight": {"dtype": "F16", "shape": [64, 64], "data_offsets": [4096, 8192]},
        }
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "video_weights.safetensors"
            path.write_bytes(_safetensors(tensors))
            item = inspect_model_entry(path, "checkpoints")
        self.assertEqual(item["family"], "h3")
        self.assertTrue(item["has_audio"])

    def test_overlapping_offsets_rejected(self) -> None:
        tensors = {
            "a.weight": {"dtype": "F16", "shape": [4], "data_offsets": [0, 16]},
            "b.weight": {"dtype": "F16", "shape": [4], "data_offsets": [8, 24]},
        }
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "broken.safetensors"
            path.write_bytes(_safetensors(tensors))
            result = read_safetensors_header(path)
        self.assertFalse(result["valid"])
        self.assertIn("重叠", result["reason"])

    def test_truncated_data_rejected(self) -> None:
        tensors = {
            "a.weight": {"dtype": "F16", "shape": [4], "data_offsets": [0, 16]},
        }
        raw = _safetensors(tensors)[:-8]
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "truncated.safetensors"
            path.write_bytes(raw)
            result = read_safetensors_header(path)
        self.assertFalse(result["valid"])

    def test_probe_tensor_family_empty(self) -> None:
        self.assertEqual(probe_tensor_family(["unrelated.weight"]), "")


class NamedPresetTests(unittest.TestCase):
    """Item 5: engine-native presets carry family metadata and gate correctly."""

    def test_ideogram_accepts_native_preset_but_rejects_h3_preset(self) -> None:
        case = ReproducibleChainTests(methodName="test_reproducibility_flags_render")
        case.setUp()
        try:
            ideogram_ckpt = case.root / "ideogram_4.6_int8_convrot.safetensors"
            ideogram_ckpt.write_bytes(b"ideogram")
            command = case._command(
                checkpoint=str(ideogram_ckpt),
                mode="image",
                width=1024,
                height=1024,
                preset="ideogram4.6",
            )
            self.assertEqual(case._after(command, "--preset"), "ideogram4.6")
            with self.assertRaises(ApiError):
                case._command(
                    checkpoint=str(ideogram_ckpt),
                    mode="image",
                    width=1024,
                    height=1024,
                    preset="viggle-remake",
                )
        finally:
            case.tearDown()

    def test_native_presets_have_family_metadata(self) -> None:
        self.assertEqual(engine_preset_family("ideogram4.6"), "ideogram4")
        self.assertEqual(engine_preset_family("viggle-remake"), "h3")
        self.assertEqual(engine_preset_family("anyflow2-ref2va"), "h3")
        self.assertEqual(engine_preset_family("missing"), "")

    def test_parse_presets_marks_native_presets(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            executable = root / "bin" / "tela.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"fake")
            presets = root / "presets"
            presets.mkdir()
            (presets / "ideogram4.6.txt").write_text(
                "steps=12\nsampler=euler\nquant=dit=int8\n", encoding="utf-8"
            )
            (presets / "custom.txt").write_text("steps=9\n", encoding="utf-8")
            items = parse_presets({"tela_path": str(executable)})
        by_name = {item["name"]: item for item in items}
        self.assertTrue(by_name["ideogram4.6"]["native"])
        self.assertEqual(by_name["ideogram4.6"]["family"], "ideogram4")
        self.assertIn("12", by_name["ideogram4.6"]["label"])
        self.assertFalse(by_name["custom"]["native"])


if __name__ == "__main__":
    unittest.main()
