"""Tests for the optional persistent `tela serve` manager and its HTTP routes."""
from __future__ import annotations

import json
import signal
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from webui.base.core import ApiError
from webui.engine.serve_manager import (
    ALLOWED_PROXY_PREFIXES,
    ServeManager,
    build_serve_command,
    parse_listen,
    serve_environment,
    terminate_tela_pid,
)
from webui.server import TelaHTTPServer


class ServeCommandTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.root / "models"),
            "serve_start_free": True,
            "serve_idle_unload_seconds": "300",
            "serve_allow_local_paths": False,
            "serve_api_key": "",
            "serve_cors_origin": "",
            "device": "0",
            "vram_budget": "",
            "ram_budget": "",
        }

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_parse_listen_validates_host_and_port(self) -> None:
        self.assertEqual(parse_listen("127.0.0.1:8765"), ("127.0.0.1", 8765))
        self.assertEqual(parse_listen("[::1]:9000"), ("[::1]", 9000))
        for bad in ("8765", "127.0.0.1", "127.0.0.1:0", "127.0.0.1:70000", "a:b"):
            with self.assertRaises(ApiError):
                parse_listen(bad)

    def test_command_includes_start_free_and_idle_unload(self) -> None:
        command = build_serve_command(self.settings, "127.0.0.1:8765")
        self.assertEqual(command[:4], [str(self.executable), "serve", "--models", str(self.root / "models")])
        self.assertIn("--listen", command)
        self.assertEqual(command[command.index("--listen") + 1], "127.0.0.1:8765")
        self.assertIn("--start-free", command)
        self.assertEqual(command[command.index("--idle-unload-seconds") + 1], "300")
        self.assertNotIn("--allow-local-paths", command)
        self.assertNotIn("--api-key", command)
        self.assertEqual(command[command.index("--device") + 1], "0")

    def test_command_optional_flags(self) -> None:
        self.settings.update({
            "serve_start_free": False,
            "serve_idle_unload_seconds": "0",
            "serve_allow_local_paths": True,
            "serve_api_key": "secret",
            "serve_cors_origin": "http://localhost:5173",
            "vram_budget": "8gb",
            "device": "auto",
        })
        command = build_serve_command(self.settings, "127.0.0.1:8765")
        self.assertNotIn("--start-free", command)
        self.assertNotIn("--idle-unload-seconds", command)
        self.assertIn("--allow-local-paths", command)
        self.assertNotIn("--api-key", command)
        self.assertNotIn("secret", command)
        self.assertEqual(serve_environment(self.settings)["TELA_API_KEY"], "secret")
        self.assertEqual(command[command.index("--cors-origin") + 1], "http://localhost:5173")
        self.assertEqual(command[command.index("--vram-budget") + 1], "8gb")
        self.assertNotIn("--device", command)

    def test_command_rejects_invalid_idle(self) -> None:
        self.settings["serve_idle_unload_seconds"] = "99999999"
        with self.assertRaises(ApiError):
            build_serve_command(self.settings, "127.0.0.1:8765")

    def test_local_models_switch_controls_models_flag(self) -> None:
        """开关默认开启：serve 用本地模型目录；关闭则不传 --models。"""
        self.settings["serve_use_local_models"] = True
        command = build_serve_command(self.settings, "127.0.0.1:8765")
        self.assertEqual(command[:4], [str(self.executable), "serve", "--models", str(self.root / "models")])

        self.settings["serve_use_local_models"] = False
        command = build_serve_command(self.settings, "127.0.0.1:8765")
        self.assertEqual(command[:3], [str(self.executable), "serve", "--listen"])
        self.assertNotIn("--models", command)

    def test_manager_rejects_non_loopback_without_key(self) -> None:
        manager = ServeManager(self.settings)
        with patch.object(manager, "_snapshot", return_value={
            **self.settings, "serve_listen": "0.0.0.0:8765", "serve_api_key": "",
        }):
            with self.assertRaises(ApiError):
                manager.command()
        with patch.object(manager, "_snapshot", return_value={
            **self.settings, "serve_listen": "0.0.0.0:8765", "serve_api_key": "key",
        }):
            command = manager.command()
        self.assertNotIn("--api-key", command)
        self.assertEqual(serve_environment({**self.settings, "serve_api_key": "key"})["TELA_API_KEY"], "key")

    def test_status_before_start(self) -> None:
        status = ServeManager(self.settings, log_path=self.root / "serve.log").status()
        self.assertFalse(status["running"])
        self.assertEqual(status["pid"], 0)
        self.assertIsNone(status["health"])

    def test_proxy_path_allowlist(self) -> None:
        manager = ServeManager(self.settings, log_path=self.root / "serve.log")
        manager._listen = "127.0.0.1:8765"
        manager._process = SimpleNamespace(poll=lambda: None)  # appear alive
        fake_response = (200, b"ok", "text/plain")
        with patch.object(manager, "_request", return_value=fake_response) as request:
            for path in ("/etc/passwd", "/api/jobs", "/admin", "http://evil/"):
                with self.assertRaises(ApiError) as context:
                    manager.proxy(path, "GET", None, "")
                self.assertIn("不支持转发该 tela serve 路径。", str(context.exception))
            request.assert_not_called()
            request.reset_mock()
            for path in ALLOWED_PROXY_PREFIXES:
                target = path + "x" if path == "/v1/" else path
                self.assertEqual(manager.proxy(target, "GET", None, ""), fake_response)
                request.assert_called_with(target, method="GET", body=None, content_type="", timeout=300.0)
                request.reset_mock()


