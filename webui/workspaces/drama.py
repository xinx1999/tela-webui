"""Drama project/series normalization and persistence."""
from __future__ import annotations

import json
import math
import re
import secrets
import threading
from pathlib import Path
from typing import Any

from webui.base.core import (
    DRAMA_PROJECTS_DIR,
    DRAMA_SERIES_DIR,
    ApiError,
    read_json,
    utc_now,
    write_json_atomic,
)
from webui.workspaces.revision import next_record_revision, with_record_revision


def _drama_text(value: Any, limit: int = 4000) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    return text[:limit]

def _drama_id(value: Any, prefix: str) -> str:
    text = str(value or "").strip()
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", text):
        return text
    return f"{prefix}-{secrets.token_hex(6)}"

DRAMA_REF_VIEWS = ("front", "three_quarter", "back")
DRAMA_ANCHOR_INTERVAL = 4
DRAMA_HIGH_RISK_FLAGS = frozenset({"多人同框", "手部特写", "大幅运动", "换装"})
DRAMA_QC_REASONS = (
    "identity_drift", "costume_change", "hand_artifact", "extra_subject",
    "lighting_mismatch", "motion_blur", "continuity_break", "text_watermark", "other",
)

def _drama_ref_views(raw: Any) -> dict[str, dict[str, str]]:
    """Normalize the multi-view character reference sheet (front / 45° / back)."""
    views: dict[str, dict[str, str]] = {}
    if not isinstance(raw, dict):
        return views
    for view in DRAMA_REF_VIEWS:
        item = raw.get(view)
        if not isinstance(item, dict):
            continue
        path = _drama_text(item.get("path"), 2000)
        url = _drama_text(item.get("url"), 2000)
        job_id = _drama_text(item.get("job_id"), 120)
        if path or url or job_id:
            views[view] = {"path": path, "url": url, "job_id": job_id}
    return views

def _drama_look(raw: Any, index: int) -> dict[str, Any] | None:
    """Normalize one extra costume/hair look of a character (default look stays inline)."""
    if not isinstance(raw, dict):
        return None
    return {
        "id": _drama_id(raw.get("id"), f"look-{index + 1}"),
        "name": _drama_text(raw.get("name"), 60) or f"造型 {index + 1}",
        "hairstyle": _drama_text(raw.get("hairstyle"), 1000),
        "wardrobe": _drama_text(raw.get("wardrobe"), 1000),
        "wardrobe_ref_path": _drama_text(raw.get("wardrobe_ref_path"), 2000),
        "wardrobe_ref_url": _drama_text(raw.get("wardrobe_ref_url"), 2000),
        "ref_path": _drama_text(raw.get("ref_path"), 2000),
        "ref_url": _drama_text(raw.get("ref_url"), 2000),
        "generation_job_id": _drama_text(raw.get("generation_job_id"), 120),
        "source_job_id": _drama_text(raw.get("source_job_id"), 120),
        "status": _drama_text(raw.get("status"), 40) or "draft",
    }


def _drama_asset(raw: Any, kind: str) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    prefix = "character" if kind == "character" else "scene"
    asset = {
        "id": _drama_id(raw.get("id"), prefix),
        "name": _drama_text(raw.get("name"), 120) or ("未命名角色" if kind == "character" else "未命名场景"),
        "description": _drama_text(raw.get("description"), 6000),
        "style": _drama_text(raw.get("style"), 2000),
        "ref_path": _drama_text(raw.get("ref_path"), 2000),
        "ref_url": _drama_text(raw.get("ref_url"), 2000),
        "refmod": _drama_text(raw.get("refmod"), 500),
        "generation_job_id": _drama_text(raw.get("generation_job_id"), 120),
        "source_job_id": _drama_text(raw.get("source_job_id"), 120),
        "status": _drama_text(raw.get("status"), 40) or "draft",
    }
    if kind == "character":
        asset["appearance"] = _drama_text(raw.get("appearance"), 3000)
        asset["hairstyle"] = _drama_text(raw.get("hairstyle"), 1000)
        asset["voice"] = _drama_text(raw.get("voice"), 1000)
        asset["lock_fields"] = _drama_text(raw.get("lock_fields"), 1500)
        asset["flex_fields"] = _drama_text(raw.get("flex_fields"), 1500)
        asset["wardrobe"] = _drama_text(raw.get("wardrobe"), 300)
        # 形象参考图（角色级、跨造型不变）：设定图生成时五官/脸型/体型照搬此图。
        asset["identity_ref_path"] = _drama_text(raw.get("identity_ref_path"), 2000)
        asset["identity_ref_url"] = _drama_text(raw.get("identity_ref_url"), 2000)
        # 默认造型的服装参考图（换装设定图生成时照搬款式），与 looks[] 内同名字段对应。
        asset["wardrobe_ref_path"] = _drama_text(raw.get("wardrobe_ref_path"), 2000)
        asset["wardrobe_ref_url"] = _drama_text(raw.get("wardrobe_ref_url"), 2000)
        asset["ref_views"] = _drama_ref_views(raw.get("ref_views"))
        raw_looks = raw.get("looks")
        asset["looks"] = [
            item
            for item in (
                _drama_look(entry, index)
                for index, entry in enumerate((raw_looks if isinstance(raw_looks, list) else [])[:12])
            )
            if item
        ]
    return asset

def _drama_risk_flags(raw: Any) -> list[str]:
    if isinstance(raw, str):
        raw = [part for part in re.split(r"[、,，/]", raw) if part.strip()]
    flags: list[str] = []
    for item in raw if isinstance(raw, list) else []:
        value = _drama_text(item, 60)
        if value and value not in flags and len(flags) < 8:
            flags.append(value)
    return flags

