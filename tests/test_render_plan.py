from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from webui.base.core import (
    H3_IMAGE_DEFAULT_STEPS,
    IDEOGRAM_DEFAULT_SAMPLER,
    IDEOGRAM_DEFAULT_STEPS,
    ApiError,
)
from webui.engine.render_plan import (
    build_normalized_payload,
    plan_render_foundation,
    plan_render_media,
    plan_render_options,
    plan_render_pipeline,
)


class RenderPlanTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.checkpoint = self.root / "h3.safetensors"
        self.checkpoint.write_bytes(b"checkpoint")
        self.image_checkpoint = self.root / "h3-image.safetensors"
        self.image_checkpoint.write_bytes(b"checkpoint")
        self.ideogram_checkpoint = self.root / "ideogram4.6.safetensors"
        self.ideogram_checkpoint.write_bytes(b"checkpoint")
        self.reference = self.root / "reference.png"
        self.reference.write_bytes(b"png")
        self.reference_two = self.root / "reference-two.png"
        self.reference_two.write_bytes(b"png")
        self.first_frame = self.root / "first.png"
        self.first_frame.write_bytes(b"png")
        self.last_frame = self.root / "last.png"
        self.last_frame.write_bytes(b"png")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.root / "output"),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _video_payload(self, **overrides: object) -> dict[str, object]:
        payload: dict[str, object] = {
            "mode": "t2va",
            "prompt": "A calm ocean shot.",
            "width": 1056,
            "height": 1888,
            "frames": 120,
        }
        payload.update(overrides)
        return payload

    def _image_payload(self, **overrides: object) -> dict[str, object]:
        payload: dict[str, object] = {
            "mode": "image",
            "prompt": "An editorial portrait.",
            "width": 1024,
            "height": 1024,
        }
        payload.update(overrides)
        return payload

    def _ref_payload(self, **overrides: object) -> dict[str, object]:
        payload: dict[str, object] = {
            "mode": "ref2va",
            "prompt": "A dancer moves through the scene.",
            "width": 1056,
            "height": 1888,
            "frames": 120,
            "refs": [{"path": str(self.reference), "kind": "image"}],
        }
        payload.update(overrides)
        return payload

    def test_video_defaults_align_frames_and_use_single_step_lcm(self) -> None:
        foundation = plan_render_foundation(self._video_payload(), self.settings)
        self.assertEqual(foundation.steps, 1)
        self.assertEqual(foundation.sampler, "lcm")
        self.assertEqual(foundation.frames, 124)
        self.assertEqual(foundation.cfg, 1.0)
        self.assertEqual(foundation.seed, -1)
        self.assertFalse(foundation.auto_schedule)

    def test_image_mode_uses_six_step_default_and_builtin_schedule(self) -> None:
        plain = plan_render_foundation(self._image_payload(), self.settings)
        self.assertEqual(plain.frames, 1)
        self.assertEqual(plain.steps, H3_IMAGE_DEFAULT_STEPS)
        self.assertEqual(plain.sampler, "lcm")
        self.assertFalse(plain.auto_schedule)

        image_model = plan_render_foundation(
            self._image_payload(checkpoint=str(self.image_checkpoint)),
            self.settings,
        )
        self.assertTrue(image_model.auto_schedule)

        custom_steps = plan_render_foundation(
            self._image_payload(checkpoint=str(self.image_checkpoint), steps=8),
            self.settings,
        )
        self.assertFalse(custom_steps.auto_schedule)

    def test_ideogram_forces_euler_sampler_and_default_steps(self) -> None:
        payload = self._image_payload(
            checkpoint=str(self.ideogram_checkpoint),
            sampler="lcm",
            cfg=1.0,
        )
        foundation = plan_render_foundation(payload, self.settings)
        self.assertTrue(foundation.is_ideogram)
        self.assertEqual(foundation.steps, IDEOGRAM_DEFAULT_STEPS)
        self.assertEqual(foundation.sampler, IDEOGRAM_DEFAULT_SAMPLER)
        self.assertEqual(foundation.ideogram_sampler_forced, "lcm")

        with self.assertRaisesRegex(ApiError, "CFG-free"):
            plan_render_foundation(
                {**payload, "cfg": 1.5, "negative_prompt": "blur"},
                self.settings,
            )
        with self.assertRaisesRegex(ApiError, "不支持负向提示词"):
            plan_render_foundation(
                {**payload, "negative_prompt": "blur"},
                self.settings,
            )

    def test_storyboard_sums_shot_frames_and_requires_negative_when_cfg_gt_one(self) -> None:
        storyboard = [
            {"prompt": "First shot.", "frames": 24, "cfg": 1.0},
            {"prompt": "Second shot.", "frames": 32, "cfg": 1.0},
        ]
        foundation = plan_render_foundation(
            {
                "mode": "t2va",
                "storyboard": storyboard,
                "width": 1056,
                "height": 1888,
                "frames": 120,
            },
            self.settings,
        )
        self.assertEqual(foundation.frames, 56)
        self.assertIn("First shot.", foundation.prompt)
        self.assertIn("Second shot.", foundation.prompt)

        with self.assertRaisesRegex(ApiError, "CFG 大于 1.0"):
            plan_render_foundation(
                self._video_payload(cfg=1.5, negative_prompt=""),
                self.settings,
            )
        with self.assertRaisesRegex(ApiError, "第 1 镜 CFG 大于 1.0"):
            plan_render_foundation(
                {
                    "mode": "t2va",
                    "storyboard": [
                        {"prompt": "Needs negative.", "frames": 24, "cfg": 1.5},
                    ],
                    "width": 1056,
                    "height": 1888,
                },
                self.settings,
            )

    def test_ideogram_reference_snapback_defaults(self) -> None:
        payload = self._image_payload(
            checkpoint=str(self.ideogram_checkpoint),
            refs=[{"path": str(self.reference), "kind": "image"}],
        )
        foundation = plan_render_foundation(payload, self.settings)
        single = plan_render_media(payload, self.settings, foundation)
        self.assertEqual(single.snapback, "on")
        self.assertEqual(single.references[0]["path"], str(self.reference.resolve()))

        payload["refs"] = [
            {"path": str(self.reference), "kind": "image"},
            {"path": str(self.reference_two), "kind": "image"},
        ]
        multi = plan_render_media(payload, self.settings, foundation)
        self.assertEqual(multi.snapback, "off")
        self.assertEqual(len(multi.references), 2)

        explicit = plan_render_media(
            {**payload, "snapback": "on"},
            self.settings,
            foundation,
        )
        self.assertEqual(explicit.snapback, "on")

    def test_ref2va_preserves_raw_prompt_by_default_and_augments_when_disabled(self) -> None:
        payload = self._ref_payload()
        foundation = plan_render_foundation(payload, self.settings)
        raw = plan_render_media(payload, self.settings, foundation)
        self.assertTrue(raw.keep_raw_prompt)
        self.assertFalse(raw.prompt_augmented)
        self.assertEqual(raw.prompt, "A dancer moves through the scene.")

        disabled_payload = self._ref_payload(keep_raw_prompt=False)
        disabled = plan_render_media(disabled_payload, self.settings, foundation)
        self.assertFalse(disabled.keep_raw_prompt)
        self.assertTrue(disabled.prompt_augmented)
        self.assertTrue(
            disabled.prompt.startswith(
                "Using multimodal references (<Picture 1>): "
            )
        )

    def test_fl2va_requires_and_resolves_first_or_last_frame(self) -> None:
        payload = {
            "mode": "fl2va",
            "prompt": "A slow push in.",
            "width": 1056,
            "height": 1888,
            "frames": 120,
            "first_frame": str(self.first_frame),
        }
        foundation = plan_render_foundation(payload, self.settings)
        first_only = plan_render_media(payload, self.settings, foundation)
        self.assertEqual(first_only.first_frame, str(self.first_frame.resolve()))
        self.assertEqual(first_only.last_frame, "")

        both_payload = {**payload, "last_frame": str(self.last_frame)}
        both = plan_render_media(both_payload, self.settings, foundation)
        self.assertEqual(both.first_frame, str(self.first_frame.resolve()))
        self.assertEqual(both.last_frame, str(self.last_frame.resolve()))

        with self.assertRaisesRegex(ApiError, "至少需要首帧或尾帧图片"):
            plan_render_media(
                {key: value for key, value in payload.items() if key != "first_frame"},
                self.settings,
                foundation,
            )

    def test_pipeline_guards_and_normalized_keep_raw_prompt(self) -> None:
        payload = self._ref_payload(keep_raw_prompt=False)
        foundation = plan_render_foundation(payload, self.settings)
        media = plan_render_media(payload, self.settings, foundation)
        options = plan_render_options(payload, self.settings, foundation, media)
        pipeline = plan_render_pipeline(
            payload,
            self.settings,
            None,
            foundation,
            media,
            options,
        )
        normalized = build_normalized_payload(
            foundation,
            media,
            options,
            pipeline,
            metadata=options.metadata,
        )
        self.assertFalse(normalized["keep_raw_prompt"])
        self.assertEqual(normalized["prompt"], media.prompt)
        self.assertIn("Using multimodal references", normalized["prompt"])

        extend_payload = self._video_payload(extend_frames=8)
        extend_foundation = plan_render_foundation(extend_payload, self.settings)
        extend_media = plan_render_media(
            extend_payload, self.settings, extend_foundation
        )
        with self.assertRaisesRegex(ApiError, "还没有选择前续视频"):
            plan_render_options(
                extend_payload,
                self.settings,
                extend_foundation,
                extend_media,
            )

        resume_payload = self._video_payload(resume_step="5")
        resume_foundation = plan_render_foundation(resume_payload, self.settings)
        resume_media = plan_render_media(
            resume_payload, self.settings, resume_foundation
        )
        resume_options = plan_render_options(
            resume_payload, self.settings, resume_foundation, resume_media
        )
        with self.assertRaisesRegex(ApiError, "需要潜变量"):
            plan_render_pipeline(
                resume_payload,
                self.settings,
                None,
                resume_foundation,
                resume_media,
                resume_options,
            )


if __name__ == "__main__":
    unittest.main()
