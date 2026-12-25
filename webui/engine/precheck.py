"""Submission-time prechecks for render and upscale payloads."""
from __future__ import annotations

import json
import math
import os
import re
import secrets
from pathlib import Path
from typing import Any

from webui.models.model_files import checkpoint_mode_check
from webui.engine import memory_guard
from webui.engine import vram_guard
from webui.base.core import (
    ALLOWED_EXTENSIONS,
    ApiError,
    CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS,
    H3_FPS,
    H3_IMAGE_DEFAULT_STEPS,
    H3_MAX_SINGLE_PASS_FRAMES,
    H3_REF2VA_SWAP_GUIDE_SIZE,
    H3_REF2VA_SWAP_IMAGE_SIZE,
    H3_REF2VA_SWAP_LORA,
    IDEOGRAM_DEFAULT_SAMPLER,
    IDEOGRAM_DEFAULT_STEPS,
    PRECHECK_CRITICAL_CAPABILITY_FIELDS,
    RENDER_FLAG_SPECS,
    RENDER_REPEATED_FLAG_SPECS,
    RENDER_TAIL_FLAG_SPECS,
    SAMPLERS,
    UPSCALE_IMAGE_EXTENSIONS,
    UPSCALE_VIDEO_EXTENSIONS,
    _upscaler_family,
    is_ideogram_checkpoint,
    JOB_ORIGIN_STUDIO,
    origin_output_dir,
    settings_output_root,
)
from webui.base.field_meta import (
    BATCH_COUNT_MAX,
    BATCH_COUNT_MIN,
    BATCH_SEED_MODES,
    LORA_MODES,
    MASK_PIXEL_MAX,
    MASK_PIXEL_MIN,
)
from webui.engine.render_features import (
    DUAL_PASS_LATENT_SUFFIX,
    _color_match_source,
    _extra_lora_entries,
    _is_prequantized_checkpoint,
    _maybe_augment_prompt,
    _normalize_lora_strength,
    _parse_lora_mode,
    _precheck_conflict,
    _resolve_dual_pass,
    _resolve_dual_pass_loras,
    _resolve_lora_payload_path,
    _resolve_render_loras,
    _resolve_repro_flags,
    expand_batch_seeds,
)
from webui.base.payload_schema import normalize_payload
from webui.engine.render_flags import (
    _align_h3_dit_quant,
    _align_h3_text_quant,
    _append_supported_flag,
    _apply_flag_specs,
    _audit_extra_args,
    command_display,
    _find_codecopsd_lora,
    _find_in_models,
    build_latent_upscaler_spec,
    has_latent_upscaler_options,
    _latent_upscaler_split,
    _is_character_swap_checkpoint,
    _is_h3_ref2va_swap_checkpoint,
    _normalize_choice,
    _normalize_latent_upscaler_spec,
    _normalize_refmod_specs,
    _normalize_storyboard,
    _normalize_upscaler_spec,
    _parse_audio_file,
    _parse_color_match,
    _parse_controlnet,
    _parse_crf,
    _parse_denoise,
    _parse_extend_clip,
    _parse_extra_args,
    _parse_gpu_limit,
    _parse_guidance,
    _parse_keyframe_until,
    _parse_knots,
    _parse_mask,
    _parse_metadata,
    _parse_nonnegative_int,
    _parse_cuda_graph,
    _parse_onoff,
    _parse_pins,
    _parse_pix_fmt,
    _parse_preview_mode,
    _parse_qkv_chunk,
    _parse_quant,
    _parse_ref_cache,
    _parse_ref_mask,
    _parse_ref_tokens,
    _parse_repeatable,
    _parse_required_path,
    engine_preset_family,
    _parse_shift,
    _parse_slg,
    _parse_spectral,
    _parse_step_cache,
    _parse_step_number,
    _parse_float_in_range,
    _parse_decode,
    _parse_save_dtype,
    _parse_reuse_schedule,
    _parse_spark_min_rows,
    _parse_spark_tau,
    _parse_spark_topk,
    _parse_spark_warmup,
    build_controlnet_spec,
    build_mask_spec,
    _parse_vae_path,
    _parse_video_codec,
    _parse_video_preset,
    _parse_watermark_options,
    _resolve_file_payload,
    _split_model_spec,
    _structured_upscaler_modifiers,
    _parse_window_blend,
    _parse_window_number,
    _parse_window_rope,
    _payload_bool,
    _validate_latent_upscaler,
    _write_storyboard_file,
    align_frames_up,
    build_extend_spec,
    compute_window_for_beats,
    count_h3_windows,
    count_prompt_window_beats,
    estimate_render_metrics,
    parse_presets,
    recommend_long_video_beats,
    strip_prompt_placeholder_labels,
)
from webui.engine.tela_caps import supports_flag










from webui.engine.commands import (
    CHUNK_DEFAULT_SECONDS,
    CHUNK_DEFAULT_THRESHOLD,
    _parse_chained_upscale,
    _parse_chunk_options,
    _upscale_output_extension,
    _upscale_source_kind,
    _default_render_steps,
    _ideogram_quant_filter,
    _preset_has_fold_lora,
)


def _precheck_float(value: Any, default: float | None = None) -> float | None:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


_UPSCALER_MODEL_DIRS = ("upscale_models", "video_upscale_models", "upscalers", "diffusion_models")


def _find_local_upscaler_files(models_dir: Path, family: str, variant: str = "") -> list[Path]:
    found: list[Path] = []
    for folder in _UPSCALER_MODEL_DIRS:
        directory = models_dir / folder
        if not directory.is_dir():
            continue
        try:
            candidates = list(directory.rglob("*.safetensors"))
        except OSError:
            continue
        for path in candidates:
            low = path.name.lower()
            if family not in low:
                continue
            if "vae" in low or "flash" in low:
                continue
            if variant and variant not in low:
                continue
            found.append(path)
    return found


def _local_upscaler_vae_exists(models_dir: Path, family: str, variant: str = "") -> bool:
    directory = models_dir / "vae"
    if not directory.is_dir():
        return False
    try:
        for path in directory.rglob("*.safetensors"):
            low = path.name.lower()
            if "vae" not in low:
                continue
            if family == "relayvsr" and "flash" in low and (not variant or variant in low):
                return True
            if family == "seedvr2" and ("ema" in low or "seedvr" in low):
                return True
    except OSError:
        pass
    return False


