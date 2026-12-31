"""Render command builder and backward-compatible command API exports."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from webui.base.core import (
    H3_FPS,
    H3_REF2VA_SWAP_GUIDE_SIZE,
    H3_REF2VA_SWAP_IMAGE_SIZE,
    RENDER_FLAG_SPECS,
    RENDER_REPEATED_FLAG_SPECS,
    RENDER_TAIL_FLAG_SPECS,
)
from webui.base.field_meta import BATCH_SEED_MODES  # noqa: F401
from webui.engine import memory_guard, vram_guard
from webui.engine.compile import (  # noqa: F401
    _effective_summary,
    _plan_readiness,
    compile_render_plan,
    compile_upscale_plan,
)
from webui.engine.preview import (  # noqa: F401
    preview_render_command,
    preview_upscale_command,
)
from webui.engine.ram_budget import (  # noqa: F401
    _effective_ram_budget,
    _physical_memory_gb,
    resolve_ram_budget,
)
from webui.engine.render_features import (  # noqa: F401
    DUAL_PASS_LATENT_SUFFIX,
    _color_match_source,
    _parse_lora_mode,
    expand_batch_seeds,
)
from webui.engine.render_flags import (
    _append_supported_flag,
    _apply_flag_specs,
    _audit_extra_args,
    _write_storyboard_file,
    build_extend_spec,
    command_display,
    estimate_render_metrics,
)
from webui.engine.render_plan import (
    CHUNK_DEFAULT_SECONDS,
    CHUNK_DEFAULT_THRESHOLD,
    build_normalized_payload,
    plan_render_foundation,
    plan_render_media,
    plan_render_options,
    plan_render_pipeline,
    render_prompt_warnings,
)
from webui.engine.tela_caps import supports_flag
from webui.engine.upscale_command import (  # noqa: F401
    _chained_upscale_payload,
    _upscale_output_extension,
    _upscale_payload_from_params,
    _upscale_source_kind,
    build_upscale_command,
)

# Windows ffmpeg mux passes metadata on its command line; keep well below the
# 32K CreateProcess limit.  Mirrors Tela-H3-Studio's 8000-char estimate.
WIN_FFMPEG_METADATA_SAFE_CHARS = 8000


def _is_windows_host() -> bool:
    return os.name == "nt"


def _metadata_estimate_chars(
    prompt: str,
    negative_prompt: str,
    storyboard: list[dict[str, Any]] | None,
) -> int:
    shots_blob = (
        json.dumps(storyboard, ensure_ascii=False)
        if isinstance(storyboard, list) and storyboard
        else ""
    )
    raw = json.dumps(
        {"prompt": prompt, "prompt_neg": negative_prompt, "shots": shots_blob},
        ensure_ascii=False,
    )
    return len(raw) + raw.count('"') * 2 + raw.count("\\") * 2 + 2500


def _resolve_metadata_mode(
    metadata: str,
    *,
    mode: str,
    prompt: str,
    negative_prompt: str,
    storyboard: list[dict[str, Any]] | None,
    capabilities: dict[str, Any] | None,
) -> tuple[str, str]:
    """Return ``(metadata_mode, warning)``; auto-switch to sidecar on Windows."""
    if (
        not metadata
        and mode != "image"
        and _is_windows_host()
        and supports_flag(capabilities, "--metadata")
        and _metadata_estimate_chars(prompt, negative_prompt, storyboard)
        >= WIN_FFMPEG_METADATA_SAFE_CHARS
    ):
        return (
            "sidecar",
            "提示词或分镜脚本较长，Windows 下已自动将元数据切换为独立 .json 文件"
            "（--metadata sidecar），避免最终合成 MP4 时触发 FFmpeg 命令行超长"
            "（WinError 206）。",
        )
    return metadata, ""


def _apply_vram_auto_overrides(
    normalized: dict[str, Any],
    plan: dict[str, Any],
) -> None:
    """Low-VRAM cards disable codec preloading and let QKV chunk auto-decide."""
    normalized["vram_budget_effective"] = plan.get("budget") or "auto"
    normalized["vram_budget_source"] = plan.get("source") or "auto"
    normalized["vram_safe_gb"] = plan.get("safe_gb") or 0.0
    normalized["vram_total_gb"] = plan.get("total_gb") or 0.0
    if plan.get("low_vram"):
        if not normalized.get("qkv_chunk"):
            normalized["qkv_chunk"] = "auto"
        if not normalized.get("preload_codecs"):
            normalized["preload_codecs"] = "off"


def _assemble_render_command(
    tela: Path,
    normalized: dict[str, Any],
    capabilities: dict[str, Any] | None,
    warnings: list[str],
    settings: dict[str, Any],
    h3_ref2va_swap: bool,
    output_path: Path,
) -> list[str]:
    """Append every render flag to the base tela command in CLI order."""
    prompt = normalized["prompt"]
    preset = normalized["preset"]
    mode = normalized["mode"]
    width = normalized["width"]
    height = normalized["height"]
    frames = normalized["frames"]
    cfg = normalized["cfg"]
    seed = normalized["seed"]
    is_ideogram = normalized["ideogram"]
    snapback = normalized["snapback"]
    auto_schedule = normalized["auto_schedule"]
    sampler = normalized["sampler"]
    steps = normalized["steps"]
    knots = normalized["knots"]
    spark = normalized["spark"]
    preview_mode = normalized["preview"]
    references = normalized["refs"]
    first_frame = normalized["first_frame"]
    last_frame = normalized["last_frame"]
    extend_clip = normalized["extend_clip"]
    extend_frames = normalized["extend_frames"]
    extend_at = normalized["extend_at"]
    extend_side = normalized["extend_side"]
    extend_no_audio = normalized["extend_no_audio"]
    extend_soft = normalized["extend_soft"]
    audio = normalized["audio"]
    loras = normalized["loras"]
    extra_args = normalized["extra_args"]
    command = [
        str(tela),
        "render",
        "--models",
        settings["models_dir"],
    ]
    # tela 按命令行顺序解析；preset 文件里的 sampler/steps/cfg/spark 会覆盖
    # 出现在它之前的同名显式参数，所以 preset 必须先于这些参数发出。
    if preset:
        _append_supported_flag(
            command, "--preset", (preset,), capabilities, warnings, critical=True
        )
    if normalized["storyboard_path"]:
        # 分镜提示词写在 storyboard.json 的每镜 prompt 里；Tela 明确禁止
        # --shots 与 --prompt 同时出现（"--shots cannot be combined with --prompt"）。
        command.extend(
            [
                "--size",
                f"{width}x{height}",
                "--frames",
                str(frames),
                "--cfg",
                str(cfg),
                "--seed",
                str(seed),
            ]
        )
    else:
        command.extend(["--prompt", prompt])
        if not (is_ideogram and snapback == "on" and references):
            command.extend(["--size", f"{width}x{height}"])
        command.extend(
            [
                "--frames",
                str(frames),
                "--cfg",
                str(cfg),
                "--seed",
                str(seed),
            ]
        )
    if not auto_schedule:
        command.extend(["--sampler", sampler])
        # tela 规定 --steps 与 --knots 互斥（后者覆盖前者）。显式 knots 时
        # 不再传 --steps，避免用户填的步数被引擎静默忽略。
        if knots:
            warnings.append(
                "已提供关键帧间隔 knots，按 tela 规则不再传 --steps；"
                "实际步数由 knots 的长度决定。"
            )
        else:
            command.extend(["--steps", str(steps)])
    # Ideogram 4.6 rejects --spark (Spark-H3 block-sparse attention is H3-only;
    # allowed family options: vae, snapback, canvas, mask, denoise,
    # diff-diffusion, facefix). Real tela 0.5.26 fails with
    # "spark=on: unsupported Ideogram 4.6 option" if it is passed.
    if not is_ideogram:
        _append_supported_flag(
            command, "--spark", ("on" if spark else "off",), capabilities, warnings
        )
    # Tela 的采样预览是 ANSI 虚拟屏幕；默认 on 才会往管道输出 HUD 帧。
    _append_supported_flag(
        command, "--preview", (preview_mode or "on",), capabilities, warnings
    )

    device = str(settings.get("device", "0"))
    if device and device != "auto":
        _append_supported_flag(
            command,
            "--device",
            (device,),
            capabilities,
            warnings,
            critical=True,
        )
    decode_need = 0
    if mode != "image":
        try:
            decode_need = memory_guard.decode_need_bytes(
                int(frames), int(width), int(height)
            )
        except (TypeError, ValueError):
            decode_need = 0
    vram_plan = vram_guard.resolve_vram_plan(settings.get("vram_budget"), device)
    _apply_vram_auto_overrides(normalized, vram_plan)
    # Ideogram 4.6 rejects --qkv-chunk (allowed family options: vae, snapback,
    # canvas, mask, denoise, diff-diffusion, facefix). Real tela 0.5.26 fails with
    # "qkv-chunk=auto: unsupported Ideogram 4.6 option" if auto VRAM overrides or
    # an explicit payload injects it. H3-only QKV chunking never applies to Ideogram.
    if is_ideogram:
        normalized["qkv_chunk"] = ""
    for flag, setting_key in (
        ("--vram-budget", "vram_budget"),
        ("--ram-budget", "ram_budget"),
        ("--spill-dir", "spill_dir"),
    ):
        value = str(settings.get(setting_key) or "").strip()
        if flag == "--vram-budget":
            value = vram_plan["budget"]
        elif flag == "--ram-budget":
            value = _effective_ram_budget(value, decode_need)
        elif flag == "--spill-dir":
            value = memory_guard.resolve_spill_dir(settings, output_path)
        if value:
            _append_supported_flag(
                command, flag, (value,), capabilities, warnings
            )
    _apply_flag_specs(
        command, RENDER_FLAG_SPECS, normalized, capabilities, warnings
    )
    for reference in references:
        reference_spec = reference["path"]
        if h3_ref2va_swap and reference.get("kind") == "video":
            reference_spec = f"{reference_spec}:{H3_REF2VA_SWAP_GUIDE_SIZE}"
        elif h3_ref2va_swap and reference.get("kind") == "image":
            reference_spec = f"{reference_spec}:{H3_REF2VA_SWAP_IMAGE_SIZE}"
        _append_supported_flag(
            command,
            "--ref",
            (reference_spec,),
            capabilities,
            warnings,
            critical=True,
        )
    if is_ideogram:
        _append_supported_flag(
            command, "--snapback", (snapback,), capabilities, warnings
        )
    if first_frame:
        _append_supported_flag(
            command,
            "--first-frame",
            (first_frame,),
            capabilities,
            warnings,
            critical=True,
        )
    if last_frame:
        _append_supported_flag(
            command,
            "--last-frame",
            (last_frame,),
            capabilities,
            warnings,
            critical=True,
        )
    if normalized["storyboard_path"]:
        _append_supported_flag(
            command,
            "--shots",
            (f"@{normalized['storyboard_path']}",),
            capabilities,
            warnings,
            critical=True,
        )
    if extend_clip:
        extend_spec = build_extend_spec(
            extend_clip,
            frames=extend_frames,
            at=extend_at,
            side=extend_side,
            no_audio=extend_no_audio,
            soft=extend_soft,
        )
        _append_supported_flag(
            command,
            "--extend",
            (extend_spec,),
            capabilities,
            warnings,
            critical=True,
        )
    if mode != "image":
        _append_supported_flag(
            command,
            "--audio",
            (audio,),
            capabilities,
            warnings,
        )
    if loras:
        for lora in loras:
            strength = format(lora["strength"], ".6g")
            suffix = f"{strength}:{lora['modifier']}" if lora["modifier"] else strength
            spec = f"{lora['path']}:{suffix}"
            if lora.get("sigma"):
                spec += f":sigma={lora['sigma']}"
            if lora.get("blocks"):
                spec += f":blocks={lora['blocks']}"
            _append_supported_flag(
                command,
                "--lora",
                (spec,),
                capabilities,
                warnings,
                critical=True,
            )
    elif preset:
        # --lora none 会清空 preset 已加载的 LoRA，但 preset 的 4 步调度仍生效，
        # 结果是「无加速 LoRA 的 4 步渲染」。带 preset 时改为保留内置 LoRA。
        warnings.append("已选择预设，保留预设内置的 LoRA（不传 --lora none）。")
    else:
        _append_supported_flag(
            command, "--lora", ("none",), capabilities, warnings
        )
    _apply_flag_specs(
        command, RENDER_REPEATED_FLAG_SPECS, normalized, capabilities, warnings
    )
    _apply_flag_specs(
        command, RENDER_TAIL_FLAG_SPECS, normalized, capabilities, warnings
    )
    if settings.get("offline"):
        _append_supported_flag(
            command, "--offline", (), capabilities, warnings
        )
    if extra_args:
        audited, extra_warnings = _audit_extra_args(
            extra_args,
            [item for item in command if item.startswith("-")],
            capabilities,
        )
        command.extend(audited)
        warnings.extend(extra_warnings)
    return command


def build_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    write_storyboard: bool = True,
) -> tuple[list[str], dict[str, Any]]:
    foundation = plan_render_foundation(payload, settings, capabilities)
    media = plan_render_media(payload, settings, foundation)
    options = plan_render_options(payload, settings, foundation, media)
    pipeline = plan_render_pipeline(
        payload, settings, capabilities, foundation, media, options
    )
    metadata, metadata_warning = _resolve_metadata_mode(
        options.metadata,
        mode=foundation.mode,
        prompt=media.prompt,
        negative_prompt=foundation.negative_prompt,
        storyboard=foundation.storyboard,
        capabilities=capabilities,
    )

    normalized = build_normalized_payload(
        foundation,
        media,
        options,
        pipeline,
        metadata=metadata,
    )

    storyboard = foundation.storyboard
    if storyboard:
        if write_storyboard:
            storyboard_path = _write_storyboard_file(output_path, storyboard)
            normalized["storyboard_path"] = str(storyboard_path)
        else:
            # Dry-run compiles (precheck) must not touch disk; keep the same
            # path the real build would write so the command shape matches.
            normalized["storyboard_path"] = str(
                output_path.with_suffix(".storyboard.json")
            )

    prompt_warnings = render_prompt_warnings(
        mode=foundation.mode,
        prompt=media.prompt,
        refmods=media.refmods,
        references=media.references,
        video_swap=foundation.video_swap,
        audio=media.audio,
        placeholder_removed=foundation.placeholder_removed,
    )

    warnings: list[str] = [
        *pipeline.structural_warnings,
        *pipeline.long_video_warnings,
        *prompt_warnings,
    ]
    if media.prompt_augmented:
        warnings.append(
            "提示词未包含参考标签，已自动补充 <Picture/Video/Audio n> 开头；"
            "如需保持原文请在高级选项勾选“保留原始提示词”。"
        )
    if (
        media.color_match
        and foundation.mode == "image"
        and not _color_match_source(normalized)
    ):
        warnings.append("未找到可用于色彩匹配的参考图，色彩匹配不会生效。")
    if metadata_warning:
        warnings.append(metadata_warning)
    chained_upscale = foundation.chained_upscale
    dual_preview_active = bool(pipeline.dual_active and pipeline.dual_info.get("preview"))
    if chained_upscale:
        if dual_preview_active:
            warnings.append(
                "两阶段超分：一采预览不执行超分，确认二采精修后自动执行第二阶段超分（"
                f"{chained_upscale['upscaler_base']} · x{chained_upscale['scale']}）。"
            )
        else:
            warnings.append(
                "两阶段超分：生成完成后将自动执行第二阶段超分（"
                f"{chained_upscale['upscaler_base']} · x{chained_upscale['scale']}）。"
            )
        chained_chunk = chained_upscale.get("chunking") or {}
        if (
            foundation.mode != "image"
            and "relayvsr" in chained_upscale["upscaler"].lower()
            and chained_chunk.get("enabled", True)
            and foundation.frames / H3_FPS
            > float(chained_chunk.get("threshold", CHUNK_DEFAULT_THRESHOLD))
        ):
            warnings.append(
                f"两阶段超分的成片约 {foundation.frames / H3_FPS:.1f} 秒，将按 "
                f"{float(chained_chunk.get('seconds', CHUNK_DEFAULT_SECONDS)):g} 秒自动分块超分并拼接。"
            )
    watermark = foundation.watermark
    if watermark["applies"]:
        warnings.append(
            f"水印将在 Tela 完成后由 ffmpeg 叠加到右下角：{watermark['text']}"
        )
    dual_info = pipeline.dual_info
    if pipeline.dual_active:
        preview_mode = bool(dual_info.get("preview"))
        latent_path = output_path.with_name(
            f"{output_path.stem}{DUAL_PASS_LATENT_SUFFIX}"
        )
        split_step = int(dual_info["split_step"])
        p1_norm = dict(normalized)
        p1_norm.update(
            {
                "sampler": foundation.sampler,
                "spark": media.spark,
                "loras": options.loras,
                "upscaler": "",
                "canvas": "",
                "stop_after_step": str(split_step),
                "stop_preview": str(output_path) if preview_mode else "",
                "resume_step": "",
                "denoise": None,
            }
        )
        p2_spark = media.spark
        if dual_info.get("spark_mode") == "on":
            p2_spark = True
        elif dual_info.get("spark_mode") == "off":
            p2_spark = False
        p2_norm = dict(normalized)
        p2_norm.update(
            {
                "sampler": dual_info.get("sampler") or foundation.sampler,
                "spark": p2_spark,
                "loras": pipeline.dual_pass_loras,
                "upscaler": media.upscaler,
                "canvas": str(latent_path),
                "stop_after_step": "",
                "stop_preview": "",
                "resume_step": str(split_step),
                "denoise": 1.0,
            }
        )
        # Pass 1 dumps the step-k latent; pass 2 resumes from it at full size.
        command = _assemble_render_command(
            foundation.tela,
            p1_norm,
            capabilities,
            warnings,
            settings,
            foundation.h3_ref2va_swap,
            latent_path,
        )
        command.extend(["-o", str(latent_path)])
        for key in (
            "vram_budget_effective",
            "vram_budget_source",
            "vram_safe_gb",
            "vram_total_gb",
            "qkv_chunk",
            "preload_codecs",
        ):
            if key in p1_norm:
                normalized[key] = p1_norm[key]
        sigma = dual_info.get("split_sigma")
        sigma_text = f" · σ={float(sigma):g}" if sigma is not None else ""
        if preview_mode:
            dual_command: list[str] = []
            dual_display = (
                f"# [一采预览 (0→{split_step}/{dual_info['total_steps']} 步{sigma_text}，"
                "产出确认预览与潜变量)]\n"
                f"{command_display(command)}"
            )
            normalized["dual_pass_preview"] = True
            normalized["dual_pass_preview_path"] = str(output_path)
            warnings.append(
                f"一采预览：采样 0→{split_step} 步，同时输出确认预览与潜变量；"
                "确认后再单独提交二采精修。"
            )
        else:
            dual_command = _assemble_render_command(
                foundation.tela,
                p2_norm,
                capabilities,
                warnings,
                settings,
                foundation.h3_ref2va_swap,
                output_path,
            )
            dual_command.extend(["-o", str(output_path)])
            sampler_text = dual_info.get("sampler") or foundation.sampler
            dual_display = (
                f"# [阶段 1/2 · 同分辨率一采 (0→{split_step}/{dual_info['total_steps']} 步{sigma_text})]\n"
                f"{command_display(command)}\n"
                f"# [阶段 2/2 · 同分辨率二采 ({split_step}→{dual_info['total_steps']}/{dual_info['total_steps']} 步 · "
                f"{sampler_text} · Spark={'on' if p2_spark else 'off'})]\n"
                f"{command_display(dual_command)}"
            )
            warnings.append(
                f"同分辨率双采接力：阶段 1 采样 0→{split_step} 步转储潜变量，"
                f"阶段 2 从第 {split_step} 步续采到 {dual_info['total_steps']} 步。"
            )
        normalized["dual_pass_command"] = dual_command
        normalized["dual_pass_latent_path"] = str(latent_path)
        dual_info["latent_path"] = str(latent_path)
        dual_info["command_display"] = dual_display
    else:
        command = _assemble_render_command(
            foundation.tela,
            normalized,
            capabilities,
            warnings,
            settings,
            foundation.h3_ref2va_swap,
            output_path,
        )
        command.extend(["-o", str(output_path)])
    normalized["warnings"] = list(dict.fromkeys(warnings))
    metrics = estimate_render_metrics(normalized)
    normalized["estimate"] = metrics
    normalized["estimated_vram_gb"] = metrics["estimated_vram_gb"]
    normalized["estimated_seconds"] = metrics["estimated_seconds"]
    normalized["window_count"] = metrics["windows"]
    return command, normalized



# Backward-compatible lazy re-exports: precheck.py imports shared helpers from
# this module, so importing it eagerly here would create a circular import.
_PRECHECK_EXPORTS = frozenset({"precheck_render_payload", "precheck_upscale_payload"})


def __getattr__(name: str) -> Any:
    if name in _PRECHECK_EXPORTS:
        from webui.engine import precheck

        return getattr(precheck, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
