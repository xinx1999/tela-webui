from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from webui.base.core import ALLOWED_EXTENSIONS, ApiError
from webui.engine.render_features import (
    _maybe_augment_prompt,
    _resolve_render_loras,
)
from webui.engine.render_flags import (
    _normalize_choice,
    _normalize_refmod_specs,
    _normalize_upscaler_spec,
    _parse_audio_file,
    _parse_color_match,
    _parse_denoise,
    _parse_keyframe_until,
    _parse_knots,
    _parse_onoff,
    _parse_pins,
    _parse_shift,
    _parse_spark_min_rows,
    _parse_spark_tau,
    _parse_spark_topk,
    _parse_spark_warmup,
    _parse_vae_path,
    _payload_bool,
    _resolve_file_payload,
    build_controlnet_spec,
    build_latent_upscaler_spec,
    build_mask_spec,
)
from webui.engine.render_plan.foundation import RenderFoundation


def _resolve_render_references(
    payload: dict[str, Any],
    mode: str,
    video_swap: bool,
    is_ideogram: bool,
) -> tuple[list[dict[str, Any]], str, list[Any]]:
    """Validate reference media / RefMods and derive the Ideogram snapback default."""
    references: list[dict[str, Any]] = []
    if mode in {"ref2va", "image"}:
        raw_references = payload.get("refs") or []
        if not isinstance(raw_references, list):
            raise ApiError("参考素材格式无效。")
        for raw in raw_references[:16]:
            if not isinstance(raw, dict):
                continue
            path = Path(str(raw.get("path") or ""))
            if not path.is_file():
                raise ApiError(f"参考素材不存在：{path}")
            kind = str(raw.get("kind") or ALLOWED_EXTENSIONS.get(path.suffix.lower(), ""))
            if kind not in {"image", "video", "audio"}:
                raise ApiError(f"不支持参考素材类型：{path.suffix}")
            if mode == "image" and kind != "image":
                raise ApiError("H3-Image 模式仅接受图片参考素材。")
            references.append(
                {
                    "path": str(path.resolve()),
                    "name": str(raw.get("name") or path.name),
                    "kind": kind,
                    "url": str(raw.get("url") or ""),
                }
            )
    snapback = _parse_onoff(payload.get("snapback"))
    if is_ideogram and not snapback:
        snapback = "off" if len(references) > 1 else "on"
    refmods = _normalize_refmod_specs(payload.get("refmods"), "RefMod")
    if mode == "ref2va" and not references and not refmods:
        raise ApiError(
            "Ref2VA 模式至少需要一张参考图、一个视频、一段音频，"
            "或一个已烘焙的 RefMod。"
        )
    if video_swap:
        video_refs = [item for item in references if item.get("kind") == "video"]
        if not video_refs:
            raise ApiError("视频换人需要上传一段带表演的参考视频。")
        if len(video_refs) > 1:
            raise ApiError("视频换人一次只能使用一段表演参考视频。")
        if not any(item.get("kind") == "image" for item in references) and not refmods:
            raise ApiError("视频换人需要人物参考图或角色 RefMod。")
    return references, snapback, refmods


@dataclass(frozen=True, slots=True)
class RenderMediaPlan:
    spark: bool
    spark_tau: str
    spark_warmup: str
    spark_min_rows: str
    spark_topk: str
    color_match: str
    audio_mode: str
    audio_file: str
    audio: str
    references: list[dict[str, Any]]
    snapback: str
    refmods: list[Any]
    prompt: str
    prompt_augmented: bool
    keep_raw_prompt: bool
    first_frame: str
    last_frame: str
    loras: list[dict[str, Any]]
    auto_swap_lora: str
    text_encoder: str
    ideogram_encoder_ignored: str
    image_vae: str
    video_vae: str
    video_vae_decode: str
    audio_vae: str
    pins: str
    keyframe_until: str
    knots: str
    shift: str
    upscaler: str
    latent_upscaler: str
    latent_upscaler_meta: dict[str, Any]
    canvas: str
    mask: str
    denoise: float | None
    diff_diffusion: str
    facefix: bool
    controlnet: str
    control: str


