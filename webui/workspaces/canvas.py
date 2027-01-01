"""Infinite canvas project normalization and persistence."""
from __future__ import annotations

import json
import math
import re
import secrets
import threading
from pathlib import Path
from typing import Any

from webui.base.core import (
    CANVAS_PROJECTS_DIR,
    ApiError,
    read_json,
    utc_now,
    write_json_atomic,
)
from webui.workspaces.revision import next_record_revision, with_record_revision

CANVAS_NODE_TYPES = {"text", "image", "video", "group"}
CANVAS_ASPECTS = {"9:16", "16:9", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"}
CANVAS_STEP_VALUES = {"4", "6", "8"}
CANVAS_GEN_MODES = {"", "t2va", "fl2va", "ref2va"}
# 与前端 canvasPayload.js 的 CANVAS_MEGAPIXELS 保持一致。
CANVAS_MEGAPIXELS = {
    "image": {"2", "4", "8", "16"},
    "video": {"1", "1.5", "2", "4", "8", "16"},
}
CANVAS_MAX_REF_ORDER = 16
CANVAS_MAX_MENTIONS = 16
CANVAS_GEN_META_MAX_INPUTS = 16
CANVAS_GEN_META_MAX_PAYLOAD_CHARS = 65536
CANVAS_MAX_NODES = 200
CANVAS_MAX_EDGES = 400
CANVAS_MAX_GROUP_MEMBERS = 100
CANVAS_COORD_LIMIT = 1_000_000.0
CANVAS_NODE_MIN = 80.0
CANVAS_NODE_MAX = 4000.0
CANVAS_ZOOM_MIN = 0.1
CANVAS_ZOOM_MAX = 4.0
CANVAS_DEFAULT_SIZES = {
    "text": (300.0, 200.0),
    "image": (320.0, 320.0),
    "video": (320.0, 260.0),
    "group": (400.0, 300.0),
}


def _canvas_text(value: Any, limit: int = 4000) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    return text[:limit]


def _canvas_id(value: Any, prefix: str) -> str:
    text = str(value or "").strip()
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", text):
        return text
    return f"{prefix}-{secrets.token_hex(6)}"


def _canvas_number(value: Any, default: float = 0.0) -> float:
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(numeric):
        return default
    return numeric


def _canvas_clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def _canvas_url(value: Any) -> str:
    url = _canvas_text(value, 2000)
    # 只接受本机接口路径或 http(s) 直链，避免把 javascript:/data: 之类写进项目文件后回显。
    if url.startswith("/api/") or url.startswith("http://") or url.startswith("https://"):
        return url
    return ""


def _normalize_canvas_asset(raw: Any) -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    source = _canvas_text(raw.get("kind"), 20).lower()
    media = _canvas_text(raw.get("media"), 20).lower()
    return {
        "kind": "upload" if source == "upload" else "job",
        "media": "video" if media == "video" else "image",
        "path": _canvas_text(raw.get("path"), 2000),
        "url": _canvas_url(raw.get("url")),
        "name": _canvas_text(raw.get("name"), 500),
        "source_job_id": _canvas_text(raw.get("source_job_id"), 120),
    }


def _normalize_canvas_mentions(raw: Any) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    seen_tokens: set[str] = set()
    for entry in (raw if isinstance(raw, list) else [])[: CANVAS_MAX_MENTIONS * 2]:
        if not isinstance(entry, dict):
            continue
        token = _canvas_text(entry.get("token"), 24)
        node_id = _canvas_text(entry.get("nodeId"), 80)
        kind = _canvas_text(entry.get("kind"), 10)
        if not token.startswith("@") or not node_id or kind not in {"image", "text"}:
            continue
        if token in seen_tokens:
            continue
        seen_tokens.add(token)
        items.append({"token": token, "nodeId": node_id, "kind": kind})
        if len(items) >= CANVAS_MAX_MENTIONS:
            break
    return items


def _normalize_canvas_gen_meta(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict) or not isinstance(raw.get("payload"), dict):
        return {}
    payload = raw.get("payload")
    try:
        if len(json.dumps(payload, ensure_ascii=False)) > CANVAS_GEN_META_MAX_PAYLOAD_CHARS:
            return {}
    except (TypeError, ValueError):
        return {}
    inputs: list[dict[str, str]] = []
    raw_inputs = raw.get("inputs")
    for item in (raw_inputs if isinstance(raw_inputs, list) else [])[:CANVAS_GEN_META_MAX_INPUTS]:
        if not isinstance(item, dict):
            continue
        inputs.append({
            "node_id": _canvas_text(item.get("node_id"), 80),
            "name": _canvas_text(item.get("name"), 500),
            "url": _canvas_url(item.get("url")),
            "path": _canvas_text(item.get("path"), 2000),
            "role": _canvas_text(item.get("role"), 40),
        })
    return {
        "schema": 1,
        "job_id": _canvas_text(raw.get("job_id"), 120),
        "submitted_at": _canvas_text(raw.get("submitted_at"), 80),
        "prompt": _canvas_text(raw.get("prompt"), 12000),
        "mode": _canvas_text(raw.get("mode"), 40),
        "checkpoint": _canvas_text(raw.get("checkpoint"), 2000),
        "width": int(_canvas_clamp(_canvas_number(raw.get("width"), 0), 0, 32768)),
        "height": int(_canvas_clamp(_canvas_number(raw.get("height"), 0), 0, 32768)),
        "steps": int(_canvas_clamp(_canvas_number(raw.get("steps"), 0), 0, 1000)),
        "payload": payload,
        "inputs": inputs,
    }


def _normalize_canvas_options(raw: Any, node_type: str) -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    aspect = _canvas_text(raw.get("aspect"), 20)
    if aspect not in CANVAS_ASPECTS:
        aspect = "1:1" if node_type == "image" else "16:9"
    seconds = _canvas_number(raw.get("seconds"), 5.0)
    seconds = _canvas_clamp(seconds, 1.0, 30.0)
    steps = _canvas_text(raw.get("steps"), 8)
    if steps not in CANVAS_STEP_VALUES:
        steps = ""
    gen_mode = _canvas_text(raw.get("gen_mode"), 20) if node_type == "video" else ""
    if gen_mode not in CANVAS_GEN_MODES:
        gen_mode = ""
    megapixels_options = CANVAS_MEGAPIXELS["image" if node_type == "image" else "video"]
    megapixels = _canvas_text(raw.get("megapixels"), 20)
    if megapixels not in megapixels_options:
        megapixels = "4" if node_type == "image" else "1"
    raw_ref_order = raw.get("ref_order")
    ref_order: list[str] = []
    if isinstance(raw_ref_order, list):
        for item in raw_ref_order[:CANVAS_MAX_REF_ORDER]:
            member_id = _canvas_text(item, 80)
            if member_id and member_id not in ref_order:
                ref_order.append(member_id)
    return {
        "aspect": aspect,
        "seconds": round(seconds, 2),
        "video_mode": "fl2va" if _canvas_text(raw.get("video_mode"), 20) == "fl2va" else "t2va",
        # 生成面板的手动模型/步数覆盖：留空表示走自动预设。
        "checkpoint": _canvas_text(raw.get("checkpoint"), 2000),
        "steps": steps,
        "gen_mode": gen_mode,
        "megapixels": megapixels,
        "ref_order": ref_order,
        "mentions": _normalize_canvas_mentions(raw.get("mentions")),
        # 视频节点可选后处理：一采预览后再精修、成片完成后自动派生超分卡片。
        # 缺这两个字段时前端勾选会在自动保存回填时被抹掉。
        "preview_refine": node_type == "video" and raw.get("preview_refine") is True,
        "auto_upscale": node_type == "video" and raw.get("auto_upscale") is True,
    }


def _normalize_canvas_node(raw: Any, index: int) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    node_type = _canvas_text(raw.get("type"), 20).lower()
    if node_type not in CANVAS_NODE_TYPES:
        return None
    default_width, default_height = CANVAS_DEFAULT_SIZES[node_type]
    width = _canvas_clamp(_canvas_number(raw.get("width"), default_width), CANVAS_NODE_MIN, CANVAS_NODE_MAX)
    height = _canvas_clamp(_canvas_number(raw.get("height"), default_height), CANVAS_NODE_MIN, CANVAS_NODE_MAX)
    node: dict[str, Any] = {
        "id": _canvas_id(raw.get("id"), f"node-{index + 1}"),
        "type": node_type,
        "title": _canvas_text(raw.get("title"), 120),
        "x": round(_canvas_clamp(_canvas_number(raw.get("x"), 0.0), -CANVAS_COORD_LIMIT, CANVAS_COORD_LIMIT), 2),
        "y": round(_canvas_clamp(_canvas_number(raw.get("y"), 0.0), -CANVAS_COORD_LIMIT, CANVAS_COORD_LIMIT), 2),
        "width": round(width, 2),
        "height": round(height, 2),
        "text": _canvas_text(raw.get("text"), 12000),
        "prompt": _canvas_text(raw.get("prompt"), 7000),
        "job_id": _canvas_text(raw.get("job_id"), 120),
        "job_status": _canvas_text(raw.get("job_status"), 40),
        "error": _canvas_text(raw.get("error"), 1000),
        "options": _normalize_canvas_options(raw.get("options"), node_type),
    }
    if node_type in {"image", "video"}:
        asset = _normalize_canvas_asset(raw.get("asset"))
        # 视频节点不接收图片素材，反之亦然；类型不符时清空，避免渲染错媒体。
        if asset["url"] and asset["media"] != node_type:
            asset = _normalize_canvas_asset({})
        node["asset"] = asset
        gen_meta = _normalize_canvas_gen_meta(raw.get("gen_meta"))
        if gen_meta:
            node["gen_meta"] = gen_meta
        if node_type == "video":
            # 已派生的自动超分卡片标记：缺失时刷新/重新保存会重复派生超分卡片。
            node["auto_upscale_spawned"] = raw.get("auto_upscale_spawned") is True
    if node_type == "group":
        raw_members = raw.get("group_members")
        members: list[str] = []
        for item in (raw_members if isinstance(raw_members, list) else [])[:CANVAS_MAX_GROUP_MEMBERS]:
            member_id = _canvas_text(item, 80)
            if member_id and member_id != node["id"] and member_id not in members:
                members.append(member_id)
        node["group_members"] = members
    return node


def _normalize_canvas_viewport(raw: Any) -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    return {
        "x": round(_canvas_clamp(_canvas_number(raw.get("x"), 0.0), -CANVAS_COORD_LIMIT, CANVAS_COORD_LIMIT), 2),
        "y": round(_canvas_clamp(_canvas_number(raw.get("y"), 0.0), -CANVAS_COORD_LIMIT, CANVAS_COORD_LIMIT), 2),
        "zoom": round(_canvas_clamp(_canvas_number(raw.get("zoom"), 1.0), CANVAS_ZOOM_MIN, CANVAS_ZOOM_MAX), 4),
    }


def normalize_canvas_project(payload: dict[str, Any], project_id: str = "") -> dict[str, Any]:
    now = utc_now()
    payload = payload if isinstance(payload, dict) else {}
    raw_nodes = payload.get("nodes")
    nodes: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, raw in enumerate((raw_nodes if isinstance(raw_nodes, list) else [])[:CANVAS_MAX_NODES]):
        node = _normalize_canvas_node(raw, index)
        if not node:
            continue
        if node["id"] in seen_ids:
            node["id"] = _canvas_id("", f"node-{index + 1}")
            while node["id"] in seen_ids:
                node["id"] = _canvas_id("", f"node-{index + 1}")
        seen_ids.add(node["id"])
        nodes.append(node)

    # 分组只能包住真实存在的非分组节点；成员全部失效的空分组直接丢掉。
    node_types = {node["id"]: node["type"] for node in nodes}
    resolved_nodes: list[dict[str, Any]] = []
    for node in nodes:
        if node["type"] == "group":
            members = [
                member_id
                for member_id in node.get("group_members", [])
                if member_id in node_types and node_types[member_id] != "group"
            ]
            if not members:
                continue
            node["group_members"] = members
        resolved_nodes.append(node)
    nodes = resolved_nodes
    final_node_types = {node["id"]: node["type"] for node in nodes}
    valid_ids = set(final_node_types)

    # 显式参考顺序只保留真实存在的节点 id，避免保存/导入后残留失效引用。
    for node in nodes:
        order = node["options"].get("ref_order")
        if order:
            node["options"]["ref_order"] = [member_id for member_id in order if member_id in valid_ids]

    raw_edges = payload.get("edges")
    edges: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str]] = set()
    for index, raw in enumerate((raw_edges if isinstance(raw_edges, list) else [])[:CANVAS_MAX_EDGES]):
        if not isinstance(raw, dict):
            continue
        source = _canvas_text(raw.get("from"), 80)
        target = _canvas_text(raw.get("to"), 80)
        if source not in valid_ids or target not in valid_ids or source == target:
            continue
        # 与前端 isEffectiveEdge 对齐：分组可作为输入连到图片/视频卡片，
        # 但不能作为生成目标，也不允许 group → group。
        if final_node_types.get(target) == "group":
            continue
        if (source, target) in seen_pairs:
            continue
        seen_pairs.add((source, target))
        edges.append(
            {
                "id": _canvas_id(raw.get("id"), f"edge-{index + 1}"),
                "from": source,
                "to": target,
            }
        )

    return {
        "schema": 1,
        "id": _canvas_id(project_id or payload.get("id"), "canvas"),
        "title": _canvas_text(payload.get("title"), 120) or "未命名画布",
        "viewport": _normalize_canvas_viewport(payload.get("viewport")),
        "nodes": nodes,
        "edges": edges,
        "created_at": _canvas_text(payload.get("created_at"), 80) or now,
        "updated_at": now,
    }


