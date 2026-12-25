"""Regression tests from real tela 0.5.26 Ideogram 4.6 execution."""
import tempfile
import unittest
from pathlib import Path

from webui.engine.commands import build_render_command
from webui.engine.tela_caps import BASELINE_RENDER_FLAGS, derive_capabilities, supports_flag


def argument_after(command: list[str], flag: str) -> str | None:
    try:
        return command[command.index(flag) + 1]
    except (ValueError, IndexError):
        return None


class IdeogramSparkTests(unittest.TestCase):
    """Real tela rejects --spark for Ideogram 4.6 (Spark-H3 is H3-only)."""

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.ideogram = self.root / "ideogram_4.6_int8_convrot.safetensors"
        self.ideogram.write_bytes(b"checkpoint")
        self.h3 = self.root / "minimax-h3-image-int8.safetensors"
        self.h3.write_bytes(b"checkpoint")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.root / "models"),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
        }
        self.base_payload = {
            "mode": "image",
            "prompt": "Minimalist Swiss typographic poster reading MILANO DESIGN WEEK.",
            "checkpoint": str(self.ideogram),
            "width": 1024,
            "height": 1024,
            "cfg": 1.0,
            "sampler": "euler",
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_ideogram_command_never_emits_spark(self) -> None:
        """Real tela: 'spark=on: unsupported Ideogram 4.6 option'."""
        for spark in (True, False):
            payload = dict(self.base_payload, spark=spark)
            command, _ = build_render_command(
                payload, self.settings, self.output_dir / "out.png"
            )
            self.assertNotIn(
                "--spark",
                command,
                "Ideogram 4.6 rejects --spark; Spark-H3 is H3-only.",
            )
            self.assertEqual(argument_after(command, "--steps"), "12")
            self.assertEqual(argument_after(command, "--sampler"), "euler")

    def test_h3_image_still_emits_spark(self) -> None:
        """Guarding Ideogram must not drop --spark for H3 image models."""
        payload = dict(self.base_payload, checkpoint=str(self.h3), spark=True)
        command, _ = build_render_command(
            payload, self.settings, self.output_dir / "out.png"
        )
        self.assertEqual(argument_after(command, "--spark"), "on")


class FamilyOptionCapabilityTests(unittest.TestCase):
    """Real tela 0.5.26 accepts --snapback/--vae though `render --help` omits them."""

    def test_family_options_gated_by_version_not_help(self) -> None:
        caps_526 = derive_capabilities(
            {"probed": True, "flags": ["--spark"], "version": "0.5.26"}, {}
        )
        self.assertTrue(supports_flag(caps_526, "--snapback"))
        self.assertTrue(supports_flag(caps_526, "--vae"))
        self.assertTrue(caps_526["semantic"]["snapback"])

        caps_525 = derive_capabilities(
            {"probed": True, "flags": ["--spark"], "version": "0.5.25"}, {}
        )
        self.assertFalse(supports_flag(caps_525, "--snapback"))
        self.assertFalse(supports_flag(caps_525, "--vae"))
        self.assertFalse(caps_525["semantic"]["snapback"])

        # H3 family options registered in Tela 0.5.26's option table (but omitted from
        # generic --help text) are allowed on >=0.5.26 and refused on older engines;
        # unknown flags remain refused even on 0.5.26.
        self.assertTrue(supports_flag(caps_526, "--decode"))
        self.assertFalse(supports_flag(caps_525, "--decode"))
        self.assertFalse(supports_flag(caps_526, "--not-a-real-flag-xyz"))

    def test_ideogram_single_ref_emits_snapback_on(self) -> None:
        """With real capabilities, single-ref edit must emit --snapback on."""
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe = root / "tela.exe"
            exe.write_bytes(b"fake")
            out = root / "outputs"
            out.mkdir()
            ckpt = root / "ideogram_4.6_int8_convrot.safetensors"
            ckpt.write_bytes(b"ckpt")
            ref = root / "portrait.png"
            ref.write_bytes(b"png")
            caps = derive_capabilities(
                {
                    "probed": True,
                    "flags": sorted(set(BASELINE_RENDER_FLAGS) | {"--spark", "--preview", "--lora"}),
                    "version": "0.5.26",
                },
                {},
            )
            command, _ = build_render_command(
                {
                    "mode": "image",
                    "prompt": "Change the flower to a tulip.",
                    "checkpoint": str(ckpt),
                    "width": 1024,
                    "height": 1024,
                    "cfg": 1.0,
                    "sampler": "euler",
                    "refs": [{"path": str(ref), "kind": "image"}],
                },
                {
                    "tela_path": str(exe),
                    "models_dir": str(root / "models"),
                    "output_dir": str(out),
                    "offline": True,
                },
                out / "edit.png",
                caps,
            )
            self.assertEqual(argument_after(command, "--snapback"), "on")
            self.assertNotIn("--size", command)
            self.assertNotIn("--spark", command)


if __name__ == "__main__":
    unittest.main()
