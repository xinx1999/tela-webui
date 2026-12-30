from __future__ import annotations

import hashlib
import shutil
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from webui.base.core import ApiError
from webui.engine import engine_upgrade
from webui.engine.engine_upgrade import (
    check_latest,
    cleanup_stale_backups,
    select_windows_asset,
)
from webui.server_parts.app_models_mixin import AppModelsMixin


class EngineUpgradeStreamHashTests(unittest.TestCase):
    def test_sha256_file_streams_without_read_bytes(self) -> None:
        from webui.engine.engine_upgrade import _sha256_file

        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "archive.zip"
            payload = b"0123456789abcdef" * 200000  # 3.2 MB，跨多个读取分块
            path.write_bytes(payload)
            expected = hashlib.sha256(payload).hexdigest()
            with patch.object(Path, "read_bytes", side_effect=AssertionError("read_bytes used")):
                self.assertEqual(_sha256_file(path), expected)



class EngineUpgradeAssetTests(unittest.TestCase):
    ASSETS = {
        "tela-windows-x86_64-cu134.zip": {"url": "u134", "size": 1, "digest": "sha256:" + "a" * 64},
        "tela-windows-x86_64-cu128.zip": {"url": "u128", "size": 1, "digest": "sha256:" + "b" * 64},
        "tela-windows-x86_64.zip": {"url": "u0", "size": 1, "digest": "sha256:" + "c" * 64},
    }

    def test_driver_version_selects_cuda_archive(self) -> None:
        # CUDA 13.0+ 驱动选 cu134；低于 CUDA 13 选 cu128。
        self.assertEqual(select_windows_asset(self.ASSETS, 13000), "tela-windows-x86_64-cu134.zip")
        self.assertEqual(select_windows_asset(self.ASSETS, 13040), "tela-windows-x86_64-cu134.zip")
        self.assertEqual(select_windows_asset(self.ASSETS, 12080), "tela-windows-x86_64-cu128.zip")
        self.assertEqual(select_windows_asset(self.ASSETS, 0), "tela-windows-x86_64-cu128.zip")

    def test_fallback_when_suffixed_assets_missing(self) -> None:
        only_default = {"tela-windows-x86_64.zip": self.ASSETS["tela-windows-x86_64.zip"]}
        self.assertEqual(select_windows_asset(only_default, 13000), "tela-windows-x86_64.zip")
        no_cu134 = {k: v for k, v in self.ASSETS.items() if "cu134" not in k}
        self.assertEqual(select_windows_asset(no_cu134, 13000), "tela-windows-x86_64-cu128.zip")

    def test_check_latest_picks_asset_by_driver(self) -> None:
        fake_release = {
            "ok": True,
            "tag": "v0.5.26",
            "version": "0.5.26",
            "assets": self.ASSETS,
            "release_url": "https://example/release",
            "notes": "",
        }
        with patch("webui.engine.engine_upgrade._fetch_release", return_value=fake_release):
            cu134 = check_latest(driver_version=13000)
            cu128 = check_latest(driver_version=12080)
        self.assertEqual(cu134["asset"], "tela-windows-x86_64-cu134.zip")
        self.assertEqual(cu134["url"], "u134")
        self.assertEqual(cu134["sha256"], "a" * 64)
        self.assertEqual(cu128["asset"], "tela-windows-x86_64-cu128.zip")
        self.assertEqual(cu128["url"], "u128")
        self.assertEqual(cu128["sha256"], "b" * 64)



class EngineUpgradeCleanupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / "bin").mkdir()
        self.exe = self.root / "bin" / "tela.exe"
        self.exe.write_bytes(b"old engine")
        self.backup = self.root / "bin" / "tela.exe.bak"
        self.archive = self.root / "release.zip"
        with zipfile.ZipFile(self.archive, "w") as bundle:
            bundle.writestr("bin/tela.exe", b"new engine")
        self.sha256 = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        engine_upgrade._set(status="idle", error="")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _upgrade(self, **probe_kwargs: object) -> dict[str, object]:
        def download(url: str, destination: Path, total: int) -> None:
            shutil.copyfile(self.archive, destination)

        with patch("webui.engine.engine_upgrade._download", side_effect=download), patch(
            "webui.engine.engine_upgrade.probe_tela_capabilities", **probe_kwargs
        ):
            engine_upgrade._run("https://example/release.zip", self.sha256, 0, self.root, self.exe)
        return engine_upgrade.status()

    def test_success_removes_old_backup(self) -> None:
        result = self._upgrade(return_value={"version": "0.5.27"})
        self.assertEqual(result["status"], "done")
        self.assertEqual(self.exe.read_bytes(), b"new engine")
        self.assertFalse(self.backup.exists())
        self.assertIn("旧版已清理", str(result["message"]))

    def test_probe_failure_restores_old_executable(self) -> None:
        result = self._upgrade(side_effect=RuntimeError("new engine failed to start"))
        self.assertEqual(result["status"], "error")
        self.assertEqual(self.exe.read_bytes(), b"old engine")
        self.assertFalse(self.backup.exists())

    def test_install_does_not_overwrite_existing_exe_in_place(self) -> None:
        """Windows 不允许写入正在运行的 exe；新文件必须先落到 .new 再改名换入。"""
        real_copy2 = shutil.copy2

        def locked_copy2(source, destination, *args, **kwargs):
            destination = Path(destination)
            if destination.name == "tela.exe" and destination.exists():
                raise PermissionError(13, "另一个程序正在使用此文件，进程无法访问。", str(destination))
            return real_copy2(source, destination, *args, **kwargs)

        with patch("webui.engine.engine_upgrade.shutil.copy2", side_effect=locked_copy2):
            result = self._upgrade(return_value={"version": "0.6.3"})
        self.assertEqual(result["status"], "done")
        self.assertEqual(self.exe.read_bytes(), b"new engine")
        self.assertFalse(self.backup.exists())

    def test_install_failure_rolls_back_replaced_exe(self) -> None:
        archive = self.root / "broken.zip"
        with zipfile.ZipFile(archive, "w") as bundle:
            bundle.writestr("bin/tela.exe", b"new engine")
            bundle.writestr("zzz.txt", b"extra")
        sha256 = hashlib.sha256(archive.read_bytes()).hexdigest()
        real_copy2 = shutil.copy2

        def failing_copy2(source, destination, *args, **kwargs):
            if Path(destination).name.startswith("zzz.txt"):
                raise PermissionError(13, "文件被占用", str(destination))
            return real_copy2(source, destination, *args, **kwargs)

        def download(url: str, destination: Path, total: int) -> None:
            shutil.copyfile(archive, destination)

        with patch("webui.engine.engine_upgrade._download", side_effect=download), patch(
            "webui.engine.engine_upgrade.shutil.copy2", side_effect=failing_copy2
        ), patch("webui.engine.engine_upgrade.probe_tela_capabilities", return_value={"version": "0.6.3"}):
            engine_upgrade._run("https://example/release.zip", sha256, 0, self.root, self.exe)
        result = engine_upgrade.status()
        self.assertEqual(result["status"], "error")
        self.assertEqual(self.exe.read_bytes(), b"old engine")
        self.assertFalse(self.backup.exists())

    def test_blocked_backup_cleanup_keeps_backup_for_next_start(self) -> None:
        real_unlink = Path.unlink

        def locked_unlink(path, *args, **kwargs):
            if path == self.backup:
                raise PermissionError(13, "文件被占用", str(path))
            return real_unlink(path, *args, **kwargs)

        with patch.object(Path, "unlink", locked_unlink):
            result = self._upgrade(return_value={"version": "0.6.3"})
        self.assertEqual(result["status"], "done")
        self.assertTrue(self.backup.exists())
        self.assertIn("下次启动时自动清理", str(result["message"]))

    def test_cleanup_stale_backups_removes_only_own_leftovers(self) -> None:
        self.backup.write_bytes(b"old engine")
        numbered = self.root / "bin" / "tela.exe.bak.1"
        numbered.write_bytes(b"older engine")
        incoming = self.root / "bin" / "tela.exe.new"
        incoming.write_bytes(b"partial")
        unrelated = self.root / "bin" / "tela.exe.bakup"
        unrelated.write_bytes(b"keep me")
        removed = cleanup_stale_backups(str(self.exe))
        self.assertFalse(self.backup.exists())
        self.assertFalse(numbered.exists())
        self.assertFalse(incoming.exists())
        self.assertTrue(unrelated.exists())
        self.assertIn(self.backup.name, removed)

    def test_cleanup_restores_executable_when_missing(self) -> None:
        self.exe.unlink()
        self.backup.write_bytes(b"old engine")
        removed = cleanup_stale_backups(str(self.exe))
        self.assertEqual(self.exe.read_bytes(), b"old engine")
        self.assertFalse(self.backup.exists())
        self.assertIn(f"已恢复 {self.backup.name}", removed)

    def test_finish_callback_receives_final_status(self) -> None:
        seen: list[dict[str, object]] = []

        def download(url: str, destination: Path, total: int) -> None:
            shutil.copyfile(self.archive, destination)

        with patch("webui.engine.engine_upgrade._download", side_effect=download), patch(
            "webui.engine.engine_upgrade.probe_tela_capabilities", return_value={"version": "0.6.3"}
        ):
            engine_upgrade._run(
                "https://example/release.zip", self.sha256, 0, self.root, self.exe, seen.append
            )
        self.assertEqual(seen[-1]["status"], "done")
        self.assertEqual(seen[-1]["version"], "0.6.3")


