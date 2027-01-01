"""HTTP-level end-to-end smoke: POST job -> poll -> fetch output via a real TelaHTTPServer.

Uses the real JobManager with a fake tela executable so the request router, JSON
handling, job planner, worker queue, log/hud parsing and output serving are all
exercised together without a browser or GPU.
"""
from __future__ import annotations

import json
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace

from webui.server import JobManager, TelaHTTPServer

try:
    from webui.support import MemorySettings, write_fake_tela
except ImportError:
    from support import MemorySettings, write_fake_tela


class HttpEndToEndSmokeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.models_dir = self.root / "models"
        self.models_dir.mkdir()
        self.output_dir = self.root / "outputs" / "studio"
        self.output_dir.mkdir(parents=True)
        self.fake_tela = write_fake_tela(
            self.root,
            "fake-tela",
            cmd=(
                "@echo off\r\n"
                "setlocal\r\n"
                "set \"out=\"\r\n"
                ":parse\r\n"
                "if \"%~1\"==\"\" goto parsed\r\n"
                "if /I \"%~1\"==\"-o\" set \"out=%~2\"\r\n"
                "shift\r\n"
                "goto parse\r\n"
                ":parsed\r\n"
                "echo [tela:perf] step 1/2\r\n"
                "echo [tela:perf] step 2/2 100%%\r\n"
                "echo FAKE_RENDER_OK>\"%out%\"\r\n"
                "exit /b 0\r\n"
            ),
            sh=(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "while [ $# -gt 0 ]; do\n"
                "  case \"$1\" in\n"
                "    -o) out=\"$2\"; shift 2 ;;\n"
                "    *) shift ;;\n"
                "  esac\n"
                "done\n"
                "echo \"[tela:perf] step 1/2\"\n"
                "echo \"[tela:perf] step 2/2 100%\"\n"
                "echo FAKE_RENDER_OK > \"$out\"\n"
                "exit 0\n"
            ),
        )
        self.settings = MemorySettings(
            {
                "tela_path": str(self.fake_tela),
                "models_dir": str(self.models_dir),
                "output_dir": str(self.output_dir.parent),
                "offline": True,
            }
        )
        self.manager = JobManager(self.settings, jobs_file=self.root / "jobs.json")
        app = SimpleNamespace(
            jobs=self.manager,
            settings=self.settings,
            create_job=lambda payload: self.manager.create_job(payload),
        )
        self.server = TelaHTTPServer(("127.0.0.1", 0), app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.manager.shutdown()
        self.temporary.cleanup()

    def _json(self, method: str, path: str, payload: dict | None = None) -> tuple[int, dict]:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            method=method,
            headers={"Content-Type": "application/json"} if data is not None else {},
        )
        with self.opener.open(request, timeout=10) as response:
            return response.status, json.loads(response.read().decode("utf-8"))

    def test_submit_poll_and_download_output_over_http(self) -> None:
        status, created = self._json(
            "POST",
            "/api/jobs",
            {
                "mode": "t2va",
                "origin": "studio",
                "prompt": "A quiet rainy street smoke test.",
                "width": 736,
                "height": 1312,
                "frames": 73,
                "sampler": "lcm",
                "steps": 6,
                "cfg": 1.0,
                "seed": 7,
                "spark": True,
                "audio": "generate",
            },
        )
        self.assertEqual(status, 202)
        job_id = created["id"]

        deadline = time.monotonic() + 15
        current = created
        while time.monotonic() < deadline:
            _, current = self._json("GET", f"/api/jobs/{job_id}")
            if current["status"] not in {"queued", "running"}:
                break
            time.sleep(0.05)
        self.assertEqual(current["status"], "completed", current.get("error"))

        _, listing = self._json("GET", "/api/jobs?limit=10")
        self.assertIn(job_id, [item["id"] for item in listing.get("jobs", [])])

        request = urllib.request.Request(f"http://127.0.0.1:{self.port}/api/jobs/{job_id}/output")
        with self.opener.open(request, timeout=10) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.read().decode("ascii").strip(), "FAKE_RENDER_OK")


if __name__ == "__main__":
    unittest.main()
