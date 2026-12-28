"""Tests for Windows encoding / long command-line hardening."""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.engine import tela_runtime
from webui.engine.commands import (
    _metadata_estimate_chars,
    _resolve_metadata_mode,
    build_render_command,
)
from webui.engine.render_flags import diagnose_job_error
from tests.support import argument_after


class PreparedCommandTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.env = patch.dict(os.environ, {"TELA_WEBUI_STAGING": str(self.root)})
        self.env.start()

    def tearDown(self) -> None:
        self.env.stop()
        self.temporary.cleanup()

    def test_long_ascii_prompt_uses_at_file_on_windows(self) -> None:
        prompt = "A very detailed tracking shot. " * 40  # > 400 ASCII chars
        self.assertGreater(len(prompt), tela_runtime.LONG_PROMPT_CHARS)
        prepared = tela_runtime.prepare_tela_command(
            ["tela", "render", "--prompt", prompt, "-o", str(self.root / "out.mp4")],
            force_windows=True,
        )
        try:
            value = prepared.arguments[prepared.arguments.index("--prompt") + 1]
            self.assertTrue(value.startswith("@"), value)
            prompt_file = Path(value[1:])
            self.assertTrue(str(prompt_file).isascii())
            self.assertEqual(prompt_file.read_text(encoding="utf-8"), prompt.strip())
            self.assertTrue(any("提示词" in item for item in prepared.warnings))
        finally:
            prepared.cleanup()

    def test_long_ascii_storyboard_prompts_are_externalised(self) -> None:
        shots_path = self.root / "shots.json"
        long_prompt = "Shot detail line. " * 60
        shots_path.write_text(
            json.dumps(
                {
                    "shots": [
                        {"prompt": "short shot", "frames": 73},
                        {"prompt": long_prompt, "frames": 73},
                    ]
                }
            ),
            encoding="utf-8",
        )
        prepared = tela_runtime.prepare_tela_command(
            ["tela", "render", "--shots", f"@{shots_path}", "-o", str(self.root / "out.mp4")],
            force_windows=True,
        )
        try:
            staged_value = prepared.arguments[prepared.arguments.index("--shots") + 1]
            self.assertTrue(staged_value.startswith("@"))
            staged_path = Path(staged_value[1:])
            self.assertTrue(str(staged_path).isascii())
            payload = json.loads(staged_path.read_text(encoding="utf-8"))
            shots = payload["shots"]
            self.assertEqual(shots[0]["prompt"], "short shot")
            self.assertTrue(shots[1]["prompt"].startswith("@"))
            self.assertEqual(
                Path(shots[1]["prompt"][1:]).read_text(encoding="utf-8"),
                long_prompt.strip(),
            )
        finally:
            prepared.cleanup()

    def test_sidecars_follow_staged_output_on_finalize(self) -> None:
        staged = self.root / "out-abc.mp4"
        final = self.root / "作品.mp4"
        staged.write_bytes(b"video")
        sidecar = self.root / "out-abc.mp4.json"
        sidecar.write_text('{"meta": 1}', encoding="utf-8")
        prepared = tela_runtime.PreparedTelaCommand(
            arguments=["tela"],
            staged_output=staged,
            final_output=final,
        )
        prepared.finalize()
        self.assertTrue(final.is_file())
        self.assertFalse(staged.exists())
        self.assertEqual(
            (self.root / "作品.mp4.json").read_text(encoding="utf-8"), '{"meta": 1}'
        )

    def test_short_ascii_prompt_is_left_inline(self) -> None:
        prepared = tela_runtime.prepare_tela_command(
            ["tela", "render", "--prompt", "short prompt", "-o", str(self.root / "out.mp4")],
            force_windows=True,
        )
        self.assertEqual(prepared.arguments[2], "--prompt")
        self.assertEqual(prepared.arguments[3], "short prompt")
        self.assertIsNone(prepared._stage_root)


