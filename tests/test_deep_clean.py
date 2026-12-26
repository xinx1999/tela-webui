"""Tests for the in-process kernel-level deep memory tidy."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.settings import SettingsStore
from webui.engine import deep_clean, memory_guard
from webui.server import auto_cleanup_for_memory


class DeepCleanClientTests(unittest.TestCase):
    def test_client_is_safe_without_elevation(self) -> None:
        client = deep_clean.DeepCleanClient()
        self.assertIsInstance(client.is_windows(), bool)
        self.assertIsInstance(client.is_elevated(), bool)
        result = client.clean({1234}, emergency=True)
        if not client.is_elevated():
            self.assertFalse(result["ok"])
            self.assertFalse(result["available"])
        self.assertFalse(client.available() and not client.is_elevated())

    def test_elevated_client_runs_in_process(self) -> None:
        client = deep_clean.DeepCleanClient()
        expected = {"ok": True, "privileged": True, "trimmed": 4, "freed_bytes": 1 << 28}
        with patch("webui.engine.deep_clean.is_elevated", return_value=True), patch(
            "webui.engine.deep_clean.execute_deep_clean", return_value=expected
        ) as execute:
            self.assertTrue(client.available())
            result = client.clean({999})
            emg = client.clean({999}, emergency=True)
        self.assertEqual(result, expected)
        self.assertEqual(emg, expected)
        execute.assert_any_call({999}, emergency=False)
        execute.assert_any_call({999}, emergency=True)

    def test_purge_standby_returns_status_tuple(self) -> None:
        ok, status = deep_clean.purge_low_priority_standby()
        self.assertIsInstance(ok, bool)
        self.assertIsInstance(status, int)


class KernelAndWhitelistTests(unittest.TestCase):
    def test_nt_memory_list_command_returns_status_tuple(self) -> None:
        ok, status = memory_guard.nt_memory_list_command(
            memory_guard.MEMORY_EMPTY_WORKING_SETS
        )
        self.assertIsInstance(ok, bool)
        self.assertIsInstance(status, int)

    def test_parse_kill_list_filters_unsafe_and_dedupes(self) -> None:
        parsed = memory_guard.parse_kill_list(
            "chrome.exe, Chrome.exe, explorer.exe, tela.exe, python.exe, C:\\x\\WorkBuddy-app.exe, svchost.exe, notexe"
        )
        self.assertEqual(parsed, ["chrome.exe", "workbuddy-app.exe"])
        self.assertEqual(memory_guard.normalize_kill_list(parsed), "chrome.exe, workbuddy-app.exe")

    def test_auto_cleanup_terminates_whitelisted_background_apps(self) -> None:
        with patch("webui.server.unload_local_llms", return_value={"unloaded_count": 0}), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=memory_guard.TrimReport(),
        ), patch(
            "webui.server.memory_guard.terminate_whitelisted_processes",
            return_value=["chrome.exe(4321)", "chrome.exe(4322)"],
        ) as terminate, patch("webui.server.deep_clean.is_elevated", return_value=False), patch.dict(
            "os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}
        ):
            notes = auto_cleanup_for_memory(
                {
                    "ram_auto_clean": True,
                    "ram_clean_kill_list": "chrome.exe",
                    "ram_clean_kill_enabled": True,
                }
            )
        terminate.assert_called_once_with(["chrome.exe"], exclude_pids=None)
        self.assertTrue(any("已按白名单结束后台进程 2 个（chrome.exe）" in n for n in notes))

    def test_kill_list_requires_separate_explicit_enable(self) -> None:
        with patch("webui.server.unload_local_llms", return_value={"unloaded_count": 0}), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=memory_guard.TrimReport(),
        ), patch(
            "webui.server.memory_guard.terminate_whitelisted_processes"
        ) as terminate, patch("webui.server.deep_clean.is_elevated", return_value=False):
            auto_cleanup_for_memory(
                {
                    "ram_auto_clean": True,
                    "ram_clean_kill_list": "chrome.exe",
                    "ram_clean_kill_enabled": False,
                }
            )
        terminate.assert_not_called()

    def test_auto_cleanup_passes_emergency_to_deep_clean_when_elevated(self) -> None:
        result = {"ok": True, "trimmed": 0, "privileged": True}
        with patch("webui.server.unload_local_llms", return_value={"unloaded_count": 0}), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=memory_guard.TrimReport(),
        ), patch(
            "webui.server.deep_clean.is_elevated", return_value=True
        ), patch(
            "webui.server.deep_clean.clean", return_value=result
        ) as deep_call, patch.dict("os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}):
            auto_cleanup_for_memory(
                {"ram_auto_clean": True},
                exclude_pids={55},
                deep_emergency=True,
            )
        deep_call.assert_called_once_with({55}, emergency=True)

    def test_deep_clean_silent_when_not_elevated(self) -> None:
        with patch("webui.server.unload_local_llms", return_value={"unloaded_count": 0}), patch(
            "webui.server.cleanup_orphan_spill_dirs", return_value=[]
        ), patch(
            "webui.server.memory_guard.trim_process_working_set", return_value=False
        ), patch(
            "webui.server.memory_guard.trim_other_processes_working_set_report",
            return_value=memory_guard.TrimReport(),
        ), patch("webui.server.deep_clean.is_elevated", return_value=False), patch(
            "webui.server.deep_clean.clean"
        ) as deep_call, patch.dict("os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}):
            notes = auto_cleanup_for_memory({"ram_auto_clean": True}, include_diagnostics=True)
        deep_call.assert_not_called()
        self.assertFalse(any("未授权" in n for n in notes))


class DeepCleanSettingsTests(unittest.TestCase):
    def test_ram_auto_clean_and_kill_list_persist(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            settings_file = Path(folder) / "settings.json"
            with patch("webui.base.settings.SETTINGS_FILE", settings_file):
                store = SettingsStore()
                settings_file.touch()
                store.values["tela_path"] = str(settings_file)
                self.assertNotIn("ram_deep_clean", store.snapshot())
                self.assertEqual(store.snapshot()["ram_clean_kill_list"], "")
                self.assertFalse(store.snapshot()["ram_clean_kill_enabled"])
                updated = store.update(
                    {
                        "ram_auto_clean": False,
                        "ram_clean_kill_list": "Chrome.exe, explorer.exe",
                        "ram_clean_kill_enabled": True,
                    }
                )
                self.assertFalse(updated["ram_auto_clean"])
                self.assertEqual(updated["ram_clean_kill_list"], "chrome.exe")
                self.assertTrue(updated["ram_clean_kill_enabled"])
                self.assertFalse(SettingsStore().snapshot()["ram_auto_clean"])

    def test_auto_cleanup_skips_all_when_disabled(self) -> None:
        with patch("webui.server.unload_local_llms") as unload, patch.dict(
            "os.environ", {"TELA_WEBUI_RAM_AUTO_CLEAN": "1"}
        ):
            self.assertEqual(auto_cleanup_for_memory({"ram_auto_clean": False}), [])
        unload.assert_not_called()


if __name__ == "__main__":
    unittest.main()