class ServeAdoptionTests(unittest.TestCase):
    """After a WebUI restart an orphan tela serve must be adopted, not duplicated."""

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.executable = self.root / "tela.exe"
        self.executable.write_bytes(b"fake")
        self.settings = {
            "tela_path": str(self.executable),
            "models_dir": str(self.root / "models"),
            "serve_listen": "127.0.0.1:8765",
            "serve_api_key": "",
            "serve_start_free": True,
            "serve_idle_unload_seconds": "0",
            "serve_allow_local_paths": False,
            "serve_cors_origin": "",
            "device": "0",
            "vram_budget": "",
            "ram_budget": "",
        }
        self.manager = ServeManager(self.settings, log_path=self.root / "serve.log")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_start_adopts_existing_tela_serve_without_spawning(self) -> None:
        health = {"ok": True, "abi_version": 5, "version": "0.5.26"}
        with patch.object(self.manager, "_probe_tela_health", return_value=health), \
                patch.object(self.manager, "_request", return_value=(200, json.dumps(health).encode(), "application/json")), \
                patch("webui.engine.serve_manager.subprocess.Popen", side_effect=AssertionError("must not spawn")):
            status = self.manager.start()
        self.assertTrue(status["running"])
        self.assertTrue(status["adopted"])
        self.assertEqual(status["pid"], 0)
        self.assertEqual(status["health"]["abi_version"], 5)
        self.assertEqual(status["listen"], "127.0.0.1:8765")

        with patch("webui.engine.serve_manager._listening_pid", return_value=4321) as find_pid, \
                patch("webui.engine.serve_manager._is_tela_process", return_value=True), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            stopped = self.manager.stop()
        find_pid.assert_called_once_with(8765)
        self.assertEqual(kill.call_args[0][0], 4321)
        self.assertFalse(stopped["running"])
        self.assertFalse(stopped["adopted"])

    def test_start_spawns_when_no_existing_serve(self) -> None:
        class FakeProcess:
            pid = 777

            def poll(self):
                return None

        health = {"ok": True, "abi_version": 5}
        with patch.object(self.manager, "_probe_tela_health", return_value=None), \
                patch.object(self.manager, "_request", return_value=(200, json.dumps(health).encode(), "application/json")), \
                patch("webui.engine.serve_manager.subprocess.Popen", return_value=FakeProcess()) as popen:
            status = self.manager.start()
        popen.assert_called_once()
        self.assertTrue(status["running"])
        self.assertFalse(status["adopted"])
        self.assertEqual(status["pid"], 777)

    def test_stop_adopted_refuses_unverified_process(self) -> None:
        self.manager._adopted = True
        self.manager._listen = "127.0.0.1:8765"
        with patch("webui.engine.serve_manager._listening_pid", return_value=999), \
                patch("webui.engine.serve_manager._is_tela_process", return_value=False), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            with self.assertRaises(ApiError) as context:
                self.manager.stop()
        self.assertIn("无法结束", str(context.exception))
        kill.assert_not_called()
        self.assertTrue(self.manager._adopted)

    def test_status_without_probe_skips_http_checks(self) -> None:
        class FakeProcess:
            pid = 555

            def poll(self):
                return None

        self.manager._process = FakeProcess()
        with patch.object(self.manager, "_request", side_effect=AssertionError("must not probe")):
            status = self.manager.status(probe=False)
        self.assertTrue(status["running"])
        self.assertIsNone(status["health"])

    def test_proxy_works_for_adopted_serve(self) -> None:
        self.manager._listen = "127.0.0.1:8765"
        self.manager._adopted = True
        with patch("webui.engine.serve_manager.urllib.request.urlopen") as urlopen:
            urlopen.return_value.__enter__.return_value.status = 200
            urlopen.return_value.__enter__.return_value.read.return_value = b"{}"
            urlopen.return_value.__enter__.return_value.headers.get.return_value = "application/json"
            status, payload, _ = self.manager._request("/health")
        self.assertEqual(status, 200)
        self.assertEqual(payload, b"{}")

    def test_cleanup_orphan_stops_leftover_tela_serve(self) -> None:
        health = {"ok": True, "abi_version": 5}
        with patch.object(self.manager, "_probe_tela_health", side_effect=[health, None]), \
                patch("webui.engine.serve_manager._listening_pid", return_value=4321) as find_pid, \
                patch("webui.engine.serve_manager._is_tela_process", return_value=True), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            result = self.manager.cleanup_orphan()
        find_pid.assert_called_once_with(8765)
        kill.assert_called_once_with(4321, signal.SIGTERM)
        self.assertEqual(result, {"stopped": True, "pid": 4321})

        class FakeProcess:
            pid = 777

            def poll(self):
                return None

        with patch.object(self.manager, "_probe_tela_health", return_value=None), \
                patch("webui.engine.serve_manager.subprocess.Popen", return_value=FakeProcess()) as popen:
            status = self.manager.start()
        popen.assert_called_once()
        self.assertFalse(status["adopted"])
        self.assertEqual(status["pid"], 777)

    def test_cleanup_orphan_skips_when_no_serve(self) -> None:
        with patch.object(self.manager, "_probe_tela_health", return_value=None), \
                patch("webui.engine.serve_manager._listening_pid") as find_pid, \
                patch("webui.engine.serve_manager.os.kill") as kill:
            result = self.manager.cleanup_orphan()
        find_pid.assert_not_called()
        kill.assert_not_called()
        self.assertEqual(result, {"stopped": False, "reason": "no_serve"})

    def test_cleanup_orphan_refuses_unverified_process(self) -> None:
        health = {"ok": True, "abi_version": 5}
        with patch.object(self.manager, "_probe_tela_health", return_value=health), \
                patch("webui.engine.serve_manager._listening_pid", return_value=999), \
                patch("webui.engine.serve_manager._is_tela_process", return_value=False), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            result = self.manager.cleanup_orphan()
        kill.assert_not_called()
        self.assertEqual(result, {"stopped": False, "reason": "unverified_process"})

    def test_cleanup_orphan_retries_health_without_api_key(self) -> None:
        health = {"ok": True, "abi_version": 5}
        self.manager.settings["serve_api_key"] = "new-key"
        with patch.object(self.manager, "_probe_tela_health", side_effect=[None, health, None]) as probe, \
                patch("webui.engine.serve_manager._listening_pid", return_value=555), \
                patch("webui.engine.serve_manager._is_tela_process", return_value=True), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            result = self.manager.cleanup_orphan()
        self.assertEqual(probe.call_args_list[0][0], ("127.0.0.1:8765", "new-key"))
        self.assertEqual(probe.call_args_list[1][0], ("127.0.0.1:8765",))
        kill.assert_called_once_with(555, signal.SIGTERM)
        self.assertEqual(result, {"stopped": True, "pid": 555})


