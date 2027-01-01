"""Contract tests for preview -> confirm -> refine two-pass rendering."""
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
    compile_render_plan,
    precheck_render_payload,
)
from webui.server import JobManager

try:
    from webui.support import MemorySettings, argument_after
except ImportError:
    from support import MemorySettings, argument_after


class PreviewRefineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.fail_flag = self.root / "fail.flag"
        self._write_checkpoint()
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.models_dir),
            "output_dir": str(self.output_dir.parent),
            "offline": True,
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _write_checkpoint(self) -> None:
        self.checkpoint = self.root / "checkpoint.safetensors"
        header = json.dumps(
            {
                "__metadata__": {"format": "pt"},
                "w": {"dtype": "BF16", "shape": [1], "data_offsets": [0, 2]},
            }
        ).encode("utf-8")
        self.checkpoint.write_bytes(struct.pack("<Q", len(header)) + header + b"\0\0")

    def _payload(self, **overrides: object) -> dict[str, object]:
        payload: dict[str, object] = {
            "mode": "t2va",
            "workflow": "text",
            "prompt": "A calm tracking shot.",
            "negative_prompt": "",
            "checkpoint": str(self.checkpoint),
            "width": 320,
            "height": 224,
            "frames": 22,
            "sampler": "euler",
            "steps": 4,
            "cfg": 1.0,
            "seed": 42,
            "spark": True,
            "audio": "generate",
            "refs": [],
            "refmods": [],
            "dual_pass_preview": True,
            "dual_pass_split_step": 2,
        }
        payload.update(overrides)
        return payload

    def _write_fake_tela(self) -> Path:
        flag = str(self.fail_flag).replace("\\", "/")
        if os.name == "nt":
            fake = self.root / "fake-tela.cmd"
            fake.write_text(
                "@echo off\r\n"
                "setlocal\r\n"
                "set \"out=\"\r\n"
                "set \"prev=\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "if /I \"%~1\"==\"--stop-preview\" set \"prev=%~2\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                f"if exist \"{flag}\" (\r\n"
                "  for %%A in (%*) do if /I \"%%~A\"==\"--resume-step\" exit /b 1\r\n"
                ")\r\n"
                "if defined prev echo PREVIEW_OK>\"%prev%\"\r\n"
                "if defined out echo RENDER_OK>\"%out%\"\r\n"
                "exit /b 0\r\n",
                encoding="ascii",
            )
        else:
            fake = self.root / "fake-tela.sh"
            fake.write_text(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "prev=\"\"\n"
                "while [ $# -gt 0 ]; do\n"
                "  if [ \"$1\" = \"-o\" ]; then out=\"$2\"; shift 2\n"
                "  elif [ \"$1\" = \"--stop-preview\" ]; then prev=\"$2\"; shift 2\n"
                "  else shift; fi\n"
                "done\n"
                f"if [ -f '{flag}' ]; then\n"
                "  for arg in \"$@\"; do\n"
                "    if [ \"$arg\" = '--resume-step' ]; then exit 1; fi\n"
                "  done\n"
                "fi\n"
                "[ -n \"$prev\" ] && echo PREVIEW_OK > \"$prev\"\n"
                "[ -n \"$out\" ] && echo RENDER_OK > \"$out\"\n"
                "exit 0\n",
                encoding="utf-8",
            )
            fake.chmod(0o755)
        return fake

    def _wait(self, manager: JobManager, job_id: str, timeout: float = 15) -> dict:
        deadline = time.monotonic() + timeout
        current = manager.get_job(job_id)
        while time.monotonic() < deadline:
            current = manager.get_job(job_id)
            if current["status"] not in {"queued", "running"}:
                return current
            time.sleep(0.05)
        self.fail(f"job {job_id} did not finish in time")

    def test_schema_keeps_preview_field(self) -> None:
        clean, ignored = normalize_payload(
            "render", {"mode": "t2va", "prompt": "x", "dual_pass_preview": True, "refined_from": "j1"}
        )
        self.assertTrue(clean["dual_pass_preview"])
        self.assertEqual(clean["refined_from"], "j1")
        self.assertEqual(ignored, [])

    def test_preview_command_emits_latent_and_preview_only(self) -> None:
        command, normalized = build_render_command(
            self._payload(), self.settings, self.output_dir / "preview.mp4"
        )
        self.assertEqual(argument_after(command, "--stop-after-step"), "2")
        self.assertEqual(argument_after(command, "--stop-preview"), str(self.output_dir / "preview.mp4"))
        self.assertTrue(str(argument_after(command, "-o")).endswith("_p1_latent.safetensors"))
        self.assertNotIn("--resume-step", command)
        self.assertEqual(normalized["dual_pass_command"], [])
        self.assertTrue(normalized["dual_pass"]["preview"])

    def test_preview_mode_degrades_instead_of_blocking(self) -> None:
        for overrides in (
            {"mode": "image"},
            {"window_frames": "90"},
            {"spectral": "on"},
            {"dual_pass_split_step": 99},
        ):
            with self.subTest(overrides=overrides):
                payload = self._payload(**overrides)
                clean, _ = normalize_payload("render", payload)
                plan = compile_render_plan(clean, self.settings, self.output_dir / "preview.mp4")
                self.assertTrue(plan["ok"], plan["errors"])
                self.assertFalse(plan["normalized"]["dual_pass"]["active"])
                self.assertFalse(plan["normalized"]["dual_pass"]["preview"])
                self.assertTrue(plan["normalized"]["dual_pass"]["degraded_reason"])
                self.assertNotIn("--stop-after-step", plan["command"])
                precheck = precheck_render_payload(payload, self.settings, None)
                self.assertEqual(precheck["errors"], [])
                self.assertTrue(any(
                    item.get("code") == "dual_pass_preview_degraded"
                    for item in precheck["warnings"]
                ))

    def test_degraded_preview_job_has_no_refine_handoff(self) -> None:
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            # window_frames conflicts with dual pass, so preview degrades to a single pass.
            job = manager.create_job(self._payload(window_frames="90"))
            current = self._wait(manager, job["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))
            self.assertEqual(current["preview_state"], "")
            self.assertFalse(current["preview_refine_available"])
            self.assertNotIn("--stop-after-step", current["command"])
            self.assertTrue((self.output_dir / f"{job['id']}.mp4").is_file())
        finally:
            manager.shutdown()

    def test_preview_confirm_refine_and_cleanup(self) -> None:
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            preview = manager.create_job(self._payload())
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))
            self.assertEqual(current["preview_state"], "pending")
            self.assertTrue(current["preview_refine_available"])
            latent = Path(current["params"]["dual_pass_latent_path"])
            preview_video = self.output_dir / f"{preview['id']}.mp4"
            self.assertTrue(latent.is_file())
            self.assertTrue(preview_video.is_file())
            logs = manager.read_logs(preview["id"], tail=200)["text"]
            self.assertIn("一采预览", logs)
            self.assertNotIn("双采阶段 2/2", logs)

            refined = manager.refine_preview_job(preview["id"], "refine")
            refined_current = self._wait(manager, refined["id"])
            self.assertEqual(refined_current["status"], "completed", refined_current.get("error"))
            self.assertEqual(refined_current["refined_from"], preview["id"])
            self.assertIn("--resume-step", refined_current["command"])
            self.assertTrue((self.output_dir / f"{refined['id']}.mp4").is_file())
            self.assertEqual(manager.get_job(preview["id"])["preview_state"], "refined")
            deadline = time.monotonic() + 5
            while latent.exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertFalse(latent.exists(), "pass-1 latent should be cleaned after successful refine")
        finally:
            manager.shutdown()

    def test_failed_refine_keeps_latent_for_retry(self) -> None:
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            preview = manager.create_job(self._payload())
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))
            latent = Path(current["params"]["dual_pass_latent_path"])
            self.fail_flag.write_text("fail", encoding="utf-8")
            failed = manager.refine_preview_job(preview["id"], "refine")
            failed_current = self._wait(manager, failed["id"])
            self.assertEqual(failed_current["status"], "failed")
            self.assertTrue(latent.is_file(), "latent must survive a failed refine")
            self.fail_flag.unlink(missing_ok=True)
            retry = manager.refine_preview_job(preview["id"], "refine")
            retry_current = self._wait(manager, retry["id"])
            self.assertEqual(retry_current["status"], "completed", retry_current.get("error"))
            deadline = time.monotonic() + 5
            while latent.exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertFalse(latent.exists(), "pass-1 latent should be cleaned after successful retry refine")
        finally:
            manager.shutdown()

    def test_refine_rejects_invalid_action_and_double_discard(self) -> None:
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            preview = manager.create_job(self._payload())
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))

            with self.assertRaises(ApiError):
                manager.refine_preview_job(preview["id"], "restart")

            discarded = manager.refine_preview_job(preview["id"], "discard")
            self.assertEqual(discarded["status"], "discarded")
            # 丢弃之后不允许任何进一步操作（幂等防护，避免误清或复活）
            with self.assertRaises(ApiError):
                manager.refine_preview_job(preview["id"], "refine")
            with self.assertRaises(ApiError):
                manager.refine_preview_job(preview["id"], "discard")
        finally:
            manager.shutdown()

    def test_refine_without_latent_is_rejected_but_discard_succeeds(self) -> None:
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            preview = manager.create_job(self._payload())
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))
            latent = Path(current["params"]["dual_pass_latent_path"])

            # latent 被外部清掉后：refine 必须报错引导重新生成；discard 优雅降级为标记丢弃。
            latent.unlink()
            with self.assertRaises(ApiError):
                manager.refine_preview_job(preview["id"], "refine")
            result = manager.refine_preview_job(preview["id"], "discard")
            self.assertEqual(result["status"], "discarded")
            self.assertEqual(manager.get_job(preview["id"])["preview_state"], "discarded")
        finally:
            manager.shutdown()

    def test_repeated_refine_creates_a_new_refine_job(self) -> None:
        # 当前契约：已精修过的预览允许再次精修（重建 pass-2 任务），state 保持 refined。
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            preview = manager.create_job(self._payload())
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))

            first = manager.refine_preview_job(preview["id"], "refine")
            second = manager.refine_preview_job(preview["id"], "refine")
            self.assertNotEqual(second["id"], first["id"])
            self.assertEqual(manager.get_job(preview["id"])["preview_state"], "refined")

            first_current = self._wait(manager, first["id"])
            second_current = self._wait(manager, second["id"])
            self.assertEqual(first_current["status"], "completed", first_current.get("error"))
            self.assertEqual(second_current["status"], "completed", second_current.get("error"))
            self.assertEqual(first_current["refined_from"], preview["id"])
            self.assertEqual(second_current["refined_from"], preview["id"])
        finally:
            manager.shutdown()

    def test_preview_refine_carries_chained_upscale(self) -> None:
        fake = self._write_fake_tela()
        upscaler_dir = self.models_dir / "upscale_models"
        upscaler_dir.mkdir(parents=True, exist_ok=True)
        (upscaler_dir / "relayvsr_x2_fake.safetensors").write_bytes(b"fake")
        vae_dir = self.models_dir / "vae"
        vae_dir.mkdir(parents=True, exist_ok=True)
        (vae_dir / "relayvsr_flash_vae_x2_fp32.safetensors").write_bytes(b"fake")
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            chained = {"enabled": True, "upscaler": "relayvsr", "scale": "2"}
            payload = self._payload(chained_upscale=chained)
            _command, normalized = build_render_command(payload, self.settings, self.output_dir / "preview.mp4")
            self.assertTrue(any("一采预览不执行超分" in item for item in normalized["warnings"]))
            self.assertFalse(any("生成完成后将自动执行" in item for item in normalized["warnings"]))

            preview = manager.create_job(payload)
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))
            self.assertEqual(current["preview_state"], "pending")
            self.assertTrue(current["preview_refine_available"])
            self.assertTrue((self.output_dir / f"{preview['id']}.mp4").is_file())
            self.assertFalse((self.output_dir / f"{preview['id']}_stage1.mp4").exists())
            preview_logs = manager.read_logs(preview["id"], tail=200)["text"]
            self.assertNotIn("阶段 2/2 · 超分", preview_logs)

            refined = manager.refine_preview_job(preview["id"], "refine")
            self.assertTrue((refined["params"].get("chained_upscale") or {}).get("enabled"))
            with manager.lock:
                internal_job = dict(manager.jobs[refined["id"]])
            stages = manager._plan_initial_stages(
                internal_job, {**self.settings, "tela_path": str(fake)}
            )
            self.assertTrue(stages[0].get("stage1"))
            self.assertEqual(stages[1]["kind"], "pending")
            self.assertIn("超分", stages[1]["label"])
            Path(stages[0]["output"]).write_bytes(b"fake")
            upscale_stages = manager._plan_upscale_stages(
                internal_job,
                {**self.settings, "tela_path": str(fake)},
                internal_job["params"]["chained_upscale"],
                Path(internal_job["output_path"]),
                Path(stages[0]["output"]),
            )
            self.assertIn("--upscaler", upscale_stages[0]["command"])
            refined_current = self._wait(manager, refined["id"])
            self.assertEqual(refined_current["status"], "completed", refined_current.get("error"))
            self.assertTrue((self.output_dir / f"{refined['id']}.mp4").is_file())
            self.assertFalse((self.output_dir / f"{refined['id']}_stage1.mp4").exists())
            logs = manager.read_logs(refined["id"], tail=300)["text"]
            self.assertIn("阶段 2/2 · 超分", logs)
            self.assertIn("两阶段超分", logs)
        finally:
            manager.shutdown()

    def test_discard_removes_latent(self) -> None:
        fake = self._write_fake_tela()
        settings = MemorySettings({**self.settings, "tela_path": str(fake)})
        manager = JobManager(settings, jobs_file=self.root / "jobs.json")
        try:
            preview = manager.create_job(self._payload())
            current = self._wait(manager, preview["id"])
            self.assertEqual(current["status"], "completed", current.get("error"))
            latent = Path(current["params"]["dual_pass_latent_path"])
            result = manager.refine_preview_job(preview["id"], "discard")
            self.assertEqual(result["status"], "discarded")
            self.assertFalse(latent.is_file())
            self.assertEqual(manager.get_job(preview["id"])["preview_state"], "discarded")
        finally:
            manager.shutdown()


if __name__ == "__main__":
    unittest.main()
