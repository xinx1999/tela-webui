from __future__ import annotations

import json
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from webui.server import (
    ApiError,
    JobManager,
    SettingsStore,
    _ai_settings_from_payload,
)

try:
    from webui.support import MemorySettings
except ImportError:
    from support import MemorySettings


class ApiKeySecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings_file = self.root / "settings.json"
        self.patcher = patch("webui.base.settings.SETTINGS_FILE", self.settings_file)
        self.patcher.start()
        self.store = SettingsStore()

    def tearDown(self) -> None:
        self.patcher.stop()
        self.temporary.cleanup()

    def test_api_key_is_encrypted_or_keyring_and_round_trips(self) -> None:
        from webui.base import settings as settings_module

        if not settings_module._dpapi_available() and not settings_module._keyring_available():
            self.skipTest("当前环境没有 DPAPI / keyring，API key 只能明文保存")
        self.store.update_ai({"ai_api_key": "sk-secret-test", "ai_model": "m"})
        raw_text = self.settings_file.read_text(encoding="utf-8")
        raw = json.loads(raw_text)
        self.assertNotIn("sk-secret-test", raw_text)
        self.assertIn(raw.get("ai_api_key_storage"), {"dpapi", "keyring"})
        self.assertEqual(self.store.snapshot()["ai_api_key"], "sk-secret-test")
        public = self.store.public_snapshot()
        self.assertEqual(public["ai_api_key"], "")
        self.assertTrue(public["ai_api_key_set"])

        restarted = SettingsStore()
        self.assertEqual(restarted.snapshot()["ai_api_key"], "sk-secret-test")

    def test_watermark_settings_persist_and_validate(self) -> None:
        tela = self.root / "tela.exe"
        tela.write_bytes(b"fake")
        models = self.root / "models"
        models.mkdir()
        output = self.root / "output"
        output.mkdir()
        self.assertTrue(self.store.snapshot()["watermark_enabled"])
        self.assertEqual(self.store.snapshot()["watermark_text"], "xin")
        self.assertEqual(self.store.snapshot()["watermark_position"], "bottom_right")

        self.store.update({
            "tela_path": str(tela),
            "models_dir": str(models),
            "output_dir": str(output),
            "watermark_enabled": False,
            "watermark_text": " studio mark ",
            "watermark_position": "top_left",
        })
        restarted = SettingsStore()
        self.assertFalse(restarted.snapshot()["watermark_enabled"])
        self.assertEqual(restarted.snapshot()["watermark_text"], "studio mark")
        self.assertEqual(restarted.snapshot()["watermark_position"], "top_left")

        with self.assertRaises(ApiError):
            self.store.update({"watermark_text": "字" * 41})
        with self.assertRaises(ApiError):
            self.store.update({"watermark_position": "center"})
        self.store.update({"watermark_enabled": True, "watermark_text": "   ", "watermark_position": "bottom_left"})
        self.assertTrue(self.store.snapshot()["watermark_enabled"])
        self.assertEqual(self.store.snapshot()["watermark_text"], "xin")
        self.assertEqual(self.store.snapshot()["watermark_position"], "bottom_left")

    def test_empty_key_keeps_existing_and_clear_flag_removes_it(self) -> None:
        self.store.update_ai({"ai_api_key": "sk-keep"})
        self.store.update_ai({"ai_api_key": ""})
        self.assertEqual(self.store.snapshot()["ai_api_key"], "sk-keep")
        self.store.update_ai({"ai_api_key_clear": True})
        self.assertEqual(self.store.snapshot()["ai_api_key"], "")
        raw = json.loads(self.settings_file.read_text(encoding="utf-8"))
        self.assertNotIn("ai_api_key_enc", raw)
        self.assertNotIn("ai_api_key", raw)

    def test_ai_payload_empty_key_falls_back_to_stored_secret(self) -> None:
        self.store.update_ai({"ai_api_key": "sk-fallback"})
        settings = _ai_settings_from_payload(
            {"ai_base_url": "http://127.0.0.1:3425/v1", "ai_api_key": "", "ai_model": "m"},
            self.store.snapshot(),
        )
        self.assertEqual(settings["ai_api_key"], "sk-fallback")



class PowerAndNotifySettingsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.settings = MemorySettings(
            {
                "tela_path": "",
                "models_dir": str(self.root / "models"),
                "output_dir": str(self.root / "outputs"),
                "auto_shutdown": "",
            }
        )
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.temporary.cleanup()

    def _job(self, status: str = "completed") -> dict[str, Any]:
        log_path = self.root / "job.log"
        log_path.write_text("", encoding="utf-8")
        return {
            "id": "power-test",
            "status": status,
            "title": "power test",
            "log_path": str(log_path),
            "params": {},
            "started_epoch": time.time(),
        }

    def test_disabled_by_default_does_not_call_shutdown(self) -> None:
        job = self._job()
        self.manager.jobs[job["id"]] = job
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(job)
        run.assert_not_called()
        self.assertIsNone(self.manager.shutdown_info)

    def test_success_mode_schedules_only_when_queue_is_empty(self) -> None:
        self.settings.values.update({"auto_shutdown": "success", "shutdown_delay_s": "30"})
        job = self._job("completed")
        blocking = self._job("queued")
        blocking["id"] = "blocking"
        self.manager.jobs[job["id"]] = job
        self.manager.jobs[blocking["id"]] = blocking
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(job)
            run.assert_not_called()
            self.assertIsNone(self.manager.shutdown_info)

            blocking["status"] = "canceled"
            self.manager._maybe_schedule_shutdown(job)
            run.assert_called_once()
            self.assertIsNotNone(self.manager.shutdown_info)
            self.assertEqual(self.manager.shutdown_info["delay_s"], 30)

    def test_failure_does_not_schedule_in_success_mode_but_does_in_always_mode(self) -> None:
        self.settings.values.update({"auto_shutdown": "success"})
        failed = self._job("failed")
        self.manager.jobs[failed["id"]] = failed
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(failed)
            run.assert_not_called()
        self.settings.values.update({"auto_shutdown": "always"})
        with patch("webui.server.subprocess.run") as run:
            self.manager._maybe_schedule_shutdown(failed)
            run.assert_called_once()
            self.assertIsNotNone(self.manager.shutdown_info)

    def test_cancel_shutdown_clears_state_and_calls_os_cancel(self) -> None:
        self.settings.values.update({"auto_shutdown": "always"})
        job = self._job()
        self.manager.jobs[job["id"]] = job
        with patch("webui.server.subprocess.run"):
            self.manager._maybe_schedule_shutdown(job)
        self.assertIsNotNone(self.manager.shutdown_info)
        with patch("webui.server.subprocess.run") as run:
            result = self.manager.cancel_shutdown()
        run.assert_called_once()
        self.assertTrue(result["ok"])
        self.assertIsNone(self.manager.shutdown_info)

    def test_settings_validate_shutdown_options(self) -> None:
        settings_file = self.root / "settings.json"
        tela = self.root / "tela.exe"
        tela.write_bytes(b"fake")
        with patch("webui.base.settings.SETTINGS_FILE", settings_file):
            store = SettingsStore()
            store.update({"tela_path": str(tela), "models_dir": str(self.root / "models"),
                          "output_dir": str(self.root / "outputs")})
            with self.assertRaises(ApiError):
                store.update({"auto_shutdown": "nope"})
            with self.assertRaises(ApiError):
                store.update({"shutdown_delay_s": "5"})
            updated = store.update({"auto_shutdown": "always", "shutdown_delay_s": "120"})
        self.assertEqual(updated["auto_shutdown"], "always")
        self.assertEqual(updated["shutdown_delay_s"], "120")
        self.assertTrue(updated["desktop_notify"])
        self.assertTrue(updated["notify_sound"])



