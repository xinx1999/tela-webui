"""Model recipe shared catalog parity between JSON, Python and the frontend bundle."""
from __future__ import annotations

import json
import shutil
import subprocess
import unittest
from pathlib import Path

from webui.base import core, model_recipes

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "webui" / "frontend"


class ModelRecipeParityTests(unittest.TestCase):
    def test_backend_constants_come_from_shared_json(self) -> None:
        data = model_recipes.load_model_recipes()
        defaults = data["defaults"]
        self.assertEqual(core.H3_IMAGE_DEFAULT_STEPS, defaults["image_steps"])
        self.assertEqual(core.IDEOGRAM_DEFAULT_STEPS, defaults["ideogram_steps"])
        self.assertEqual(core.IDEOGRAM_DEFAULT_SAMPLER, defaults["ideogram_sampler"])
        self.assertEqual(core.H3_REF2VA_SWAP_LORA, data["swap_lora_file"])
        self.assertEqual(model_recipes.quant_for_precision("int4"), data["quant"]["int4"])
        self.assertEqual(model_recipes.quant_for_precision("int8"), data["quant"]["int8"])
        self.assertEqual(model_recipes.lora_modifier_for_precision("int4"), data["lora_modifier"]["int4"])
        self.assertEqual(model_recipes.lora_modifier_for_precision("int8"), data["lora_modifier"]["int8"])
        self.assertEqual(model_recipes.recipe("quick_6"), data["recipes"]["quick_6"])

    def test_recipes_json_is_valid_and_has_expected_entries(self) -> None:
        data = model_recipes.load_model_recipes()
        self.assertEqual(data["quick_steps"], [4, 6, 8])
        for key in (
            "quick_4", "quick_6", "fl2va_8", "ref2va_8", "image", "ideogram",
            "anyflow2", "int4_branch", "ref2va_swap",
        ):
            recipe = data["recipes"][key]
            self.assertIn("sampler", recipe, key)
            self.assertIn("shift", recipe, key)
            self.assertIn("knots", recipe, key)
        self.assertEqual(data["recipes"]["quick_6"]["knots"], data["recipes"]["ref2va_swap"]["knots"])

    @unittest.skipUnless(shutil.which("node"), "node is required for frontend parity check")
    def test_frontend_generated_module_matches_json(self) -> None:
        completed = subprocess.run(
            ["node", "scripts/sync-model-recipes.mjs", "--check"],
            cwd=FRONTEND_DIR,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
        data = model_recipes.load_model_recipes()
        module_url = (FRONTEND_DIR / "src" / "shared" / "modelPresets.js").as_uri()
        script = (
            f"import({json.dumps(module_url)}).then((m) => {{"
            "console.log(JSON.stringify({"
            "quickSteps: m.QUICK_STEPS,"
            "ideogramSteps: m.IDEOGRAM_STEPS,"
            "quant: [m.quantForPrecision('int4'), m.quantForPrecision('int8')],"
            "modifier: [m.loraModifierForPrecision('int4'), m.loraModifierForPrecision('int8')]"
            "}));"
            "});"
        )
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=FRONTEND_DIR,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        values = json.loads(completed.stdout)
        self.assertEqual(values["quickSteps"], data["quick_steps"])
        self.assertEqual(values["ideogramSteps"], data["defaults"]["ideogram_steps"])
        self.assertEqual(values["quant"], [data["quant"]["int4"], data["quant"]["int8"]])
        self.assertEqual(values["modifier"], [data["lora_modifier"]["int4"], data["lora_modifier"]["int8"]])


if __name__ == "__main__":
    unittest.main()
