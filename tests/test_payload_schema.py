"""Contract tests for the API payload whitelists and inbound normalization."""
from __future__ import annotations

import unittest

from webui.base.payload_schema import (
    RENDER_PAYLOAD_FIELDS,
    UPSCALE_PAYLOAD_FIELDS,
    allowed_fields,
    normalize_payload,
    payload_kind,
)


class PayloadSchemaTests(unittest.TestCase):
    def test_unknown_fields_are_dropped_and_reported(self) -> None:
        clean, ignored = normalize_payload(
            "render",
            {
                "mode": "t2va",
                "prompt": "x",
                "spark": True,
                "bogus": 1,
                "typo_fild": 2,
            },
        )
        self.assertEqual(clean, {"mode": "t2va", "prompt": "x", "spark": True})
        self.assertEqual(ignored, ["bogus", "typo_fild"])

    def test_render_and_upscale_whitelists_stay_separate(self) -> None:
        upscale_clean, ignored = normalize_payload(
            "upscale",
            {
                "kind": "upscale",
                "source": "a.mp4",
                "upscaler": "relayvsr",
                "storyboard": [],
                "dual_pass_enabled": True,
            },
        )
        self.assertEqual(
            upscale_clean,
            {"kind": "upscale", "source": "a.mp4", "upscaler": "relayvsr"},
        )
        self.assertEqual(ignored, ["dual_pass_enabled", "storyboard"])

        render_clean, render_ignored = normalize_payload(
            "render",
            {"mode": "t2va", "prompt": "x", "upscaler_detail": 0.5},
        )
        self.assertEqual(render_clean, {"mode": "t2va", "prompt": "x"})
        self.assertEqual(render_ignored, ["upscaler_detail"])

    def test_kind_detection_and_allowed_fields(self) -> None:
        self.assertEqual(payload_kind({"kind": "upscale"}), "upscale")
        self.assertEqual(payload_kind({"mode": "upscale"}), "upscale")
        self.assertEqual(payload_kind({"mode": "t2va"}), "render")
        self.assertEqual(allowed_fields("upscale"), UPSCALE_PAYLOAD_FIELDS)
        self.assertEqual(allowed_fields("render"), RENDER_PAYLOAD_FIELDS)
        self.assertEqual(allowed_fields("anything"), RENDER_PAYLOAD_FIELDS)

    def test_legacy_aliases_and_system_fields_survive(self) -> None:
        payload = {
            "mode": "ref2va",
            "prompt": "x",
            "shots": [{"prompt": "shot"}],
            "control_media": "control.png",
            "latent_upscaler": "upsampler.safetensors:6+2:size=1920x1088",
            "controlnet": "cn.safetensors:1.5:0:1",
            "mask": "mask.png:invert|grow=4",
            "audio_file": "voice.wav:0-3s",
            "batch_count": 3,
            "batch_seed_mode": "increment",
            "batch_group": "abc123",
            "batch_index": 2,
            "batch_total": 3,
            "origin": "studio",
            "drama_project_id": "drama-1",
            "display_title": "画布短片 · 03｜视频",
        }
        clean, ignored = normalize_payload("render", payload)
        self.assertEqual(ignored, [])
        for key, value in payload.items():
            self.assertEqual(clean[key], value, key)

    def test_non_dict_payload_raises(self) -> None:
        with self.assertRaises(TypeError):
            normalize_payload("render", ["not", "a", "dict"])

    def test_all_feature_fields_whitelisted(self) -> None:
        for field in (
            "latent_upscaler_mode",
            "latent_upscaler_s1",
            "latent_upscaler_s2",
            "latent_upscaler_split_sigma",
            "latent_upscaler_denoise",
            "latent_upscaler_scale",
            "latent_upscaler_size",
            "latent_upscaler_steps",
            "dual_pass_enabled",
            "dual_pass_split_step",
            "dual_pass_sampler",
            "dual_pass_spark_mode",
            "dual_pass_lora",
            "dual_pass_lora_strength",
            "dual_pass_extra_loras",
            "controlnet_strength",
            "controlnet_start",
            "controlnet_end",
            "lora2",
            "lora2_strength",
            "extra_loras",
            "lora_mode",
            "mask_invert",
            "mask_grow",
            "mask_feather",
            "batch_count",
            "batch_seed_mode",
            "spark_tau",
            "spark_warmup",
            "spark_min_rows",
            "spark_topk",
            "audio_file",
            "keep_raw_prompt",
            "color_match",
        ):
            self.assertIn(field, RENDER_PAYLOAD_FIELDS, field)


if __name__ == "__main__":
    unittest.main()
