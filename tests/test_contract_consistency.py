"""Guard duplicated constants between the React frontend and Python backend."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

from webui import core
from webui.core import JOB_WORKFLOW_LABELS, SAMPLERS
from webui.jobs_data import _job_workflow_id

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_SRC = ROOT / "webui" / "frontend" / "src"


def _read(name: str) -> str:
    return (FRONTEND_SRC / name).read_text(encoding="utf-8")


class FrontendBackendConstantTests(unittest.TestCase):
    def test_sampler_ids_match_backend(self) -> None:
        text = _read("api.js")
        match = re.search(r"export const SAMPLERS = \[(.*?)\];", text, re.S)
        self.assertIsNotNone(match)
        js_ids = re.findall(r'\[\s*"([^"]+)"\s*,', match.group(1))
        self.assertEqual(js_ids, SAMPLERS)

    def test_h3_constants_match_backend(self) -> None:
        text = _read("api.js")
        for name in (
            "H3_FPS",
            "H3_MAX_SINGLE_PASS_FRAMES",
            "H3_RECOMMENDED_WINDOW_FRAMES",
            "H3_DEFAULT_WINDOW_OVERLAP",
        ):
            match = re.search(rf"export const {name} = (\d+);", text)
            self.assertIsNotNone(match, name)
            self.assertEqual(int(match.group(1)), getattr(core, name), name)

    def test_workflow_short_titles_match_job_labels(self) -> None:
        text = _read("workflows.js")
        match = re.search(r"export const WORKFLOWS = \[(.*?)\n\];", text, re.S)
        self.assertIsNotNone(match)
        labels: dict[str, str] = {}
        for block in re.findall(r"\{\s*id:\s*\"([^\"]+)\"([\s\S]*?)\n  \}", match.group(1)):
            workflow_id, body = block
            short = re.search(r'shortTitle:\s*"([^"]+)"', body)
            self.assertIsNotNone(short, workflow_id)
            labels[workflow_id] = short.group(1)
        self.assertEqual(labels, JOB_WORKFLOW_LABELS)

    def test_canvas_aspects_and_step_options_match_backend(self) -> None:
        from webui import canvas as canvas_module

        model_text = _read("canvasModel.js")
        aspects_match = re.search(r"export const CANVAS_ASPECTS = \[(.*?)\];", model_text, re.S)
        self.assertIsNotNone(aspects_match)
        aspects = re.findall(r'"([^"]+)"', aspects_match.group(1))
        self.assertEqual(set(aspects), canvas_module.CANVAS_ASPECTS)

        payload_text = _read("canvasPayload.js")
        steps_match = re.search(r"export const CANVAS_STEP_OPTIONS = \[(.*?)\];", payload_text, re.S)
        self.assertIsNotNone(steps_match)
        values = re.findall(r'value:\s*"([^"]*)"', steps_match.group(1))
        # 第一项固定是空字符串（自动），其余与后端白名单一致。
        self.assertEqual(values[0], "")
        self.assertEqual(set(values[1:]), canvas_module.CANVAS_STEP_VALUES)

    @unittest.skipUnless(shutil.which("node"), "node is required for JS parity check")
    def test_workflow_for_params_matches_backend(self) -> None:
        cases = [
            {"kind": "upscale"},
            {"mode": "upscale"},
            {"mode": "ref2va", "workflow": "character"},
            {"mode": "ref2va", "refmods": ["a", "b"]},
            {"mode": "ref2va", "refmods": "a b"},
            {"mode": "ref2va", "refmods": "   "},
            {"mode": "ref2va", "refmods": []},
            {"mode": "t2va", "storyboard": [{"prompt": "x"}]},
            {"mode": "t2va", "storyboard": []},
            {"mode": "t2va", "extend_clip": "clip.mp4"},
            {"mode": "t2va", "dub": "dub.mp4"},
            {"mode": "t2va", "canvas": "canvas.png"},
            {"mode": "ref2va"},
            {"mode": "image"},
            {"mode": "image", "workflow": "character"},
            {"mode": "upscale", "workflow": "character"},
            {"mode": "fl2va"},
            {"mode": "t2va"},
            {},
        ]
        module_url = (FRONTEND_SRC / "workflows.js").as_uri()
        script = (
            f"import({json.dumps(module_url)}).then((m) => {{"
            "const cases = JSON.parse(process.argv[1]);"
            "console.log(JSON.stringify(cases.map((c) => m.workflowForParams(c))));"
            "});"
        )
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script, json.dumps(cases)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        js_results = json.loads(completed.stdout)
        py_results = [_job_workflow_id(case) for case in cases]
        self.assertEqual(js_results, py_results)


if __name__ == "__main__":
    unittest.main()