def _drama_shot(raw: Any, index: int) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    prompt = _drama_text(raw.get("prompt"), 4000)
    try:
        seconds = float(raw.get("seconds") or 5)
    except (TypeError, ValueError):
        seconds = 5.0
    if not math.isfinite(seconds):
        seconds = 5.0
    seconds = min(120.0, max(0.2, seconds))
    character_ids = raw.get("character_ids")
    if not isinstance(character_ids, list):
        character_ids = []
    cleaned_ids: list[str] = []
    for item in character_ids[:16]:
        value = _drama_text(item, 80)
        if value and value not in cleaned_ids:
            cleaned_ids.append(value)
    raw_looks = raw.get("looks")
    looks: dict[str, str] = {}
    if isinstance(raw_looks, dict):
        for char_id, look_id in list(raw_looks.items())[:32]:
            char_key = _drama_text(char_id, 80)
            look_val = _drama_text(look_id, 120)
            if char_key and look_val:
                looks[char_key] = look_val
    raw_chain = raw.get("chain")
    chain: bool | None = raw_chain if isinstance(raw_chain, bool) or raw_chain is None else None
    if index == 0:
        chain = False
    raw_keyframe_first = raw.get("keyframe_first")
    qc_code = _drama_text(raw.get("qc_code"), 40)
    if qc_code and qc_code not in DRAMA_QC_REASONS:
        qc_code = "other"
    try:
        rerun_count = max(0, min(99, int(raw.get("rerun_count") or 0)))
    except (TypeError, ValueError):
        rerun_count = 0
    return {
        "id": _drama_id(raw.get("id"), f"shot-{index + 1}"),
        "prompt": prompt,
        "seconds": round(seconds, 2),
        "chain": chain,
        "anchor": bool(raw.get("anchor")),
        "keyframe_first": bool(raw_keyframe_first),
        "character_ids": cleaned_ids,
        "looks": looks,
        "scene_id": _drama_text(raw.get("scene_id"), 80),
        "wardrobe": _drama_text(raw.get("wardrobe"), 300),
        "entry_state": _drama_text(raw.get("entry_state"), 600),
        "exit_state": _drama_text(raw.get("exit_state"), 600),
        "transition": _drama_text(raw.get("transition"), 300),
        "risk_flags": _drama_risk_flags(raw.get("risk_flags")),
        "negative_prompt": _drama_text(raw.get("negative_prompt"), 4000),
        "seed": raw.get("seed") if raw.get("seed") not in (None, "") else None,
        "steps": raw.get("steps") if raw.get("steps") not in (None, "") else None,
        "cfg": raw.get("cfg") if raw.get("cfg") not in (None, "") else None,
        "status": _drama_text(raw.get("status"), 40) or "draft",
        "job_id": _drama_text(raw.get("job_id"), 120),
        "output_url": _drama_text(raw.get("output_url"), 2000),
        "output_path": _drama_text(raw.get("output_path"), 2000),
        "output_name": _drama_text(raw.get("output_name"), 500),
        "output_fingerprint": _drama_text(raw.get("output_fingerprint"), 200),
        "source_job_id": _drama_text(raw.get("source_job_id"), 120),
        "keyframe_url": _drama_text(raw.get("keyframe_url"), 2000),
        "keyframe_path": _drama_text(raw.get("keyframe_path"), 2000),
        "keyframe_job_id": _drama_text(raw.get("keyframe_job_id"), 120),
        "keyframe_status": _drama_text(raw.get("keyframe_status"), 40),
        "review": _drama_text(raw.get("review"), 40),
        "qc_code": qc_code,
        "qc_note": _drama_text(raw.get("qc_note"), 500),
        "rerun_count": rerun_count,
        # 用户主动跳过的失败镜：不参与生成与拼接，可随时恢复。
        "skipped": bool(raw.get("skipped")),
    }

def _drama_extension(raw: Any, index: int) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    try:
        seconds = float(raw.get("seconds") or 5)
    except (TypeError, ValueError):
        seconds = 5.0
    if not math.isfinite(seconds):
        seconds = 5.0
    return {
        "id": _drama_id(raw.get("id"), f"extension-{index + 1}"),
        "source_path": _drama_text(raw.get("source_path"), 2000),
        "source_name": _drama_text(raw.get("source_name"), 500),
        "source_url": _drama_text(raw.get("source_url"), 2000),
        "prompt": _drama_text(raw.get("prompt"), 4000),
        "seconds": round(min(120.0, max(0.2, seconds)), 2),
        "status": _drama_text(raw.get("status"), 40) or "draft",
        "job_id": _drama_text(raw.get("job_id"), 120),
        "output_url": _drama_text(raw.get("output_url"), 2000),
        "output_path": _drama_text(raw.get("output_path"), 2000),
        "output_name": _drama_text(raw.get("output_name"), 500),
        "created_at": _drama_text(raw.get("created_at"), 80),
    }

