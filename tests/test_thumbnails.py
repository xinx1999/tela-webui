"""Tests for the thumbnail cache and the hardware/budget status endpoint."""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from webui.models import thumbnails
from webui.base.core import ApiError
from webui.server import TelaHTTPServer
from tests.support import MemorySettings

try:
    from PIL import Image
except Exception:  # pragma: no cover
    Image = None


class FakeJobs:
    def __init__(self, jobs: dict[str, dict] | None = None) -> None:
        self.lock = threading.Lock()
        self.jobs = jobs or {}


class ThumbnailCacheTests(unittest.TestCase):
    @unittest.skipUnless(Image is not None, "Pillow required")
    def test_image_thumbnail_created_resized_and_reused(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "out.png"
            Image.new("RGB", (800, 600), (12, 34, 56)).save(source)
            cache = root / "cache"
            first = thumbnails.thumbnail_for(source, 240, cache_dir=cache)
            self.assertTrue(first.is_file())
            self.assertEqual(first.suffix, ".jpg")
            with Image.open(first) as thumb:
                self.assertEqual(thumb.format, "JPEG")
                self.assertEqual(thumb.size, (240, 180))
            first_mtime = first.stat().st_mtime_ns
            again = thumbnails.thumbnail_for(source, 240, cache_dir=cache)
            self.assertEqual(again, first)
            self.assertEqual(first.stat().st_mtime_ns, first_mtime)
            # Replacing the output invalidates the cache key.
            Image.new("RGB", (400, 400), (200, 100, 50)).save(source)
            replaced = thumbnails.thumbnail_for(source, 240, cache_dir=cache)
            self.assertNotEqual(replaced, first)

    def test_unsupported_and_missing_sources_raise_api_error(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            text = root / "model.safetensors"
            text.write_text("x", encoding="utf-8")
            with self.assertRaises(ApiError) as unsupported:
                thumbnails.thumbnail_for(text, 200, cache_dir=root / "cache")
            self.assertEqual(unsupported.exception.status, 404)
            with self.assertRaises(ApiError) as missing:
                thumbnails.thumbnail_for(root / "nope.mp4", 200, cache_dir=root / "cache")
            self.assertEqual(missing.exception.status, 404)

    @unittest.skipUnless(Image is not None, "Pillow required")
    def test_startup_cleanup_removes_expired_and_orphan_thumbnails(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            live = root / "live.png"
            orphan_source = root / "gone.png"
            Image.new("RGB", (320, 240), (20, 40, 60)).save(live)
            Image.new("RGB", (320, 240), (60, 40, 20)).save(orphan_source)
            cache = root / "cache"
            live_thumb = thumbnails.thumbnail_for(live, 240, cache_dir=cache)
            orphan_thumb = thumbnails.thumbnail_for(orphan_source, 240, cache_dir=cache)
            stale_thumb = thumbnails.thumbnail_for(live, 360, cache_dir=cache)
            self.assertEqual(len(thumbnails._load_cache_index(cache)), 3)

            # A legacy cache entry without an index record is kept while fresh.
            legacy = cache / ("a" * 24 + ".jpg")
            legacy.write_bytes(live_thumb.read_bytes())

            orphan_source.unlink()
            old = time.time() - (thumbnails.MAX_CACHE_AGE_DAYS + 1) * 86400
            os.utime(stale_thumb, (old, old))

            summary = thumbnails.cleanup_cache_on_startup(cache)
            self.assertEqual(summary, {"removed": 2, "expired": 1, "orphans": 1})
            self.assertTrue(live_thumb.is_file())
            self.assertTrue(legacy.is_file())
            self.assertFalse(orphan_thumb.is_file())
            self.assertFalse(stale_thumb.is_file())
            self.assertEqual(set(thumbnails._load_cache_index(cache)), {live_thumb.stem})

            self.assertEqual(
                thumbnails.cleanup_cache_on_startup(root / "missing"),
                {"removed": 0, "expired": 0, "orphans": 0},
            )

    @unittest.skipUnless(os.name == "nt" and Image is not None, "Windows Shell provider")
    def test_windows_shell_thumbnail_provider(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "frame.png"
            target = root / "frame.jpg"
            Image.new("RGB", (640, 360), (90, 160, 220)).save(source)
            self.assertTrue(thumbnails._windows_shell_thumbnail(source, target, 240))
            self.assertTrue(target.is_file() and target.stat().st_size > 0)


class ApiEndpointTests(unittest.TestCase):
    def _request(self, port: int, path: str):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        return opener.open(f"http://127.0.0.1:{port}{path}", timeout=15)

    def test_thumb_endpoint_serves_jpeg_and_404s(self) -> None:
        if Image is None:
            self.skipTest("Pillow required")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "clip.png"
            Image.new("RGB", (640, 360), (40, 130, 90)).save(source)
            app = SimpleNamespace(jobs=FakeJobs({"job-1": {"output_path": str(source)}}))
            server = TelaHTTPServer(("127.0.0.1", 0), app)
            threading.Thread(
                target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
            ).start()
            port = server.server_address[1]
            try:
                with patch.object(thumbnails, "THUMB_CACHE_DIR", root / "cache"):
                    with self._request(port, "/api/thumb?job=job-1&w=200") as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(response.headers.get("Content-Type"), "image/jpeg")
                        body = response.read()
                        self.assertTrue(body.startswith(b"\xff\xd8"))
                with patch.object(thumbnails, "THUMB_CACHE_DIR", root / "cache"):
                    with self._request(port, "/api/thumb?job=job-1") as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(response.headers.get("Content-Type"), "image/jpeg")
                    for path, expected in (
                        ("/api/thumb?job=missing&w=200", 404),
                        ("/api/thumb", 400),
                    ):
                        with self.assertRaises(urllib.error.HTTPError) as error:
                            self._request(port, path)
                        self.assertEqual(error.exception.code, expected)
                        error.exception.close()
            finally:
                server.shutdown()
                server.server_close()

    def test_memory_endpoint_reports_decode_need_and_effective_flags(self) -> None:
        app = SimpleNamespace(
            settings=MemorySettings({
                "ram_budget": "",
                "vram_budget": "",
                "preload_codecs": "",
                "qkv_chunk": "",
            }),
            jobs=FakeJobs(),
        )
        server = TelaHTTPServer(("127.0.0.1", 0), app)
        threading.Thread(
            target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        ).start()
        port = server.server_address[1]
        try:
            query = (
                "/api/system/memory?mode=t2va&frames=73&width=736&height=1312"
                "&preload_codecs=off&qkv_chunk=auto"
                "&quant=dit%3Dw4a8%20text%3Dw4a8%20vae-video-dec%3Dint8"
            )
            with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=None):
                with self._request(port, query) as response:
                    payload = json.loads(response.read().decode("utf-8"))
            # 73 frames at 736x1312 RGB = 202 MiB; safety line adds >= 512 MiB.
            self.assertAlmostEqual(payload["decode_need_gib"], 0.197, places=2)
            self.assertAlmostEqual(payload["required_headroom_gib"], 0.697, places=2)
            self.assertIsInstance(payload["safe"], bool)
            light = payload["traffic_light"]
            self.assertIn(light["level"], {"ok", "warn", "error"})
            self.assertIn(light["label"], {"绿灯", "黄灯", "红灯"})
            self.assertTrue(light["applicable"])
            self.assertIn("summary", light)
            effective = payload["effective"]
            self.assertEqual(
                effective["quant"], ["dit=w4a8", "text=w4a8", "vae-video-dec=int8"]
            )
            self.assertEqual(effective["preload_codecs"], "off")
            self.assertEqual(effective["qkv_chunk"], "auto")
            self.assertEqual(effective["vram_budget"], "auto")
            self.assertEqual(effective["ram_budget"], payload["budget"] or "auto")
            self.assertEqual(effective["ram_budget_source"], payload["budget_source"])

            with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=None):
                with self._request(port, "/api/system/memory?mode=image&frames=73&width=736&height=1312") as response:
                    image_payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(image_payload["decode_need_gib"], 0)
            self.assertIsNone(image_payload["safe"])
            self.assertFalse(image_payload["traffic_light"]["applicable"])

            gpu = {"index": 0, "name": "Test GPU", "total_gb": 8.0, "free_gb": 7.2}
            with patch("webui.engine.vram_guard.gpu_memory_snapshot", return_value=gpu):
                with self._request(
                    port,
                    "/api/system/memory?mode=t2va&frames=73&width=736&height=1312&vram_budget=",
                ) as response:
                    vram_payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(vram_payload["effective"]["vram_budget"], "7gb")
            self.assertEqual(vram_payload["effective"]["vram_budget_source"], "auto_safe")
            self.assertEqual(vram_payload["effective"]["preload_codecs"], "off")
            self.assertTrue(vram_payload["vram"]["low_vram"])
            self.assertEqual(vram_payload["vram"]["safe_gb"], 7.0)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