class EngineUpgradeServeLifecycleTests(unittest.TestCase):
    class FakeServe:
        def __init__(self, events: list[str], running: bool = True) -> None:
            self.events = events
            self.running = running

        def status(self, probe: bool = True) -> dict[str, object]:
            return {"running": self.running}

        def stop(self) -> dict[str, object]:
            self.events.append("stop")
            self.running = False
            return {"running": False}

        def start(self) -> dict[str, object]:
            self.events.append("start")
            self.running = True
            return {"running": True}

    def _app(self, serve: object) -> SimpleNamespace:
        return SimpleNamespace(
            jobs=SimpleNamespace(lock=threading.Lock(), jobs={}, current_process=None),
            serve=serve,
            settings=SimpleNamespace(snapshot=lambda: {"tela_path": "D:/tela/bin/tela.exe"}),
        )

    def test_stops_serve_before_upgrade_and_restarts_when_finished(self) -> None:
        events: list[str] = []
        serve = self.FakeServe(events)
        app = self._app(serve)

        def fake_start_upgrade(payload, tela_path, *, on_finish=None):
            events.append("upgrade")
            self.assertIsNotNone(on_finish)
            on_finish({"status": "done"})
            return {"status": "queued"}

        with patch("webui.server_parts.app_models_mixin.start_upgrade", side_effect=fake_start_upgrade):
            result = AppModelsMixin.start_engine_upgrade(app, {"url": "u", "sha256": "s"})
        self.assertEqual(result["status"], "queued")
        self.assertEqual(events, ["stop", "upgrade", "start"])

    def test_restarts_serve_when_upgrade_is_rejected(self) -> None:
        events: list[str] = []
        serve = self.FakeServe(events)
        app = self._app(serve)
        with patch(
            "webui.server_parts.app_models_mixin.start_upgrade",
            side_effect=RuntimeError("安装包地址不是官方发布地址，已拒绝升级。"),
        ):
            with self.assertRaises(ApiError):
                AppModelsMixin.start_engine_upgrade(app, {"url": "u", "sha256": "s"})
        self.assertEqual(events, ["stop", "start"])

    def test_leaves_stopped_serve_alone_when_not_running(self) -> None:
        events: list[str] = []
        serve = self.FakeServe(events, running=False)
        app = self._app(serve)

        def fake_start_upgrade(payload, tela_path, *, on_finish=None):
            self.assertIsNone(on_finish)
            return {"status": "queued"}

        with patch("webui.server_parts.app_models_mixin.start_upgrade", side_effect=fake_start_upgrade):
            AppModelsMixin.start_engine_upgrade(app, {"url": "u", "sha256": "s"})
        self.assertEqual(events, [])