class MetadataSidecarTests(unittest.TestCase):
    def test_estimate_grows_with_prompt_and_storyboard(self) -> None:
        short = _metadata_estimate_chars("short", "", None)
        long = _metadata_estimate_chars("x" * 8000, "", None)
        shots = _metadata_estimate_chars("short", "", [{"prompt": "y" * 4000}])
        self.assertGreater(long, short)
        self.assertGreater(shots, short)

    def test_windows_long_prompt_auto_switches_to_sidecar(self) -> None:
        with patch("webui.engine.commands._is_windows_host", return_value=True):
            mode, warning = _resolve_metadata_mode(
                "",
                mode="t2va",
                prompt="x" * 7000,
                negative_prompt="",
                storyboard=None,
                capabilities=None,
            )
        self.assertEqual(mode, "sidecar")
        self.assertIn("sidecar", warning)
        self.assertIn("WinError 206", warning)

    def test_explicit_or_non_windows_metadata_is_untouched(self) -> None:
        with patch("webui.engine.commands._is_windows_host", return_value=True):
            mode, warning = _resolve_metadata_mode(
                "embed",
                mode="t2va",
                prompt="x" * 7000,
                negative_prompt="",
                storyboard=None,
                capabilities=None,
            )
        self.assertEqual(mode, "embed")
        self.assertEqual(warning, "")
        with patch("webui.engine.commands._is_windows_host", return_value=False):
            mode, warning = _resolve_metadata_mode(
                "",
                mode="t2va",
                prompt="x" * 7000,
                negative_prompt="",
                storyboard=None,
                capabilities=None,
            )
        self.assertEqual(mode, "")
        self.assertEqual(warning, "")

    def test_render_command_emits_sidecar_for_long_windows_prompt(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        root = Path(temporary.name)
        try:
            executable = root / "tela.exe"
            executable.write_bytes(b"fake")
            models = root / "models"
            models.mkdir()
            checkpoint = root / "checkpoint.safetensors"
            checkpoint.write_bytes(b"checkpoint")
            settings = {
                "tela_path": str(executable),
                "models_dir": str(models),
                "output_dir": str(root),
                "offline": True,
            }
            payload = {
                "mode": "t2va",
                "workflow": "text",
                "prompt": "Long story prompt. " * 500,
                "checkpoint": str(checkpoint),
                "width": 736,
                "height": 1312,
                "frames": 73,
                "steps": 8,
                "cfg": 1.0,
                "seed": 42,
            }
            with patch("webui.engine.commands._is_windows_host", return_value=True):
                command, normalized = build_render_command(
                    payload, settings, root / "long.mp4"
                )
            self.assertEqual(argument_after(command, "--metadata"), "sidecar")
            self.assertEqual(normalized["metadata"], "sidecar")
            self.assertTrue(
                any("sidecar" in warning for warning in normalized["warnings"])
            )
        finally:
            temporary.cleanup()


class DiagnosisTests(unittest.TestCase):
    def test_winerror_206_is_diagnosed_as_command_too_long(self) -> None:
        diagnosis = diagnose_job_error(
            {
                "status": "failed",
                "error": "Tela 退出码：1",
                "error_detail": "[WinError 206] 文件名或扩展名太长",
            }
        )
        self.assertEqual(diagnosis["code"], "command_too_long")
        self.assertIn("@", diagnosis["hint"])
        self.assertIn("sidecar", diagnosis["hint"])


class StagingCleanupTests(unittest.TestCase):
    def test_cleanup_removes_only_stale_staging_dirs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old_dir = root / "tela-webui-oldrun"
            new_dir = root / "tela-webui-freshrun"
            other = root / "keep-me"
            for directory in (old_dir, new_dir, other):
                directory.mkdir()
                (directory / "prompt.txt").write_text("x", encoding="utf-8")
            stale_ts = 1_600_000_000
            os.utime(old_dir, (stale_ts, stale_ts))

            removed = tela_runtime.cleanup_stale_staging(
                max_age_hours=24, staging_root=root
            )
            self.assertEqual(removed, ["tela-webui-oldrun"])
            self.assertFalse(old_dir.exists())
            self.assertTrue(new_dir.exists())
            self.assertTrue(other.exists())


if __name__ == "__main__":
    unittest.main()
