from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.core import ApiError
from webui.server import (
    App,
    DramaProjectStore,
    DramaSeriesStore,
    precheck_render_payload,
    precheck_upscale_payload,
)
from webui.workspaces.canvas import CanvasProjectStore, normalize_canvas_project


class CanvasProjectTests(unittest.TestCase):
    def test_job_display_titles_use_project_and_card_names(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            store.create(
                {
                    "title": "《虞美人》短片",
                    "nodes": [
                        {
                            "id": "group-3",
                            "type": "group",
                            "title": "03｜背飞双燕帖云寒",
                            "group_members": ["image-3", "video-3"],
                        },
                        {
                            "id": "image-3",
                            "type": "image",
                            "title": "03｜关键帧",
                            "job_id": "job-image-3",
                        },
                        {
                            "id": "video-3",
                            "type": "video",
                            "title": "03｜视频 · 5秒",
                            "job_id": "job-video-3",
                            "asset": {"source_job_id": "job-video-3"},
                        },
                    ],
                }
            )
            self.assertEqual(
                store.job_display_titles(),
                {
                    "job-image-3": "第 3 镜「背飞双燕帖云寒」 · 关键帧 · 《虞美人》短片",
                    "job-video-3": "第 3 镜「背飞双燕帖云寒」 · 视频 · 《虞美人》短片",
                },
            )

    def test_project_update_rejects_stale_revision(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            created = store.create({"title": "画布"})
            self.assertEqual(created["rev"], 1)
            updated = store.update(created["id"], {**created, "title": "画布 A"})
            self.assertEqual(updated["rev"], 2)
            with self.assertRaises(ApiError) as error:
                store.update(created["id"], {**created, "title": "旧窗口覆盖"})
            self.assertEqual(error.exception.status, 409)
            self.assertEqual(store.get(created["id"])["title"], "画布 A")

    def test_project_store_round_trip_keeps_nodes_edges_and_viewport(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            created = store.create(
                {
                    "title": "雨夜分镜探索",
                    "viewport": {"x": 120, "y": -40, "zoom": 0.8},
                    "nodes": [
                        {
                            "id": "node-a",
                            "type": "text",
                            "x": 10,
                            "y": 20,
                            "width": 320,
                            "height": 180,
                            "text": "雨夜中的咖啡馆",
                        },
                        {
                            "id": "node-b",
                            "type": "image",
                            "x": 420,
                            "y": 20,
                            "width": 360,
                            "height": 400,
                            "asset": {
                                "kind": "job",
                                "media": "image",
                                "url": "/api/jobs/job-1/output",
                                "name": "cafe.png",
                                "source_job_id": "job-1",
                            },
                            "job_id": "job-1",
                            "job_status": "completed",
                        },
                        {
                            "id": "node-c",
                            "type": "video",
                            "x": 800,
                            "y": 20,
                            "options": {
                                "aspect": "9:16",
                                "seconds": 8,
                                "video_mode": "fl2va",
                                "checkpoint": "C:/models/fl2va-int8.safetensors",
                                "steps": "8",
                            },
                        },
                    ],
                    "edges": [{"from": "node-a", "to": "node-b"}],
                }
            )

            self.assertEqual(created["title"], "雨夜分镜探索")
            self.assertEqual(created["viewport"]["zoom"], 0.8)
            self.assertEqual([item["type"] for item in created["nodes"]], ["text", "image", "video"])
            video = created["nodes"][2]
            self.assertEqual(video["options"]["checkpoint"], "C:/models/fl2va-int8.safetensors")
            self.assertEqual(video["options"]["steps"], "8")
            self.assertEqual(video["options"]["video_mode"], "fl2va")
            self.assertEqual(created["edges"][0]["from"], "node-a")
            self.assertEqual(created["edges"][0]["to"], "node-b")
            self.assertEqual(created["nodes"][1]["asset"]["url"], "/api/jobs/job-1/output")

            loaded = store.get(created["id"])
            loaded["title"] = "雨夜分镜探索 2"
            updated = store.update(created["id"], loaded)
            self.assertEqual(updated["title"], "雨夜分镜探索 2")
            self.assertEqual(updated["created_at"], created["created_at"])
            self.assertEqual([item["title"] for item in store.list()], ["雨夜分镜探索 2"])
            self.assertTrue(store.delete(created["id"])["ok"])
            self.assertEqual(store.list(), [])

    def test_normalize_drops_invalid_edges_nodes_and_unsafe_urls(self) -> None:
        project = normalize_canvas_project(
            {
                "title": "",
                "viewport": {"x": "bad", "y": 0, "zoom": 99},
                "nodes": [
                    {"id": "a", "type": "image", "asset": {"media": "image", "url": "javascript:alert(1)"}},
                    {"id": "b", "type": "video", "asset": {"media": "image", "url": "/api/uploads/pic.png"}},
                    {"id": "c", "type": "audio"},
                    "not-a-node",
                    {"id": "a", "type": "text", "x": float("inf")},
                ],
                "edges": [
                    {"from": "a", "to": "b"},
                    {"from": "a", "to": "a"},
                    {"from": "a", "to": "missing"},
                    {"from": "a", "to": "b"},
                ],
            }
        )

        self.assertEqual(project["title"], "未命名画布")
        self.assertEqual(project["viewport"]["zoom"], 4.0)
        # 非法步数回退为空（自动），未知选项不落盘
        self.assertEqual(project["nodes"][0]["options"]["steps"], "")
        self.assertEqual(project["nodes"][0]["options"]["checkpoint"], "")
        self.assertEqual(len(project["nodes"]), 3)
        self.assertEqual(len({node["id"] for node in project["nodes"]}), 3)
        # javascript: 链接被清掉；视频节点上的图片素材被清掉。
        self.assertEqual(project["nodes"][0]["asset"]["url"], "")
        self.assertEqual(project["nodes"][1]["asset"]["url"], "")
        self.assertEqual(project["nodes"][2]["x"], 0)
        self.assertEqual(len(project["edges"]), 1)
        self.assertEqual(project["edges"][0]["from"], "a")
        self.assertEqual(project["edges"][0]["to"], "b")

    def test_normalize_groups_keeps_valid_members_and_group_input_edges(self) -> None:
        project = normalize_canvas_project(
            {
                "title": "分组测试",
                "nodes": [
                    {"id": "a", "type": "text", "x": 10, "y": 20},
                    {"id": "b", "type": "image", "x": 360, "y": 20},
                    {
                        "id": "g1",
                        "type": "group",
                        "title": "第一组",
                        "group_members": ["a", "b", "missing", "a", "g1"],
                    },
                    {"id": "g2", "type": "group", "group_members": ["missing", "g1"]},
                    {"id": "g3", "type": "group", "group_members": ["g1", "g3"]},
                ],
                "edges": [
                    {"from": "a", "to": "b"},
                    {"from": "a", "to": "g1"},
                    {"from": "g1", "to": "b"},
                ],
            }
        )

        ids = [node["id"] for node in project["nodes"]]
        self.assertEqual(ids, ["a", "b", "g1"])
        group = project["nodes"][2]
        self.assertEqual(group["type"], "group")
        self.assertEqual(group["group_members"], ["a", "b"])
        # 成员全失效的分组、只包住分组的分组都应被丢掉；分组作输入连线保留，作目标连线丢弃。
        self.assertEqual(
            [(edge["from"], edge["to"]) for edge in project["edges"]],
            [("a", "b"), ("g1", "b")],
        )

    def test_normalize_preserves_gen_mode_megapixels_and_ref_order(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            created = store.create(
                {
                    "title": "导入导出往返",
                    "nodes": [
                        {"id": "img-a", "type": "image", "asset": {"media": "image", "url": "/api/uploads/a.png"}},
                        {"id": "img-b", "type": "image", "asset": {"media": "image", "url": "/api/uploads/b.png"}},
                        {
                            "id": "vid-1",
                            "type": "video",
                            "options": {
                                "gen_mode": "ref2va",
                                "megapixels": "1.5",
                                "ref_order": ["img-b", "img-a", "missing", "img-b"],
                                "aspect": "16:9",
                                "seconds": 5,
                            },
                        },
                        {
                            "id": "img-2",
                            "type": "image",
                            "options": {"gen_mode": "ref2va", "megapixels": "8"},
                        },
                    ],
                    "edges": [
                        {"from": "img-a", "to": "vid-1"},
                        {"from": "img-b", "to": "vid-1"},
                    ],
                }
            )
            video = next(node for node in created["nodes"] if node["id"] == "vid-1")
            self.assertEqual(video["options"]["gen_mode"], "ref2va")
            self.assertEqual(video["options"]["megapixels"], "1.5")
            self.assertEqual(video["options"]["ref_order"], ["img-b", "img-a"])
            image = next(node for node in created["nodes"] if node["id"] == "img-2")
            self.assertEqual(image["options"]["gen_mode"], "")
            self.assertEqual(image["options"]["megapixels"], "8")

            # 导出 JSON 再作为新项目保存（模拟导入），关键字段与连线不丢失。
            imported = store.create({**created, "id": ""})
            self.assertNotEqual(imported["id"], created["id"])
            imported_video = next(node for node in imported["nodes"] if node["id"] == "vid-1")
            self.assertEqual(imported_video["options"]["gen_mode"], "ref2va")
            self.assertEqual(imported_video["options"]["megapixels"], "1.5")
            self.assertEqual(imported_video["options"]["ref_order"], ["img-b", "img-a"])
            self.assertEqual(
                [(edge["from"], edge["to"]) for edge in imported["edges"]],
                [("img-a", "vid-1"), ("img-b", "vid-1")],
            )

            # 非法选项回退为安全默认值。
            invalid = normalize_canvas_project(
                {
                    "nodes": [
                        {
                            "id": "v",
                            "type": "video",
                            "options": {"gen_mode": "bogus", "megapixels": "999", "ref_order": ["nope"]},
                        }
                    ]
                }
            )
            self.assertEqual(invalid["nodes"][0]["options"]["gen_mode"], "")
            self.assertEqual(invalid["nodes"][0]["options"]["megapixels"], "1")
            self.assertEqual(invalid["nodes"][0]["options"]["ref_order"], [])

    def test_normalize_preserves_preview_refine_and_auto_upscale_flags(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            created = store.create(
                {
                    "title": "画布视频后处理选项",
                    "nodes": [
                        {
                            "id": "vid-flags",
                            "type": "video",
                            "options": {
                                "aspect": "16:9",
                                "preview_refine": True,
                                "auto_upscale": True,
                            },
                            "auto_upscale_spawned": True,
                        },
                        {
                            "id": "img-flags",
                            "type": "image",
                            "options": {"preview_refine": True, "auto_upscale": "yes"},
                            "auto_upscale_spawned": True,
                        },
                    ],
                }
            )
            video = next(node for node in created["nodes"] if node["id"] == "vid-flags")
            self.assertTrue(video["options"]["preview_refine"])
            self.assertTrue(video["options"]["auto_upscale"])
            self.assertTrue(video["auto_upscale_spawned"])

            # 模拟自动保存回填：读取后原样再次保存，两个开关与已派生标记都不能丢。
            loaded = store.get(created["id"])
            updated = store.update(created["id"], loaded)
            reloaded = next(node for node in updated["nodes"] if node["id"] == "vid-flags")
            self.assertTrue(reloaded["options"]["preview_refine"])
            self.assertTrue(reloaded["options"]["auto_upscale"])
            self.assertTrue(reloaded["auto_upscale_spawned"])

            # 图片节点与非布尔值一律回退为关闭。
            image = next(node for node in updated["nodes"] if node["id"] == "img-flags")
            self.assertFalse(image["options"]["preview_refine"])
            self.assertFalse(image["options"]["auto_upscale"])
            self.assertNotIn("auto_upscale_spawned", image)
            self.assertNotIn("auto_upscale_spawned", created["nodes"][1])

    def test_normalize_preserves_mentions_and_gen_meta_with_safe_urls(self) -> None:
        project = normalize_canvas_project(
            {
                "nodes": [
                    {"id": "ref", "type": "image"},
                    {
                        "id": "gen",
                        "type": "image",
                        "options": {
                            "mentions": [
                                {"token": "@图1", "nodeId": "ref", "kind": "image"},
                                {"token": "@图1", "nodeId": "other", "kind": "image"},
                                {"token": "无at", "nodeId": "ref", "kind": "image"},
                                {"token": "@文1", "nodeId": "t1", "kind": "text"},
                            ]
                        },
                        "gen_meta": {
                            "job_id": "job-9",
                            "submitted_at": "2026-12-24T10:00:00Z",
                            "prompt": "参考图1 的合成",
                            "mode": "image",
                            "checkpoint": "C:/m/int8.safetensors",
                            "width": 1024,
                            "height": 1024,
                            "steps": 6,
                            "payload": {"mode": "image", "prompt": "参考图1 的合成", "refs": [{"path": "D:/u/a.png"}]},
                            "inputs": [
                                {"node_id": "ref", "name": "a.png", "url": "/api/uploads/a.png", "path": "D:/u/a.png", "role": "参考 1"},
                                {"node_id": "bad", "name": "evil.png", "url": "javascript:alert(1)", "path": "D:/u/e.png", "role": "参考 2"},
                            ],
                        },
                    },
                    {
                        "id": "txt",
                        "type": "text",
                        "text": "提示",
                        "gen_meta": {"payload": {"mode": "image"}},
                    },
                ]
            }
        )
        by_id = {node["id"]: node for node in project["nodes"]}
        mentions = by_id["gen"]["options"]["mentions"]
        self.assertEqual(
            mentions,
            [
                {"token": "@图1", "nodeId": "ref", "kind": "image"},
                {"token": "@文1", "nodeId": "t1", "kind": "text"},
            ],
        )
        meta = by_id["gen"]["gen_meta"]
        self.assertEqual(meta["job_id"], "job-9")
        self.assertEqual(meta["payload"]["prompt"], "参考图1 的合成")
        self.assertEqual(len(meta["inputs"]), 2)
        self.assertEqual(meta["inputs"][0]["url"], "/api/uploads/a.png")
        self.assertEqual(meta["inputs"][1]["url"], "")
        # 文本卡片不写生成快照。
        self.assertNotIn("gen_meta", by_id["txt"])

        # 保存再读取仍保留。
        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            store.create(project)
            loaded = store.get(project["id"])
            self.assertEqual(loaded["nodes"][1]["options"]["mentions"], mentions)
            self.assertEqual(loaded["nodes"][1]["gen_meta"]["job_id"], "job-9")

    def test_update_holds_store_lock_during_read_and_normalize(self) -> None:
        import time

        from webui.workspaces import canvas as canvas_module

        with tempfile.TemporaryDirectory() as temporary:
            store = CanvasProjectStore(Path(temporary))
            record = store.create({"title": "画布"})
            entered = threading.Event()
            started = threading.Event()
            original = canvas_module.normalize_canvas_project

            def wrapped(payload, *args, **kwargs):
                entered.set()
                return original(payload, *args, **kwargs)

            results = {}

            def run():
                started.set()
                results["updated"] = store.update(record["id"], {"title": "改名"})

            with patch.object(canvas_module, "normalize_canvas_project", side_effect=wrapped):
                with store.lock:
                    worker = threading.Thread(target=run)
                    worker.start()
                    started.wait(2)
                    time.sleep(0.25)
                    # update 必须在拿到锁之后才读取并归一化。
                    self.assertFalse(entered.is_set(), "update 必须在持锁后才读取并归一化")
                worker.join(timeout=5)
            self.assertEqual(results["updated"]["title"], "改名")

    def test_canvas_uploads_are_counted_as_referenced(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            uploads = root / "uploads"
            uploads.mkdir()
            (uploads / "used-by-canvas.png").write_bytes(b"png")
            (uploads / "unused.png").write_bytes(b"png")

            app = App.__new__(App)
            app.jobs = type("Jobs", (), {"lock": threading.RLock(), "jobs": {}})()
            app.drama = DramaProjectStore(root / "drama")
            app.drama_series = DramaSeriesStore(root / "drama_series")
            app.canvas = CanvasProjectStore(root / "canvas")
            app.canvas.create(
                {
                    "title": "画布",
                    "nodes": [
                        {
                            "id": "n1",
                            "type": "image",
                            "asset": {
                                "kind": "upload",
                                "media": "image",
                                "path": str(uploads / "used-by-canvas.png"),
                                "url": "/api/uploads/used-by-canvas.png",
                            },
                        }
                    ],
                }
            )

            with patch("webui.server.UPLOADS_DIR", uploads):
                stats = app.uploads_stats()
                self.assertEqual(stats["count"], 2)
                self.assertEqual(stats["used_count"], 1)
                self.assertEqual([item["name"] for item in stats["unused"]], ["unused.png"])
                removed = app.cleanup_uploads({})
                self.assertEqual(removed["removed"], ["unused.png"])
                self.assertTrue((uploads / "used-by-canvas.png").is_file())


class CanvasPayloadPrecheckContractTests(unittest.TestCase):
    """画布前端 canvasPayload.js 产出的载荷形状，必须能通过后端 precheck。

    本机不一定有真实模型，这里用临时假文件覆盖图片 / 文生视频 / 首尾帧 / 超分四条路径，
    防止前后端字段约定漂移（例如后端要求 text_encoder、loras 等字段）。
    """

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        executable = self.root / "tela.exe"
        executable.write_bytes(b"fake")
        models_dir = self.root / "models"
        (models_dir / "upscale_models").mkdir(parents=True)
        (models_dir / "vae").mkdir(parents=True)
        (models_dir / "upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors").write_bytes(b"weights")
        (models_dir / "vae/relayvsr_flash_vae_x2_fp32.safetensors").write_bytes(b"vae")
        output_dir = self.root / "outputs"
        output_dir.mkdir()
        self.settings = {
            "tela_path": str(executable),
            "models_dir": str(models_dir),
            "output_dir": str(output_dir),
            "offline": True,
        }
        self.image_checkpoint = self.root / "minimax-h3-image_pruned_int8_convrot.safetensors"
        self.image_checkpoint.write_bytes(b"image")
        self.video_checkpoint = self.root / "minimax-h3-fl2va-int4.safetensors"
        self.video_checkpoint.write_bytes(b"video")
        self.lora = self.root / "anyflow2_h3_t2va_33b_4step_bf16.safetensors"
        self.lora.write_bytes(b"lora")
        self.first_frame = self.root / "first.png"
        self.first_frame.write_bytes(b"png")
        self.last_frame = self.root / "last.png"
        self.last_frame.write_bytes(b"png")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _image_payload(self) -> dict:
        # 对应 buildCanvasImagePayload：H3-Image 预设 + 上游参考图
        return {
            "mode": "image",
            "precision": "int8",
            "prompt": "雨夜中的咖啡馆，霓虹灯倒映在湿漉漉的街道上",
            "negative_prompt": "",
            "checkpoint": str(self.image_checkpoint),
            "preset": "",
            "text_encoder": "",
            "image_vae": "",
            "width": 1024,
            "height": 1024,
            "frames": 1,
            "sampler": "euler",
            "steps": 6,
            "cfg": 1,
            "seed": -1,
            "spark": True,
            "audio": "none",
            "refs": [{"path": str(self.first_frame), "name": "first.png", "kind": "image"}],
            "loras": [],
            "quant": ["dit=int8", "text=int8"],
        }

    def _video_payload(self, **overrides: object) -> dict:
        # 对应 buildCanvasVideoPayload：INT4 branch 4 步预设
        payload: dict[str, object] = {
            "mode": "t2va",
            "precision": "int4",
            "prompt": "镜头缓慢推进，雨滴落在玻璃窗上",
            "negative_prompt": "",
            "checkpoint": str(self.video_checkpoint),
            "preset": "",
            "text_encoder": "",
            "image_vae": "",
            "width": 1024,
            "height": 576,
            "frames": 124,
            "sampler": "euler",
            "steps": 4,
            "cfg": 1,
            "seed": -1,
            "spark": True,
            "audio": "generate",
            "refs": [],
            "first_frame": "",
            "last_frame": "",
            "loras": [{"path": str(self.lora), "strength": 1, "modifier": "branch"}],
            "knots": "",
            "shift": "12/3",
            "quant": ["dit=w4a8", "text=w4a8"],
            "storyboard": [],
            "extend_clip": "",
            "extend_frames": "",
            "extend_at": None,
            "extend_no_audio": False,
            "extend_soft": False,
        }
        payload.update(overrides)
        return payload

    def _upscale_payload(self) -> dict:
        # 对应 buildCanvasUpscalePayload：与作品库快速超分同一套 RelayVSR ×2 参数
        return {
            "kind": "upscale",
            "source": str(self.first_frame),
            "source_name": "first.png",
            "source_url": "/api/uploads/first.png",
            "upscaler": "relayvsr",
            "scale": "2",
            "upscaler_quant": "auto",
            "upscaler_seed": "123",
            "upscaler_detail": "1",
            "upscaler_interval": "15",
            "chunk_enabled": True,
            "chunk_seconds": "30",
            "chunk_threshold": "45",
        }

    def _error_codes(self, result: dict) -> list[str]:
        return [item.get("code", "") for item in result.get("errors", [])]

    def test_canvas_image_payload_passes_precheck(self) -> None:
        result = precheck_render_payload(self._image_payload(), self.settings, None)
        self.assertEqual(self._error_codes(result), [], result.get("errors"))

    def test_canvas_text_to_video_payload_passes_precheck(self) -> None:
        result = precheck_render_payload(self._video_payload(), self.settings, None)
        self.assertEqual(self._error_codes(result), [], result.get("errors"))

    def test_canvas_first_last_frame_payload_passes_precheck(self) -> None:
        payload = self._video_payload(
            mode="fl2va",
            first_frame=str(self.first_frame),
            last_frame=str(self.last_frame),
        )
        result = precheck_render_payload(payload, self.settings, None)
        self.assertEqual(self._error_codes(result), [], result.get("errors"))

        only_first = self._video_payload(mode="fl2va", first_frame=str(self.first_frame))
        result_first = precheck_render_payload(only_first, self.settings, None)
        self.assertEqual(self._error_codes(result_first), [], result_first.get("errors"))

    def test_canvas_upscale_payload_passes_precheck(self) -> None:
        result = precheck_upscale_payload(self._upscale_payload(), self.settings, None)
        self.assertEqual(self._error_codes(result), [], result.get("errors"))


if __name__ == "__main__":
    unittest.main()