def _normalize_drama_model(model: Any) -> dict[str, Any]:
    model = model if isinstance(model, dict) else {}
    model_loras: list[dict[str, Any]] = []
    raw_loras = model.get("loras")
    if isinstance(raw_loras, list):
        for raw in raw_loras[:32]:
            if not isinstance(raw, dict):
                continue
            path = _drama_text(raw.get("path"), 2000)
            if not path:
                continue
            try:
                strength = float(raw.get("strength", 1.0))
            except (TypeError, ValueError):
                strength = 1.0
            if not math.isfinite(strength):
                strength = 1.0
            modifier = _drama_text(raw.get("modifier"), 20).lower()
            if modifier not in {"", "fold", "branch", "ref"}:
                modifier = ""
            model_loras.append(
                {
                    "path": path,
                    "strength": round(min(5.0, max(0.0, strength)), 3),
                    "modifier": modifier,
                }
            )
    quant_value = model.get("quant")
    if isinstance(quant_value, list):
        quant_text = " ".join(_drama_text(item, 80) for item in quant_value[:16])
    else:
        quant_text = _drama_text(quant_value, 500)
    return {
        "checkpoint": _drama_text(model.get("checkpoint"), 2000),
        "text_encoder": _drama_text(model.get("text_encoder"), 2000),
        "sampler": _drama_text(model.get("sampler"), 60),
        "steps": _drama_text(model.get("steps"), 20),
        "cfg": _drama_text(model.get("cfg"), 20),
        "preset": _drama_text(model.get("preset"), 500),
        "knots": _drama_text(model.get("knots"), 2000),
        "shift": _drama_text(model.get("shift"), 500),
        "quant": quant_text,
        "spark": bool(model.get("spark", True)),
        "loras": model_loras,
    }

def _normalize_drama_image_model(raw: Any) -> dict[str, str]:
    """项目级图片生成设置（图片主模型 / 采样器 / 步数 / CFG）；空值表示用推荐 H3-Image 配方。"""
    raw = raw if isinstance(raw, dict) else {}
    return {
        "checkpoint": _drama_text(raw.get("checkpoint"), 2000),
        "sampler": _drama_text(raw.get("sampler"), 60),
        "steps": _drama_text(raw.get("steps"), 20),
        "cfg": _drama_text(raw.get("cfg"), 20),
    }

def _normalize_drama_chained_upscale(raw: Any) -> dict[str, Any]:
    """Normalize the project-level stage-2 upscale config (same shape as render payloads)."""
    raw = raw if isinstance(raw, dict) else {}
    scale = _drama_text(raw.get("scale"), 10) or "2"
    if scale not in {"1", "2", "4"} and not scale.isdigit():
        scale = "2"
    return {
        "enabled": bool(raw.get("enabled", False)),
        "upscaler": _drama_text(raw.get("upscaler"), 2000),
        "scale": scale,
        "upscaler_quant": _drama_text(raw.get("upscaler_quant"), 20) or "auto",
        "upscaler_seed": _drama_text(raw.get("upscaler_seed"), 40),
        "upscaler_vae": _drama_text(raw.get("upscaler_vae"), 2000),
        "upscaler_detail": _drama_text(raw.get("upscaler_detail"), 20) or "1",
        "upscaler_interval": _drama_text(raw.get("upscaler_interval"), 20) or "15",
        "upscaler_color_fix": _drama_text(raw.get("upscaler_color_fix"), 20) or "lab",
        "upscaler_batch": _drama_text(raw.get("upscaler_batch"), 20) or "0",
        "upscaler_overlap": _drama_text(raw.get("upscaler_overlap"), 20) or "2",
        "upscaler_tile": _drama_text(raw.get("upscaler_tile"), 20) or "0",
        "upscaler_tile_overlap": _drama_text(raw.get("upscaler_tile_overlap"), 20) or "64",
        "upscaler_noise": _drama_text(raw.get("upscaler_noise"), 20) or "1",
        "chunk_enabled": bool(raw.get("chunk_enabled", True)),
        "chunk_seconds": _drama_text(raw.get("chunk_seconds"), 20) or "30",
        "chunk_threshold": _drama_text(raw.get("chunk_threshold"), 20) or "45",
    }


def _normalize_drama_series(payload: dict[str, Any], series_id: str = "") -> dict[str, Any]:
    now = utc_now()
    characters = payload.get("characters")
    scenes = payload.get("scenes")
    logline = _drama_text(payload.get("logline"), 400)
    raw_episodes = payload.get("episodes") if isinstance(payload.get("episodes"), list) else []
    try:
        episode_count = int(payload.get("episode_count") or len(raw_episodes) or 0)
    except (TypeError, ValueError):
        episode_count = 0
    episode_count = min(30, max(0, episode_count))
    episodes = _normalize_ai_drama_episodes(raw_episodes, episode_count, logline)
    try:
        shots_per_episode = int(payload.get("shots_per_episode") or 0)
    except (TypeError, ValueError):
        shots_per_episode = 0
    shots_per_episode = min(12, max(0, shots_per_episode))
    try:
        episode_seconds = int(float(payload.get("episode_seconds") or 0))
    except (TypeError, ValueError):
        episode_seconds = 0
    episode_seconds = min(600, max(0, episode_seconds))
    return {
        "id": _drama_id(series_id or payload.get("id"), "series"),
        "title": _drama_text(payload.get("title"), 120) or "未命名短剧",
        "logline": logline,
        "genre": _drama_text(payload.get("genre"), 400),
        "style": _drama_text(payload.get("style"), 6000),
        "aspect": _drama_text(payload.get("aspect"), 20) or "16:9",
        "episode_count": len(episodes),
        "shots_per_episode": shots_per_episode,
        "episode_seconds": episode_seconds,
        "episodes": episodes,
        "megapixels": _drama_text(payload.get("megapixels"), 20) or "1.5",
        "precision": _drama_text(payload.get("precision"), 20) or "int8",
        "audio": _drama_text(payload.get("audio"), 40) or "generate",
        "state_carry": _drama_text(payload.get("state_carry"), 4000),
        "model": _normalize_drama_model(payload.get("model")),
        "characters": [
            item
            for item in (
                _drama_asset(raw, "character")
                for raw in (characters if isinstance(characters, list) else [])[:64]
            )
            if item
        ],
        "scenes": [
            item
            for item in (
                _drama_asset(raw, "scene")
                for raw in (scenes if isinstance(scenes, list) else [])[:64]
            )
            if item
        ],
        "created_at": _drama_text(payload.get("created_at"), 80) or now,
        "updated_at": now,
    }

