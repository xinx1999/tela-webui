from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from webui.base.core import ApiError
from webui.engine.render_features import _resolve_repro_flags
from webui.engine.render_flags import (
    _align_h3_dit_quant,
    _align_h3_text_quant,
    _find_codecopsd_lora,
    _parse_crf,
    _parse_cuda_graph,
    _parse_extend_clip,
    _parse_extend_side,
    _parse_gpu_limit,
    _parse_guidance,
    _parse_metadata,
    _parse_nonnegative_int,
    _parse_onoff,
    _parse_pix_fmt,
    _parse_preview_mode,
    _parse_qkv_chunk,
    _parse_quant,
    _parse_ref_cache,
    _parse_ref_mask,
    _parse_ref_tokens,
    _parse_repeatable,
    _parse_required_path,
    _parse_slg,
    _parse_spectral,
    _parse_step_cache,
    _parse_video_codec,
    _parse_video_preset,
    _parse_window_blend,
    _parse_window_number,
    _parse_window_rope,
    _resolve_file_payload,
)
from webui.engine.render_plan.foundation import RenderFoundation
from webui.engine.render_plan.media import RenderMediaPlan


def _ideogram_quant_filter(quants: list[str]) -> tuple[list[str], list[str]]:
    """Ideogram 4.6 only accepts int8/bf16 DiT quantisation; drop the rest."""
    kept: list[str] = []
    removed: list[str] = []
    for item in quants:
        lowered = item.lower()
        if (
            lowered.startswith("dit=")
            and lowered.partition("=")[2] not in {"int8", "bf16"}
        ):
            removed.append(item)
            continue
        kept.append(item)
    return kept, removed


@dataclass(frozen=True, slots=True)
class ReproOptions:
    from_path: str
    request_path: str
    save_request: str
    decode: str
    stop_after_step: str
    stop_preview: str
    resume_step: str
    step_cache_thresh: str
    step_cache_alpha: str
    reuse: str
    reuse_blocks: str
    reuse_anchor: str
    reuse_schedule: str
    prefix_noise_aug: str
    strict_fastpath: str
    guides: str


def plan_repro_options(payload: dict[str, Any]) -> ReproOptions:
    """Parse reproducibility / latent handoff / fine sampling flags."""
    (
        from_path,
        request_path,
        save_request,
        decode,
        stop_after_step,
        stop_preview,
        resume_step,
        step_cache_thresh,
        step_cache_alpha,
        reuse,
        reuse_blocks,
        reuse_anchor,
        reuse_schedule,
        prefix_noise_aug,
        strict_fastpath,
        guides,
    ) = _resolve_repro_flags(payload)
    return ReproOptions(
        from_path=from_path,
        request_path=request_path,
        save_request=save_request,
        decode=decode,
        stop_after_step=stop_after_step,
        stop_preview=stop_preview,
        resume_step=resume_step,
        step_cache_thresh=step_cache_thresh,
        step_cache_alpha=step_cache_alpha,
        reuse=reuse,
        reuse_blocks=reuse_blocks,
        reuse_anchor=reuse_anchor,
        reuse_schedule=reuse_schedule,
        prefix_noise_aug=prefix_noise_aug,
        strict_fastpath=strict_fastpath,
        guides=guides,
    )


@dataclass(frozen=True, slots=True)
class RenderOptions:
    guidance: str
    slg: str
    spectral: str
    dials: list[str]
    quants: list[str]
    dit_quant_aligned: str
    text_quant_aligned: str
    ideogram_quant_removed: list[str]
    crf: str
    pix_fmt: str
    video_codec: str
    video_preset: str
    preview_mode: str
    remake: str
    step_cache: str
    metadata: str
    name_template: str
    ref_tokens: str
    loras: list[dict[str, Any]]
    auto_codec_lora: str
    ref_mask: str
    ref_vlm_drop: str
    ref_cache: str
    window_frames: str
    window_overlap: str
    window_rope: str
    window_blend: str
    cuda_graph: str
    swiglu: str
    spark_reblock: str
    gpu_limit: str
    qkv_chunk: str
    preload_codecs: str
    refiner_residency: str
    dub: str
    extend_clip: str
    extend_frames: int
    extend_at: int | None
    extend_side: str
    extend_no_audio: bool
    extend_soft: bool
    plato_key: str
    dwd_adapter: str


