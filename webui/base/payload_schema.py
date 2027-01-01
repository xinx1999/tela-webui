"""Payload field contracts for API entry points.

The WebUI accepts plain dict payloads from the browser. This module is the
single place that declares which top-level fields belong to each payload
kind, so the API layer can drop unknown keys (and report them) instead of
letting misspelled options silently fall back to defaults.

Only top-level keys are filtered: nested structures (refs, loras, storyboard
shots, chained_upscale, ...) are validated by their own parsers in
``render_flags.py`` / ``commands.py``.
"""
from __future__ import annotations

from typing import Any

# Fields shared by render and upscale payloads.
_COMMON_FIELDS = frozenset(
    {
        "kind",
        "source",
        "input",
        "source_name",
        "source_url",
        "preload_codecs",
        "qkv_chunk",
        "watermark_enabled",
        "watermark_text",
        "watermark_position",
        "watermark_image",
        "watermark_video",
    }
)

RENDER_PAYLOAD_FIELDS = frozenset(
    {
        # core request / workflow
        "mode",
        "workflow",
        "precision",
        "prompt",
        "negative_prompt",
        "checkpoint",
        "preset",
        "text_encoder",
        "image_vae",
        "snapback",
        "video_vae",
        "video_vae_decode",
        "audio_vae",
        "video_preset",
        "preview",
        "remake",
        # dimensions / sampling
        "width",
        "height",
        "frames",
        "sampler",
        "steps",
        "auto_schedule",
        "cfg",
        "seed",
        "spark",
        "audio",
        # references / frames
        "refs",
        "first_frame",
        "last_frame",
        "refmods",
        "ref_tokens",
        "ref_mask",
        "ref_vlm_drop",
        "ref_cache",
        # loras / sampling extras
        "loras",
        "lora2",
        "lora2_strength",
        "extra_loras",
        "lora_mode",
        "pins",
        "keyframe_until",
        "knots",
        "shift",
        "guidance",
        "slg",
        "spectral",
        "dials",
        "quant",
        "step_cache",
        "step_cache_thresh",
        "step_cache_alpha",
        "cuda_graph",
        "swiglu_quant",
        "spark_reblock_reuse",
        "spark_tau",
        "spark_warmup",
        "spark_min_rows",
        "spark_topk",
        "gpu_limit",
        "refiner_residency",
        # local edit / control
        "upscaler",
        "latent_upscaler",
        "latent_upscaler_mode",
        "latent_upscaler_s1",
        "latent_upscaler_s2",
        "latent_upscaler_split_sigma",
        "latent_upscaler_denoise",
        "latent_upscaler_scale",
        "latent_upscaler_size",
        "latent_upscaler_steps",
        # same-resolution dual-pass handoff wrapper
        "dual_pass_preview",
        "dual_pass_enabled",
        "dual_pass_split_step",
        "dual_pass_sampler",
        "dual_pass_spark_mode",
        "dual_pass_lora",
        "dual_pass_lora_strength",
        "dual_pass_extra_loras",
        "canvas",
        "mask",
        "mask_invert",
        "mask_grow",
        "mask_feather",
        "denoise",
        "diff_diffusion",
        "facefix",
        "color_match",
        "controlnet",
        "controlnet_strength",
        "controlnet_start",
        "controlnet_end",
        "control",
        "control_media",
        # output / metadata / batch
        "crf",
        "pix_fmt",
        "video_codec",
        "metadata",
        "name",
        "extra_args",
        "batch_count",
        "batch_seed_mode",
        "batch_group",
        "batch_index",
        "batch_total",
        # long video windowing
        "window_frames",
        "window_overlap",
        "window_rope",
        "window_blend",
        "storyboard",
        "shots",
        # extend / dub / initial clips
        "extend_clip",
        "extend_frames",
        "extend_at",
        "extend_side",
        "extend_no_audio",
        "extend_soft",
        "dub",
        "audio_file",
        "keep_raw_prompt",
        # reproducibility / latent handoff
        "from_path",
        "request_path",
        "save_request",
        "decode",
        "stop_after_step",
        "stop_preview",
        "resume_step",
        "reuse",
        "reuse_blocks",
        "reuse_anchor",
        "reuse_schedule",
        "prefix_noise_aug",
        "strict_fastpath",
        "guides",
        "plato_key",
        "dwd_adapter",
        # post processing / server context
        "chained_upscale",
        "refined_from",
        "drama_project_id",
        "display_title",
        "origin",
    }
) | _COMMON_FIELDS

UPSCALE_PAYLOAD_FIELDS = frozenset(
    {
        "mode",
        "upscaler",
        "scale",
        "upscaler_quant",
        "upscaler_seed",
        "upscaler_vae",
        "upscaler_detail",
        "upscaler_interval",
        "upscaler_color_fix",
        "upscaler_batch",
        "upscaler_overlap",
        "upscaler_tile",
        "upscaler_tile_overlap",
        "upscaler_noise",
        "chunk_enabled",
        "chunk_seconds",
        "chunk_threshold",
        "chunking",
        "origin",
    }
) | _COMMON_FIELDS


def allowed_fields(kind: str) -> frozenset[str]:
    """Return the top-level field whitelist for a payload kind."""
    normalized = "upscale" if str(kind or "").strip().lower() == "upscale" else "render"
    return UPSCALE_PAYLOAD_FIELDS if normalized == "upscale" else RENDER_PAYLOAD_FIELDS


def payload_kind(payload: dict[str, Any]) -> str:
    kind = str(payload.get("kind") or "").strip().lower()
    if kind == "upscale" or str(payload.get("mode") or "").strip().lower() == "upscale":
        return "upscale"
    return "render"


def normalize_payload(
    kind: str, payload: Any
) -> tuple[dict[str, Any], list[str]]:
    """Filter a payload down to its declared fields.

    Returns ``(clean_payload, ignored_fields)``. Unknown top-level keys are
    dropped and reported (sorted, unique) so callers can surface them in
    preview/precheck responses and logs instead of silently ignoring typos.
    """
    if not isinstance(payload, dict):
        raise TypeError("payload must be a dict")
    allowed = allowed_fields(kind)
    clean = {key: value for key, value in payload.items() if key in allowed}
    ignored = sorted(key for key in payload if key not in allowed)
    return clean, ignored
