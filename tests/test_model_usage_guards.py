from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from webui.engine.render_flags import _checkpoint_declared_precision, _is_h3_ref2va_swap_checkpoint
from webui.engine.precheck import precheck_render_payload, precheck_upscale_payload
from webui.engine.render_flags import _align_h3_dit_quant
from webui.models.model_files import _H3_AUDIO_SIGNATURES, _H3_BLOCK_SIGNATURES


class ModelUsageGuardsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.models = self.root / "models"
        (self.models / "vae").mkdir(parents=True)
        (self.models / "upscale_models").mkdir(parents=True)
        (self.models / "vae/relayvsr_flash_vae_x2_fp32.safetensors").write_bytes(b"vae")
        (self.models / "upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors").write_bytes(b"dit")
        self.h3img = self.models / "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors"
        self.h3img.parent.mkdir(parents=True)
        self.h3img.write_bytes(b"x")
        self.flux = self.models / "vae/flux2-vae.safetensors"
        self.flux.write_bytes(b"x")
        self.settings = {
            "models_dir": str(self.models),
            "tela_path": str(self.root / "tela.exe"),
            "output_dir": str(self.root / "out"),
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _payload(self, **kw):
        base = {
            "mode": "image", "workflow": "image", "prompt": "x",
            "checkpoint": str(self.h3img), "width": 1024, "height": 1024,
            "steps": 6, "sampler": "euler", "loras": [],
        }
        base.update(kw)
        return base

    def test_h3_image_rejects_flux2_vae_with_autofix(self) -> None:
        r = precheck_render_payload(self._payload(image_vae=str(self.flux)), self.settings)
        self.assertFalse(r["ok"])
        item = next(c for c in r["errors"] if c["code"] == "h3_image_wrong_vae")
        self.assertEqual(item["fix_patch"], {"image_vae": ""})
        fixed = {**self._payload(), **item["fix_patch"]}
        self.assertTrue(precheck_render_payload(fixed, self.settings)["ok"])

    def test_dit_quant_aligns_both_directions_for_h3(self) -> None:
        q, req = _align_h3_dit_quant(["dit=w4a8", "vae-video-dec=int8"], "x/Singularity_int8.safetensors")
        self.assertEqual(req, "int8")
        self.assertEqual(q, ["dit=int8", "vae-video-dec=int8"])
        q2, req2 = _align_h3_dit_quant(["dit=int8"], "x/minimax-h3-fl2va-int4.safetensors")
        self.assertEqual(req2, "w4a8")
        self.assertEqual(q2, ["dit=w4a8"])
        # Ideogram 不走进此对齐分支
        q3, req3 = _align_h3_dit_quant(["dit=w4a8"], "x/ideogram_4.6_int8.safetensors")
        self.assertEqual((q3, req3), (["dit=w4a8"], ""))

    def test_renamed_checkpoint_classified_by_safetensors_header(self) -> None:
        import json
        import struct

        def write_checkpoint(path: Path, tensor_names: list[str], dtype: str) -> None:
            header = {
                name: {"dtype": dtype, "shape": [1], "data_offsets": [0, 2]}
                for name in tensor_names
            }
            encoded = json.dumps(header).encode("utf-8")
            path.write_bytes(struct.pack("<Q", len(encoded)) + encoded + b"ab")

        tensors = [_H3_BLOCK_SIGNATURES[-1], *_H3_AUDIO_SIGNATURES[:1]]
        arbitrary = self.root / "arbitrary_name.safetensors"
        write_checkpoint(arbitrary, tensors, "I8")
        self.assertEqual(_checkpoint_declared_precision(arbitrary), "int8")
        self.assertTrue(_is_h3_ref2va_swap_checkpoint(arbitrary))
        q, req = _align_h3_dit_quant(["dit=w4a8"], str(arbitrary))
        self.assertEqual((q, req), (["dit=int8"], "int8"))

        image = self.root / "another_random_name.safetensors"
        write_checkpoint(image, [_H3_BLOCK_SIGNATURES[-1]], "I8")
        self.assertFalse(_is_h3_ref2va_swap_checkpoint(image))

    def test_duplicate_lora2_warns(self) -> None:
        p = self._payload(mode="t2va", workflow="text", checkpoint=str(self.h3img))
        lora = self.root / "a.safetensors"
        lora.write_bytes(b"x")
        p["loras"] = [{"path": str(lora), "strength": 1, "modifier": ""}]
        p["lora2"] = str(lora)
        p["lora2_strength"] = "1.5"
        r = precheck_render_payload(p, self.settings)
        codes = [c["code"] for c in r["warnings"]]
        self.assertIn("duplicate_lora2", codes)

    def test_dwd_and_window_mutex(self) -> None:
        p = self._payload(
            mode="t2va", workflow="text", checkpoint=str(self.h3img),
            dwd_adapter=str(self.root / "dwd.safetensors"), window_frames="97",
        )
        r = precheck_render_payload(p, self.settings)
        item = next(c for c in r["errors"] if c["code"] == "dwd_window_mutex")
        self.assertEqual(item["fix_patch"], {"dwd_adapter": ""})

    def test_upscaler_scale_mismatch_and_missing_seedvr2(self) -> None:
        r1 = precheck_upscale_payload(
            {"source": str(self.root / "a.mp4"), "upscaler": "relayvsr", "scale": "4"}, self.settings
        )
        self.assertIn("upscaler_scale_mismatch", [c["code"] for c in r1["errors"]])
        r2 = precheck_upscale_payload(
            {"source": str(self.root / "a.mp4"), "upscaler": "seedvr2", "scale": "2"}, self.settings
        )
        self.assertIn("upscaler_weights_missing", [c["code"] for c in r2["errors"]])
        item = next(c for c in r2["errors"] if c["code"] == "upscaler_weights_missing")
        self.assertEqual(item["fix_patch"], {"upscaler": "relayvsr", "scale": "2"})
        r3 = precheck_upscale_payload(
            {"source": str(self.root / "a.mp4"), "upscaler": "relayvsr", "scale": "2"}, self.settings
        )
        self.assertTrue(r3["ok"])


if __name__ == "__main__":
    unittest.main()