def _local_relay_x2_available(models_dir: Path) -> bool:
    return bool(
        _find_local_upscaler_files(models_dir, "relayvsr", "x2")
        and _local_upscaler_vae_exists(models_dir, "relayvsr", "x2")
    )


def _upscaler_issues(
    upscaler_raw: str,
    scale_raw: Any,
    models_dir: Path,
    *,
    wrap_chained: dict[str, Any] | None = None,
) -> list[tuple[str, str, dict[str, Any] | None, str]]:
    """返回 (code, message, fix_patch, fix_label)。

    wrap_chained 非空时，修复补丁包进 chained_upscale 对象（用于两阶段超分）。
    """
    def wrap(patch: dict[str, Any] | None) -> dict[str, Any] | None:
        if not patch:
            return None
        if wrap_chained is None:
            return patch
        return {"chained_upscale": {**wrap_chained, **patch}}

    raw = str(upscaler_raw or "").strip()
    if not raw:
        return []
    base = _split_model_spec(raw)[0].strip()
    low_base = base.lower()
    family = _upscaler_family(raw)
    scale_text = str(scale_raw if scale_raw not in (None, "") else "").strip()
    suffix = _split_model_spec(raw)[1]
    if not scale_text and suffix:
        match = re.search(r"(?:^|[:])x(\d+(?:\.\d+)?)(?=:|$)", ":" + suffix, re.I)
        if match:
            scale_text = match.group(1)

    if family == "relayvsr":
        if low_base in {"relayvsr-x4", "relayvsr_x4"} or re.search(r"x4", low_base):
            model_factor = "4"
        else:
            model_factor = "2"
        issues: list[tuple[str, str, dict[str, Any] | None, str]] = []
        if scale_text and scale_text not in {"2", "4"}:
            issues.append((
                "upscaler_scale_invalid",
                f"RelayVSR 只提供 x2 / x4 权重，不支持 x{scale_text} 倍率。",
                wrap({"scale": model_factor}),
                f"改为 x{model_factor}",
            ))
        elif scale_text in {"2", "4"} and scale_text != model_factor:
            issues.append((
                "upscaler_scale_mismatch",
                f"当前超分模型匹配 x{model_factor} 权重，不支持按 x{scale_text} 放大"
                f"（`relayvsr` 别名固定找 x2 权重，引擎会报倍率与权重不符）。",
                wrap({"scale": model_factor}),
                f"改为 x{model_factor}",
            ))
        weights = _find_local_upscaler_files(models_dir, "relayvsr", f"x{model_factor}")
        if not weights:
            relay_fix = {"upscaler": "relayvsr", "scale": "2"} if _local_relay_x2_available(models_dir) else None
            issues.append((
                "upscaler_weights_missing",
                f"本机模型目录未找到 RelayVSR x{model_factor} 权重（Tela 不会自动下载超分权重）。"
                + ("可切换回已安装的 RelayVSR x2。" if relay_fix else "请先下载对应权重文件。"),
                wrap(relay_fix),
                "改用已安装的 RelayVSR x2" if relay_fix else "",
            ))
        elif not _local_upscaler_vae_exists(models_dir, "relayvsr", f"x{model_factor}"):
            issues.append((
                "upscaler_vae_missing",
                f"缺少 RelayVSR x{model_factor} 配套的 Flash VAE（应放在 vae/ 目录，文件名形如 relayvsr_flash_vae_x{model_factor}_fp32.safetensors）。",
                None,
                "",
            ))
        return issues

    if family == "seedvr2":
        variant = "7b" if ("7b" in low_base or low_base == "seedvr2-7b-sharp") else "3b"
        label_3b = variant.upper()
        issues = []
        if not _find_local_upscaler_files(models_dir, "seedvr2", variant):
            relay_fix = {"upscaler": "relayvsr", "scale": "2"} if _local_relay_x2_available(models_dir) else None
            issues.append((
                "upscaler_weights_missing",
                f"本机未找到 SeedVR2 {label_3b} 权重（引擎只查找本地文件，不会自动下载）。"
                + ("可改用本机已安装的 RelayVSR x2。" if relay_fix else "请先安装 SeedVR2 权重或改用 RelayVSR。"),
                wrap(relay_fix),
                "改用已安装的 RelayVSR x2" if relay_fix else "",
            ))
        elif not _local_upscaler_vae_exists(models_dir, "seedvr2"):
            issues.append((
                "upscaler_vae_missing",
                "缺少 SeedVR2 配套的 EMA VAE（seedvr2_ema_vae_fp16.safetensors，放在 vae/ 目录）。",
                None,
                "",
            ))
        return issues
    return []

def _precheck_clean(value: Any) -> str:
    text = str(value or "").strip()
    return "" if text.lower() in {"off", "none"} else text

