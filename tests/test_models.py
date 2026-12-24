from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from webui.models.models import scan_model_directory
from webui.models.model_files import compute_model_readiness
from webui.engine import tela_pull
from webui.engine.tela_caps import (
    derive_capabilities,
    parse_version,
    supports_capability,
    supports_flag,
    version_at_least,
)

try:
    from webui.support import MemorySettings
except ImportError:
    from support import MemorySettings


class ModelScanTests(unittest.TestCase):
    def test_scans_expected_model_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            expected = {
                "checkpoints": [root / "diffusion_models" / "model.safetensors"],
                "loras": [root / "loras" / "style.safetensors"],
                "text_encoders": [root / "text_encoders" / "encoder.safetensors"],
                "vaes": [root / "vae" / "image_vae.safetensors"],
            }
            for files in expected.values():
                for path in files:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"weights")
            (root / "diffusion_models" / "ignore.txt").write_text("not a model", encoding="utf-8")
            result = scan_model_directory(root)
            for category, files in expected.items():
                self.assertEqual([item["name"] for item in result[category]], [files[0].name])

    def test_scans_non_safetensors_extensions(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            files = {
                "diffusion_models": ("base.pt", "checkpoint"),
                "upscale_models": ("upscaler.pth", "upscaler"),
                "model_patches": ("control.gguf", "controlnet"),
            }
            for directory, (name, content) in files.items():
                path = root / directory / name
                path.parent.mkdir(parents=True)
                path.write_bytes(content.encode("ascii"))
            result = scan_model_directory(root)
            self.assertEqual(
                [item["name"] for item in result["checkpoints"]],
                ["base.pt"],
            )
            self.assertEqual(
                [item["name"] for item in result["upscalers"]],
                ["upscaler.pth"],
            )
            self.assertEqual(
                [item["name"] for item in result["controlnet"]],
                ["control.gguf"],
            )

    def test_probe_gpus_stops_after_first_missing_device(self) -> None:
        from webui.models.models import ModelInspector

        inspector = ModelInspector(MemorySettings({"models_dir": "", "tela_path": "", "offline": True}))
        probed: list[int] = []

        def fake_doctor(tela, settings, device_index=None):
            probed.append(int(device_index or 0))
            return {
                "gpu": {
                    "ok": int(device_index or 0) == 0,
                    "name": "GPU-0",
                    "vram_total_mb": 8192,
                    "vram_free_mb": 4096,
                }
            }

        with patch("webui.models.models.run_doctor_json", side_effect=fake_doctor):
            devices = inspector._probe_gpus(
                Path("tela.exe"),
                {"models_dir": "", "output_dir": "", "offline": True},
                {"gpu": {"ok": True, "name": "GPU-0", "vram_total_mb": 8192, "vram_free_mb": 4096}},
            )
        self.assertEqual(len(devices), 1)
        self.assertEqual(probed, [1])

        probed.clear()

        def two_gpu_doctor(tela, settings, device_index=None):
            probed.append(int(device_index or 0))
            index = int(device_index or 0)
            return {
                "gpu": {
                    "ok": index in {0, 1},
                    "name": f"GPU-{index}",
                    "vram_total_mb": 8192,
                    "vram_free_mb": 4096,
                }
            }

        with patch("webui.models.models.run_doctor_json", side_effect=two_gpu_doctor):
            devices = inspector._probe_gpus(
                Path("tela.exe"),
                {"models_dir": "", "output_dir": "", "offline": True},
                {"gpu": {"ok": True, "name": "GPU-0", "vram_total_mb": 8192, "vram_free_mb": 4096}},
            )
        self.assertEqual([entry["index"] for entry in devices], [0, 1])
        self.assertEqual(probed, [1, 2])

    def test_missing_encoder_blocks_readiness(self) -> None:
        models = {
            "checkpoints": [
                {
                    "valid": True,
                    "path": "base.safetensors",
                    "compatible_modes": ["t2va", "fl2va", "ref2va", "image"],
                }
            ],
            "text_encoders": [],
            "vaes": [
                {"valid": True, "kind": "image"},
                {"valid": True, "kind": "video"},
                {"valid": True, "kind": "audio"},
            ],
            "upscalers": [],
        }
        readiness = compute_model_readiness(models)
        self.assertFalse(readiness["t2va"]["ready"])
        self.assertTrue(any("文本编码器" in reason for reason in readiness["t2va"]["reasons"]))



class TelaCapabilitiesTests(unittest.TestCase):
    def test_parse_version_and_compare(self) -> None:
        self.assertEqual(parse_version("sfumato tela v0.5.25"), (0, 5, 25))
        self.assertEqual(parse_version("0.5.21-beta"), (0, 5, 21))
        self.assertIsNone(parse_version("unknown"))
        self.assertTrue(version_at_least("0.5.21", "0.5.21"))
        self.assertFalse(version_at_least("0.5.20", "0.5.21"))
        self.assertTrue(version_at_least(None, "0.5.21"))

    def test_derive_capabilities_probed_uses_flags(self) -> None:
        caps = derive_capabilities(
            {"probed": True, "flags": ["--guidance", "--metadata"], "version": ""},
            {"tela_version": "0.5.21"},
        )
        self.assertTrue(caps["semantic"]["guidance"])
        self.assertTrue(caps["semantic"]["metadata"])
        self.assertFalse(caps["semantic"]["slg"])
        self.assertFalse(caps["semantic"]["video_codec_nvenc"])

    def test_derive_capabilities_version_gate_on_old_engine(self) -> None:
        caps = derive_capabilities(
            {"probed": True, "flags": ["--guidance", "--video-codec"], "version": ""},
            {"tela_version": "0.5.20"},
        )
        self.assertFalse(caps["semantic"]["guidance"])
        self.assertFalse(caps["semantic"]["video_codec_nvenc"])

    def test_derive_capabilities_probe_failed_falls_back_to_version(self) -> None:
        old = derive_capabilities(
            {"probed": False, "flags": [], "version": ""},
            {"tela_version": "0.5.20"},
        )
        self.assertFalse(old["semantic"]["guidance"])
        self.assertFalse(old["semantic"]["video_codec_nvenc"])
        self.assertTrue(old["semantic"]["pins"])
        new = derive_capabilities(
            {"probed": False, "flags": []}, {"tela_version": "0.5.25"}
        )
        self.assertTrue(new["semantic"]["guidance"])
        self.assertTrue(new["semantic"]["video_codec_nvenc"])
        unknown = derive_capabilities({"probed": False, "flags": []}, {})
        self.assertTrue(unknown["semantic"]["guidance"])

    def test_supports_flag_respects_version_when_probe_failed(self) -> None:
        self.assertFalse(
            supports_flag({"probed": False, "flags": [], "version": "0.5.20"}, "--guidance")
        )
        self.assertTrue(
            supports_flag({"probed": False, "flags": [], "version": "0.5.25"}, "--guidance")
        )
        self.assertFalse(supports_flag({"probed": True, "flags": ["--crf"]}, "--guidance"))
        self.assertTrue(supports_capability({"semantic": {"guidance": False}}, "guidance") is False)
        self.assertTrue(supports_capability({"semantic": {"guidance": True}}, "guidance"))



class TelaPullTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / "bin").mkdir()
        self.exe = self.root / "bin" / "tela.exe"
        self.exe.write_bytes(b"fake")
        presets = self.root / "presets"
        presets.mkdir()
        (presets / "recipes.json").write_text(
            json.dumps(
                {
                    "recipes": {
                        "demo": {
                            "description": "demo recipe",
                            "license": {"name": "Demo License", "url": "https://example/license"},
                            "components": [
                                {
                                    "name": "dit",
                                    "default": "int8",
                                    "auto": {"ada": "w4a8"},
                                    "variants": [
                                        {
                                            "format": "int8",
                                            "repo": "o/r",
                                            "path": "a.safetensors",
                                            "dest": "diffusion_models/a.safetensors",
                                            "bytes": 100,
                                            "sha256": "a" * 64,
                                        },
                                        {
                                            "format": "w4a8",
                                            "repo": "o/r",
                                            "path": "b.safetensors",
                                            "dest": "diffusion_models/b.safetensors",
                                            "bytes": 50,
                                            "sha256": "b" * 64,
                                        },
                                    ],
                                }
                            ],
                        }
                    }
                }
            ),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def test_list_recipes_reads_presets(self) -> None:
        info = tela_pull.list_recipes(str(self.exe))
        self.assertTrue(info["ok"])
        self.assertEqual([item["name"] for item in info["recipes"]], ["demo"])
        recipe = info["recipes"][0]
        self.assertEqual(recipe["license"]["name"], "Demo License")
        self.assertEqual(recipe["components"][0]["variants"][1]["format"], "w4a8")

    def test_plan_pull_uses_arch_pack_when_auto(self) -> None:
        recipe = tela_pull.list_recipes(str(self.exe))["recipes"][0]
        auto = tela_pull.plan_pull(recipe, "auto", cc=89)
        self.assertEqual(auto[0]["format"], "w4a8")
        self.assertEqual(auto[0]["bytes"], 50)
        default = tela_pull.plan_pull(recipe, "off", cc=89)
        self.assertEqual(default[0]["format"], "int8")
        self.assertEqual(tela_pull.arch_class(120), "blackwell")
        self.assertEqual(tela_pull.arch_class(121), "blackwell")
        self.assertEqual(tela_pull.arch_class(86), "ampere")
        self.assertEqual(tela_pull.arch_class(75), "turing")
        self.assertEqual(tela_pull.arch_class(0), "")

    def test_list_recipes_reports_missing_presets(self) -> None:
        info = tela_pull.list_recipes(str(self.root / "nope" / "bin" / "missing.exe"))
        self.assertFalse(info["ok"])
        self.assertTrue(info["error"])

    def test_heavy_bf16_variant_is_hidden_and_never_planned(self) -> None:
        """40g 档（BF16 / >32GB）必须在配方展示与下载计划中都被排除。"""
        presets = self.root / "presets" / "recipes.json"
        doc = json.loads(presets.read_text(encoding="utf-8"))
        doc["recipes"]["demo"]["components"][0]["variants"].extend([
            {
                "format": "bf16", "repo": "o/r", "path": "heavy.safetensors",
                "dest": "diffusion_models/heavy.safetensors", "bytes": 40 * 1024**3,
                "sha256": "c" * 64,
            },
            {
                "format": "huge", "repo": "o/r", "path": "huge.safetensors",
                "dest": "diffusion_models/huge.safetensors", "bytes": 36 * 1024**3,
                "sha256": "d" * 64,
            },
        ])
        presets.write_text(json.dumps(doc), encoding="utf-8")
        info = tela_pull.list_recipes(str(self.exe))
        recipe = info["recipes"][0]
        formats = [item["format"] for item in recipe["components"][0]["variants"]]
        self.assertEqual(formats, ["int8", "w4a8"])  # 未变异：仍拒绝 bf16 与 >32GB
        self.assertEqual(set(recipe["components"][0]["hidden_formats"]), {"bf16", "huge"})
        plan = tela_pull.plan_pull(recipe, "off", cc=89, quant={"dit": "bf16"})
        self.assertEqual(plan[0]["format"], "int8")  # 即便 quant 指定 bf16 也回落

    def test_recipe_component_purpose_and_local_status(self) -> None:
        """每个组件带用途说明，本地已有文件被标记 installed。"""
        models = self.root / "models"
        (models / "diffusion_models").mkdir(parents=True)
        (models / "diffusion_models" / "a.safetensors").write_bytes(b"weights")
        info = tela_pull.list_recipes(str(self.exe), models_dir=str(models))
        comp = info["recipes"][0]["components"][0]
        self.assertIn("主模型", comp["purpose"])
        self.assertTrue(comp["variants"][0]["installed"])
        self.assertFalse(comp["variants"][1]["installed"])

    def test_scan_local_and_project_status(self) -> None:
        """本地文件按角色归类，项目模型按文件名匹配安装状态。"""
        models = self.root / "models"
        (models / "text_encoders").mkdir(parents=True)
        (models / "text_encoders" / "qwen3vl_32b_minimax_h3_int8.safetensors").write_bytes(b"x")
        local = tela_pull.scan_local_models(str(models))
        self.assertEqual(len(local), 1)
        self.assertEqual(local[0]["role"], "文本编码器")
        project = tela_pull.project_model_status(local)
        self.assertTrue(any(item["key"] == "h3-fl2va-int8" and not item["installed"] for item in project))
        self.assertTrue(all(item["purpose"] and item["source"] for item in project))

    def test_quant_bf16_is_rejected_by_start_pull(self) -> None:
        """即使绕过前端，命令行指定的 bf16 也必须被拒绝。"""
        with patch.object(tela_pull, "list_recipes", return_value={
            "ok": True,
            "recipes": [{"name": "demo", "components": [{"name": "dit", "default": "int8", "auto": {}, "variants": [
                {"format": "int8", "dest": "diffusion_models/a.safetensors", "bytes": 100},
            ]}]}],
        }):
            with self.assertRaises(RuntimeError) as ctx:
                tela_pull.start_pull({"recipe": "demo", "quant": {"dit": "bf16"}}, str(self.exe), str(self.root))
        self.assertIn("40g", str(ctx.exception))