class CanvasProjectStore:
    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or CANVAS_PROJECTS_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.revision = 0

    def _path(self, project_id: str) -> Path:
        value = str(project_id or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ApiError("画布项目 ID 无效。", 400)
        path = (self.directory / f"{value}.json").resolve()
        if path.parent != self.directory.resolve():
            raise ApiError("画布项目路径无效。", 403)
        return path

    def list(self) -> list[dict[str, Any]]:
        with self.lock:
            projects = []
            for path in self.directory.glob("*.json"):
                value = read_json(path, None)
                if isinstance(value, dict) and value.get("id"):
                    projects.append(with_record_revision(value))
            projects.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
            return projects

    def job_display_titles(self, project: dict[str, Any] | None = None) -> dict[str, str]:
        """返回画布卡片当前关联任务的友好作品库标题（可只计算单个项目）。"""
        titles: dict[str, str] = {}
        projects = [project] if isinstance(project, dict) else self.list()
        for current in projects:
            project_title = _canvas_text(current.get("title"), 120) or "未命名画布"
            nodes = current.get("nodes") or []
            parent_groups: dict[str, str] = {}
            for group in nodes:
                if not isinstance(group, dict) or group.get("type") != "group":
                    continue
                group_title = _canvas_text(group.get("title"), 120)
                for member_id in group.get("group_members") or []:
                    if group_title:
                        parent_groups[_canvas_text(member_id, 80)] = group_title
            for node in nodes:
                if not isinstance(node, dict) or node.get("type") not in {"image", "video"}:
                    continue
                fallback = "图片" if node.get("type") == "image" else "视频"
                node_title = _canvas_text(node.get("title"), 120) or fallback
                group_title = parent_groups.get(node["id"], "")
                shot = re.fullmatch(r"0*(\d+)\s*[｜|]\s*(.+)", group_title)
                if shot:
                    if node.get("type") == "video":
                        role = "视频"
                    elif "尾帧" in node_title:
                        role = "尾帧"
                    elif "首帧" in node_title or "关键帧" in node_title:
                        role = "关键帧"
                    else:
                        role = "图片"
                    card_title = f"第 {int(shot.group(1))} 镜「{shot.group(2).strip()}」 · {role}"
                    display_title = f"{card_title} · {project_title}"[:120]
                else:
                    display_title = f"{node_title} · {project_title}"[:120]
                asset = node.get("asset") if isinstance(node.get("asset"), dict) else {}
                job_ids = (
                    _canvas_text(node.get("job_id"), 120),
                    _canvas_text(asset.get("source_job_id"), 120),
                )
                for job_id in job_ids:
                    if job_id:
                        titles[job_id] = display_title
        return titles

    def get(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("画布项目不存在。", 404)
        return with_record_revision(value)

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        project = normalize_canvas_project(payload)
        project = with_record_revision({**project, "rev": 1})
        with self.lock:
            write_json_atomic(self._path(project["id"]), project)
            self.revision += 1
        return project

    def update(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            existing = self.get(project_id)
            revision = next_record_revision(existing, payload)
            merged = {**existing, **payload, "id": project_id, "created_at": existing.get("created_at")}
            project = normalize_canvas_project(merged, project_id)
            project["rev"] = revision
            write_json_atomic(self._path(project_id), project)
            self.revision += 1
        return project

    def delete(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        if not path.is_file():
            raise ApiError("画布项目不存在。", 404)
        with self.lock:
            path.unlink()
            self.revision += 1
        return {"ok": True, "id": project_id}