def precheck_render_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Collect render conflicts without building the command.

    Returns `{ok, errors, warnings, conflicts}`; each conflict may carry a
    `fix_label` + `fix_patch` (payload-shaped fields) for one-click repair.
    """
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def add(
        severity: str,
        code: str,
        message: str,
        fix_label: str = "",
        fix_patch: dict[str, Any] | None = None,
    ) -> None:
        item = _precheck_conflict(code, severity, message, fix_label, fix_patch)
        (errors if severity == "error" else warnings).append(item)

    mode = str(payload.get("mode") or "").strip().lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        add("error", "mode_invalid", "未知生成模式。")
        return {"ok": False, "errors": errors, "warnings": warnings, "conflicts": list(errors)}

    workflow = str(payload.get("workflow") or "").strip().lower()
    video_swap = workflow == "character"
    raw_storyboard = payload.get("storyboard") or payload.get("shots")
    storyboard_active = isinstance(raw_storyboard, list) and len(raw_storyboard) > 0
    prompt = str(payload.get("prompt") or "").strip()
    negative_prompt = str(payload.get("negative_prompt") or "").strip()
    refs = payload.get("refs") if isinstance(payload.get("refs"), list) else []
    refmods = payload.get("refmods") if isinstance(payload.get("refmods"), list) else []
    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    canvas = str(payload.get("canvas") or "").strip()
    mask = str(payload.get("mask") or "").strip()
    dub = str(payload.get("dub") or "").strip()
    extend_clip = str(payload.get("extend_clip") or "").strip()
    extend_soft = bool(payload.get("extend_soft"))
    facefix = bool(payload.get("facefix"))
    latent_upscaler_raw = str(payload.get("latent_upscaler") or "").strip()
    upscaler_raw = str(payload.get("upscaler") or "").strip()
    spectral = str(payload.get("spectral") or "").strip()
    controlnet = str(payload.get("controlnet") or "").strip()
    dwd_adapter = str(payload.get("dwd_adapter") or "").strip()
    audio = str(payload.get("audio") or "generate").strip().lower()
    try:
        watermark = _parse_watermark_options(
            payload,
            "image" if mode == "image" else "video",
        )
    except ApiError as error:
        add("error", "watermark_invalid", error.message, "关闭水印", {"watermark_enabled": False})
        watermark = {"applies": False, "enabled": False, "text": "", "image": "", "video": ""}
    try:
        chained_upscale = _parse_chained_upscale(payload.get("chained_upscale"), settings)
    except ApiError:
        # 下方 chained 段会重新解析并给出带修复按钮的 chained_upscale_invalid。
        chained_upscale = None
    decode_raw = str(payload.get("decode") or "").strip().lower()

    # --- Mode / media dependencies ---
    if storyboard_active and mode == "image":
        add("error", "storyboard_image", "H3-Image 模式不支持故事板分镜。",
            "关闭故事板", {"storyboard": []})
    if storyboard_active and video_swap:
        add("error", "storyboard_swap", "视频换人暂不支持故事板分镜。",
            "关闭故事板", {"storyboard": []})
    if not storyboard_active and not prompt:
        add("error", "prompt_missing", "请填写正向提示词。")
    if mode == "ref2va" and not refs and not refmods:
        add("error", "ref2va_refs_missing",
            "Ref2VA 至少需要一张参考图、一个视频、一段音频，或一个已烘焙的 RefMod。",
            "切换为文生视频", {"mode": "t2va", "workflow": "text"})
    if (
        mode == "fl2va"
        and not str(payload.get("first_frame") or "").strip()
        and not str(payload.get("last_frame") or "").strip()
    ):
        add("error", "fl2va_frames_missing", "FL2VA 模式至少需要首帧或尾帧图片。",
            "切换为文生视频", {"mode": "t2va", "workflow": "text"})
    if mode == "image" and any(
        isinstance(item, dict) and str(item.get("kind") or "") != "image" for item in refs
    ):
        add("error", "image_refs_invalid", "H3-Image 模式仅接受图片参考素材。")
    if not checkpoint:
        # The compiler itself allows an empty checkpoint (engine defaults /
        # internal retry jobs rely on it); keep it as a prominent warning so
        # precheck and build agree while the UI still blocks via validateCreative.
        add("warning", "checkpoint_missing", "还没有可用的主模型，请先选择主模型。")
    elif video_swap and not _is_character_swap_checkpoint(checkpoint):
        add("error", "swap_model_invalid",
            "视频换人需要使用 H3 Ref2VA（推荐 Singularity）主模型。",
            "清空主模型", {"checkpoint": ""})
    if video_swap:
        video_refs = [
            item for item in refs if isinstance(item, dict) and item.get("kind") == "video"
        ]
        image_refs = [
            item for item in refs if isinstance(item, dict) and item.get("kind") == "image"
        ]
        if not video_refs:
            add("error", "swap_video_missing", "视频换人需要上传一段带表演的参考视频。")
        elif len(video_refs) > 1:
            add("error", "swap_video_multiple", "视频换人一次只能使用一段表演参考视频。")
        if not image_refs and not refmods:
            add("error", "swap_image_missing", "视频换人需要人物参考图或角色 RefMod。")
    if str(payload.get("remake") or "").strip().lower() == "on" and not video_swap:
        add("error", "remake_requires_swap",
            "Viggle Remake（--remake on）仅支持「视频换人」工作流。",
            "关闭 Remake", {"remake": ""})

    # --- Ideogram 4.6 (CFG-free Euler image model) ---
    is_ideogram = is_ideogram_checkpoint(checkpoint)
    if is_ideogram and mode != "image":
        add("error", "ideogram_mode_invalid",
            "Ideogram 4.6 仅支持「图片创作」模式。",
            "切换为图片创作", {"mode": "image", "workflow": "image"})
    if is_ideogram:
        if preset and engine_preset_family(preset) != "ideogram4":
            add("error", "ideogram_preset_unsupported",
                "Ideogram 4.6 只支持引擎自带的 ideogram4.6 预设，H3 预设不适用。",
                "清除预设", {"preset": ""})
        if negative_prompt:
            add("error", "ideogram_negative_prompt",
                "Ideogram 4.6 是 CFG-free 模型，不支持负向提示词，请清空。",
                "清空负向提示词", {"negative_prompt": ""})
        cfg_pre = _precheck_float(payload.get("cfg"), 1.0)
        if cfg_pre is not None and cfg_pre > 1.0:
            add("error", "ideogram_cfg_gt1",
                "Ideogram 4.6 是 CFG-free 模型，CFG 必须为 1.0。",
                "将 CFG 设为 1.0", {"cfg": 1.0, "guidance": "", "slg": ""})
        sampler_pre = str(payload.get("sampler") or "").strip().lower()
        if sampler_pre and sampler_pre != "euler":
            add("warning", "ideogram_sampler_euler",
                "Ideogram 4.6 仅支持 euler 采样器，将自动改为 euler。",
                "切换为 euler", {"sampler": "euler"})
        quant_pre = payload.get("quant") or []
        if isinstance(quant_pre, (list, tuple)):
            _kept_quants, removed_quants = _ideogram_quant_filter([str(item) for item in quant_pre])
            if removed_quants:
                add("warning", "ideogram_dit_quant",
                    "Ideogram 4.6 的 dit 量化仅支持 int8 或 bf16，不兼容项将被移除。",
                    "清空量化参数", {"quant": []})

    # --- Numeric ranges ---
    steps_raw = payload.get("steps")
    try:
        steps_value = (
            int(steps_raw) if steps_raw not in (None, "")
            else _default_render_steps(mode, is_ideogram)
        )
    except (TypeError, ValueError):
        steps_value = 1
    cfg = _precheck_float(payload.get("cfg"), 1.0)
    if cfg is None:
        cfg = 1.0
    if steps_value < 1 or steps_value > 200:
        add("error", "steps_range", "采样步数应在 1 到 200 之间。")
    if cfg < 0 or cfg > 20:
        add("error", "cfg_range", "CFG 应在 0 到 20 之间。")
    if cfg > 1.0 and not storyboard_active and not negative_prompt:
        add("error", "cfg_requires_negative",
            "CFG 大于 1.0 时必须填写负向提示词（Tela 要求）。",
            "将 CFG 设为 1.0", {"cfg": 1.0, "guidance": "", "slg": ""})
    if storyboard_active:
        # --shots 模式下顶层负向提示词不会传给 Tela，必须逐镜检查 cfg / prompt_neg。
        storyboard_key = "storyboard" if isinstance(payload.get("storyboard"), list) else "shots"
        for index, shot in enumerate(raw_storyboard, 1):
            if not isinstance(shot, dict):
                continue
            shot_cfg = _precheck_float(shot.get("cfg"), cfg)
            if shot_cfg is None:
                shot_cfg = cfg
            if shot_cfg > 1.0 and not _precheck_clean(shot.get("prompt_neg")):
                patched = [
                    dict(item) if isinstance(item, dict) else item
                    for item in raw_storyboard
                ]
                patched[index - 1] = {**patched[index - 1], "cfg": 1.0}
                add(
                    "error",
                    "storyboard_shot_cfg_requires_negative",
                    f"第 {index} 镜 CFG 大于 1.0 时必须填写该镜负向提示词（Tela 要求）。",
                    f"将第 {index} 镜 CFG 设为 1.0",
                    {storyboard_key: patched},
                )

    # --- Long video windowing ---
    try:
        frames_value = int(payload.get("frames") or 1)
    except (TypeError, ValueError):
        frames_value = 1
    if mode == "image":
        frames_value = 1
    long_video = (
        mode != "image"
        and not storyboard_active
        and frames_value > H3_MAX_SINGLE_PASS_FRAMES
    )
    if long_video:
        beat_count = count_prompt_window_beats(prompt)
        if beat_count < 2:
            add("error", "long_video_beats_missing",
                f"视频约 {frames_value / H3_FPS:.1f} 秒，超过约 22 秒单次稳定上限；"
                f"请在正向提示词中用 || 拆成至少 2 段（建议约 {recommend_long_video_beats(frames_value)} 段）。")
        if cfg > 1:
            add("error", "long_video_cfg_gt1", "长视频分窗模式不支持 CFG > 1.0。",
                "将 CFG 设为 1.0", {"cfg": 1})
        raw_frames = str(payload.get("window_frames") or "").strip()
        raw_overlap = str(payload.get("window_overlap") or "").strip()
        frames_auto = raw_frames in {"", "0"}
        overlap_auto = raw_overlap in {"", "0"}
        if frames_auto != overlap_auto:
            add("error", "window_half_filled",
                "长视频自动分窗需要将窗口帧数与窗口重叠同时留空，或同时填写手动值。",
                "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
        else:
            try:
                window_frames_value = int(raw_frames) if raw_frames else 0
                window_overlap_value = int(raw_overlap) if raw_overlap else 0
            except ValueError:
                window_frames_value, window_overlap_value = 0, 0
            if window_frames_value and window_overlap_value >= window_frames_value:
                add("error", "window_overlap_too_big", "窗口重叠必须小于窗口帧数。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
            elif window_frames_value > H3_MAX_SINGLE_PASS_FRAMES:
                add("error", "window_frames_too_big",
                    f"单个窗口不能超过约 22 秒（{H3_MAX_SINGLE_PASS_FRAMES} 帧）。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
    elif mode != "image" and not storyboard_active:
        # Short clips with `||` beats: Tela drops trailing beats whenever the
        # actual/auto context windows are fewer than the number of segments.
        beat_count = count_prompt_window_beats(prompt)
        if beat_count >= 2:
            sug_frames, sug_overlap = compute_window_for_beats(frames_value, beat_count)
            sug_patch = {"window_frames": str(sug_frames), "window_overlap": str(sug_overlap)}
            raw_frames = str(payload.get("window_frames") or "").strip()
            raw_overlap = str(payload.get("window_overlap") or "").strip()
            frames_auto = raw_frames in {"", "0"}
            overlap_auto = raw_overlap in {"", "0"}
            if frames_auto != overlap_auto:
                add("error", "window_half_filled",
                    "分窗需要将窗口帧数与窗口重叠同时留空，或同时填写手动值。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
            elif frames_auto:
                add("warning", "short_video_beats_auto_window",
                    f"提示词含 {beat_count} 段 ||，但窗口帧数留空：Tela 会按显存预算自动决定窗口数，"
                    "若自动窗口数少于段数，末尾几段提示词/台词会被丢弃。"
                    f"想逐段对应可设窗口 {sug_frames} 帧 / 重叠 {sug_overlap} 帧；"
                    "若想单窗口整段生成，请去掉提示词中的 || 并将显存预算设为 7gb/8gb。",
                    f"设为 {sug_frames} 帧/窗匹配 {beat_count} 段", sug_patch)
            else:
                try:
                    wf_value = int(raw_frames)
                    wo_value = int(raw_overlap)
                except ValueError:
                    wf_value, wo_value = 0, 0
                if wf_value and wo_value >= wf_value:
                    add("error", "window_overlap_too_big", "窗口重叠必须小于窗口帧数。",
                        "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
                elif wf_value > 0 and wo_value > 0:
                    actual_windows = count_h3_windows(frames_value, wf_value, wo_value)
                    if actual_windows != beat_count:
                        drop_note = (
                            f"Tela 会直接丢弃后 {beat_count - actual_windows} 段提示词/台词。"
                            if actual_windows < beat_count
                            else "超出的窗口会重复使用最后一段提示词。"
                        )
                        add("error", "window_beats_mismatch",
                            f"提示词有 {beat_count} 段 ||，但当前手动分窗会生成 {actual_windows} 个窗口：{drop_note}",
                            f"窗口设为 {sug_frames}/{sug_overlap}", sug_patch)

    # --- Composable guidance / SLG engine constraints (tela 0.5.26) ---
    guidance_raw = str(payload.get("guidance") or "").strip().lower()
    slg_raw = str(payload.get("slg") or "").strip().lower()
    # needs_cfg() is true for zero-star / apg / tcfg / norm stages, not off / linear.
    guidance_needs_cfg = any(
        stage.strip().split(":")[0] not in {"", "off", "linear"}
        for stage in guidance_raw.split(",")
    )
    if guidance_needs_cfg and cfg <= 1.0:
        add("error", "guidance_requires_cfg_gt1",
            f"--guidance 的引导阶段（zero-star / apg / tcfg / norm）要求 CFG > 1.0（当前 CFG={cfg:g}）。",
            "关闭组合引导", {"guidance": ""})
    manual_window = str(payload.get("window_frames") or "").strip() not in {"", "0"}
    windowed_mode = not storyboard_active and mode != "image" and (long_video or manual_window)
    guidance_nonlinear = guidance_raw not in {"", "off", "linear"}
    slg_active_pre = slg_raw not in {"", "off"}
    if windowed_mode and (guidance_nonlinear or slg_active_pre):
        patch: dict[str, Any] = {}
        names: list[str] = []
        if guidance_nonlinear:
            patch["guidance"] = ""
            names.append("组合引导")
        if slg_active_pre:
            patch["slg"] = ""
            names.append("SLG")
        add("error", "guidance_window_mutex",
            "分窗（长视频分窗 / --window-frames）模式不支持组合引导与 SLG（引擎会直接拒绝）。",
            "关闭分窗不支持的" + "、".join(names), patch)
    if windowed_mode and dwd_adapter:
        add("error", "dwd_window_mutex",
            "长视频分窗（--window-frames）不支持 pi-H3 DWD 适配器，引擎会拒绝执行；请关闭分窗或关闭 DWD。",
            "关闭 DWD 适配器", {"dwd_adapter": ""})

    spectral_raw_pre = str(payload.get("spectral") or "").strip().lower()
    spectral_active_pre = spectral_raw_pre not in {"", "off", "auto"}
    if spectral_active_pre and (guidance_needs_cfg or slg_active_pre):
        patch = {}
        names = []
        if guidance_needs_cfg:
            patch["guidance"] = ""
            names.append("组合引导")
        if slg_active_pre:
            patch["slg"] = ""
            names.append("SLG")
        add("error", "spectral_guidance_mutex",
            "Spectral 与组合引导 / SLG 互斥（引擎会直接拒绝 --spectral 与 --guidance / --slg 同用）。",
            "关闭" + "、".join(names), patch)

    # --- Local edit / facefix ---
    denoise = _precheck_float(payload.get("denoise"), None)
    if denoise is not None and denoise < 1 and not canvas:
        add("error", "denoise_needs_canvas", "局部重绘需要在画布上进行，请先提供画布素材。",
            "清除重绘强度", {"denoise": ""})
    if facefix and not (canvas and mask):
        add("error", "facefix_needs_canvas_mask", "人脸修复需要同时提供画布与遮罩。",
            "关闭人脸修复", {"facefix": False})

    # --- Extend / dub ---
    if extend_clip and storyboard_active:
        add("error", "extend_storyboard", "故事板分镜与视频续写暂不支持同时使用，请二选一。",
            "清除续写视频", {"extend_clip": ""})
    if extend_clip and dub:
        add("error", "extend_dub", "视频续写与配音视频不能同时使用。",
            "清除续写视频", {"extend_clip": ""})
    if extend_clip and canvas and not extend_soft:
        add("error", "extend_canvas_soft",
            "视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。",
            "开启续写软引导", {"extend_soft": True})
    if not extend_clip and (
        str(payload.get("extend_frames") or "").strip()
        or payload.get("extend_at") not in (None, "")
        or payload.get("extend_no_audio")
        or extend_soft
    ):
        add("error", "extend_options_without_clip", "已填写续写选项，但还没有选择前续视频。",
            "清空续写选项",
            {"extend_frames": "", "extend_at": None, "extend_no_audio": False, "extend_soft": False})
    if workflow == "dub" and not dub:
        add("error", "dub_missing", "配音重制需要先上传源视频。")

    # --- Format checks ---
    for field, parser, label in (
        ("pins", _parse_pins, "关键帧固定"),
        ("knots", _parse_knots, "关键帧间隔"),
        ("shift", _parse_shift, "偏移校正"),
        ("video_preset", _parse_video_preset, "视频编码预设"),
        ("preview", _parse_preview_mode, "采样预览"),
        ("spark_tau", _parse_spark_tau, "Spark tau"),
        ("spark_warmup", _parse_spark_warmup, "Spark 预热比例"),
        ("spark_min_rows", _parse_spark_min_rows, "Spark 最小稀疏行数"),
        ("spark_topk", _parse_spark_topk, "Spark topk"),
        ("color_match", _parse_color_match, "色彩匹配"),
        ("audio_file", lambda value: _parse_audio_file(value, check_files=False), "自定义音频"),
    ):
        raw = payload.get(field)
        if raw in (None, ""):
            continue
        try:
            parser(raw)
        except ApiError as error:
            add("error", f"{field}_invalid", error.message, f"清除{label}", {field: ""})

    # --- P1 structured options / batch output ---
    if str(payload.get("mask") or "").strip():
        try:
            build_mask_spec(payload, check_files=False)
        except ApiError as error:
            add("error", "mask_invalid", error.message,
                "清除遮罩修饰符", {"mask_invert": False, "mask_grow": "", "mask_feather": ""})
    if controlnet:
        try:
            build_controlnet_spec(payload, Path(settings["models_dir"]), check_files=False)
        except ApiError as error:
            add("error", "controlnet_invalid", error.message,
                "关闭 ControlNet",
                {"controlnet": "", "controlnet_strength": "", "controlnet_start": "", "controlnet_end": ""})
    if str(payload.get("audio_file") or "").strip() and audio == "none":
        add("error", "audio_file_mode_conflict",
            "音频模式为 none 时不能同时指定自定义音频文件。",
            "清除自定义音频", {"audio_file": ""})
    color_match_pre = _precheck_clean(payload.get("color_match")).lower()
    if color_match_pre in {"reinhard", "mean"} and mode != "image":
        add("error", "color_match_image_only",
            "色彩匹配仅支持图片创作（image）模式。",
            "关闭色彩匹配", {"color_match": ""})
    batch_count_raw = payload.get("batch_count")
    if batch_count_raw not in (None, ""):
        try:
            batch_count_num = int(str(batch_count_raw).strip())
        except (TypeError, ValueError):
            batch_count_num = 0
        if batch_count_num < BATCH_COUNT_MIN or batch_count_num > BATCH_COUNT_MAX:
            add("error", "batch_count_invalid",
                f"批量出片数量应在 {BATCH_COUNT_MIN} 到 {BATCH_COUNT_MAX} 之间。",
                "设为 1 张", {"batch_count": BATCH_COUNT_MIN})
    batch_mode_pre = str(payload.get("batch_seed_mode") or "random").strip().lower()
    if batch_mode_pre not in BATCH_SEED_MODES:
        add("error", "batch_seed_mode_invalid",
            "批量种子模式仅支持 random、increment 或 same。",
            "恢复随机种子", {"batch_seed_mode": "random"})
    elif batch_mode_pre == "increment":
        try:
            batch_base_seed = int(
                payload.get("seed") if payload.get("seed") is not None else -1
            )
        except (TypeError, ValueError):
            batch_base_seed = -1
        try:
            batch_count_pre = int(str(payload.get("batch_count") or 1).strip())
        except (TypeError, ValueError):
            batch_count_pre = 1
        if (
            batch_base_seed >= 0
            and batch_count_pre > 1
            and batch_base_seed + batch_count_pre - 1 > 4294967295
        ):
            add("error", "batch_seed_overflow",
                "批量递增种子超出上限（最大 4294967295），请降低起始种子或批量数量。",
                "恢复随机种子", {"batch_seed_mode": "random"})
    try:
        lora_mode_pre = _parse_lora_mode(payload.get("lora_mode"))
    except ApiError as error:
        add("error", "lora_mode_invalid", error.message,
            "恢复自动", {"lora_mode": ""})
        lora_mode_pre = ""
    try:
        _extra_lora_entries(payload, lora_mode_pre)
    except ApiError as error:
        add("error", "extra_loras_invalid", error.message,
            "清空附加 LoRA", {"lora2": "", "lora2_strength": "", "extra_loras": []})

    # --- Reproducibility / latent handoff / fine sampling guards ---
    from_pre = _precheck_clean(payload.get("from_path"))
    request_pre = _precheck_clean(payload.get("request_path"))
    save_request_pre = _precheck_clean(payload.get("save_request"))
    decode_pre = _precheck_clean(payload.get("decode"))
    stop_after_pre = _precheck_clean(payload.get("stop_after_step"))
    stop_preview_pre = _precheck_clean(payload.get("stop_preview"))
    resume_pre = _precheck_clean(payload.get("resume_step"))
    reuse_pre = _precheck_clean(payload.get("reuse"))
    reuse_blocks_pre = _precheck_clean(payload.get("reuse_blocks"))
    reuse_schedule_pre = _precheck_clean(payload.get("reuse_schedule"))
    prefix_aug_pre = _precheck_clean(payload.get("prefix_noise_aug"))
    guides_pre = _precheck_clean(payload.get("guides"))
    if from_pre and request_pre:
        add("error", "replay_mutex", "--from 与 --request 不能同时使用，请二选一。",
            "清除编码请求", {"request_path": ""})
    if request_pre and save_request_pre:
        add("error", "request_save_mutex", "--request 与 --save-request 互斥，请二选一。",
            "清除保存请求", {"save_request": ""})
    if (request_pre or save_request_pre) and (
        storyboard_active or str(payload.get("window_frames") or "").strip() not in {"", "0"}
    ):
        add("error", "request_window_or_shots",
            "编码请求重放/保存不支持分镜或分窗渲染，请关闭相关选项。")
    if stop_preview_pre and not stop_after_pre:
        add("error", "stop_preview_needs_step",
            "--stop-preview 需要同时指定 --stop-after-step。",
            "清除预览路径", {"stop_preview": ""})
    try:
        stop_after_num = int(stop_after_pre) if stop_after_pre else 0
    except ValueError:
        stop_after_num = 0
    if stop_after_num and stop_after_num >= steps_value:
        add("error", "stop_after_step_range", "早停步数必须小于总步数。",
            "清除早停步数", {"stop_after_step": "", "stop_preview": ""})
    if resume_pre and not canvas:
        add("error", "resume_step_needs_canvas",
            "--resume-step 需要潜变量 .safetensors 画布（--stop-after-step 产物）。",
            "清除续跑步数", {"resume_step": ""})
    if resume_pre and latent_upscaler_raw.lower() not in {"", "off", "none"}:
        add("error", "resume_step_latent_upscaler",
            "--resume-step 不支持潜空间超分。",
            "清除续跑步数", {"resume_step": ""})
    if decode_raw == "off" and (watermark["applies"] or bool(chained_upscale)):
        add("error", "decode_off_postprocess",
            "--decode off 输出原始潜变量 .safetensors，无法叠加水印或执行第二阶段超分。",
            "关闭水印与两阶段超分",
            {"chained_upscale": {"enabled": False}, "watermark": {"enabled": False}})
    if prefix_aug_pre and (dub or canvas or mask or facefix):
        add("error", "prefix_aug_conflict",
            "--prefix-noise-aug 不支持配音、画布、遮罩或人脸修复。",
            "清除前缀噪声增强", {"prefix_noise_aug": ""})
    if (reuse_pre == "on" or reuse_blocks_pre or reuse_schedule_pre) and controlnet:
        add("error", "reuse_controlnet_conflict",
            "KV 块复用与 ControlNet 冲突，请关闭其一。",
            "清除 KV 复用",
            {"reuse": "", "reuse_blocks": "", "reuse_anchor": "", "reuse_schedule": ""})
    if guides_pre and (storyboard_active or stop_preview_pre):
        add("error", "guides_conflict",
            "批量提示词列表（--guides）不支持分镜或早停预览。",
            "清除提示词列表", {"guides": ""})
    for field, parser, label in (
        ("decode", _parse_decode, "潜变量解码开关"),
        ("save_dtype", _parse_save_dtype, "潜变量保存精度"),
        ("stop_after_step", lambda v: _parse_step_number(v, "早停步数"), "早停步数"),
        ("resume_step", lambda v: _parse_step_number(v, "续跑步数"), "续跑步数"),
        ("step_cache_thresh", lambda v: _parse_float_in_range(v, "Step Cache 阈值", 0.0001, 100.0), "Step Cache 阈值"),
        ("step_cache_alpha", lambda v: _parse_float_in_range(v, "Step Cache 外推系数", -1.0, 2.0), "Step Cache 外推系数"),
        ("prefix_noise_aug", lambda v: _parse_float_in_range(v, "前缀噪声增强", 0.0, 0.5), "前缀噪声增强"),
        ("reuse_schedule", _parse_reuse_schedule, "KV 复用调度"),
    ):
        raw = payload.get(field)
        if raw in (None, ""):
            continue
        try:
            parser(raw)
        except ApiError as error:
            add("error", f"{field}_invalid", error.message, f"清除{label}", {field: ""})

    # --- Latent upscaler (structured wrapper + legacy spec) ---
    latent_spec = ""
    if latent_upscaler_raw.lower() not in {"", "off"}:
        try:
            latent_spec, _latent_meta = build_latent_upscaler_spec(
                payload,
                Path(settings["models_dir"]),
                steps=steps_value,
                knots=str(payload.get("knots") or ""),
            )
        except ApiError as error:
            add("error", "latent_upscaler_invalid", error.message,
                "关闭潜空间超分", {"latent_upscaler": ""})
        if latent_spec:
            try:
                _validate_latent_upscaler(
                    latent_spec,
                    mode=mode,
                    upscaler=_precheck_clean(upscaler_raw),
                    facefix=facefix,
                    spectral=_precheck_clean(spectral),
                    dub=dub,
                    extend_clip=extend_clip,
                    extend_soft=extend_soft,
                    window_frames=str(payload.get("window_frames") or ""),
                    controlnet=_precheck_clean(controlnet),
                    denoise=denoise,
                    dwd_adapter=dwd_adapter,
                    steps=steps_value,
                    knots=str(payload.get("knots") or ""),
                )
            except ApiError as error:
                split_pair = _latent_upscaler_split(latent_spec)
                if (
                    split_pair
                    and "请把步数设为" in error.message
                    and not str(payload.get("knots") or "").strip()
                ):
                    total_split = split_pair[0] + split_pair[1]
                    add("error", "latent_upscaler_conflict", error.message,
                        f"步数设为 {total_split}", {"steps": total_split})
                else:
                    add("error", "latent_upscaler_conflict", error.message,
                        "关闭潜空间超分", {"latent_upscaler": ""})

    # --- Same-resolution dual-pass handoff (structured wrapper) ---
    remake_pre = str(payload.get("remake") or "").strip().lower()
    _dual_info, dual_conflicts = _resolve_dual_pass(
        payload,
        mode=mode,
        storyboard_active=storyboard_active,
        frames=frames_value,
        canvas=canvas,
        mask=mask,
        denoise=denoise,
        facefix=facefix,
        dub=dub,
        remake=remake_pre,
        dwd_adapter=dwd_adapter,
        latent_upscaler=latent_spec,
        spectral=_precheck_clean(spectral),
        steps=steps_value,
        knots=str(payload.get("knots") or ""),
        window_frames=str(payload.get("window_frames") or ""),
        window_overlap=str(payload.get("window_overlap") or ""),
        decode=decode_raw,
        stop_after_step=stop_after_pre,
        stop_preview=stop_preview_pre,
        resume_step=resume_pre,
        from_path=from_pre,
        request_path=request_pre,
        save_request=save_request_pre,
        capabilities=capabilities,
    )
    for item in dual_conflicts:
        (errors if item.get("severity") == "error" else warnings).append(item)

    # --- Pre-quantized checkpoint vs preset LoRA ---
    if (
        checkpoint
        and _is_prequantized_checkpoint(checkpoint)
        and _preset_has_fold_lora(preset, settings)
    ):
        add("error", "prequant_preset_fold",
            "当前是预量化 INT4/NVFP4 主模型，所选预设内置 :fold LoRA，Tela 会拒绝执行。",
            "清除预设", {"preset": ""})

    # --- Chained stage-2 upscale ---
    raw_chained = payload.get("chained_upscale")
    if isinstance(raw_chained, dict) and _payload_bool(raw_chained.get("enabled"), default=False):
        disable_fix = ("关闭两阶段超分", {"chained_upscale": {"enabled": False}})
        chained_upscaler_raw = str(raw_chained.get("upscaler") or "").strip()
        if not chained_upscaler_raw:
            add("error", "chained_upscale_missing_model",
                "已开启两阶段超分，但还没有选择第二阶段超分模型。", *disable_fix)
        else:
            if chained_upscale is None:
                try:
                    _parse_chained_upscale(raw_chained, settings)
                except ApiError as error:
                    add("error", "chained_upscale_invalid", error.message, *disable_fix)
                chained_config = None
            else:
                chained_config = chained_upscale
            for code, message, fix_patch, fix_label in _upscaler_issues(
                chained_upscaler_raw,
                raw_chained.get("scale"),
                Path(settings["models_dir"]),
                wrap_chained=raw_chained,
            ):
                add("error", f"chained_{code}", message, fix_label, fix_patch)
            if chained_config and isinstance(capabilities, dict) and capabilities.get("probed") and not supports_flag(capabilities, "--upscaler"):
                add("error", "chained_upscale_unsupported",
                    "当前 Tela 不支持 --upscaler，无法执行第二阶段超分；请升级 Tela 或关闭两阶段超分。",
                    *disable_fix)
            if chained_config and mode != "image":
                chained_chunk = chained_config.get("chunking") or {}
                seconds = frames_value / H3_FPS
                is_relay = "relayvsr" in chained_config["upscaler"].lower()
                if is_relay and seconds > float(chained_chunk.get("threshold", CHUNK_DEFAULT_THRESHOLD)):
                    if chained_chunk.get("enabled", True):
                        add("warning", "chained_upscale_chunked",
                            f"成片约 {seconds:.1f} 秒，RelayVSR 会自动按 {float(chained_chunk.get('seconds', CHUNK_DEFAULT_SECONDS)):g} 秒分块超分后无损拼接，并保留原音轨。")
                    else:
                        add("warning", "chained_upscale_long_no_chunk",
                            f"成片约 {seconds:.1f} 秒且已关闭自动分块；长视频直接超分可能显存不足。",
                            "开启自动分块", {"chained_upscale": {"enabled": True, "chunk_enabled": True}})
    elif isinstance(raw_chained, dict):
        # Keep the rest of the chained config when enabling from a warning fix.
        pass

    # --- Image VAE family match / duplicate LoRA / low-step no-LoRA guards ---
    image_vae_raw = str(payload.get("image_vae") or "").strip()
    if (
        mode == "image"
        and not is_ideogram
        and image_vae_raw
        and re.search(r"flux2[-_]vae|flux_2[-_]vae", Path(image_vae_raw).name, re.I)
    ):
        add(
            "error", "h3_image_wrong_vae",
            "H3-Image 主模型不能使用 Flux.2 VAE（属于 Ideogram 专用），否则会在最后解码 PNG 时失败。",
            "改为自动匹配 H3 图像 VAE", {"image_vae": ""},
        )

    primary_lora_names = {
        Path(str(item.get("path") or "")).name.lower()
        for item in (payload.get("loras") or [])
        if isinstance(item, dict) and item.get("path")
    }
    lora2_raw = str(payload.get("lora2") or "").strip()
    if lora2_raw and Path(lora2_raw).name.lower() in primary_lora_names:
        add(
            "warning", "duplicate_lora2",
            f"附加 LoRA 2（{Path(lora2_raw).name}）与上方已勾选的 LoRA 重复，提交时会被去重忽略（填写的附加强度也不会生效）。",
            "清空附加 LoRA 2", {"lora2": "", "lora2_strength": ""},
        )
    raw_extra = payload.get("extra_loras")
    if isinstance(raw_extra, list) and raw_extra and primary_lora_names:
        kept_extra = []
        dropped_names = []
        for entry in raw_extra:
            fname = str(entry.get("file") or entry.get("path") or "") if isinstance(entry, dict) else str(entry)
            if Path(fname.split(":")[0]).name.lower() in primary_lora_names:
                dropped_names.append(Path(fname.split(":")[0]).name)
            else:
                kept_extra.append(entry)
        if dropped_names:
            add(
                "warning", "duplicate_extra_loras",
                f"额外 LoRA 与主 LoRA 重复将被忽略：{'、'.join(dropped_names)}。",
                "移除重复项", {"extra_loras": kept_extra},
            )

    # --- Fixable warnings ---
    if (
        mode == "ref2va"
        and audio == "generate"
        and any(isinstance(item, dict) and item.get("kind") == "video" for item in refs)
    ):
        add("warning", "ref_video_audio_generate",
            "当前包含参考视频且音频模式为“自动生成”。如需沿用参考视频的声音，请改为“沿用参考音频”。",
            "沿用参考音频", {"audio": "forced"})

    # --- Engine capability gating (critical flags only) ---
    if isinstance(capabilities, dict) and capabilities.get("probed"):
        for field, flag, fix_value, label in PRECHECK_CRITICAL_CAPABILITY_FIELDS:
            raw = payload.get(field)
            if is_ideogram and field == "image_vae":
                flag = "--vae"
            elif field == "image_vae" and mode != "image":
                continue
            if not raw:
                continue
            if supports_flag(capabilities, flag):
                continue
            add("error", f"unsupported_{field}",
                f"当前 Tela 不支持 {flag}，无法应用所选功能；请升级 Tela 或关闭该选项。",
                label, {field: fix_value})

    conflicts = [*errors, *warnings]
    return {"ok": not errors, "errors": errors, "warnings": warnings, "conflicts": conflicts}

def precheck_upscale_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate standalone upscale options before submission."""
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def add(
        severity: str,
        code: str,
        message: str,
        fix_label: str = "",
        fix_patch: dict[str, Any] | None = None,
    ) -> None:
        item = _precheck_conflict(code, severity, message, fix_label, fix_patch)
        (errors if severity == "error" else warnings).append(item)

    raw_source = str(payload.get("source") or payload.get("input") or "").strip()
    if not raw_source:
        add("error", "upscale_source_missing", "请先上传或从作品库选择要放大的图片或视频。")
    else:
        try:
            _upscale_source_kind(Path(raw_source))
        except ApiError as error:
            add("error", "upscale_source_invalid", error.message)
    upscaler_raw = str(payload.get("upscaler") or "").strip()
    if not upscaler_raw:
        add("error", "upscale_model_missing", "请选择超分模型或别名。")
    else:
        try:
            _normalize_upscaler_spec(
                upscaler_raw,
                Path(settings["models_dir"]),
                extra_modifiers=_structured_upscaler_modifiers(
                    payload,
                    _upscaler_family(upscaler_raw),
                ),
            )
        except ApiError as error:
            add("error", "upscale_model_invalid", error.message)
        for code, message, fix_patch, fix_label in _upscaler_issues(
            upscaler_raw, payload.get("scale"), Path(settings["models_dir"])
        ):
            add("error", code, message, fix_label, fix_patch)
        if isinstance(capabilities, dict) and capabilities.get("probed") and not supports_flag(capabilities, "--upscaler"):
            add("error", "upscale_unsupported",
                "当前 Tela 不支持 --upscaler，无法执行独立超分；请升级 Tela。")
    try:
        chunking = _parse_chunk_options(payload)
    except ApiError as error:
        add("error", "upscale_chunk_invalid", error.message,
            "恢复默认分块参数", {"chunk_seconds": "", "chunk_threshold": ""})
        chunking = None
    if (
        chunking
        and raw_source
        and _upscale_output_extension(Path(raw_source)) == ".mp4"
        and "relayvsr" in upscaler_raw.lower()
    ):
        if chunking["enabled"]:
            add("warning", "upscale_long_video_chunked",
                f"RelayVSR 长视频（超过 {chunking['threshold']:g} 秒）会自动按 {chunking['seconds']:g} 秒无损分块超分后拼接，并保留原音轨。")
        else:
            add("warning", "upscale_long_video_no_chunk",
                "已关闭长视频自动分块；超过约 45 秒的视频在 8 GB 显存上可能显存不足。",
                "开启自动分块", {"chunk_enabled": True})
    conflicts = [*errors, *warnings]
    return {"ok": not errors, "errors": errors, "warnings": warnings, "conflicts": conflicts}