class TerminateTelaPidTests(unittest.TestCase):
    def test_terminates_only_confirmed_tela_process(self) -> None:
        with patch("webui.engine.serve_manager._is_tela_process", return_value=True), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            self.assertTrue(terminate_tela_pid(6488))
        kill.assert_called_once_with(6488, signal.SIGTERM)

    def test_refuses_non_tela_and_invalid_pid(self) -> None:
        with patch("webui.engine.serve_manager._is_tela_process", return_value=False), \
                patch("webui.engine.serve_manager.os.kill") as kill:
            self.assertFalse(terminate_tela_pid(999))
            self.assertFalse(terminate_tela_pid("abc"))
            self.assertFalse(terminate_tela_pid(0))
        kill.assert_not_called()


class ServeHttpRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.fake_serve = SimpleNamespace(
            status=lambda: {"running": False, "pid": 0, "listen": "", "health": None},
            start=lambda: {"running": True, "pid": 123, "listen": "127.0.0.1:8765"},
            stop=lambda: {"running": False, "pid": 0, "listen": ""},
            free=lambda: {"ok": True},
            proxy=lambda path, method, body, content_type: (
                200, json.dumps({"path": path, "method": method}).encode(), "application/json"
            ),
        )
        self.server = TelaHTTPServer(("127.0.0.1", 0), SimpleNamespace(
            serve=self.fake_serve,
            serve_status=self.fake_serve.status,
            serve_start=self.fake_serve.start,
            serve_stop=self.fake_serve.stop,
            serve_free=self.fake_serve.free,
        ))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.temporary.cleanup()

    def test_get_status(self) -> None:
        with urllib.request.urlopen(self.base + "/api/serve/status", timeout=5) as response:
            payload = json.loads(response.read())
        self.assertFalse(payload["running"])

    def test_post_start_stop_free(self) -> None:
        for path, expected in (
            ("start", True),
            ("stop", False),
            ("free", None),
        ):
            request = urllib.request.Request(
                self.base + f"/api/serve/{path}", data=b"{}", method="POST"
            )
            with urllib.request.urlopen(request, timeout=5) as response:
                payload = json.loads(response.read())
            if expected is not None:
                self.assertEqual(payload["running"], expected)
            else:
                self.assertTrue(payload["ok"])

    def test_proxy_get_and_post(self) -> None:
        with urllib.request.urlopen(
            self.base + "/api/serve/proxy?path=/v1/models", timeout=5
        ) as response:
            payload = json.loads(response.read())
        self.assertEqual(payload["path"], "/v1/models")
        self.assertEqual(payload["method"], "GET")

        request = urllib.request.Request(
            self.base + "/api/serve/proxy?path=/v1/videos",
            data=b'{"prompt":"x"}',
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=5) as response:
            payload = json.loads(response.read())
        self.assertEqual(payload["path"], "/v1/videos")
        self.assertEqual(payload["method"], "POST")