def plan_render_media(
    payload: dict[str, Any],
    settings: dict[str, Any],
    foundation: RenderFoundation,
) -> RenderMediaPlan:
    """Validate and normalize model, reference, media, and prompt-augmentation inputs."""
    mode = foundation.mode
    video_swap = foundation.video_swap
    is_ideogram = foundation.is_ideogram
    checkpoint = foundation.checkpoint
    preset = foundation.preset
    h3_ref2va_swap = foundation.h3_ref2va_swap
    storyboard = foundation.storyboard
    steps = foundation.steps
    spark = bool(payload.get("spark", True))
    spark_tau = _parse_spark_tau(payload.get("spark_tau"))
    spark_warmup = _parse_spark_warmup(payload.get("spark_warmup"))
    spark_min_rows = _parse_spark_min_rows(payload.get("spark_min_rows"))
    spark_topk = _parse_spark_topk(payload.get("spark_topk"))
    color_match = _parse_color_match(payload.get("color_match"))
    if color_match and mode != "image":
        raise ApiError("色彩匹配仅支持图片创作（image）模式。")
    audio_mode = str(payload.get("audio") or "generate")
    if audio_mode not in {"generate", "forced", "none"}:
        raise ApiError("音频模式无效。")
    audio_file = _parse_audio_file(payload.get("audio_file"))
    if audio_file and audio_mode == "none":
        raise ApiError("音频模式为 none 时不能同时指定自定义音频文件。")
    audio = audio_file or audio_mode

    references, snapback, refmods = _resolve_render_references(
        payload, mode, video_swap, is_ideogram
    )
    keep_raw_prompt_raw = payload.get("keep_raw_prompt")
    keep_raw_prompt = (
        True
        if keep_raw_prompt_raw is None
        else _payload_bool(keep_raw_prompt_raw, default=False)
    )
    prompt = foundation.prompt
    prompt_augmented = False
    if not storyboard:
        prompt, prompt_augmented = _maybe_augment_prompt(
            prompt,
            mode=mode,
            references=references,
            keep_raw_prompt=keep_raw_prompt,
        )

    first_frame = ""
    last_frame = ""
    if mode == "fl2va":
        for field in ("first_frame", "last_frame"):
            value = str(payload.get(field) or "").strip()
            if value:
                path = Path(value)
                if not path.is_file():
                    raise ApiError(f"找不到关键帧图片：{path}")
                if field == "first_frame":
                    first_frame = str(path.resolve())
                else:
                    last_frame = str(path.resolve())
        if not first_frame and not last_frame:
            raise ApiError("FL2VA 模式至少需要首帧或尾帧图片。")

    loras, auto_swap_lora = _resolve_render_loras(
        payload, settings, checkpoint, h3_ref2va_swap, preset
    )

    text_encoder = str(payload.get("text_encoder") or "").strip()
    if text_encoder:
        encoder_path = Path(text_encoder)
        if not encoder_path.exists():
            raise ApiError(f"找不到文本编码器：{text_encoder}")
        text_encoder = str(encoder_path.resolve())
    ideogram_encoder_ignored = ""
    if is_ideogram and text_encoder and "32b" in Path(text_encoder).name.lower():
        ideogram_encoder_ignored = Path(text_encoder).name
        text_encoder = ""

    image_vae = str(payload.get("image_vae") or "").strip()
    if image_vae:
        vae_path = Path(image_vae)
        if not vae_path.is_file():
            raise ApiError(f"找不到图像 VAE：{image_vae}")
        image_vae = str(vae_path.resolve())
    video_vae = _parse_vae_path(payload.get("video_vae"), "视频 VAE")
    video_vae_decode = _parse_vae_path(payload.get("video_vae_decode"), "视频解码 VAE")
    audio_vae = _parse_vae_path(payload.get("audio_vae"), "音频 VAE")

    pins = _parse_pins(payload.get("pins"))
    keyframe_until = _parse_keyframe_until(payload.get("keyframe_until"))
    knots = _parse_knots(payload.get("knots"))
    shift = _parse_shift(payload.get("shift"))

    upscaler = str(payload.get("upscaler") or "").strip()
    if upscaler and upscaler.lower() not in {"off", "none"}:
        upscaler = _normalize_upscaler_spec(
            upscaler,
            Path(settings["models_dir"]),
            allow_off=True,
        )
    latent_upscaler, latent_upscaler_meta = build_latent_upscaler_spec(
        payload,
        Path(settings["models_dir"]),
        steps=steps,
        knots=knots,
    )

    canvas = _resolve_file_payload(payload.get("canvas"), "画布素材")
    mask = build_mask_spec(payload)
    denoise = _parse_denoise(payload.get("denoise"))
    diff_diffusion = _normalize_choice(
        payload.get("diff_diffusion"), {"auto", "on", "off"}
    )
    facefix = bool(payload.get("facefix"))

    if facefix and not (canvas and mask):
        raise ApiError("人脸修复需要同时提供画布与遮罩。")
    if denoise is not None and denoise < 1 and not canvas:
        raise ApiError("局部重绘需要在画布上进行，请先提供画布素材。")

    controlnet = build_controlnet_spec(payload, Path(settings["models_dir"]))
    control = _resolve_file_payload(
        payload.get("control") or payload.get("control_media"), "控制素材"
    )

    return RenderMediaPlan(
        spark=spark,
        spark_tau=spark_tau,
        spark_warmup=spark_warmup,
        spark_min_rows=spark_min_rows,
        spark_topk=spark_topk,
        color_match=color_match,
        audio_mode=audio_mode,
        audio_file=audio_file,
        audio=audio,
        references=references,
        snapback=snapback,
        refmods=refmods,
        prompt=prompt,
        prompt_augmented=prompt_augmented,
        keep_raw_prompt=keep_raw_prompt,
        first_frame=first_frame,
        last_frame=last_frame,
        loras=loras,
        auto_swap_lora=auto_swap_lora,
        text_encoder=text_encoder,
        ideogram_encoder_ignored=ideogram_encoder_ignored,
        image_vae=image_vae,
        video_vae=video_vae,
        video_vae_decode=video_vae_decode,
        audio_vae=audio_vae,
        pins=pins,
        keyframe_until=keyframe_until,
        knots=knots,
        shift=shift,
        upscaler=upscaler,
        latent_upscaler=latent_upscaler,
        latent_upscaler_meta=latent_upscaler_meta,
        canvas=canvas,
        mask=mask,
        denoise=denoise,
        diff_diffusion=diff_diffusion,
        facefix=facefix,
        controlnet=controlnet,
        control=control,
    )
