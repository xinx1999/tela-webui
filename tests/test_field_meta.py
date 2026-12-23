"""Tests for canonical field metadata and capability feature manifest."""
from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from types import SimpleNamespace

from webui.commands import _parse_lora_mode, expand_batch_seeds
from webui.core import SAMPLERS, ApiError
from webui.field_meta import (
    BATCH_COUNT_MAX,
    BATCH_COUNT_MIN,
    BATCH_SEED_MODES,
    COLOR_MATCH_MODES,
    LATENT_UPSCALER_MODES,
    LORA_MODES,
    payload_meta,
)
from webui.render_flags import (
    _parse_color_match,
    _parse_decode,
    _parse_metadata,
    _parse_pix_fmt,
    _parse_preview_mode,
    _parse_reuse_schedule,
    _parse_save_dtype,
    _parse_step_cache,
    _parse_video_codec,
    build_latent_upscaler_spec,
)
from webui.tela_caps import (
    capability_manifest,
    derive_capabilities,
    supports_capability,
    supports_flag,
)


class FieldMetaTests(unittest.TestCase):
    def test_payload_meta_enums_match_backend_constants(self) -> None:
        meta = payload_meta()
        enums = meta["enums"]
        self.assertEqual(meta["defaults"]["batch_count"], BATCH_COUNT_MIN)
        self.assertEqual(meta["defaults"]["batch_seed_mode"], "random")
        self.assertEqual(meta["defaults"]["lora_mode"], "auto")
        self.assertEqual(meta["defaults"]["color_match"], "off")
        self.assertEqual(
            [item["value"] for item in enums["samplers"]],
            list(SAMPLERS),
        )
        self.assertEqual(
            tuple(item["value"] for item in enums["batch_seed_modes"]),
            BATCH_SEED_MODES,
        )
        self.assertEqual(
            tuple(item["value"] for item in enums["latent_upscaler_modes"]),
            LATENT_UPSCALER_MODES,
        )
        self.assertEqual(
            tuple(item["value"] for item in enums["color_match_modes"]),
            COLOR_MATCH_MODES,
        )
        self.assertEqual(
            set(item["value"] for item in enums["lora_modes"]),
            set(LORA_MODES) - {"auto"},
        )
        self.assertEqual(meta["limits"]["batch_count"], {
            "min": BATCH_COUNT_MIN,
            "max": BATCH_COUNT_MAX,
        })
        self.assertTrue(meta["limits"]["spark_topk"]["exclusive"])

    def test_meta_enums_are_accepted_by_parsers(self) -> None:
        meta = payload_meta()
        for item in meta["enums"]["batch_seed_modes"]:
            seeds = expand_batch_seeds(4, 2, item["value"])
            self.assertEqual(len(seeds), 2, item["value"])
        for item in meta["enums"]["lora_modes"]:
            self.assertEqual(_parse_lora_mode(item["value"]), item["value"])
        with self.assertRaises(ApiError):
            _parse_lora_mode("bogus")
        for item in meta["enums"]["color_match_modes"]:
            self.assertEqual(_parse_color_match(item["value"]), "reinhard")
        self.assertEqual(_parse_color_match("mean"), "reinhard")
        with self.assertRaises(ApiError):
            _parse_color_match("sepia")

    def test_extra_ui_enums_are_accepted_by_parsers(self) -> None:
        enums = payload_meta()["enums"]
        for key, parser in (
            ("preview_modes", _parse_preview_mode),
            ("metadata_modes", _parse_metadata),
            ("pix_fmt_modes", _parse_pix_fmt),
            ("video_codec_modes", _parse_video_codec),
            ("step_cache_modes", _parse_step_cache),
            ("decode_modes", _parse_decode),
            ("save_dtype_modes", _parse_save_dtype),
            ("reuse_schedule_modes", _parse_reuse_schedule),
        ):
            self.assertTrue(enums[key], key)
            for item in enums[key]:
                parser(item["value"])
        with self.assertRaises(ApiError):
            _parse_preview_mode("not-a-mode")
        with self.assertRaises(ApiError):
            _parse_step_cache("not-a-mode")

    def test_meta_latent_modes_compile(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            models = root / "models"
            (models / "latent_upscale_models").mkdir(parents=True)
            (models / "latent_upscale_models" / "up.safetensors").write_bytes(b"x")
            for item in payload_meta()["enums"]["latent_upscaler_modes"]:
                mode = item["value"]
                spec, meta = build_latent_upscaler_spec(
                    {
                        "latent_upscaler": "up.safetensors",
                        "latent_upscaler_mode": mode,
                    },
                    models,
                    steps=8,
                )
                self.assertTrue(spec, mode)
                self.assertEqual(meta["mode"], mode)
                if mode == "split":
                    self.assertTrue(spec.endswith(":6+2"))
                elif mode == "refine":
                    self.assertIn(":denoise=", spec)
                else:
                    self.assertFalse("+" in spec)


class CapabilityManifestTests(unittest.TestCase):
    def test_manifest_mirrors_semantic_and_evidence(self) -> None:
        caps = derive_capabilities(
            {
                "probed": True,
                "flags": ["--canvas", "--metadata", "--snapback", "--spark-tau"],
                "version": "",
            },
            {"version": "0.5.20"},
        )
        features = caps["features"]
        self.assertEqual(features, capability_manifest(caps))
        self.assertEqual(
            set(features),
            {
                name
                for name in caps["semantic"]
            },
        )
        self.assertTrue(features["canvas"]["supported"])
        self.assertEqual(features["canvas"]["evidence"], "cli")
        self.assertFalse(features["metadata"]["supported"])  # 0.5.20 < 0.5.21
        self.assertEqual(features["metadata"]["min_version"], "0.5.21")
        self.assertEqual(features["metadata"]["evidence"], "version+cli")
        # Family options are probed via version rules even if --help omits them.
        self.assertFalse(features["snapback"]["supported"])  # 0.5.20 < 0.5.26
        self.assertTrue(supports_flag(caps, "--spark-tau"))
        self.assertFalse(supports_flag(caps, "--vae"))
        self.assertEqual(caps["family_option_flags"], ["--snapback", "--vae"])

    def test_version_only_capabilities(self) -> None:
        caps = derive_capabilities(
            {"probed": False, "flags": [], "version": ""},
            {"version": "0.5.24"},
        )
        features = caps["features"]
        self.assertEqual(features["metadata"]["evidence"], "version")
        self.assertTrue(features["metadata"]["supported"])
        self.assertFalse(features["snapback"]["supported"])
        self.assertTrue(supports_capability(caps, "canvas"))
        self.assertFalse(supports_flag(caps, "--snapback"))
        self.assertTrue(supports_flag(caps, "--canvas"))

    def test_capabilities_http_endpoint(self) -> None:
        from webui.server import TelaHTTPServer

        caps = derive_capabilities(
            {"probed": True, "flags": ["--canvas", "--spark-tau"], "version": "0.5.26"},
            {"version": "0.5.26"},
        )
        fake_app = SimpleNamespace(capabilities=lambda: caps)
        server = TelaHTTPServer(("127.0.0.1", 0), fake_app)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with urllib.request.urlopen(
                f"http://127.0.0.1:{server.server_port}/api/capabilities",
                timeout=5,
            ) as response:
                self.assertEqual(response.status, 200)
                payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(payload["version"], 1)
            self.assertIn("features", payload)
            self.assertIn("canvas", payload["features"])
            self.assertEqual(payload["field_meta"]["version"], 1)
            self.assertIn("batch_seed_modes", payload["field_meta"]["enums"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


class RouteTableTests(unittest.TestCase):
    def test_route_tables_reference_existing_handlers(self) -> None:
        from webui.server import (
            GET_PATTERNS,
            GET_ROUTES,
            POST_PATTERNS,
            POST_ROUTES,
            WebUIHandler,
        )

        for table in (GET_ROUTES, POST_ROUTES):
            for path, handler in table.items():
                self.assertTrue(handler.startswith("_get_") or handler.startswith("_post_"), path)
                self.assertTrue(callable(getattr(WebUIHandler, handler, None)), handler)
        for patterns in (GET_PATTERNS, POST_PATTERNS):
            seen = set()
            for pattern, handler in patterns:
                self.assertNotIn(pattern, seen)
                seen.add(pattern)
                self.assertTrue(callable(getattr(WebUIHandler, handler, None)), handler)
                import re as _re
                _re.compile(pattern)

    def test_route_tables_cover_all_urls(self) -> None:
        from webui.server import (
            GET_PATTERNS,
            GET_ROUTES,
            POST_PATTERNS,
            POST_ROUTES,
        )
        import re as _re

        def matches(path: str, table: dict, patterns: tuple) -> bool:
            if path in table:
                return True
            return any(_re.fullmatch(pattern, path) for pattern, _ in patterns)

        for path in (
            "/api/bootstrap",
            "/api/capabilities",
            "/api/doctor",
            "/api/jobs/abc/logs",
            "/api/jobs/abc/output",
            "/api/drama/projects/p1",
            "/api/drama/series/s1",
            "/api/refmods/thumb/a.thumb.png",
            "/api/uploads/name.png",
            "/",
        ):
            self.assertTrue(matches(path, GET_ROUTES, GET_PATTERNS), path)
        for path in (
            "/api/precheck",
            "/api/preview",
            "/api/jobs",
            "/api/jobs/abc/retry",
            "/api/jobs/abc/retry-stage2",
            "/api/jobs/abc/cancel",
            "/api/jobs/abc/frame",
            "/api/jobs/abc/adopt",
            "/api/jobs/abc/delete",
            "/api/drama/projects/p1/preflight",
            "/api/drama/projects/p1",
            "/api/model-downloads/d1/cancel",
            "/api/settings",
        ):
            self.assertTrue(matches(path, POST_ROUTES, POST_PATTERNS), path)


if __name__ == "__main__":
    unittest.main()
