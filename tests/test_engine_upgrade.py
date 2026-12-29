from __future__ import annotations

import hashlib
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from webui.engine import engine_upgrade
from webui.engine.engine_upgrade import (
    check_latest,
    select_windows_asset,
)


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

    def test_failure_keeps_old_backup(self) -> None:
        result = self._upgrade(side_effect=RuntimeError("new engine failed to start"))
        self.assertEqual(result["status"], "error")
        self.assertEqual(self.backup.read_bytes(), b"old engine")