def _normalize_drama_project(payload: dict[str, Any], project_id: str = "") -> dict[str, Any]:
    now = utc_now()
    characters = payload.get("characters")
    scenes = payload.get("scenes")
    shots = payload.get("shots")
    extensions = payload.get("extensions")
    model = payload.get("model")
    sheet_quality = _drama_text(payload.get("sheet_quality"), 20) or "standard"
    if sheet_quality not in {"draft", "standard", "hd"}:
        sheet_quality = "standard"
    project = {
        "id": _drama_id(project_id or payload.get("id"), "drama"),
        "series_id": _drama_id(payload.get("series_id"), "series") if payload.get("series_id") else "",
        "title": _drama_text(payload.get("title"), 120) or "未命名短剧",
        "script": _drama_text(payload.get("script"), 12000),
        "style": _drama_text(payload.get("style"), 6000),
        # 提示词会用到 state_carry，必须随项目一起持久化，否则刷新后镜头指纹漂移。
        "state_carry": _drama_text(payload.get("state_carry"), 4000),
        "aspect": _drama_text(payload.get("aspect"), 20) or "16:9",
        "megapixels": _drama_text(payload.get("megapixels"), 20) or "1.5",
        # 角色设定图画质三档：draft（1.0mp 试稿）/ standard（项目设置）/ hd（2.5mp）。
        "sheet_quality": sheet_quality,
        "precision": _drama_text(payload.get("precision"), 20) or "int8",
        "audio": _drama_text(payload.get("audio"), 40) or "generate",
        "model": _normalize_drama_model(model),
        "image_model": _normalize_drama_image_model(payload.get("image_model")),
        "chained_upscale": _normalize_drama_chained_upscale(payload.get("chained_upscale")),
        "qc_gate": bool(payload.get("qc_gate", True)),
        "require_keyframe_all": bool(payload.get("require_keyframe_all", False)),
        # 一采预览后精修开关；必须随项目持久化，否则刷新后设置丢失。
        "preview_refine": bool(payload.get("preview_refine")),
        "characters": [
            item
            for item in (
                _drama_asset(raw, "character")
                for raw in (characters if isinstance(characters, list) else [])[:64]
            )
            if item
        ],
        "scenes": [
            item
            for item in (
                _drama_asset(raw, "scene")
                for raw in (scenes if isinstance(scenes, list) else [])[:64]
            )
            if item
        ],
        "shots": [
            item
            for item in (
                _drama_shot(raw, index)
                for index, raw in enumerate((shots if isinstance(shots, list) else [])[:128])
            )
            if item
        ],
        "extensions": [
            item
            for item in (
                _drama_extension(raw, index)
                for index, raw in enumerate((extensions if isinstance(extensions, list) else [])[:64])
            )
            if item
        ],
        "render_job_id": _drama_text(payload.get("render_job_id"), 120),
        "render_status": _drama_text(payload.get("render_status"), 40),
        "render_output_url": _drama_text(payload.get("render_output_url"), 2000),
        # 一次性入队的逐镜任务映射：镜头 id -> 任务 id，用于顺序展示与断点恢复。
        "render_job_ids": {
            _drama_text(key, 120): _drama_text(value, 120)
            for key, value in list(
                (payload.get("render_job_ids") if isinstance(payload.get("render_job_ids"), dict) else {}).items()
            )[:128]
            if _drama_text(key, 120) and _drama_text(value, 120)
        },
        # 入队时的镜头指纹：任务期间若镜头被改动，完成结果不会被误判为可复用。
        "render_fingerprints": {
            _drama_text(key, 120): _drama_text(value, 200)
            for key, value in list(
                (
                    payload.get("render_fingerprints")
                    if isinstance(payload.get("render_fingerprints"), dict)
                    else {}
                ).items()
            )[:128]
            if _drama_text(key, 120) and _drama_text(value, 200)
        },
        # 逐镜渲染队列：按分镜顺序保存仍需生成的镜头 id，完成后清空。
        "render_queue": [
            _drama_text(item, 120)
            for item in (payload.get("render_queue") if isinstance(payload.get("render_queue"), list) else [])[:128]
            if _drama_text(item, 120)
        ],
        "status": _drama_text(payload.get("status"), 40) or "draft",
        "created_at": _drama_text(payload.get("created_at"), 80) or now,
        "updated_at": now,
    }
    return project

