"""Feature-level render parameter compilers shared by precheck and command building.

Contains the P0/P1 feature wrappers (batch seeds, prompt enrichment, structured
LoRA/dual-pass resolution) extracted from ``commands.py`` so the command
builder stays focused on CLI assembly.
"""
from __future__ import annotations

import math
import re
import secrets
from pathlib import Path
from typing import Any

from webui.base.core import (
    H3_MAX_SINGLE_PASS_FRAMES,
    H3_REF2VA_SWAP_LORA,
    SAMPLERS,
    UPSCALE_IMAGE_EXTENSIONS,
    ApiError,
)
from webui.base.field_meta import BATCH_SEED_MODES
from webui.engine.render_flags import (
    _checkpoint_declared_precision,
    _find_in_models,
    _parse_decode,
    _parse_float_in_range,
    _parse_onoff,
    _parse_required_path,
    _parse_reuse_schedule,
    _parse_step_number,
    _payload_bool,
)
from webui.engine.tela_caps import supports_flag

DUAL_PASS_LATENT_SUFFIX = "_p1_latent.safetensors"

_COMPLETE_PROMPT_RE = re.compile(
    r"<Video\s+\d+>|<Audio\s+\d+>|^\s*(subject_definitions:|integrated_multimodal_description:|"
    r"For the target video|How the reference pictures align|#\s*H3|##\s*【)",
    re.IGNORECASE | re.MULTILINE,
)

def expand_batch_seeds(
    base_seed: Any, count: Any = 1, seed_mode: Any = "random"
) -> list[int]:
    """Expand a base seed into 1..10 seeds according to ``seed_mode``."""
    try:
        n = int(count)
    except (TypeError, ValueError):
        n = 1
    n = max(1, min(10, n))
    try:
        seed_val = int(base_seed)
    except (TypeError, ValueError):
        seed_val = -1
    if seed_val < -1:
        seed_val = -1
    mode = str(seed_mode or "random").strip().lower()
    if mode not in BATCH_SEED_MODES:
        mode = "random"
    if n == 1:
        return [seed_val]
    if mode == "same":
        shared = seed_val if seed_val >= 0 else (secrets.randbelow(2_000_000_000) + 1)
        return [shared] * n
    if mode == "increment":
        start = seed_val if seed_val >= 0 else (secrets.randbelow(2_000_000_000) + 1)
        return [start + idx for idx in range(n)]
    return [-1] * n

def _maybe_augment_prompt(
    prompt: str,
    *,
    mode: str,
    references: list[dict[str, Any]],
    keep_raw_prompt: bool,
) -> tuple[str, bool]:
    """Prefix reference tags for multimodal prompts unless ``keep_raw_prompt``."""
    if keep_raw_prompt or not prompt or not references or mode != "ref2va":
        return prompt, False
    if re.search(r"<(?:picture|video|audio|subject)\s*\d+>", prompt, re.IGNORECASE):
        return prompt, False
    if _COMPLETE_PROMPT_RE.search(prompt):
        return prompt, False
    images = sum(1 for item in references if item.get("kind") == "image")
    videos = sum(1 for item in references if item.get("kind") == "video")
    audios = sum(1 for item in references if item.get("kind") == "audio")
    tags = [f"<Picture {idx}>" for idx in range(1, images + 1)]
    tags += [f"<Video {idx}>" for idx in range(1, videos + 1)]
    tags += [f"<Audio {idx}>" for idx in range(1, audios + 1)]
    if not tags:
        return prompt, False
    return f"Using multimodal references ({', '.join(tags)}): {prompt}", True

def _color_match_source(params: dict[str, Any]) -> str:
    """Source image used by ``color_match`` (image mode only)."""
    if str(params.get("mode") or "").strip().lower() != "image":
        return ""
    canvas = str(params.get("canvas") or "").strip()
    if canvas and Path(canvas).is_file() and Path(canvas).suffix.lower() in UPSCALE_IMAGE_EXTENSIONS:
        return canvas
    raw_refs = params.get("refs")
    if isinstance(raw_refs, list):
        for item in raw_refs:
            if not isinstance(item, dict):
                continue
            path = str(item.get("path") or "")
            if not path:
                continue
            if str(item.get("kind") or "") == "image" or Path(path).suffix.lower() in UPSCALE_IMAGE_EXTENSIONS:
                if Path(path).is_file():
                    return path
    return ""

