from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from webui.engine.tela_caps import supports_flag
from webui.server import (
    ApiError,
    build_render_command,
    precheck_render_payload,
)

try:
    from webui.support import argument_after, arguments_after
except ImportError:
    from support import argument_after, arguments_after


class PrecheckTests(unittest.TestCase):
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

    def test_guidance_cfg_and_window_guards(self) -> None:
        combo = "zero-star,tcfg,norm=1.0"
        result = precheck_render_payload(
            self._payload(cfg=1.0, guidance=combo), self.settings, None
        )
        item = self._find(result, "guidance_requires_cfg_gt1")
        self.assertEqual(item["fix_patch"], {"guidance": ""})
        fixed = {**self._payload(cfg=1.0, guidance=combo), **item["fix_patch"]}
        codes = self._codes(precheck_render_payload(fixed, self.settings, None))
        self.assertNotIn("guidance_requires_cfg_gt1", codes)

        # linear / off do not need CFG > 1
        for neutral in ("linear", "off", ""):
            codes = self._codes(precheck_render_payload(
                self._payload(cfg=1.0, guidance=neutral), self.settings, None
            ))
            self.assertNotIn("guidance_requires_cfg_gt1", codes)

        # SLG triggers window mutex; manual window-frames triggers windowed mode
        manual = self._payload(
            cfg=1.0, guidance="", slg="7,8,9:scale=2.5", window_frames="49", window_overlap="22"
        )
        result = precheck_render_payload(manual, self.settings, None)
        mutex = self._find(result, "guidance_window_mutex")
        self.assertEqual(mutex["fix_patch"], {"slg": ""})
        fixed_manual = {**manual, **mutex["fix_patch"]}
        self.assertNotIn(
            "guidance_window_mutex",
            self._codes(precheck_render_payload(fixed_manual, self.settings, None)),
        )

        # Long-video auto windowing also blocks guidance
        long_payload = self._payload(
            cfg=1.0, frames=700, prompt="Shot one. || Shot two. || Shot three.",
            guidance="zero-star,tcfg",
        )
        long_result = precheck_render_payload(long_payload, self.settings, None)
        self._find(long_result, "guidance_window_mutex")

    def test_spectral_guidance_mutex(self) -> None:
        payload = self._payload(
            cfg=2.0, negative_prompt="bad", guidance="zero-star", spectral="on"
        )
        result = precheck_render_payload(payload, self.settings, None)
        item = self._find(result, "spectral_guidance_mutex")
        self.assertEqual(item["fix_patch"], {"guidance": ""})
        fixed = {**payload, **item["fix_patch"]}
        self.assertNotIn(
            "spectral_guidance_mutex",
            self._codes(precheck_render_payload(fixed, self.settings, None)),
        )
        # plain linear guidance / off do not collide with spectral
        for neutral in ("linear", "off", ""):
            codes = self._codes(precheck_render_payload(
                self._payload(spectral="on", guidance=neutral), self.settings, None
            ))
            self.assertNotIn("spectral_guidance_mutex", codes)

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



class IdeogramSupportTests(unittest.TestCase):
    """Ideogram 4.6 family: 12-step CFG-free Euler, snapback, Flux.2 VAE."""

    def setUp(self) -> None:
        from webui.engine.tela_caps import SEMANTIC_CAPABILITY_RULES
        from webui.models.model_files import (
            ROLE_LABELS,
            _checkpoint_role,
            _compatible_modes,
            _vae_kind,
        )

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
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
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
            "output_dir": str(self.output_dir.parent),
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
        self.assertEqual(
            self._compatible_modes("checkpoints", "ref2va", ""),
            ["t2va", "fl2va", "ref2va"],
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


class PrecheckDecodeOffTests(unittest.TestCase):
    """decode=off outputs raw latents, so watermark / chained upscale must be flagged."""

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = {
            "tela_path": "",
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.root / "outputs"),
            "offline": True,
        }
        Path(self.settings["models_dir"]).mkdir()

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _codes(self, payload: dict) -> list[str]:
        result = precheck_render_payload(payload, self.settings)
        return [item["code"] for item in result["conflicts"]]

    def test_decode_off_without_postprocess_is_allowed(self) -> None:
        codes = self._codes(
            {"mode": "t2va", "prompt": "hi", "decode": "off", "watermark_enabled": False}
        )
        self.assertNotIn("decode_off_postprocess", codes)

    def test_decode_off_with_watermark_is_flagged(self) -> None:
        result = precheck_render_payload(
            {
                "mode": "t2va",
                "prompt": "hi",
                "decode": "off",
                "watermark_enabled": True,
                "watermark_text": "x",
            },
            self.settings,
        )
        conflict = next(
            item for item in result["conflicts"] if item["code"] == "decode_off_postprocess"
        )
        self.assertFalse(conflict["fix_patch"]["chained_upscale"]["enabled"])
        self.assertFalse(conflict["fix_patch"]["watermark"]["enabled"])

    def test_decode_off_with_chained_upscale_is_flagged(self) -> None:
        codes = self._codes(
            {
                "mode": "t2va",
                "prompt": "hi",
                "decode": "off",
                "chained_upscale": {"enabled": True, "upscaler": "relayvsr"},
            }
        )
        self.assertIn("decode_off_postprocess", codes)

    def test_storyboard_shot_cfg_requires_per_shot_negative(self) -> None:
        board = [
            {"prompt": "A cat sits.", "seconds": 5, "cfg": 2.5},
            {"prompt": "The cat jumps.", "seconds": 5, "cfg": 1.0},
        ]
        result = precheck_render_payload(
            {"mode": "t2va", "prompt": "a || b", "cfg": 1.0, "storyboard": board},
            self.settings,
        )
        conflict = next(
            item for item in result["conflicts"]
            if item["code"] == "storyboard_shot_cfg_requires_negative"
        )
        self.assertIn("第 1 镜", conflict["message"])
        self.assertEqual(conflict["fix_patch"]["storyboard"][0]["cfg"], 1.0)
        self.assertEqual(conflict["fix_patch"]["storyboard"][1]["cfg"], 1.0)

        board[0]["prompt_neg"] = "blurry"
        self.assertNotIn("storyboard_shot_cfg_requires_negative", self._codes(
            {"mode": "t2va", "prompt": "a || b", "cfg": 1.0, "storyboard": board}
        ))
