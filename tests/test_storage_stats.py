"""Storage usage overview helper tests."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.storage_stats import collect_storage_usage


class StorageStatsTests(unittest.TestCase):
    def test_collect_storage_usage_sums_categories_and_files(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "output" / "studio").mkdir(parents=True)
            (root / "output" / "studio" / "a.mp4").write_bytes(b"x" * 100)
            (root / "uploads").mkdir()
            (root / "uploads" / "b.png").write_bytes(b"y" * 50)
            (root / "thumb_cache").mkdir()
            (root / "thumb_cache" / "c.jpg").write_bytes(b"z" * 30)
            (root / "canvas_projects").mkdir()
            (root / "canvas_projects" / "p.json").write_bytes(b"{}" * 12)
            (root / "drama_series").mkdir()
            (root / "drama_series" / "s.json").write_bytes(b"{}" * 8)
            (root / "jobs.json").write_bytes(b"j" * 10)
            (root / "skills").mkdir()
            (root / "skills" / "k.md").write_bytes(b"k" * 20)

            with patch("webui.base.core.DATA_DIR", root):
                report = collect_storage_usage({"output_dir": str(root / "output")})

            by_key = {item["key"]: item for item in report["items"]}
            self.assertEqual(by_key["output"], {"key": "output", "bytes": 100, "files": 1})
            self.assertEqual(by_key["uploads"]["bytes"], 50)
            self.assertEqual(by_key["thumb_cache"]["bytes"], 30)
            self.assertEqual(by_key["projects"], {"key": "projects", "bytes": 40, "files": 2})
            self.assertEqual(by_key["jobs"], {"key": "jobs", "bytes": 10, "files": 1})
            self.assertEqual(by_key["skills"]["bytes"], 20)
            self.assertEqual(report["total_bytes"], 250)
            self.assertEqual(report["total_files"], 7)
            self.assertEqual(report["data_dir"], str(root))

    def test_collect_storage_usage_handles_missing_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with patch("webui.base.core.DATA_DIR", root):
                report = collect_storage_usage({})
        self.assertEqual(report["total_bytes"], 0)
        self.assertEqual(report["total_files"], 0)
        self.assertEqual([item["key"] for item in report["items"]], [
            "output", "uploads", "thumb_cache", "projects", "jobs", "skills",
        ])


if __name__ == "__main__":
    unittest.main()