class ServeFreeStatusContractTests(unittest.TestCase):
    """POST /api/serve/free must keep the serve status shape so the UI does not show 'not running'."""

    def test_free_returns_running_status_with_engine_payload(self) -> None:
        from webui.server import App

        class FakeServe:
            def free(self) -> dict:
                return {"ok": True, "vram_free_mb": 7000, "vram_total_mb": 8192}

            def status(self) -> dict:
                return {
                    "running": True,
                    "pid": 4242,
                    "listen": "127.0.0.1:8765",
                    "health": None,
                }

        result = App.serve_free(SimpleNamespace(serve=FakeServe()))
        self.assertTrue(result["running"])
        self.assertEqual(result["pid"], 4242)
        self.assertEqual(result["listen"], "127.0.0.1:8765")
        self.assertTrue(result["free"]["ok"])
        self.assertEqual(result["free"]["vram_free_mb"], 7000)


class FreeAllVramTests(unittest.TestCase):
    """POST /api/free-vram clears both serve weights and local LLM VRAM, serve on or off."""

    def fake_app(self, running: bool, llm_result: dict, orphan_free: dict | None = None):
        calls = {"serve_free": 0, "orphan_free": 0, "llm": 0}

        class FakeServe:
            def status(self) -> dict:
                return {"running": running, "pid": 4242 if running else 0, "listen": "127.0.0.1:8765" if running else ""}

            def free(self) -> dict:
                calls["serve_free"] += 1
                return {"ok": True, "vram_free_mb": 7000}

            def free_if_listening(self) -> dict | None:
                calls["orphan_free"] += 1
                return orphan_free

        def unload_llm() -> dict:
            calls["llm"] += 1
            return llm_result

        app = SimpleNamespace(serve=FakeServe(), unload_llm_vram=unload_llm)
        return app, calls

    def test_serve_running_frees_both_and_keeps_status(self) -> None:
        from webui.server import App

        app, calls = self.fake_app(True, {"ok": True, "unloaded_count": 2})
        result = App.free_all_vram(app)
        self.assertEqual(calls, {"serve_free": 1, "orphan_free": 0, "llm": 1})
        self.assertTrue(result["running"])
        self.assertEqual(result["pid"], 4242)
        self.assertTrue(result["serve_free"]["ok"])
        self.assertEqual(result["llm_free"]["unloaded_count"], 2)

    def test_serve_stopped_still_unloads_llm(self) -> None:
        from webui.server import App

        app, calls = self.fake_app(False, {"ok": True, "unloaded_count": 0})
        result = App.free_all_vram(app)
        self.assertEqual(calls, {"serve_free": 0, "orphan_free": 1, "llm": 1})
        self.assertFalse(result["running"])
        self.assertIsNone(result["serve_free"])
        self.assertEqual(result["llm_free"]["unloaded_count"], 0)

    def test_orphan_serve_on_port_is_freed(self) -> None:
        from webui.server import App

        orphan = {"ok": True, "vram_free_mb": 7100}
        app, calls = self.fake_app(False, {"ok": True, "unloaded_count": 0}, orphan_free=orphan)
        result = App.free_all_vram(app)
        self.assertEqual(calls["orphan_free"], 1)
        self.assertEqual(result["serve_free"], orphan)

    def test_free_if_listening_checks_health_before_free(self) -> None:
        import io

        manager = ServeManager({
            "serve_listen": "127.0.0.1:8765",
            "serve_api_key": "",
        })
        calls = []

        def fake_urlopen(request, timeout=None):
            calls.append(request.full_url)
            body = (b'{"ok":true,"abi_version":5}' if request.full_url.endswith("/health")
                    else b'{"ok":true,"vram_free_mb":7100}')
            return io.BytesIO(body)

        with patch("webui.engine.serve_manager.urllib.request.urlopen", side_effect=fake_urlopen):
            result = manager.free_if_listening()
        self.assertEqual(calls, ["http://127.0.0.1:8765/health", "http://127.0.0.1:8765/free"])
        self.assertEqual(result["vram_free_mb"], 7100)

    def test_free_if_listening_skips_non_tela_service(self) -> None:
        import io

        manager = ServeManager({"serve_listen": "127.0.0.1:8765", "serve_api_key": ""})

        def fake_urlopen(request, timeout=None):
            return io.BytesIO(b'{"ok":true}')  # no abi_version -> not tela serve

        with patch("webui.engine.serve_manager.urllib.request.urlopen", side_effect=fake_urlopen):
            result = manager.free_if_listening()
        self.assertIsNone(result)

    def test_http_route_free_vram(self) -> None:
        from webui.server import TelaHTTPServer

        fake = SimpleNamespace(free_all_vram=lambda: {"running": False, "serve_free": None})
        server = TelaHTTPServer(("127.0.0.1", 0), SimpleNamespace(free_all_vram=fake.free_all_vram))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            request = urllib.request.Request(base + "/api/free-vram", data=b"{}", method="POST")
            with urllib.request.urlopen(request, timeout=5) as response:
                payload = json.loads(response.read())
            self.assertFalse(payload["running"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