def validate_drama_project(project: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    keyframe_pending: list[int] = []
    needs_fix_shots: list[int] = []
    qc_gate = project.get("qc_gate", True) is not False
    require_keyframe_all = bool(project.get("require_keyframe_all"))
    model = project.get("model") if isinstance(project.get("model"), dict) else {}
    checkpoint = project.get("checkpoint") or model.get("checkpoint")
    if not checkpoint:
        errors.append("请选择视频主模型。")
    chained_upscale = (
        project.get("chained_upscale")
        if isinstance(project.get("chained_upscale"), dict)
        else {}
    )
    if chained_upscale.get("enabled") and not str(chained_upscale.get("upscaler") or "").strip():
        errors.append("已开启两阶段超分，请选择第二阶段超分模型。")

    characters = project.get("characters") or []
    scenes = project.get("scenes") or []
    shots = project.get("shots") or []
    extensions = project.get("extensions") or []
    if not shots and not extensions:
        errors.append("请先添加分镜或续写段。")
    if shots:
        if not project.get("style"):
            warnings.append("未填写统一影像风格，各镜头的视觉一致性可能不足。")
        missing_characters: list[str] = []
        missing_looks: list[str] = []
        missing_scenes: list[str] = []
        promptless_shots: list[int] = []
        state_missing_shots: list[int] = []
        chain_run = 0
        chain_overrun = False
        for index, shot in enumerate(shots, 1):
            # 用户主动跳过的镜头不参与生成与拼接，也不应阻塞预检；
            # 同时它打断了尾帧链，后续镜头按独立镜重新起算。
            if shot.get("skipped"):
                chain_run = 0
                continue
            if not shot.get("prompt"):
                promptless_shots.append(index)
            for character_id in shot.get("character_ids") or []:
                character = next(
                    (item for item in characters if item.get("id") == character_id),
                    None,
                )
                if character and not character.get("ref_path"):
                    name = character.get("name") or "未命名角色"
                    if name not in missing_characters:
                        missing_characters.append(name)
                bound_look_id = str((shot.get("looks") or {}).get(character_id) or "").strip()
                if character and bound_look_id:
                    look = next(
                        (
                            entry
                            for entry in (character.get("looks") or [])
                            if isinstance(entry, dict) and entry.get("id") == bound_look_id
                        ),
                        None,
                    )
                    if look and not look.get("ref_path"):
                        label = f"{character.get('name') or '未命名角色'}·{look.get('name') or '未命名造型'}"
                        if label not in missing_looks:
                            missing_looks.append(label)
            if shot.get("scene_id"):
                scene = next(
                    (item for item in scenes if item.get("id") == shot.get("scene_id")),
                    None,
                )
                if scene and not scene.get("ref_path"):
                    name = scene.get("name") or "未命名场景"
                    if name not in missing_scenes:
                        missing_scenes.append(name)
            if not shot.get("entry_state") or not shot.get("exit_state"):
                state_missing_shots.append(index)
            if shot.get("review") == "needs_fix" and shot.get("output_url"):
                needs_fix_shots.append(index)
            requires_keyframe = require_keyframe_all or bool(
                set(shot.get("risk_flags") or []) & DRAMA_HIGH_RISK_FLAGS
            )
            if qc_gate and requires_keyframe and (
                not shot.get("keyframe_path") or shot.get("review") != "approved"
            ):
                keyframe_pending.append(index)
            if index > 1 and shot.get("chain") is True:
                chain_run += 1
                if chain_run >= DRAMA_ANCHOR_INTERVAL:
                    chain_overrun = True
            else:
                chain_run = 0
        if promptless_shots:
            preview = "、".join(f"第 {i} 镜" for i in promptless_shots[:6])
            more = f" 等 {len(promptless_shots)} 镜" if len(promptless_shots) > 6 else ""
            errors.append(f"{preview}{more}缺少提示词。")
        if missing_characters:
            errors.append(f"以下角色还没有参考图：{'、'.join(missing_characters)}。请在「角色」页补齐。")
        if missing_looks:
            errors.append(f"以下造型还没有定妆设定图：{'、'.join(missing_looks)}。请在「角色」页选中对应造型后生成或上传。")
        if missing_scenes:
            errors.append(f"以下场景还没有参考图：{'、'.join(missing_scenes)}。请在「场景」页补齐。")
        if not characters:
            warnings.append("尚未创建角色，人物身份连续性会依赖提示词描述。")
        if not scenes:
            warnings.append("尚未创建场景，空间与光线连续性会依赖提示词描述。")
        if all(not item.get("refmod") for item in characters):
            warnings.append("角色尚未绑定 RefMod，跨镜头人物一致性可能不够稳定。")
        if state_missing_shots and any(
            shot.get("entry_state") or shot.get("exit_state") for shot in shots
        ):
            preview = "、".join(f"第 {i} 镜" for i in state_missing_shots[:6])
            more = f" 等 {len(state_missing_shots)} 镜" if len(state_missing_shots) > 6 else ""
            warnings.append(f"{preview}{more}缺少进入/结束状态，建议补齐镜头交接信息以保证跨镜承接。")
        if needs_fix_shots:
            preview = "、".join(f"第 {i} 镜" for i in needs_fix_shots[:6])
            more = f" 等 {len(needs_fix_shots)} 镜" if len(needs_fix_shots) > 6 else ""
            errors.append(f"{preview}{more}标记为「需修改」尚未修复，请先重跑并通过审片。")
        if keyframe_pending:
            preview = "、".join(f"第 {i} 镜" for i in keyframe_pending[:6])
            more = f" 等 {len(keyframe_pending)} 镜" if len(keyframe_pending) > 6 else ""
            errors.append(f"{preview}{more}还没试拍关键帧并点「通过」，才能生成整集。")
        if chain_overrun:
            warnings.append(f"存在连续超过 {DRAMA_ANCHOR_INTERVAL} 镜的尾帧衔接，建议在第 {DRAMA_ANCHOR_INTERVAL + 1} 镜改用定妆图重新开始，避免人物与色调漂移。")

    for index, extension in enumerate(extensions, 1):
        if not extension.get("source_path"):
            errors.append(f"第 {index} 个续写段缺少前续视频。")
        if not extension.get("prompt"):
            errors.append(f"第 {index} 个续写段缺少提示词。")

    reason_counts: dict[str, int] = {}
    reruns = 0
    for shot in shots:
        try:
            reruns += max(0, int(shot.get("rerun_count") or 0))
        except (TypeError, ValueError):
            pass
        code = str(shot.get("qc_code") or "")
        if code:
            reason_counts[code] = reason_counts.get(code, 0) + 1
    status = "blocked" if errors else ("ready" if not warnings else "attention")
    return {
        "ok": not errors,
        "status": status,
        "errors": errors,
        "warnings": warnings,
        "counts": {
            "characters": len(characters),
            "scenes": len(scenes),
            "shots": len(shots),
            "extensions": len(extensions),
        },
        "qc": {
            "gate": qc_gate,
            "strict": require_keyframe_all,
            "approved": sum(1 for item in shots if item.get("review") == "approved"),
            "needs_fix": len(needs_fix_shots),
            "keyframe_pending": len(keyframe_pending),
            "reruns": reruns,
            "reason_counts": reason_counts,
        },
    }

def _extract_json_array(content: str) -> list[Any]:
    """Extract the first JSON array from an AI response, tolerating code fences."""
    text = str(content or "").strip()
    if text.startswith("```"):
        text = text[3:]
        if text.lower().startswith("json"):
            text = text[4:]
        text = text.strip()
        if text.endswith("```"):
            text = text[:-3].strip()
    start = text.find("[")
    end = text.rfind("]")
    if start < 0 or end <= start:
        raise ApiError("AI 没有返回分镜列表（JSON 数组）。", 502)
    try:
        parsed = json.loads(text[start:end + 1])
    except (ValueError, UnicodeDecodeError) as error:
        raise ApiError("AI 返回的分镜格式无效，请重试。", 502) from error
    return parsed if isinstance(parsed, list) else []


def _extract_json_object(content: str) -> dict[str, Any]:
    """Extract a JSON object from an AI response, tolerating code fences."""
    text = str(content or "").strip()
    if text.startswith("```"):
        text = text[3:]
        if text.lower().startswith("json"):
            text = text[4:]
        text = text.strip()
        if text.endswith("```"):
            text = text[:-3].strip()
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        raise ApiError("AI 没有返回短剧起稿（JSON 对象）。", 502)
    try:
        parsed = json.loads(text[start:end + 1])
    except (ValueError, UnicodeDecodeError) as error:
        raise ApiError("AI 返回的短剧起稿格式无效，请重试。", 502) from error
    if not isinstance(parsed, dict):
        raise ApiError("AI 返回的短剧起稿格式无效，请重试。", 502)
    return parsed


def _normalize_ai_storyboard(
    raw_shots: list[Any],
    characters: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
    max_shots: int = 24,
) -> list[dict[str, Any]]:
    """Turn AI-returned shot dicts into editable shot payloads, mapping names to ids."""
    char_by_name = {
        str(item.get("name", "")).strip(): str(item.get("id", ""))
        for item in characters if isinstance(item, dict) and item.get("id")
    }
    scene_by_name = {
        str(item.get("name", "")).strip(): str(item.get("id", ""))
        for item in scenes if isinstance(item, dict) and item.get("id")
    }
    result: list[dict[str, Any]] = []
    for raw in raw_shots[:max_shots]:
        if not isinstance(raw, dict):
            continue
        prompt = _drama_text(raw.get("prompt") or raw.get("画面") or raw.get("shot"), 4000)
        if not prompt:
            continue
        dialogue = _drama_text(raw.get("dialogue") or raw.get("台词"), 1200)
        if dialogue and dialogue not in prompt:
            # 已是 H3 对白标记（(S1) + <d>[Chinese]…</d>）时原样追加，避免再套一层「台词：」。
            prompt = f"{prompt}\n{dialogue}" if "<d>" in dialogue.lower() else f"{prompt}\n台词：{dialogue}"
        raw_chars = raw.get("characters") or raw.get("角色") or []
        if isinstance(raw_chars, str):
            raw_chars = [part for part in re.split(r"[、,，/]", raw_chars) if part.strip()]
        char_ids: list[str] = []
        for name in raw_chars if isinstance(raw_chars, list) else []:
            key = str(name).strip()
            matched = char_by_name.get(key)
            if not matched:
                matched = next((cid for cname, cid in char_by_name.items() if key and (key in cname or cname in key)), "")
            if matched and matched not in char_ids:
                char_ids.append(matched)
        scene_name = _drama_text(raw.get("scene") or raw.get("场景"), 120)
        scene_id = scene_by_name.get(scene_name, "")
        if not scene_id and scene_name:
            scene_id = next((sid for sname, sid in scene_by_name.items() if scene_name in sname or sname in scene_name), "")
        try:
            seconds = float(raw.get("seconds") or raw.get("时长") or 5)
        except (TypeError, ValueError):
            seconds = 5.0
        if not math.isfinite(seconds):
            seconds = 5.0
        result.append({
            "prompt": prompt,
            "seconds": round(min(15.0, max(1.0, seconds)), 2),
            "character_ids": char_ids,
            "character_names": raw_chars if isinstance(raw_chars, list) else [],
            "scene_id": scene_id,
            "scene_name": scene_name,
            "entry_state": _drama_text(raw.get("entry_state") or raw.get("进入状态"), 600),
            "exit_state": _drama_text(raw.get("exit_state") or raw.get("结束状态"), 600),
            "transition": _drama_text(raw.get("transition") or raw.get("衔接方式"), 300),
            "risk_flags": _drama_risk_flags(raw.get("risk_flags") or raw.get("风险标注")),
            "wardrobe": _drama_text(raw.get("wardrobe") or raw.get("换装"), 300),
        })
    return result


def _extract_ai_storyboard_missing_assets(
    raw_shots: list[Any],
    characters: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
) -> dict[str, list[str]]:
    """Collect character/scene names in AI shots that have no matching existing asset.

    The frontend can turn these into confirmed pending assets before writing the
    storyboard, so AI-generated names are not silently dropped and shots can be
    bound to the same reference image later.
    """
    char_names = {
        str(item.get("name", "")).strip()
        for item in characters if isinstance(item, dict) and item.get("name")
    }
    scene_names = {
        str(item.get("name", "")).strip()
        for item in scenes if isinstance(item, dict) and item.get("name")
    }
    missing_characters: list[str] = []
    missing_scenes: list[str] = []

    def is_matched(name: str, existing: set[str]) -> bool:
        if not name:
            return True
        if name in existing:
            return True
        return any(name in other or other in name for other in existing)

    for raw in raw_shots:
        if not isinstance(raw, dict):
            continue
        raw_chars = raw.get("characters") or raw.get("角色") or []
        if isinstance(raw_chars, str):
            raw_chars = [part for part in re.split(r"[、,，/]", raw_chars) if part.strip()]
        if isinstance(raw_chars, list):
            for name in raw_chars[:12]:
                clean = _drama_text(name, 120)
                if clean and not is_matched(clean, char_names) and clean not in missing_characters:
                    missing_characters.append(clean)
        scene_name = _drama_text(raw.get("scene") or raw.get("场景"), 120)
        if scene_name and not is_matched(scene_name, scene_names) and scene_name not in missing_scenes:
            missing_scenes.append(scene_name)
    return {"characters": missing_characters, "scenes": missing_scenes}


def _normalize_ai_drama_assets(
    raw_characters: list[Any],
    raw_scenes: list[Any],
    raw_shots: list[Any] | tuple[Any, ...] = (),
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    characters: list[dict[str, Any]] = []
    scenes: list[dict[str, Any]] = []
    seen_characters: set[str] = set()
    seen_scenes: set[str] = set()

    def add_character(name: Any, description: Any = "", appearance: Any = "") -> None:
        clean_name = _drama_text(name, 120)
        if not clean_name or clean_name in seen_characters or len(characters) >= 12:
            return
        asset = _drama_asset(
            {
                "name": clean_name,
                "description": description,
                "appearance": appearance,
            },
            "character",
        )
        if asset:
            seen_characters.add(clean_name)
            characters.append(asset)

    def add_scene(name: Any, description: Any = "", style: Any = "") -> None:
        clean_name = _drama_text(name, 120)
        if not clean_name or clean_name in seen_scenes or len(scenes) >= 16:
            return
        asset = _drama_asset(
            {
                "name": clean_name,
                "description": description,
                "style": style,
            },
            "scene",
        )
        if asset:
            seen_scenes.add(clean_name)
            scenes.append(asset)

    for item in raw_characters[:12]:
        if isinstance(item, dict):
            add_character(
                item.get("name") or item.get("角色"),
                item.get("description") or item.get("描述"),
                item.get("appearance") or item.get("外貌"),
            )
        else:
            add_character(item)

    for item in raw_scenes[:16]:
        if isinstance(item, dict):
            add_scene(
                item.get("name") or item.get("场景"),
                item.get("description") or item.get("描述"),
                item.get("style") or item.get("风格"),
            )
        else:
            add_scene(item)

    # Keep references from otherwise-valid shots even when the model forgot to
    # declare the matching asset in the top-level lists.
    for raw_shot in raw_shots:
        if not isinstance(raw_shot, dict):
            continue
        raw_names = raw_shot.get("characters") or raw_shot.get("角色") or []
        if isinstance(raw_names, str):
            raw_names = [part for part in re.split(r"[、,，/]", raw_names) if part.strip()]
        if isinstance(raw_names, list):
            for name in raw_names[:12]:
                add_character(name)
        add_scene(raw_shot.get("scene") or raw_shot.get("场景"))

    return characters, scenes


def _normalize_ai_drama_episodes(
    raw_episodes: list[Any],
    episode_count: int,
    logline: str = "",
) -> list[dict[str, Any]]:
    try:
        count = int(episode_count or 0)
    except (TypeError, ValueError):
        count = 0
    count = min(30, max(0, count))
    episodes: list[dict[str, Any]] = []
    for index in range(count):
        item = raw_episodes[index] if index < len(raw_episodes) and isinstance(raw_episodes[index], dict) else {}
        number = index + 1
        episode_title = _drama_text(item.get("title") or item.get("标题"), 80) or f"第{number}集"
        synopsis = _drama_text(item.get("synopsis") or item.get("梗概"), 1200)
        if not synopsis and index == 0:
            synopsis = logline
        hook = _drama_text(item.get("hook") or item.get("钩子"), 400)
        episodes.append({
            "number": number,
            "title": episode_title,
            "synopsis": synopsis,
            "hook": hook,
        })
    return episodes


def _normalize_ai_drama_plan(
    raw: dict[str, Any],
    fallback_idea: str = "",
    max_shots: int = 6,
    episode_count: int = 1,
    fallback_style: str = "",
    fallback_genre: str = "",
    fallback_aspect: str = "",
    episode_seconds: int = 0,
) -> dict[str, Any]:
    try:
        shot_limit = int(max_shots or 6)
    except (TypeError, ValueError):
        shot_limit = 6
    shot_limit = min(12, max(1, shot_limit))
    try:
        target_seconds = int(float(episode_seconds or 0))
    except (TypeError, ValueError):
        target_seconds = 0
    target_seconds = min(600, max(0, target_seconds))
    raw_shots = raw.get("shots") if isinstance(raw.get("shots"), list) else []
    raw_characters = raw.get("characters") if isinstance(raw.get("characters"), list) else []
    raw_scenes = raw.get("scenes") if isinstance(raw.get("scenes"), list) else []
    characters, scenes = _normalize_ai_drama_assets(raw_characters, raw_scenes, raw_shots[:shot_limit])
    idea = _drama_text(fallback_idea, 2000)
    title = _drama_text(raw.get("title"), 60) or "AI 短剧草稿"
    logline = _drama_text(raw.get("logline"), 400) or idea[:400]
    style = _drama_text(raw.get("style"), 2000) or _drama_text(fallback_style, 2000)
    genre = _drama_text(raw.get("genre"), 400) or _drama_text(fallback_genre, 400)
    aspect = _drama_text(fallback_aspect, 20) or _drama_text(raw.get("aspect"), 20) or "9:16"
    raw_episodes = raw.get("episodes") if isinstance(raw.get("episodes"), list) else []
    try:
        count = int(episode_count or 1)
    except (TypeError, ValueError):
        count = 1
    count = min(30, max(1, count))
    episodes = _normalize_ai_drama_episodes(raw_episodes, count, logline)
    return {
        "title": title,
        "logline": logline,
        "style": style,
        "genre": genre,
        "aspect": aspect,
        "episode_count": count,
        "shots_per_episode": shot_limit,
        "episode_seconds": target_seconds,
        "episodes": episodes,
        "characters": characters,
        "scenes": scenes,
    }


def _normalize_ai_drama_draft(
    raw: dict[str, Any],
    fallback_idea: str = "",
    max_shots: int = 12,
    episode_count: int = 1,
    fallback_style: str = "",
    fallback_genre: str = "",
    fallback_aspect: str = "",
    episode_seconds: int = 0,
) -> dict[str, Any]:
    """Normalize a series plan plus its first episode into editable project assets."""
    raw_shots = raw.get("shots") if isinstance(raw.get("shots"), list) else []
    plan = _normalize_ai_drama_plan(
        raw,
        fallback_idea=fallback_idea,
        max_shots=max_shots,
        episode_count=episode_count,
        fallback_style=fallback_style,
        fallback_genre=fallback_genre,
        fallback_aspect=fallback_aspect,
        episode_seconds=episode_seconds,
    )
    shots = _normalize_ai_storyboard(
        raw_shots,
        plan["characters"],
        plan["scenes"],
        max_shots=max_shots,
    )
    if not shots:
        raise ApiError("AI 没有返回可用的分镜，请重试或换模型。", 502)
    return {
        **plan,
        "script": _drama_text(raw.get("script"), 12000) or _drama_text(fallback_idea, 2000),
        "shots": shots,
    }


class DramaProjectStore:
    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or DRAMA_PROJECTS_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        # 每次写入递增，供调用方（如任务归类缓存）判断是否需要重新读取磁盘。
        self.revision = 0

    def _path(self, project_id: str) -> Path:
        value = str(project_id or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ApiError("短剧项目 ID 无效。", 400)
        path = (self.directory / f"{value}.json").resolve()
        if path.parent != self.directory.resolve():
            raise ApiError("短剧项目路径无效。", 403)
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

    def get(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("短剧项目不存在。", 404)
        return with_record_revision(value)

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        project = _normalize_drama_project(payload)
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
            project = _normalize_drama_project(merged, project_id)
            project["rev"] = revision
            write_json_atomic(self._path(project_id), project)
            self.revision += 1
        return project

    def delete(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        if not path.is_file():
            raise ApiError("短剧项目不存在。", 404)
        with self.lock:
            path.unlink()
            self.revision += 1
        return {"ok": True, "id": project_id}

    def preflight(
        self,
        project_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        # 传入 payload 时校验调用方当前的版本，避免刚改完就检查却读到旧的已保存版本。
        project = (
            _normalize_drama_project(payload, project_id)
            if isinstance(payload, dict) and payload
            else self.get(project_id)
        )
        validation = validate_drama_project(project)
        validation["project"] = project
        return validation

class DramaSeriesStore:
    """Shared asset library for a drama series (characters, scenes, style and model).

    An episode project references a series by id; the series is the single source of
    truth for reusable assets, so editing a character once updates every episode.
    """

    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or DRAMA_SERIES_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.revision = 0

    def _path(self, series_id: str) -> Path:
        value = str(series_id or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ApiError("短剧系列 ID 无效。", 400)
        path = (self.directory / f"{value}.json").resolve()
        if path.parent != self.directory.resolve():
            raise ApiError("短剧系列路径无效。", 403)
        return path

    def list(self) -> list[dict[str, Any]]:
        with self.lock:
            series = []
            for path in self.directory.glob("*.json"):
                value = read_json(path, None)
                if isinstance(value, dict) and value.get("id"):
                    series.append(with_record_revision(value))
            series.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
            return series

    def get(self, series_id: str) -> dict[str, Any]:
        path = self._path(series_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("短剧系列不存在。", 404)
        return with_record_revision(value)

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        series = _normalize_drama_series(payload)
        series = with_record_revision({**series, "rev": 1})
        with self.lock:
            write_json_atomic(self._path(series["id"]), series)
            self.revision += 1
        return series

    def update(self, series_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            existing = self.get(series_id)
            revision = next_record_revision(existing, payload)
            merged = {**existing, **payload, "id": series_id, "created_at": existing.get("created_at")}
            series = _normalize_drama_series(merged, series_id)
            series["rev"] = revision
            write_json_atomic(self._path(series_id), series)
            self.revision += 1
        return series

    def delete(self, series_id: str) -> dict[str, Any]:
        path = self._path(series_id)
        if not path.is_file():
            raise ApiError("短剧系列不存在。", 404)
        with self.lock:
            path.unlink()
            self.revision += 1
        return {"ok": True, "id": series_id}