def plan_render_options(
    payload: dict[str, Any],
    settings: dict[str, Any],
    foundation: RenderFoundation,
    media: RenderMediaPlan,
) -> RenderOptions:
    """Parse advanced CLI options and validate mutually exclusive extensions."""
    mode = foundation.mode
    video_swap = foundation.video_swap
    is_ideogram = foundation.is_ideogram
    preset = foundation.preset
    checkpoint = foundation.checkpoint
    storyboard = foundation.storyboard
    text_encoder = media.text_encoder
    loras = [dict(item) for item in media.loras]

    guidance = _parse_guidance(payload.get("guidance"))
    slg = _parse_slg(payload.get("slg"))
    spectral = _parse_spectral(payload.get("spectral"))
    dials = _parse_repeatable(payload.get("dials"), "方向调节")

    quants = _parse_quant(payload.get("quant"))
    quants, dit_quant_aligned = _align_h3_dit_quant(quants, checkpoint)
    quants, text_quant_aligned = _align_h3_text_quant(
        quants, checkpoint, text_encoder
    )
    ideogram_quant_removed: list[str] = []
    if is_ideogram and quants:
        quants, ideogram_quant_removed = _ideogram_quant_filter(quants)
    crf = _parse_crf(payload.get("crf"))
    pix_fmt = _parse_pix_fmt(payload.get("pix_fmt"))
    video_codec = _parse_video_codec(payload.get("video_codec"))
    video_preset = _parse_video_preset(payload.get("video_preset"))
    preview_mode = _parse_preview_mode(payload.get("preview"))
    remake = _parse_onoff(payload.get("remake"))
    if remake == "on" and not video_swap:
        raise ApiError("Viggle Remake（--remake on）仅支持「视频换人」工作流。")
    step_cache = _parse_step_cache(payload.get("step_cache"))
    metadata = _parse_metadata(payload.get("metadata"))
    name_template = str(payload.get("name") or "").strip()
    ref_tokens = _parse_ref_tokens(payload.get("ref_tokens"))
    auto_codec_lora = ""
    if ref_tokens.startswith("codec") and not preset and not is_ideogram:
        has_codec_lora = any(
            "codecopsd" in Path(item["path"]).name.lower() for item in loras
        )
        if not has_codec_lora:
            codec_lora = _find_codecopsd_lora(Path(settings["models_dir"]))
            if codec_lora:
                loras.append(
                    {"path": codec_lora, "strength": 1.0, "modifier": "ref"}
                )
                auto_codec_lora = Path(codec_lora).name
    ref_mask = _parse_ref_mask(payload.get("ref_mask"))
    ref_vlm_drop = _parse_onoff(payload.get("ref_vlm_drop"))
    ref_cache = _parse_ref_cache(payload.get("ref_cache"))
    window_frames = _parse_window_number(payload.get("window_frames"), "窗口帧数")
    window_overlap = _parse_window_number(payload.get("window_overlap"), "窗口重叠")
    window_rope = _parse_window_rope(payload.get("window_rope"))
    window_blend = _parse_window_blend(payload.get("window_blend"))
    cuda_graph = _parse_cuda_graph(payload.get("cuda_graph"))
    swiglu = _parse_onoff(payload.get("swiglu_quant"))
    spark_reblock = _parse_onoff(payload.get("spark_reblock_reuse"))
    gpu_limit = _parse_gpu_limit(payload.get("gpu_limit"))
    qkv_chunk = _parse_qkv_chunk(payload.get("qkv_chunk"))
    preload_codecs = _parse_onoff(payload.get("preload_codecs"))
    refiner_residency = str(payload.get("refiner_residency") or "").strip().lower()
    if refiner_residency and refiner_residency not in {"auto", "host"}:
        raise ApiError("Refiner 驻留仅支持 auto 或 host。")
    dub = _resolve_file_payload(payload.get("dub"), "配音视频")
    extend_clip = _parse_extend_clip(payload.get("extend_clip"))
    extend_frames = _parse_nonnegative_int(payload.get("extend_frames"), "续写帧数")
    extend_at_raw = payload.get("extend_at")
    extend_at = (
        _parse_nonnegative_int(extend_at_raw, "续写衔接帧")
        if extend_at_raw not in (None, "")
        else None
    )
    extend_side = _parse_extend_side(payload.get("extend_side"))
    extend_no_audio = bool(payload.get("extend_no_audio"))
    extend_soft = bool(payload.get("extend_soft"))
    if extend_clip and mode == "image":
        raise ApiError("H3-Image 模式不支持视频续写。")
    if extend_clip and storyboard:
        raise ApiError("故事板分镜与视频续写暂不支持同时使用，请二选一。")
    if extend_clip and dub:
        raise ApiError("视频续写与配音视频不能同时使用。")
    if extend_clip and media.canvas and not extend_soft:
        raise ApiError("视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。")
    if not extend_clip and any(
        (extend_frames > 0, extend_at is not None, extend_side, extend_no_audio, extend_soft)
    ):
        raise ApiError("已填写续写选项，但还没有选择前续视频。")
    plato_key = _parse_required_path(payload.get("plato_key"), "Plato 密钥")
    dwd_adapter = _parse_required_path(payload.get("dwd_adapter"), "DWD 适配器")

    return RenderOptions(
        guidance=guidance,
        slg=slg,
        spectral=spectral,
        dials=dials,
        quants=quants,
        dit_quant_aligned=dit_quant_aligned,
        text_quant_aligned=text_quant_aligned,
        ideogram_quant_removed=ideogram_quant_removed,
        crf=crf,
        pix_fmt=pix_fmt,
        video_codec=video_codec,
        video_preset=video_preset,
        preview_mode=preview_mode,
        remake=remake,
        step_cache=step_cache,
        metadata=metadata,
        name_template=name_template,
        ref_tokens=ref_tokens,
        loras=loras,
        auto_codec_lora=auto_codec_lora,
        ref_mask=ref_mask,
        ref_vlm_drop=ref_vlm_drop,
        ref_cache=ref_cache,
        window_frames=window_frames,
        window_overlap=window_overlap,
        window_rope=window_rope,
        window_blend=window_blend,
        cuda_graph=cuda_graph,
        swiglu=swiglu,
        spark_reblock=spark_reblock,
        gpu_limit=gpu_limit,
        qkv_chunk=qkv_chunk,
        preload_codecs=preload_codecs,
        refiner_residency=refiner_residency,
        dub=dub,
        extend_clip=extend_clip,
        extend_frames=extend_frames,
        extend_at=extend_at,
        extend_side=extend_side,
        extend_no_audio=extend_no_audio,
        extend_soft=extend_soft,
        plato_key=plato_key,
        dwd_adapter=dwd_adapter,
    )
