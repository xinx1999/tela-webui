from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from webui.base.core import ApiError
from webui.engine.render_features import (
    _resolve_dual_pass,
    _resolve_dual_pass_loras,
)
from webui.engine.render_flags import (
    _parse_extra_args,
    _payload_bool,
    _validate_latent_upscaler,
)
from webui.engine.render_plan.foundation import RenderFoundation
from webui.engine.render_plan.media import RenderMediaPlan
from webui.engine.render_plan.options import (
    RenderOptions,
    ReproOptions,
    plan_repro_options,
)
from webui.engine.render_plan.policy import (
    build_structural_warnings,
    plan_long_video_windows,
)


@dataclass(frozen=True, slots=True)
class RenderPipelinePlan:
    repro: ReproOptions
    dual_info: dict[str, Any]
    dual_active: bool
    dual_pass_loras: list[dict[str, Any]]
    structural_warnings: list[str]
    window_frames: str
    window_overlap: str
    window_rope: str
    window_blend: str
    long_video_warnings: list[str]
    extra_args: list[str]


def plan_render_pipeline(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None,
    foundation: RenderFoundation,
    media: RenderMediaPlan,
    options: RenderOptions,
) -> RenderPipelinePlan:
    """Resolve cross-option guards, dual pass and window planning."""
    repro = plan_repro_options(payload)
    dual_info, dual_conflicts = _resolve_dual_pass(
        payload,
        preview_mode=_payload_bool(payload.get("dual_pass_preview"), default=False),
        mode=foundation.mode,
        storyboard_active=bool(foundation.storyboard),
        frames=foundation.frames,
        canvas=media.canvas,
        mask=media.mask,
        denoise=media.denoise,
        facefix=media.facefix,
        dub=options.dub,
        remake=options.remake,
        dwd_adapter=options.dwd_adapter,
        latent_upscaler=media.latent_upscaler,
        spectral=options.spectral,
        steps=foundation.steps,
        knots=media.knots,
        window_frames=options.window_frames,
        window_overlap=options.window_overlap,
        decode=repro.decode,
        stop_after_step=repro.stop_after_step,
        stop_preview=repro.stop_preview,
        resume_step=repro.resume_step,
        from_path=repro.from_path,
        request_path=repro.request_path,
        save_request=repro.save_request,
        capabilities=capabilities,
    )
    dual_errors = [item for item in dual_conflicts if item.get("severity") == "error"]
    if dual_errors:
        raise ApiError(str(dual_errors[0].get("message") or "双采接力参数无效。"))
    dual_active = bool(dual_info.get("active"))
    dual_degraded_reason = str(dual_info.get("degraded_reason") or "")
    dual_pass_loras: list[dict[str, Any]] = []
    if dual_active:
        dual_pass_loras = _resolve_dual_pass_loras(dual_info, options.loras, settings)

    # cli.md Incompatible Flags Matrix — upfront fail-fast guards.
    if repro.from_path and repro.request_path:
        raise ApiError("--from 与 --request 不能同时使用，请二选一。")
    if repro.request_path and repro.save_request:
        raise ApiError("--request 与 --save-request 互斥，请二选一。")
    if (repro.request_path or repro.save_request) and (
        foundation.storyboard or repro.guides
    ):
        raise ApiError("编码请求重放/保存不支持分镜或批量提示词列表。")
    if (repro.request_path or repro.save_request) and options.window_frames:
        raise ApiError("编码请求重放/保存不支持分窗渲染，请关闭窗口帧数。")
    if repro.stop_preview and not repro.stop_after_step:
        raise ApiError("--stop-preview 需要同时指定 --stop-after-step。")
    if repro.stop_after_step and int(repro.stop_after_step) >= foundation.steps:
        raise ApiError("早停步数必须小于总步数。")
    if repro.resume_step and not media.canvas:
        raise ApiError("--resume-step 需要潜变量 .safetensors 画布（--stop-after-step 产物）。")
    if (
        repro.resume_step
        and media.denoise is not None
        and media.denoise < 1.0
    ):
        raise ApiError("--resume-step 不支持 --denoise < 1.0。")
    if repro.resume_step and (media.latent_upscaler or options.spectral):
        raise ApiError("--resume-step 不支持潜空间超分或 Spectral。")
    if repro.prefix_noise_aug and (
        options.dub or media.canvas or media.mask or media.facefix
    ):
        raise ApiError("--prefix-noise-aug 不支持配音、画布、遮罩或人脸修复。")
    if (repro.reuse == "on" or repro.reuse_blocks or repro.reuse_schedule) and media.controlnet:
        raise ApiError("KV 块复用（--reuse）与 ControlNet 冲突，请关闭其一。")
    if repro.guides and (foundation.storyboard or repro.stop_preview):
        raise ApiError("批量提示词列表（--guides）不支持分镜或早停预览。")
    if repro.guides and any(
        item.get("kind") == "video" for item in media.references
    ):
        raise ApiError("批量提示词列表（--guides）不支持参考视频。")

    if media.latent_upscaler:
        _validate_latent_upscaler(
            media.latent_upscaler,
            mode=foundation.mode,
            upscaler=media.upscaler,
            facefix=media.facefix,
            spectral=options.spectral,
            dub=options.dub,
            extend_clip=options.extend_clip,
            extend_soft=options.extend_soft,
            window_frames=options.window_frames,
            controlnet=media.controlnet,
            denoise=media.denoise,
            dwd_adapter=options.dwd_adapter,
            steps=foundation.steps,
            knots=media.knots,
        )

    (
        structural_warnings,
        window_frames,
        window_overlap,
        window_rope,
        window_blend,
    ) = build_structural_warnings(
        checkpoint=foundation.checkpoint,
        dit_quant_aligned=options.dit_quant_aligned,
        text_quant_aligned=options.text_quant_aligned,
        ideogram_sampler_forced=foundation.ideogram_sampler_forced,
        ideogram_encoder_ignored=media.ideogram_encoder_ignored,
        ideogram_quant_removed=options.ideogram_quant_removed,
        is_ideogram=foundation.is_ideogram,
        references=media.references,
        snapback=media.snapback,
        auto_codec_lora=options.auto_codec_lora,
        ref_tokens=options.ref_tokens,
        preset=foundation.preset,
        loras=options.loras,
        preview_mode=options.preview_mode,
        video_swap=foundation.video_swap,
        h3_ref2va_swap=foundation.h3_ref2va_swap,
        auto_swap_lora=media.auto_swap_lora,
        width=foundation.width,
        height=foundation.height,
        storyboard=foundation.storyboard,
        window_frames=options.window_frames,
        window_overlap=options.window_overlap,
        window_rope=options.window_rope,
        window_blend=options.window_blend,
    )

    (
        window_frames,
        window_overlap,
        window_rope,
        window_blend,
        long_video_warnings,
    ) = plan_long_video_windows(
        mode=foundation.mode,
        storyboard=foundation.storyboard,
        frames=foundation.frames,
        prompt=media.prompt,
        cfg=foundation.cfg,
        window_frames=window_frames,
        window_overlap=window_overlap,
        window_rope=window_rope,
        window_blend=window_blend,
        sampler=foundation.sampler,
    )

    extra_args = _parse_extra_args(payload.get("extra_args"))
    return RenderPipelinePlan(
        repro=repro,
        dual_info=dual_info,
        dual_active=dual_active,
        dual_pass_loras=dual_pass_loras,
        structural_warnings=(
            [*structural_warnings, f"预览双采不可用，已自动改为常规单采：{dual_degraded_reason}"]
            if dual_degraded_reason else structural_warnings
        ),
        window_frames=window_frames,
        window_overlap=window_overlap,
        window_rope=window_rope,
        window_blend=window_blend,
        long_video_warnings=long_video_warnings,
        extra_args=extra_args,
    )
