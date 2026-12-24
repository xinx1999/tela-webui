"""Guard against drift between README claims and runtime defaults."""
from __future__ import annotations

import os
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.core import (
    DATA_DIR,
    DEFAULT_HOST,
    DEFAULT_PORT,
    STATIC_DIR,
)
from webui.base.settings import SettingsStore

ROOT = Path(__file__).resolve().parents[1]
README_ZH = (ROOT / "README.md").read_text(encoding="utf-8")
README_EN = (ROOT / "README.en.md").read_text(encoding="utf-8")


def _defaults() -> dict:
    """Read SettingsStore defaults without touching settings.json on disk."""
    store = SettingsStore.__new__(SettingsStore)
    with patch.dict(os.environ, {}, clear=False):
        os.environ.pop("TELA_MODELS", None)
        return store._defaults()


class DocConfigConsistencyTests(unittest.TestCase):
    def test_default_output_dir_matches_settings(self) -> None:
        defaults = _defaults()
        self.assertEqual(defaults["output_dir"], str(DATA_DIR / "output"))
        self.assertIn("`webui/data/output/`", README_ZH)
        self.assertIn("`webui/data/output/`", README_EN)
        self.assertIn("output_dir", README_ZH)
        self.assertIn("output_dir", README_EN)

    def test_default_host_and_port_match_readme(self) -> None:
        self.assertEqual(DEFAULT_HOST, "127.0.0.1")
        self.assertEqual(DEFAULT_PORT, 8790)
        for text in (README_ZH, README_EN):
            self.assertIn(DEFAULT_HOST, text)
            self.assertIn(f"127.0.0.1:{DEFAULT_PORT}/", text)

    def test_default_model_dir_matches_readme(self) -> None:
        defaults = _defaults()
        self.assertEqual(defaults["models_dir"], str(Path.home() / ".tela" / "models"))
        self.assertIn("~/.tela/models", README_ZH)
        self.assertIn("~/.tela/models", README_EN)
        self.assertIn("TELA_MODELS", README_ZH)
        self.assertIn("TELA_MODELS", README_EN)

    def test_readme_project_tree_lists_real_directories(self) -> None:
        tree = README_ZH.split("## 项目结构", 1)[1].split("## 开发", 1)[0]
        for rel, token in (
            ("webui/base", "├─ base/"),
            ("webui/engine", "├─ engine/"),
            ("webui/models", "├─ models/"),
            ("webui/workspaces", "├─ workspaces/"),
            ("webui/frontend/src", "└─ src/"),
            ("webui/static", "├─ static/"),
            ("docs/screenshots", "├─ docs/"),
        ):
            self.assertTrue((ROOT / rel).is_dir(), rel)
            self.assertIn(token, tree)
        self.assertTrue((ROOT / ".github/workflows").is_dir())
        self.assertTrue(STATIC_DIR.is_dir())
        self.assertIn("webui/static/", README_EN)


if __name__ == "__main__":
    unittest.main()