def _parse_lora_mode(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"fold", "branch", "ref"}:
        raise ApiError("LoRA 挂载模式仅支持 auto、fold、branch 或 ref。")
    return text

def _normalize_lora_strength(value: Any, label: str, default: float = 1.0) -> float:
    if value is None or (isinstance(value, str) and not value.strip()):
        return float(default)
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}无效。") from error
    if not math.isfinite(number) or number < 0 or number > 5:
        raise ApiError(f"{label}应在 0 到 5 之间。")
    return number

_LORA_SIGMA_RE = re.compile(r"^(\d+(?:\.\d+)?|\.\d+)\.\.(\d+(?:\.\d+)?|\.\d+)$")
_LORA_BLOCK_TOKEN_RE = re.compile(r"^(\d+)(?:\.\.(\d+))?$")


def _normalize_lora_sigma(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text or text in {"off", "none"}:
        return ""
    if text.startswith("sigma="):
        text = text[len("sigma="):].strip()
    match = _LORA_SIGMA_RE.fullmatch(text)
    if not match:
        raise ApiError("LoRA sigma 门控格式应为 <lo>..<hi>，例如 0.76..1.0。")
    low = float(match.group(1))
    high = float(match.group(2))
    if low < 0.0 or high > 1.0 or low > high:
        raise ApiError("LoRA sigma 门控需满足 0 ≤ lo ≤ hi ≤ 1。")
    return f"{low:g}..{high:g}"


def _normalize_lora_blocks(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text or text in {"off", "none"}:
        return ""
    if text.startswith("blocks="):
        text = text[len("blocks="):].strip()
    parts = [part.strip() for part in text.split(",")]
    if not parts or any(not part for part in parts):
        raise ApiError("LoRA blocks 门控格式应为 N 或 N..M，逗号分隔，例如 0..41 或 0,5..12。")
    normalized: list[str] = []
    for part in parts:
        match = _LORA_BLOCK_TOKEN_RE.fullmatch(part)
        if not match:
            raise ApiError("LoRA blocks 门控格式应为 N 或 N..M，逗号分隔，例如 0..41 或 0,5..12。")
        start = int(match.group(1))
        end = int(match.group(2)) if match.group(2) is not None else start
        if end < start:
            raise ApiError("LoRA blocks 范围需满足 start ≤ end。")
        normalized.append(f"{start}..{end}" if match.group(2) is not None else str(start))
    return ",".join(normalized)


def _validate_lora_gating(sigma: str, blocks: str, modifier: str) -> None:
    if sigma and modifier != "branch":
        raise ApiError("LoRA sigma 门控仅支持 branch 修饰符。")
    if blocks and modifier not in {"fold", "branch"}:
        raise ApiError("LoRA blocks 门控仅支持 fold 或 branch 修饰符。")


def _extra_lora_entries(
    payload: dict[str, Any], default_mode: str = ""
) -> list[dict[str, Any]]:
    """Normalize legacy ``lora2`` + ``extra_loras`` into file/strength/mode entries."""
    entries: list[dict[str, Any]] = []

    def push(raw: Any, fallback_strength: float = 1.0) -> None:
        mode_raw = default_mode or "auto"
        sigma_raw: Any = ""
        blocks_raw: Any = ""
        if isinstance(raw, dict):
            file_text = str(
                raw.get("file")
                or raw.get("lora")
                or raw.get("name")
                or raw.get("path")
                or ""
            ).strip()
            strength_raw = raw.get("strength", fallback_strength)
            mode_raw = str(
                raw.get("mode") or raw.get("modifier") or mode_raw
            ).strip().lower()
            sigma_raw = raw.get("sigma", "")
            blocks_raw = raw.get("blocks", "")
        elif isinstance(raw, str):
            text = raw.strip()
            if not text:
                return
            parts = text.split(":")
            while len(parts) > 1:
                tail = parts[-1].strip()
                tail_low = tail.lower()
                if tail_low.startswith("sigma="):
                    sigma_raw = tail[len("sigma="):].strip()
                    parts.pop()
                    continue
                if tail_low.startswith("blocks="):
                    blocks_raw = tail[len("blocks="):].strip()
                    parts.pop()
                    continue
                break
            if len(parts) >= 2 and parts[-1].strip().lower() in {
                "auto",
                "fold",
                "branch",
                "ref",
            }:
                mode_raw = parts.pop().strip().lower()
            if len(parts) >= 2 and re.fullmatch(r"\d+(?:\.\d+)?", parts[-1].strip()):
                strength_raw = parts.pop().strip()
            else:
                strength_raw = fallback_strength
            file_text = ":".join(parts).strip()
        else:
            return
        low = file_text.lower()
        if not file_text or low in {"none", "off", "auto"}:
            return
        if mode_raw not in {"auto", "fold", "branch", "ref"}:
            raise ApiError("LoRA 修饰符仅支持 fold、branch 或 ref。")
        strength = _normalize_lora_strength(strength_raw, "额外 LoRA 强度", fallback_strength)
        sigma = _normalize_lora_sigma(sigma_raw)
        blocks = _normalize_lora_blocks(blocks_raw)
        entries.append(
            {
                "file": file_text,
                "strength": strength,
                "mode": mode_raw,
                "sigma": sigma,
                "blocks": blocks,
            }
        )

    lora2 = str(payload.get("lora2") or "").strip()
    if lora2 and lora2.lower() not in {"none", "off", "auto"}:
        lora2_strength = _normalize_lora_strength(
            payload.get("lora2_strength"), "附加 LoRA 2 强度", 1.0
        )
        push(lora2, lora2_strength)
    extra = payload.get("extra_loras")
    if extra not in (None, ""):
        if not isinstance(extra, list):
            raise ApiError("额外 LoRA 必须是列表。")
        for item in extra:
            push(item, 1.0)
    return entries

def _resolve_render_loras(
    payload: dict[str, Any],
    settings: dict[str, Any],
    checkpoint: str,
    h3_ref2va_swap: bool,
    preset: str,
) -> tuple[list[dict[str, Any]], str]:
    """Normalize LoRA entries and auto-attach the H3 Ref2VA swap LoRA when missing."""
    loras: list[dict[str, Any]] = []
    prequantized_checkpoint = _is_prequantized_checkpoint(checkpoint)
    lora_mode = _parse_lora_mode(payload.get("lora_mode"))
    seen_keys: set[tuple[str, str, str]] = set()
    for raw in payload.get("loras") or []:
        if not isinstance(raw, dict):
            continue
        path = Path(str(raw.get("path") or ""))
        if not path.is_file():
            raise ApiError(f"找不到 LoRA 文件：{path}")
        try:
            strength = float(raw.get("strength", 1.0))
        except (TypeError, ValueError) as error:
            raise ApiError("LoRA 强度无效。") from error
        if strength < 0 or strength > 5:
            raise ApiError("LoRA 强度应在 0 到 5 之间。")
        modifier = str(raw.get("modifier") or "").strip().lower()
        if not modifier:
            modifier = lora_mode
        if modifier and modifier not in {"fold", "branch", "ref"}:
            raise ApiError("LoRA 修饰符仅支持 fold、branch 或 ref。")
        if prequantized_checkpoint and modifier in {"", "fold"}:
            modifier = "branch"
        sigma = _normalize_lora_sigma(raw.get("sigma"))
        blocks = _normalize_lora_blocks(raw.get("blocks"))
        _validate_lora_gating(sigma, blocks, modifier)
        resolved = str(path.resolve())
        key = (resolved.lower(), sigma, blocks)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        loras.append(
            {
                "path": resolved,
                "strength": strength,
                "modifier": modifier,
                "sigma": sigma,
                "blocks": blocks,
            }
        )
    for entry in _extra_lora_entries(payload, lora_mode):
        resolved = _resolve_lora_payload_path(entry["file"], Path(settings["models_dir"]), "附加 LoRA")
        modifier = "" if entry["mode"] in {"", "auto"} else entry["mode"]
        if prequantized_checkpoint and modifier in {"", "fold"}:
            modifier = "branch"
        sigma = entry.get("sigma") or ""
        blocks = entry.get("blocks") or ""
        _validate_lora_gating(sigma, blocks, modifier)
        key = (resolved.lower(), sigma, blocks)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        loras.append(
            {
                "path": resolved,
                "strength": entry["strength"],
                "modifier": modifier,
                "sigma": sigma,
                "blocks": blocks,
            }
        )
    auto_swap_lora = ""
    if h3_ref2va_swap and not loras and preset != "anyflow2-ref2va":
        pika_lora = Path(settings["models_dir"]) / "loras" / H3_REF2VA_SWAP_LORA
        if pika_lora.is_file():
            loras = [{
                "path": str(pika_lora.resolve()),
                "strength": 1.0,
                "modifier": "",
                "sigma": "",
                "blocks": "",
            }]
            auto_swap_lora = pika_lora.name
    return loras, auto_swap_lora

def _resolve_repro_flags(payload: dict[str, Any]) -> tuple[Any, ...]:
    """Parse reproducibility / latent handoff / fine sampling flags in one place."""
    return (
        _parse_required_path(payload.get("from_path"), "复现源文件"),
        _parse_required_path(payload.get("request_path"), "编码请求文件"),
        _parse_required_path(payload.get("save_request"), "保存请求路径"),
        _parse_decode(payload.get("decode")),
        _parse_step_number(payload.get("stop_after_step"), "早停步数"),
        _parse_required_path(payload.get("stop_preview"), "早停预览路径"),
        _parse_step_number(payload.get("resume_step"), "续跑步数"),
        _parse_float_in_range(payload.get("step_cache_thresh"), "Step Cache 阈值", 0.0001, 100.0),
        _parse_float_in_range(payload.get("step_cache_alpha"), "Step Cache 外推系数", -1.0, 2.0),
        _parse_onoff(payload.get("reuse")),
        _parse_step_number(payload.get("reuse_blocks"), "KV 复用块数", 0, 200),
        _parse_step_number(payload.get("reuse_anchor"), "KV 复用起始步", 0, 200),
        _parse_reuse_schedule(payload.get("reuse_schedule")),
        _parse_float_in_range(payload.get("prefix_noise_aug"), "前缀噪声增强", 0.0, 0.5),
        _parse_onoff(payload.get("strict_fastpath")),
        _parse_required_path(payload.get("guides"), "提示词列表文件"),
    )

class _PreviewDegrade(Exception):
    """Raised when preview-mode dual pass must silently fall back to single pass."""


def _empty_dual_info(enabled: bool, preview: bool = False) -> dict[str, Any]:
    return {
        "enabled": enabled,
        "active": False,
        "preview": preview,
        "degraded_reason": "",
        "split_step": 0,
        "total_steps": 0,
        "split_sigma": None,
        "sampler": "",
        "spark_mode": "",
        "lora": "",
        "lora_strength": 1.0,
        "extra_loras": [],
    }


def _resolve_dual_pass(*args: Any, **kwargs: Any) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Resolve dual-pass, degrading to single pass instead of blocking in preview mode."""
    preview_mode = bool(kwargs.get("preview_mode", False))
    payload = args[0] if args else kwargs.get("payload", {})
    enabled = preview_mode or _payload_bool(payload.get("dual_pass_enabled"), default=False)
    try:
        return _resolve_dual_pass_impl(*args, **kwargs)
    except _PreviewDegrade as error:
        # Degraded to a regular single pass: no preview latent, no refine handoff.
        info = _empty_dual_info(enabled, preview=False)
        info["degraded_reason"] = str(error)
        return info, []


def _resolve_dual_pass_impl(
    payload: dict[str, Any],
    *,
    mode: str,
    preview_mode: bool = False,
    storyboard_active: bool,
    frames: int,
    canvas: str,
    mask: str,
    denoise: float | None,
    facefix: bool,
    dub: str,
    remake: str,
    dwd_adapter: str,
    latent_upscaler: str,
    spectral: str,
    steps: int,
    knots: str,
    window_frames: str,
    window_overlap: str,
    decode: str,
    stop_after_step: Any,
    stop_preview: str,
    resume_step: Any,
    from_path: str = "",
    request_path: str = "",
    save_request: str = "",
    capabilities: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Validate same-resolution dual-pass handoff (two-pass at identical size).

    Returns ``(info, conflicts)``. ``info["active"]`` is True only when the
    wrapper can compile into paired ``--stop-after-step`` / ``--resume-step``
    commands. Shared by precheck and command building so both agree.
    """
    enabled = preview_mode or _payload_bool(payload.get("dual_pass_enabled"), default=False)
    info: dict[str, Any] = _empty_dual_info(enabled, preview_mode)
    if not enabled:
        return info, []
    conflicts: list[dict[str, Any]] = []

    def add(code: str, message: str, fix_label: str = "", fix_patch: dict[str, Any] | None = None) -> None:
        if preview_mode:
            raise _PreviewDegrade(message)
        conflicts.append(_precheck_conflict(code, "error", message, fix_label, fix_patch))

    if isinstance(capabilities, dict) and capabilities.get("probed"):
        missing = [
            flag
            for flag in ("--stop-after-step", "--resume-step")
            if not supports_flag(capabilities, flag)
        ]
        if missing:
            add(
                "dual_pass_requires_selflift",
                f"当前 Tela 不支持 {' / '.join(missing)}，无法启用同分辨率双采接力（请升级 Tela 或关闭双采）。",
                "关闭双采接力",
                {"dual_pass_enabled": False},
            )
            return info, conflicts

    unsupported: list[str] = []
    if mode == "image":
        unsupported.append("图片创作")
    if storyboard_active:
        unsupported.append("故事板分镜")
    if canvas or mask or facefix or (denoise is not None and denoise < 1.0):
        unsupported.append("局部重绘/画布/遮罩/人脸修复")
    if dub:
        unsupported.append("配音视频")
    if remake == "on":
        unsupported.append("Viggle Remake")
    if dwd_adapter:
        unsupported.append("DWD 适配器")
    if unsupported:
        add(
            "dual_pass_unsupported_submode",
            f"同分辨率双采接力不支持{'、'.join(unsupported)}；请关闭双采或切换回常规工作流。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
    if latent_upscaler:
        add(
            "dual_pass_latent_upscaler_mutex",
            "同分辨率双采接力与潜空间超分（--latent-upscaler）互斥（二采依赖 --resume-step）。请关闭其一。",
            "关闭潜空间超分",
            {"latent_upscaler": ""},
        )
    if spectral:
        add(
            "dual_pass_spectral_mutex",
            "同分辨率双采接力与 Spectral 互斥（--resume-step 不接受 --spectral）。请关闭其一。",
            "关闭 Spectral",
            {"spectral": ""},
        )
    if from_path or request_path or save_request:
        add(
            "dual_pass_replay_mutex",
            "双采接力无法与 --from / --request / --save-request 同时使用。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
    if stop_after_step or stop_preview or resume_step:
        add(
            "dual_pass_manual_handoff_mutex",
            "双采接力会自动生成 --stop-after-step / --resume-step；请先清空手动填写的早停/续跑参数。",
            "清空手动早停/续跑",
            {"stop_after_step": "", "stop_preview": "", "resume_step": ""},
        )
    if decode == "off":
        add(
            "dual_pass_decode_off_mutex",
            "双采接力最终阶段需要解码成片，不支持 --decode off。",
            "清除解码开关",
            {"decode": ""},
        )
    if str(window_frames or "").strip() not in {"", "0"} or str(window_overlap or "").strip() not in {"", "0"}:
        add(
            "dual_pass_window_mutex",
            "同分辨率双采接力为单次直出，不支持长视频分窗（--window-frames）。",
            "清空窗口参数",
            {"window_frames": "", "window_overlap": ""},
        )
    elif mode != "image" and not storyboard_active and frames > H3_MAX_SINGLE_PASS_FRAMES:
        add(
            "dual_pass_long_video_mutex",
            f"同分辨率双采接力仅支持单次直出（不超过约 {H3_MAX_SINGLE_PASS_FRAMES} 帧 / 约 22 秒）；"
            f"当前 {frames} 帧，请缩短时长或关闭双采。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
    if conflicts:
        return info, conflicts

    knot_list = [item.strip() for item in str(knots or "").split(",") if item.strip()]
    total_steps = (len(knot_list) - 1) if len(knot_list) >= 2 else int(steps or 0)
    info["total_steps"] = total_steps
    if total_steps < 2:
        add(
            "dual_pass_steps_too_few",
            "启用同分辨率双采需先设置至少 2 步采样（--steps 或 --knots）。",
            "关闭双采接力",
            {"dual_pass_enabled": False},
        )
        return info, conflicts

    recommended = max(1, total_steps - 3)
    raw_split = payload.get("dual_pass_split_step")
    if raw_split in (None, "") or (isinstance(raw_split, str) and not raw_split.strip()):
        split_step = recommended
    else:
        try:
            split_step = int(str(raw_split).strip())
        except (TypeError, ValueError):
            add(
                "dual_pass_invalid_split_step",
                f"双采切分步数 ({raw_split}) 无效：需满足 1 ≤ 切分步数 < 总步数 ({total_steps})。",
                f"设为 {recommended} 步切分",
                {"dual_pass_split_step": recommended},
            )
            return info, conflicts
        if not (1 <= split_step < total_steps):
            add(
                "dual_pass_invalid_split_step",
                f"双采切分步数 ({split_step}) 无效：需满足 1 ≤ 切分步数 < 总步数 ({total_steps})。",
                f"设为 {recommended} 步切分",
                {"dual_pass_split_step": recommended},
            )
            return info, conflicts

    split_sigma: float | None = None
    if len(knot_list) >= 2 and split_step < len(knot_list):
        try:
            split_sigma = float(knot_list[split_step])
        except ValueError:
            split_sigma = None

    sampler_raw = str(payload.get("dual_pass_sampler") or "").strip().lower()
    p2_sampler = ""
    if sampler_raw and sampler_raw not in {"auto", "inherit"}:
        if sampler_raw not in SAMPLERS:
            add(
                "dual_pass_invalid_sampler",
                f"二采采样器 {sampler_raw} 无效，仅支持：{'、'.join(SAMPLERS)}。",
                "继承一采采样器",
                {"dual_pass_sampler": ""},
            )
            return info, conflicts
        p2_sampler = sampler_raw

    spark_raw = str(payload.get("dual_pass_spark_mode") or "").strip().lower()
    if spark_raw in {"", "auto", "inherit"}:
        p2_spark = ""
    elif spark_raw in {"on", "off"}:
        p2_spark = spark_raw
    else:
        add(
            "dual_pass_invalid_spark_mode",
            "二采 Spark 模式仅支持继承、on 或 off。",
            "继承一采 Spark",
            {"dual_pass_spark_mode": ""},
        )
        return info, conflicts

    raw_lora_strength = payload.get("dual_pass_lora_strength")
    lora_strength = 1.0
    if raw_lora_strength not in (None, "") and not (
        isinstance(raw_lora_strength, str) and not raw_lora_strength.strip()
    ):
        try:
            lora_strength = float(str(raw_lora_strength).strip())
        except (TypeError, ValueError):
            lora_strength = -1.0
        if not (0.0 <= lora_strength <= 5.0):
            add(
                "dual_pass_invalid_lora_strength",
                "二采 LoRA 强度应是 0 到 5 之间的数字。",
                "设为 1.0",
                {"dual_pass_lora_strength": 1.0},
            )
            return info, conflicts
    extra_raw = payload.get("dual_pass_extra_loras")
    if extra_raw in (None, ""):
        extra_loras: list[Any] = []
    elif not isinstance(extra_raw, list):
        add(
            "dual_pass_invalid_extra_loras",
            "二采额外 LoRA 必须是列表。",
            "清空额外 LoRA",
            {"dual_pass_extra_loras": []},
        )
        return info, conflicts
    else:
        extra_loras = extra_raw

    info.update(
        {
            "active": True,
            "split_step": split_step,
            "split_sigma": split_sigma,
            "sampler": p2_sampler,
            "spark_mode": p2_spark,
            "lora": str(payload.get("dual_pass_lora") or "").strip(),
            "lora_strength": lora_strength,
            "extra_loras": extra_loras,
        }
    )
    return info, conflicts

def _resolve_lora_payload_path(raw: Any, models_dir: Path, label: str = "LoRA") -> str:
    """Resolve a LoRA name/path against the models ``loras/`` directory."""
    text = str(raw or "").strip()
    if not text:
        raise ApiError(f"{label}不能为空。")
    candidate = Path(text)
    if candidate.is_file():
        return str(candidate.resolve())
    lowered = text.lower()
    if not lowered.endswith(".safetensors"):
        match = _find_in_models(f"{Path(text).name}.safetensors", models_dir, ("loras",))
        if match:
            return match
    match = _find_in_models(Path(text).name, models_dir, ("loras",))
    if match:
        return match
    if any(token in text for token in ("/", "\\")) or (
        len(text) >= 2 and text[1] == ":"
    ):
        raise ApiError(f"找不到{label}文件：{text}")
    raise ApiError(f"找不到{label}：{text}（请填写 loras 目录中的文件名或完整路径）。")

def _resolve_dual_pass_loras(
    info: dict[str, Any],
    base_loras: list[dict[str, Any]],
    settings: dict[str, Any],
) -> list[dict[str, Any]]:
    """Build the pass-2 LoRA list from the dual-pass wrapper fields."""
    raw = str(info.get("lora") or "").strip()
    low = raw.lower()
    if not raw or low in {"auto", "inherit"}:
        result = [dict(item) for item in base_loras]
    elif low in {"none", "off"}:
        result = []
    else:
        path = _resolve_lora_payload_path(raw, Path(settings["models_dir"]), "二采 LoRA")
        result = [
            {
                "path": path,
                "strength": float(info.get("lora_strength") or 1.0),
                "modifier": "",
            }
        ]
    for entry in info.get("extra_loras") or []:
        strength = 1.0
        modifier = ""
        sigma = ""
        blocks = ""
        if isinstance(entry, dict):
            raw_path = entry.get("path") or entry.get("file") or entry.get("name") or ""
            try:
                strength = float(entry.get("strength", 1.0))
            except (TypeError, ValueError) as error:
                raise ApiError("二采额外 LoRA 强度无效。") from error
            modifier = str(entry.get("modifier") or "").strip().lower()
            sigma = _normalize_lora_sigma(entry.get("sigma"))
            blocks = _normalize_lora_blocks(entry.get("blocks"))
        else:
            raw_path = entry
        if strength < 0 or strength > 5:
            raise ApiError("二采额外 LoRA 强度应在 0 到 5 之间。")
        if modifier and modifier not in {"fold", "branch", "ref"}:
            raise ApiError("二采额外 LoRA 修饰符仅支持 fold、branch 或 ref。")
        _validate_lora_gating(sigma, blocks, modifier)
        result.append(
            {
                "path": _resolve_lora_payload_path(raw_path, Path(settings["models_dir"]), "二采 LoRA"),
                "strength": strength,
                "modifier": modifier,
                "sigma": sigma,
                "blocks": blocks,
            }
        )
    return result

def _is_prequantized_checkpoint(path: str) -> bool:
    name = Path(path).name.lower()
    if any(token in name for token in ("int4", "w4a4", "nvfp4")):
        return True
    declared = _checkpoint_declared_precision(path)
    return declared in {"int4", "w4a4", "w4a8", "nvfp4"}

def _precheck_conflict(
    code: str,
    severity: str,
    message: str,
    fix_label: str = "",
    fix_patch: dict[str, Any] | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {"code": code, "severity": severity, "message": message}
    if fix_label and fix_patch:
        item["fix_label"] = fix_label
        item["fix_patch"] = dict(fix_patch)
    return item
