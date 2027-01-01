from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.engine import tela_pull
from webui.engine.tela_caps import (
    derive_capabilities,
    parse_version,
    supports_capability,
    supports_flag,
    version_at_least,
)
from webui.models.model_files import compute_model_readiness
from webui.models.models import scan_model_directory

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

    def test_doctor_entries_with_basename_resolve_against_models_dir(self) -> None:
        """doctor 只返回基名时不能按相对路径读取，也不能把超分权重重复归入主模型。"""
        import struct

        from webui.models.models import merge_doctor_models, scan_and_validate_models

        header = json.dumps(
            {"w": {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}},
            separators=(",", ":"),
        ).encode("utf-8")
        weights = struct.pack("<Q", len(header)) + header + b"\0" * 4
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "diffusion_models").mkdir()
            (root / "upscale_models").mkdir()
            (root / "upscale_models" / "relayvsr_x2_lightx2v_int8_convrot.safetensors").write_bytes(weights)
            doctor = {
                "models": {
                    "checkpoints": [
                        {"name": "relayvsr_x2_lightx2v_int8_convrot.safetensors", "upscaler": True},
                        {"name": "missing.safetensors"},
                    ]
                }
            }
            scanned = merge_doctor_models(scan_model_directory(root), doctor, root)
            validated = scan_and_validate_models(root, scanned=scanned)
            self.assertEqual(validated["invalid_models"], [])
            self.assertEqual(
                [item["name"] for item in validated["models"]["upscalers"]],
                ["relayvsr_x2_lightx2v_int8_convrot.safetensors"],
            )
            self.assertEqual(validated["models"]["checkpoints"], [])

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
        # Tela 0.5.26 中已注册但未出现在 --help 里的 H3 族参数：已知版本 >=0.5.26 放行，未知版本与旧版拒绝
        self.assertTrue(supports_flag({"probed": True, "version": "0.5.26", "flags": ["--crf"]}, "--decode"))
        self.assertTrue(supports_flag({"probed": True, "version": "0.5.26", "flags": ["--crf"]}, "--resume-step"))
        self.assertFalse(supports_flag({"probed": True, "version": "0.5.25", "flags": ["--crf"]}, "--decode"))
        self.assertFalse(supports_flag({"probed": True, "version": "", "flags": ["--crf"]}, "--decode"))
        derived = derive_capabilities({"probed": True, "version": "0.5.26", "flags": ["--crf"]}, {})
        self.assertTrue(derived["semantic"]["resume_step"])
        self.assertTrue(derived["semantic"]["spark_topk"])
        self.assertTrue(supports_flag(derived, "--video-vae-decode"))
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

    @staticmethod
    def _valid_safetensors(size: int) -> bytes:
        """构造一个大小精确、头部合法的 safetensors 文件，用于完整性测试。"""
        import struct
        header = json.dumps(
            {"__metadata__": {}, "w": {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}},
            separators=(",", ":"),
        ).encode("utf-8")
        payload = b"\0" * 4
        padding = size - 8 - len(header) - len(payload)
        if padding < 0:
            raise ValueError("size too small")
        header += b" " * padding
        return struct.pack("<Q", len(header)) + header + payload

    def test_recipe_component_purpose_and_local_status(self) -> None:
        """每个组件带用途说明，完整且体积匹配的本地文件被标记 installed。"""
        models = self.root / "models"
        (models / "diffusion_models").mkdir(parents=True)
        (models / "diffusion_models" / "a.safetensors").write_bytes(self._valid_safetensors(100))
        info = tela_pull.list_recipes(str(self.exe), models_dir=str(models))
        comp = info["recipes"][0]["components"][0]
        self.assertIn("主模型", comp["purpose"])
        self.assertTrue(comp["variants"][0]["installed"])
        self.assertFalse(comp["variants"][1]["installed"])
        # 半下载/截断文件不能算已安装
        (models / "diffusion_models" / "a.safetensors").write_bytes(b"weights")
        comp = tela_pull.list_recipes(str(self.exe), models_dir=str(models))["recipes"][0]["components"][0]
        self.assertFalse(comp["variants"][0]["installed"])

    def test_blackwell_auto_uses_low_vram_pack(self) -> None:
        """RTX 50 系（cc=120）自动档应沿用 w4a8，不回落到大体积 int8。"""
        recipe = tela_pull.list_recipes(str(self.exe))["recipes"][0]
        plan = tela_pull.plan_pull(recipe, "auto", cc=120)
        self.assertEqual(plan[0]["format"], "w4a8")
        self.assertEqual(recipe["components"][0]["auto"]["blackwell"], "w4a8")

    def test_scan_local_and_project_status(self) -> None:
        """本地文件按角色归类，项目模型按目录+文件名+完整性判定安装状态。"""
        models = self.root / "models"
        (models / "text_encoders").mkdir(parents=True)
        (models / "text_encoders" / "qwen3vl_32b_minimax_h3_int8.safetensors").write_bytes(b"x")
        local = tela_pull.scan_local_models(str(models))
        self.assertEqual(len(local), 1)
        self.assertEqual(local[0]["role"], "文本编码器")
        self.assertFalse(local[0]["valid"])
        project = tela_pull.project_model_status(local)
        self.assertTrue(any(item["key"] == "h3-fl2va-int8" and not item["installed"] for item in project))
        self.assertTrue(any(item["key"] == "text-32b-int8" and item["incomplete"] and not item["installed"] for item in project))
        self.assertTrue(all(item["purpose"] and item["source"] for item in project))

    def test_project_status_does_not_confuse_int4_or_lora_with_int8_dit(self) -> None:
        """INT4 主模型、8 步 LoRA、RelayVSR 的 lightx2v 不能误报成 INT8 主模型或 turbo LoRA。"""
        local = [
            {"name": "minimax-h3-fl2va-int4.safetensors", "relative": "diffusion_models/minimax-h3-fl2va-int4.safetensors", "valid": True},
            {"name": "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors", "relative": "loras/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors", "valid": True},
            {"name": "relayvsr_x2_lightx2v_int8_convrot.safetensors", "relative": "upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors", "valid": True},
            {"name": "minimax_h3_image_pruned_int8_convrot.safetensors", "relative": "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors", "valid": False},
        ]
        status = {item["key"]: item for item in tela_pull.project_model_status(local)}
        self.assertFalse(status["h3-fl2va-int8"]["installed"])
        self.assertTrue(status["h3-fl2va-int4"]["installed"])
        self.assertTrue(status["turbo-lora"]["installed"])
        self.assertTrue(status["upscaler"]["installed"])
        self.assertEqual(status["upscaler"]["missing_companions"], ["RelayVSR x2 Flash VAE"])
        # 配齐 x2 的 Flash VAE 后不再要求未安装的 x4 配套 VAE
        local_with_vae = [*local, {
            "name": "relayvsr_flash_vae_x2_fp32.safetensors",
            "relative": "vae/relayvsr_flash_vae_x2_fp32.safetensors",
            "valid": True,
        }]
        status2 = {item["key"]: item for item in tela_pull.project_model_status(local_with_vae)}
        self.assertEqual(status2["upscaler"]["missing_companions"], [])
        self.assertFalse(status["h3-image-int8"]["installed"])
        self.assertTrue(status["h3-image-int8"]["incomplete"])

    def test_required_files_status_uses_hf_mirror_and_reports_download_job(self) -> None:
        """单页清单按真实大小+头部判定已安装，并关联 ModelDownloadManager 任务状态。"""
        from webui.models.model_downloads import ModelDownloadManager

        models = self.root / "models"
        settings = MemorySettings({"models_dir": str(models), "hf_endpoint": "https://hf-mirror.com/"})
        mgr = ModelDownloadManager(settings, self.root / "downloads.json")
        try:
            status = tela_pull.required_files_status(settings.snapshot(), mgr)
            self.assertTrue(status["ok"])
            self.assertEqual(status["installed"], 0)
            self.assertEqual(status["total"], len(tela_pull.PROJECT_FILE_REQUIREMENTS))
            self.assertEqual(status["remaining_bytes"], sum(i["size"] for i in status["items"]))
            self.assertTrue(all(i["url"].startswith("https://hf-mirror.com/") for i in status["items"]))

            entry = tela_pull.PROJECT_FILE_REQUIREMENTS[0]
            # 残缺同名文件不算已安装
            bad = models / entry["dest"]
            bad.parent.mkdir(parents=True, exist_ok=True)
            bad.write_bytes(b"broken")
            status = tela_pull.required_files_status(settings.snapshot(), mgr)
            self.assertFalse(status["items"][0]["installed"])

            # resume_existing=True 会把残缺目标挪进 .part 以便续传
            with patch.object(mgr, "_run", return_value=None):
                job = mgr.start({
                    "category": entry["category"],
                    "url": "https://hf-mirror.com/x/y/resolve/main/z.safetensors",
                    "filename": bad.name,
                    "expected_bytes": entry["size"],
                    "resume_existing": True,
                })
                self.assertFalse(bad.exists())
                self.assertTrue(Path(job["part_path"]).is_file())
                mgr.cancel(job["id"])
                after = mgr.list()["downloads"]
                target_job = [j for j in after if j["id"] == job["id"]][0]
                self.assertEqual(target_job["status"], "canceled")
        finally:
            mgr.shutdown()

    def test_invalid_download_removes_part_file_instead_of_resuming_it(self) -> None:
        from webui.models.model_downloads import ModelDownloadManager

        class FakeResponse:
            status = 200

            def __init__(self, body: bytes) -> None:
                self.body = body
                self.sent = False
                self.headers = {"Content-Length": str(len(body))}

            def geturl(self) -> str:
                return "https://example.com/model.safetensors"

            def read(self, _size: int = -1) -> bytes:
                if self.sent:
                    return b""
                self.sent = True
                return self.body

            def __enter__(self):
                return self

            def __exit__(self, *_args) -> None:
                return None

        models = self.root / "models"
        target = models / "diffusion_models" / "bad.safetensors"
        target.parent.mkdir(parents=True, exist_ok=True)
        settings = MemorySettings({"models_dir": str(models)})
        mgr = ModelDownloadManager(settings, self.root / "downloads.json")
        body = b"broken model payload"
        job_id = "bad-checksum"
        part_path = target.with_name(f".{target.name}.part")
        job = {
            "id": job_id,
            "url": "https://example.com/model.safetensors",
            "expected_bytes": len(body),
            "sha256": "0" * 64,
            "category": "checkpoints",
            "filename": target.name,
            "directory": str(target.parent),
            "target_path": str(target),
            "part_path": str(part_path),
            "status": "queued",
            "progress": 0.0,
            "bytes_received": 0,
            "total_bytes": 0,
            "speed_bps": 0,
            "eta_s": 0,
            "error": "",
            "created_at": "2026-01-01T00:00:00+00:00",
            "started_at": "",
            "finished_at": "",
            "cancel_requested": False,
        }
        mgr.downloads[job_id] = job
        try:
            with patch(
                "webui.models.model_downloads.urllib.request.urlopen",
                return_value=FakeResponse(body),
            ):
                mgr._run(job_id)
            failed = mgr.public(mgr.downloads[job_id])
            self.assertEqual(failed["status"], "failed")
            self.assertFalse(part_path.exists())
            self.assertIn("SHA-256", failed["error"])
            self.assertIn("重新下载", failed["error"])
            self.assertNotIn("断点续传", failed["error"])
        finally:
            mgr.shutdown()

    def test_optional_catalog_and_single_vs_all_download_scope(self) -> None:
        """可选清单单独返回并可按 key 下载；一键全部下载只下必需缺失项，不带可选扩展。"""
        import types

        from webui.server import App

        models = self.root / "models_opt"
        models.mkdir(parents=True)
        calls = []

        class FakeDownloads:
            def list(self):
                return {"downloads": []}

            def start(self, payload):
                calls.append(payload)
                return {"id": "j1", **payload}

        fake = types.SimpleNamespace(
            settings=MemorySettings({"models_dir": str(models), "hf_endpoint": "https://hf-mirror.com"}),
            downloads=FakeDownloads(),
        )
        fake.model_requirements_info = lambda: tela_pull.required_files_status(
            fake.settings.snapshot(), fake.downloads
        )

        status = fake.model_requirements_info()
        self.assertEqual(len(status["optional"]), len(tela_pull.EXTRA_FILE_REQUIREMENTS))
        # 全部未装时，一键全下只下必需清单数量，不含可选 9 项
        res_all = App.start_required_models(fake, None)
        self.assertEqual(res_all["count"], len(tela_pull.PROJECT_FILE_REQUIREMENTS))
        self.assertEqual(len(calls), len(tela_pull.PROJECT_FILE_REQUIREMENTS))

        calls.clear()
        opt_key = status["optional"][0]["key"]
        App.start_required_models(fake, [opt_key])
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["url"], status["optional"][0]["url"])
        with self.assertRaises(Exception):
            App.start_required_models(fake, ["not-a-real-key"])

    def test_extra_models_listing_and_trash_delete(self) -> None:
        """清单外功能模型（DWD/RefMod/LoRA）受保护拒绝删除；孤立目录或损坏文件可移入回收站。"""
        models = self.root / "models_extra"
        (models / "loras").mkdir(parents=True)
        (models / "diffusion_models").mkdir(parents=True)
        (models / "refmods").mkdir(parents=True)
        (models / "misc").mkdir(parents=True)
        protected_lora = models / "loras" / "pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors"
        protected_lora.write_bytes(self._valid_safetensors(1024))
        style_lora = models / "loras" / "my_style.safetensors"
        style_lora.write_bytes(self._valid_safetensors(1024))
        refmod = models / "refmods" / "hero.safetensors"
        refmod.write_bytes(self._valid_safetensors(1024))
        orphan = models / "misc" / "orphan.safetensors"
        orphan.write_bytes(self._valid_safetensors(1024))
        broken = models / "diffusion_models" / "broken_manual.safetensors"
        broken.write_bytes(b"broken")

        entry = tela_pull.PROJECT_FILE_REQUIREMENTS[0]
        required_file = models / entry["dest"]
        required_file.write_bytes(b"partial")

        status = tela_pull.required_files_status({"models_dir": str(models), "hf_endpoint": "https://hf-mirror.com"})
        first_item = status["items"][0]
        self.assertTrue(first_item["target_dir"].endswith("diffusion_models"))
        self.assertTrue(first_item["target_path"].endswith(first_item["filename"]))
        self.assertIn("hf-mirror.com", first_item["page_url"])
        self.assertIn("/blob/main/", first_item["page_url"])
        extras = {item["relative"]: item for item in status["extra"]}
        self.assertNotIn(entry["dest"].lower(), extras)

        for protected in (protected_lora, style_lora, refmod):
            rel = protected.relative_to(models).as_posix()
            self.assertIn(rel.lower(), {k for k in extras})
            item = next(i for i in extras.values() if i["relative"] == rel.lower())
            self.assertFalse(item["deletable"], rel)
            with self.assertRaises(ValueError):
                tela_pull.delete_extra_model(str(models), rel)
            self.assertTrue(protected.exists())

        # 必需清单内文件与越界路径拒绝
        with self.assertRaises(ValueError):
            tela_pull.delete_extra_model(str(models), entry["dest"])
        with self.assertRaises(ValueError):
            tela_pull.delete_extra_model(str(models), "../outside.safetensors")

        # 标准目录内的残缺文件也不在这里删除（应走下载覆盖修复）
        broken_rel = broken.relative_to(models).as_posix()
        self.assertFalse(next(i for i in status["extra"] if i["relative"] == broken_rel.lower())["deletable"])
        with self.assertRaises(ValueError):
            tela_pull.delete_extra_model(str(models), broken_rel)

        # 只有完全不被项目与引擎检索的非标准目录孤立文件可真实移入回收站
        rel = orphan.relative_to(models).as_posix()
        result = tela_pull.delete_extra_model(str(models), rel)
        self.assertEqual(result["deleted"], orphan.name)
        self.assertFalse(orphan.exists())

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