class LocalLlmVramTests(unittest.TestCase):
    def test_normalize_and_parse_helpers(self) -> None:
        from webui.engine.llm_vram import (
            is_local_url,
            normalize_service_base,
            parse_lmstudio_models,
            parse_ollama_ps,
        )

        self.assertEqual(
            normalize_service_base("http://127.0.0.1:11434/v1/chat/completions"),
            "http://127.0.0.1:11434",
        )
        self.assertTrue(is_local_url("http://127.0.0.1:1234"))
        self.assertFalse(is_local_url("https://api.openai.com/v1"))

        loaded = parse_ollama_ps(
            {"models": [{"name": "qwen3:8b", "size_vram": 4096}, {"model": "llama3"}]}
        )
        self.assertEqual([item["name"] for item in loaded], ["qwen3:8b", "llama3"])
        self.assertEqual(loaded[0]["vram_bytes"], 4096)

        models = parse_lmstudio_models(
            {
                "data": [
                    {"id": "a/loaded", "state": "loaded"},
                    {"id": "b/idle", "state": "not-loaded"},
                    {"key": "c/instances", "loaded_instances": [{"id": "i1"}]},
                ]
            }
        )
        self.assertTrue(models[0]["loaded"])
        self.assertFalse(models[1]["loaded"])
        self.assertEqual(models[2]["id"], "c/instances")
        self.assertEqual(models[2]["instance_ids"], ["i1"])
        self.assertTrue(models[2]["loaded"])

    def test_status_detects_ollama_and_lmstudio(self) -> None:
        from webui.engine.llm_vram import status_local_llms

        def fake_http(method, url, payload=None, *, timeout=1.2):
            if url == "http://127.0.0.1:11434/api/ps":
                return {"models": [{"name": "qwen3:8b", "size_vram": 4096}]}
            if url == "http://127.0.0.1:1234/api/v1/models":
                return {"models": [{"key": "lm/model", "loaded_instances": [{"id": "i1"}]}]}
            raise OSError("connection refused")

        with patch("webui.engine.llm_vram._http_json", side_effect=fake_http):
            data = status_local_llms({"ai_base_url": "http://127.0.0.1:3425/v1"})
        self.assertTrue(data["ok"])
        self.assertEqual(data["loaded_count"], 2)
        self.assertEqual(data["vram_bytes"], 4096)
        ollama = next(item for item in data["services"] if item["id"] == "ollama")
        lmstudio = next(item for item in data["services"] if item["id"] == "lmstudio")
        self.assertEqual(ollama["loaded"][0]["name"], "qwen3:8b")
        self.assertEqual(lmstudio["loaded"][0]["name"], "lm/model")

    def test_unload_ollama_posts_keep_alive_zero(self) -> None:
        from webui.engine.llm_vram import unload_local_llms

        calls = []

        def fake_http(method, url, payload=None, *, timeout=1.2):
            calls.append((method, url, payload))
            if method == "GET" and url == "http://127.0.0.1:11434/api/ps":
                return {"models": [{"name": "qwen3:8b", "size_vram": 2_000_000_000}]}
            if method == "POST" and url == "http://127.0.0.1:11434/api/generate":
                return {"done": True}
            raise OSError("connection refused")

        with patch("webui.engine.llm_vram._http_json", side_effect=fake_http), patch(
            "webui.engine.llm_vram.shutil.which", return_value=None
        ):
            result = unload_local_llms({"ai_base_url": "http://127.0.0.1:3425/v1"})
        self.assertTrue(result["ok"])
        self.assertEqual(result["unloaded_count"], 1)
        self.assertEqual(result["freed_bytes"], 2_000_000_000)
        self.assertIn(
            (
                "POST",
                "http://127.0.0.1:11434/api/generate",
                {"model": "qwen3:8b", "keep_alive": 0},
            ),
            calls,
        )
        self.assertIn("1.9 GB", result["message"])

    def test_unload_lmstudio_falls_back_to_cli(self) -> None:
        from webui.engine.llm_vram import unload_local_llms

        state = {"loaded": True}

        def fake_http(method, url, payload=None, *, timeout=1.2):
            if method == "GET" and url == "http://127.0.0.1:1234/api/v1/models":
                models = (
                    [{"key": "lm/model", "loaded_instances": [{"id": "i1"}]}]
                    if state["loaded"]
                    else []
                )
                return {"models": models}
            raise OSError("connection refused")

        def fake_run(args, **kwargs):
            self.assertEqual(args, ["lms", "unload", "--all"])
            state["loaded"] = False
            return subprocess.CompletedProcess(args, 0, "", "")

        with patch("webui.engine.llm_vram._http_json", side_effect=fake_http), patch(
            "webui.engine.llm_vram.shutil.which",
            side_effect=lambda name: "lms" if name == "lms" else None,
        ), patch("webui.engine.llm_vram.subprocess.run", side_effect=fake_run):
            result = unload_local_llms({"ai_base_url": "http://127.0.0.1:3425/v1"})
        self.assertTrue(result["ok"])
        self.assertEqual(result["unloaded_count"], 1)
        self.assertEqual(result["results"][0]["method"], "cli")
        self.assertEqual(result["results"][0]["unloaded"], ["lm/model"])

    def test_auto_unload_respects_setting(self) -> None:
        from webui.engine.llm_vram import auto_unload_local_llms

        with patch(
            "webui.engine.llm_vram.unload_local_llms",
            return_value={"unloaded_count": 1, "message": "ok"},
        ) as unload:
            self.assertIsNone(auto_unload_local_llms({"ai_auto_unload": False}))
            self.assertIsNone(auto_unload_local_llms({}))
            unload.assert_not_called()
            self.assertEqual(
                auto_unload_local_llms({"ai_auto_unload": True})["unloaded_count"],
                1,
            )
            unload.assert_called_once()
        with patch(
            "webui.engine.llm_vram.unload_local_llms",
            side_effect=RuntimeError("boom"),
        ):
            self.assertIsNone(auto_unload_local_llms({"ai_auto_unload": True}))

    def test_ai_request_hook_unloads_even_on_failure(self) -> None:
        from webui.server import _run_ai_request

        settings = {"ai_auto_unload": True}

        def failing(payload):
            raise RuntimeError("boom")

        with patch("webui.server.auto_unload_local_llms") as unload:
            with self.assertRaises(RuntimeError):
                _run_ai_request(failing, {}, settings)
        unload.assert_called_once_with(settings)

    def test_ai_auto_unload_setting_round_trips(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            settings_file = Path(temporary) / "settings.json"
            with patch("webui.base.settings.SETTINGS_FILE", settings_file):
                store = SettingsStore()
                self.assertFalse(store.snapshot()["ai_auto_unload"])
                public = store.update_ai({"ai_auto_unload": True})
                self.assertTrue(public["ai_auto_unload"])
                saved = json.loads(settings_file.read_text(encoding="utf-8"))
                self.assertTrue(saved["ai_auto_unload"])
                self.assertTrue(SettingsStore().snapshot()["ai_auto_unload"])

    def test_ram_auto_clean_setting_round_trips(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            settings_file = Path(temporary) / "settings.json"
            with patch("webui.base.settings.SETTINGS_FILE", settings_file):
                store = SettingsStore()
                self.assertTrue(store.snapshot()["ram_auto_clean"])
                tela = Path(temporary) / "tela.exe"
                tela.write_text("", encoding="ascii")
                public = store.update({
                    "tela_path": str(tela),
                    "models_dir": temporary,
                    "output_dir": temporary,
                    "ram_auto_clean": False,
                })
                self.assertFalse(public["ram_auto_clean"])
                saved = json.loads(settings_file.read_text(encoding="utf-8"))
                self.assertFalse(saved["ram_auto_clean"])
                self.assertFalse(SettingsStore().snapshot()["ram_auto_clean"])

    def test_auto_cleanup_respects_ram_auto_clean_setting(self) -> None:
        from webui.engine import memory_guard
        from webui.server import auto_cleanup_for_memory

        with patch(
            "webui.server.deep_clean.is_elevated", return_value=False
        ), patch(
            "webui.server.unload_local_llms",
            return_value={"unloaded_count": 0},
        ) as unload, patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ) as cleanup, patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=True
        ) as trim, patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=memory_guard.TrimReport(),
        ) as trim_others:
            with patch.dict("os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}):
                self.assertEqual(auto_cleanup_for_memory({"ram_auto_clean": False}), [])
                unload.assert_not_called()
                cleanup.assert_not_called()
                trim.assert_not_called()
                trim_others.assert_not_called()
                notes = auto_cleanup_for_memory({"ram_auto_clean": True})
            self.assertEqual(notes, ["已修整 WebUI 工作集"])
            unload.assert_called_once()
            cleanup.assert_called_once()
            trim_others.assert_called_once()

    def test_auto_cleanup_trims_other_processes_like_pc_manager(self) -> None:
        from webui.engine import memory_guard
        from webui.server import auto_cleanup_for_memory

        gib = 1 << 30
        report = memory_guard.TrimReport(
            trimmed=3,
            freed_bytes=int(0.5 * gib),
            denied=42,
            privileged=False,
            skipped_foreground=2,
        )
        with patch(
            "webui.server.deep_clean.is_elevated", return_value=False
        ), patch(
            "webui.server.unload_local_llms", return_value={"unloaded_count": 0}
        ), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=report,
        ) as trim_others, patch.dict("os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}):
            notes = auto_cleanup_for_memory(
                {"ram_auto_clean": True}, exclude_pids={1234}, include_diagnostics=True
            )
        trim_others.assert_called_once_with({1234})
        text = "；".join(notes)
        self.assertIn("已整理其它程序内存：3 个进程，释放约 512 MiB", text)
        self.assertIn("42 个进程无权限整理", text)
        self.assertIn("已跳过前台窗口进程 2 个", text)

    def test_should_trim_process_skips_system_and_tela(self) -> None:
        from webui.engine import memory_guard

        self.assertFalse(memory_guard.should_trim_process("System", 4))
        self.assertFalse(memory_guard.should_trim_process("dwm.exe", 100))
        self.assertFalse(memory_guard.should_trim_process("explorer.exe", 101))
        self.assertFalse(memory_guard.should_trim_process("tela.exe", 102))
        self.assertFalse(memory_guard.should_trim_process("tela-serve.exe", 103))
        self.assertFalse(memory_guard.should_trim_process("chrome.exe", 200, own_pid=200))
        self.assertFalse(memory_guard.should_trim_process("chrome.exe", 201, exclude_pids={201}))
        self.assertFalse(memory_guard.should_trim_process("", 202))
        self.assertTrue(memory_guard.should_trim_process("chrome.exe", 203))
        self.assertTrue(memory_guard.should_trim_process("WorkBuddyAI-app.exe", 204))

    def test_headroom_bottleneck_identifies_commit_vs_physical(self) -> None:
        from webui.engine import memory_guard

        gib = 1 << 30
        base = dict(
            physical_total_bytes=32 * gib,
            commit_limit_bytes=90 * gib,
            reserve_bytes=4 * gib,
            headroom_bytes=1 * gib,
            budget_bytes=None,
        )
        commit_tight = memory_guard.HostMemory(
            physical_available_bytes=10 * gib,
            commit_available_bytes=5 * gib,
            **base,
        )
        physical_tight = memory_guard.HostMemory(
            physical_available_bytes=5 * gib,
            commit_available_bytes=50 * gib,
            **base,
        )
        balanced = memory_guard.HostMemory(
            physical_available_bytes=10 * gib,
            commit_available_bytes=10 * gib,
            **base,
        )
        self.assertEqual(memory_guard.headroom_bottleneck(commit_tight), "commit")
        self.assertEqual(memory_guard.headroom_bottleneck(physical_tight), "physical")
        self.assertEqual(memory_guard.headroom_bottleneck(balanced), "balanced")

    def test_auto_cleanup_reports_commit_bottleneck(self) -> None:
        from webui.engine import memory_guard
        from webui.server import auto_cleanup_for_memory

        gib = 1 << 30
        snapshot = memory_guard.HostMemory(
            physical_total_bytes=32 * gib,
            physical_available_bytes=10 * gib,
            commit_limit_bytes=90 * gib,
            commit_available_bytes=5 * gib,
            reserve_bytes=4 * gib,
            headroom_bytes=1 * gib,
            budget_bytes=None,
        )
        with patch(
            "webui.server.unload_local_llms", return_value={"unloaded_count": 0}
        ), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=memory_guard.TrimReport(trimmed=2, freed_bytes=300 << 20, denied=40),
        ), patch(
            "webui.server.memory_guard.host_memory_snapshot", return_value=snapshot
        ), patch.dict("os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}):
            notes = auto_cleanup_for_memory(
                {"ram_auto_clean": True}, include_diagnostics=True
            )
        self.assertTrue(any("当前瓶颈是提交内存" in note for note in notes))

    def test_auto_cleanup_leaves_tela_serve_untouched(self) -> None:
        from webui.server import auto_cleanup_for_memory

        with patch(
            "webui.server.unload_local_llms", return_value={"unloaded_count": 0}
        ), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.ServeManager.free_if_listening", return_value={"ok": True}
        ) as serve_free, patch.dict("os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}):
            notes = auto_cleanup_for_memory({"ram_auto_clean": True})
        serve_free.assert_not_called()
        self.assertNotIn("已释放 Tela 常驻服务（tela serve）驻留权重", notes)
class LanAccessGuardTests(unittest.TestCase):
    def _handler(self, *, client: str, method_path: str, extra_headers: dict[str, str] | None = None):
        from email.message import Message
        from types import SimpleNamespace

        from webui.server_parts.http import WebUIHandler

        handler = WebUIHandler.__new__(WebUIHandler)
        handler.client_address = (client, 12345)
        handler.server = SimpleNamespace(server_address=("0.0.0.0", 8080))
        handler.path = method_path
        handler.headers = Message()
        handler.headers["Host"] = "192.168.1.20:8080"
        for key, value in (extra_headers or {}).items():
            handler.headers[key] = value
        return handler

    def test_remote_access_is_read_only_without_a_configured_token(self) -> None:
        handler = self._handler(client="192.168.1.30", method_path="/api/jobs")
        with patch.dict("os.environ", {"TELA_WEBUI_TOKEN": ""}):
            handler._guard_request(unsafe=False)
            with self.assertRaises(ApiError) as error:
                handler._guard_request(unsafe=True)
        self.assertEqual(error.exception.status, 403)

    def test_remote_api_requires_configured_token_and_header_token_works(self) -> None:
        with patch.dict("os.environ", {"TELA_WEBUI_TOKEN": "secret-token"}):
            denied = self._handler(client="192.168.1.30", method_path="/api/jobs")
            with self.assertRaises(ApiError) as error:
                denied._guard_request(unsafe=True)
            self.assertEqual(error.exception.status, 401)

            allowed = self._handler(
                client="192.168.1.30",
                method_path="/api/jobs",
                extra_headers={"X-Tela-Token": "secret-token"},
            )
            allowed._guard_request(unsafe=True)

    def test_loopback_requests_remain_fully_trusted(self) -> None:
        handler = self._handler(client="127.0.0.1", method_path="/api/jobs")
        with patch.dict("os.environ", {"TELA_WEBUI_TOKEN": "secret-token"}):
            handler._guard_request(unsafe=True)


class RequestGuardTests(unittest.TestCase):
    """Localhost WebUI must reject DNS-rebinding Host headers and cross-site writes."""

    def setUp(self) -> None:
        import http.client  # noqa: F401
        from types import SimpleNamespace

        from webui.server import TelaHTTPServer

        self.calls: list[str] = []

        def serve_start() -> dict:
            self.calls.append("serve_start")
            return {"running": True}

        def precheck(payload: dict) -> dict:
            self.calls.append("precheck")
            return {"ok": True, "received": payload}

        def drama_delete(project_id: str) -> dict:
            self.calls.append("drama_delete")
            return {"ok": True, "id": project_id}

        app = SimpleNamespace(
            serve_start=serve_start,
            serve_status=lambda: {"running": False},
            precheck_command=precheck,
            drama=SimpleNamespace(delete=drama_delete),
            delete_drama_project=drama_delete,
        )
        self.server = TelaHTTPServer(("127.0.0.1", 0), app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def _request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict]:
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            raw = response.read()
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                payload = {"raw": raw.decode("utf-8", "replace")}
            return response.status, payload
        finally:
            connection.close()

    def test_foreign_or_mismatched_host_header_is_rejected(self) -> None:
        status, payload = self._request(
            "GET", "/api/serve/status", headers={"Host": f"evil.example:{self.port}"}
        )
        self.assertEqual(status, 403)
        self.assertIn("Host", payload["error"])
        status, payload = self._request(
            "GET", "/api/serve/status", headers={"Host": "127.0.0.1:1"}
        )
        self.assertEqual(status, 403)
        status, payload = self._request(
            "GET", "/api/serve/status", headers={"Host": f"localhost:{self.port}"}
        )
        self.assertEqual(status, 200)
        self.assertFalse(payload["running"])

    def test_cross_origin_post_is_rejected_before_dispatch(self) -> None:
        status, payload = self._request(
            "POST",
            "/api/serve/start",
            body=b"{}",
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(status, 403)
        self.assertIn("来源", payload["error"])
        status, _ = self._request(
            "POST", "/api/serve/start", body=b"{}", headers={"Origin": "null"}
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.calls, [])

        status, payload = self._request(
            "POST",
            "/api/serve/start",
            body=b"{}",
            headers={"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["running"])
        self.assertEqual(self.calls, ["serve_start"])

        # Non-browser clients (curl / urllib) do not send Origin and stay usable.
        status, _ = self._request("POST", "/api/serve/start", body=b"{}")
        self.assertEqual(status, 200)
        self.assertEqual(self.calls, ["serve_start", "serve_start"])

    def test_cross_site_fetch_metadata_without_origin_is_rejected(self) -> None:
        for site in ("cross-site", "same-site"):
            status, payload = self._request(
                "POST",
                "/api/serve/start",
                body=b"{}",
                headers={"Sec-Fetch-Site": site},
            )
            self.assertEqual(status, 403, site)
            self.assertIn("来源", payload["error"])
        self.assertEqual(self.calls, [])
        status, _ = self._request(
            "POST",
            "/api/serve/start",
            body=b"{}",
            headers={"Sec-Fetch-Site": "same-origin"},
        )
        self.assertEqual(status, 200)

    def test_json_endpoints_require_application_json(self) -> None:
        status, payload = self._request(
            "POST",
            "/api/precheck",
            body=b'{"mode":"t2va"}',
            headers={"Content-Type": "text/plain"},
        )
        self.assertEqual(status, 415)
        self.assertIn("application/json", payload["error"])
        self.assertEqual(self.calls, [])
        status, payload = self._request(
            "POST",
            "/api/precheck",
            body=b'{"mode":"t2va"}',
            headers={"Content-Type": "application/json; charset=utf-8"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["received"], {"mode": "t2va"})
        self.assertEqual(self.calls, ["precheck"])

    def test_cross_origin_delete_is_rejected(self) -> None:
        status, _ = self._request(
            "DELETE",
            "/api/drama/projects/demo",
            headers={"Origin": "http://evil.example"},
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.calls, [])
        status, payload = self._request(
            "DELETE",
            "/api/drama/projects/demo",
            headers={"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["id"], "demo")
        self.assertEqual(self.calls, ["drama_delete"])

    def test_rejected_cross_origin_post_drains_body_and_closes_connection(self) -> None:
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            body = b'{"payload":"' + b"x" * 2048 + b'"}'
            connection.request(
                "POST",
                "/api/serve/start",
                body=body,
                headers={
                    "Origin": "http://evil.example",
                    "Content-Type": "application/json",
                },
            )
            response = connection.getresponse()
            response.read()
            self.assertEqual(response.status, 403)
            self.assertEqual(response.getheader("Connection"), "close")
        finally:
            connection.close()
        self.assertEqual(self.calls, [])
