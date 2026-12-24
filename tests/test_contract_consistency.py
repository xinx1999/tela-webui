"""Guard duplicated constants between the React frontend and Python backend."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from webui.base import core
from webui.base.core import JOB_WORKFLOW_LABELS, SAMPLERS
from webui.workspaces.jobs_data import _job_workflow_id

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
        from webui.workspaces import canvas as canvas_module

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
    def test_frontend_capability_probe_matches_backend(self) -> None:
        from webui.engine.tela_caps import derive_capabilities, supports_capability, supports_flag

        flag_list = [
            "--canvas", "--metadata", "--spark-tau", "--quant", "--snapback", "--vae",
            "--latent-upscaler", "--video-codec", "--stop-after-step", "--unknown-flag",
        ]
        feature_list = [
            "canvas", "metadata", "snapback", "vae", "latent_upscaler",
            "video_codec_nvenc", "spark_tau", "stop_after_step", "controlnet",
        ]
        raw_cases: list[tuple[dict | None, dict]] = [
            (None, {}),
            ({"probed": False, "flags": [], "version": ""}, {}),
            (
                {"probed": True, "flags": ["--canvas", "--spark-tau", "--quant"], "version": ""},
                {"version": "0.5.20"},
            ),
            (
                {
                    "probed": True,
                    "flags": ["--canvas", "--metadata", "--snapback", "--vae", "--latent-upscaler"],
                    "version": "0.5.26",
                },
                {},
            ),
            ({"probed": False, "flags": [], "version": ""}, {"version": "0.5.20"}),
            ({"probed": False, "flags": [], "version": ""}, {"version": "0.5.26"}),
            ({"probed": True, "flags": [], "version": "0.5.24"}, {}),
        ]
        cases = []
        expected = []
        for probe, doctor in raw_cases:
            caps = None if probe is None else derive_capabilities(probe, doctor)
            cases.append({"caps": caps, "flags": flag_list, "features": feature_list})
            expected.append({
                "flags": {flag: supports_flag(caps, flag) for flag in flag_list},
                "features": {name: supports_capability(caps, name) for name in feature_list},
            })
        module_url = (FRONTEND_SRC / "capabilities.js").as_uri()
        script = (
            "import fs from 'node:fs';"
            f"import({json.dumps(module_url)}).then((m) => {{"
            "const cases = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));"
            "const out = cases.map((item) => {"
            "const probe = m.createCapabilityProbe(item.caps);"
            "return {"
            "flags: Object.fromEntries(item.flags.map((flag) => [flag, probe.supportsFlag(flag)])),"
            "features: Object.fromEntries(item.features.map((name) => [name, probe.supportsFeature(name)])),"
            "};"
            "});"
            "console.log(JSON.stringify(out));"
            "});"
        )
        with tempfile.TemporaryDirectory() as temporary:
            cases_file = Path(temporary) / "cases.json"
            cases_file.write_text(json.dumps(cases), encoding="utf-8")
            completed = subprocess.run(
                ["node", "--input-type=module", "-e", script, str(cases_file)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=30,
            )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(json.loads(completed.stdout), expected)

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
