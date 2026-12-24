"""Tests for startup single-instance handling (webui.instance_guard)."""
from __future__ import annotations

import threading
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from webui.base import instance_guard
from webui.server import TelaHTTPServer


class ProcessDetectionTests(unittest.TestCase):
    def test_detects_python_webui_server(self) -> None:
        self.assertTrue(
            instance_guard._looks_like_webui_process(
                "python.exe",
                r'"C:\Python311\python.exe" "D:\work\1\tela-webui\webui\server.py" --port 8790',
            )
        )
        self.assertTrue(
            instance_guard._looks_like_webui_process(
                "python3", "python3 webui/server.py --port 8791"
            )
        )

    def test_rejects_other_programs_and_unrelated_scripts(self) -> None:
        self.assertFalse(
            instance_guard._looks_like_webui_process("nginx.exe", "nginx.exe -g daemon off;")
        )
        self.assertFalse(
            instance_guard._looks_like_webui_process(
                "python.exe", r'"python.exe" "D:\work\1\tela-webui\tests\server.py"'
            )
        )
        self.assertFalse(instance_guard._looks_like_webui_process("python.exe", ""))

    def test_launcher_console_matches_bat_only(self) -> None:
        self.assertTrue(
            instance_guard._is_launcher_console(
                {
                    "pid": 900,
                    "name": "cmd.exe",
                    "cmdline": 'C:\\WINDOWS\\system32\\cmd.exe /c ""D:\\work\\1\\tela-webui\\启动Tela-WebUI.bat" "',
                }
            )
        )
        self.assertFalse(
            instance_guard._is_launcher_console(
                {"pid": 901, "name": "cmd.exe", "cmdline": "C:\\WINDOWS\\system32\\cmd.exe"}
            )
        )
        self.assertFalse(
            instance_guard._is_launcher_console({"pid": 902, "name": "pwsh.exe", "cmdline": "pwsh"})
        )


class StopPreviousTests(unittest.TestCase):
    def _chain(self, pid: int, name: str, cmdline: str, parent: dict | None = None) -> dict:
        chain = {"target": {"pid": pid, "name": name, "cmdline": cmdline}}
        if parent is not None:
            chain["parent"] = parent
        return chain

    def test_kills_old_webui_tree_and_its_launcher_window(self) -> None:
        chain = self._chain(
            111,
            "python.exe",
            r'"C:\Python311\python.exe" "D:\work\1\tela-webui\webui\server.py" --port 8790',
            parent={
                "pid": 900,
                "name": "cmd.exe",
                "cmdline": 'C:\\WINDOWS\\system32\\cmd.exe /c ""D:\\work\\1\\tela-webui\\启动Tela-WebUI.bat" "',
            },
        )
        killed: list[int] = []
        with patch.object(instance_guard, "listening_pids", return_value=[111]), patch.object(
            instance_guard, "_http_identity", return_value={"pid": 111, "port": 8790}
        ), patch.object(instance_guard, "process_chain", return_value=chain), patch.object(
            instance_guard, "_kill_tree", side_effect=lambda pid, *a, **k: (killed.append(pid), True)[1]
        ), patch.object(instance_guard, "_wait_port_free", return_value=True):
            result = instance_guard.stop_previous_webui(8790, current_pid=5)
        self.assertFalse(result["blocked"])
        self.assertEqual(result["stopped"], [111])
        self.assertEqual(killed, [111, 900])
        self.assertTrue(any("PID 111" in line for line in result["messages"]))
        self.assertTrue(any("旧启动窗口" in line for line in result["messages"]))

    def test_detects_older_build_without_identity_endpoint(self) -> None:
        chain = self._chain(
            333,
            "python.exe",
            r'"python.exe" "D:\work\1\tela-webui\webui\server.py"',
        )
        with patch.object(instance_guard, "listening_pids", return_value=[333]), patch.object(
            instance_guard, "_http_identity", return_value=None
        ), patch.object(instance_guard, "process_chain", return_value=chain), patch.object(
            instance_guard, "_kill_tree", return_value=True
        ) as kill, patch.object(instance_guard, "_wait_port_free", return_value=True):
            result = instance_guard.stop_previous_webui(8790, current_pid=5)
        self.assertFalse(result["blocked"])
        self.assertEqual(result["stopped"], [333])
        kill.assert_called_once_with(333)

    def test_refuses_unrelated_listener_without_killing_it(self) -> None:
        chain = self._chain(222, "nginx.exe", "nginx.exe -g daemon off;")
        with patch.object(instance_guard, "listening_pids", return_value=[222]), patch.object(
            instance_guard, "_http_identity", return_value=None
        ), patch.object(instance_guard, "process_chain", return_value=chain), patch.object(
            instance_guard, "_kill_tree", return_value=True
        ) as kill:
            result = instance_guard.stop_previous_webui(8790, current_pid=5)
        self.assertTrue(result["blocked"])
        self.assertIn("nginx.exe", result["error"])
        self.assertIn("其他程序占用", result["error"])
        kill.assert_not_called()

    def test_reports_permission_failure_clearly(self) -> None:
        chain = self._chain(111, "python.exe", r'"python.exe" webui/server.py')
        with patch.object(instance_guard, "listening_pids", return_value=[111]), patch.object(
            instance_guard, "_http_identity", return_value={"pid": 111, "port": 8790}
        ), patch.object(instance_guard, "process_chain", return_value=chain), patch.object(
            instance_guard, "_kill_tree", return_value=False
        ):
            result = instance_guard.stop_previous_webui(8790, current_pid=5)
        self.assertTrue(result["blocked"])
        self.assertIn("管理员", result["error"])

    def test_free_port_does_nothing(self) -> None:
        with patch.object(instance_guard, "listening_pids", return_value=[]), patch.object(
            instance_guard, "_http_identity", return_value=None
        ), patch.object(instance_guard, "_kill_tree") as kill:
            result = instance_guard.stop_previous_webui(8790, current_pid=5)
        self.assertFalse(result["blocked"])
        self.assertEqual(result["messages"], [])
        kill.assert_not_called()


class IdentityAndBindTests(unittest.TestCase):
    def _start(self) -> TelaHTTPServer:
        server = TelaHTTPServer(("127.0.0.1", 0), SimpleNamespace())
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        return server

    def test_identity_endpoint_and_probe(self) -> None:
        server = self._start()
        try:
            port = server.server_address[1]
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(f"http://127.0.0.1:{port}/api/identity", timeout=3) as response:
                raw = response.read().decode("utf-8")
            self.assertIn('"app":"tela-webui"', raw.replace(" ", ""))
            identity = instance_guard._http_identity(port)
            self.assertIsNotNone(identity)
            self.assertEqual(identity["pid"], __import__("os").getpid())
            self.assertEqual(identity["port"], port)
        finally:
            server.shutdown()
            server.server_close()

    def test_second_server_cannot_bind_same_port(self) -> None:
        first = self._start()
        try:
            port = first.server_address[1]
            with self.assertRaises(OSError):
                TelaHTTPServer(("127.0.0.1", port), SimpleNamespace())
        finally:
            first.shutdown()
            first.server_close()


if __name__ == "__main__":
    unittest.main()
