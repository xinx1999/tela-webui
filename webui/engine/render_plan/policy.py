from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from webui.base.core import (
    CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS,
    H3_FPS,
    H3_MAX_SINGLE_PASS_FRAMES,
    H3_REF2VA_SWAP_LORA,
    ApiError,
)
from webui.engine.render_flags import (
    compute_window_for_beats,
    count_h3_windows,
    count_prompt_window_beats,
    recommend_long_video_beats,
)


def plan_long_video_windows(
    *,
    mode: str,
    storyboard: list[dict[str, Any]],
    frames: int,
    prompt: str,
    cfg: float,
    window_frames: str,
    window_overlap: str,
    window_rope: str,
    window_blend: str,
    sampler: str,
) -> tuple[str, str, str, str, list[str]]:
    """Validate / auto-plan long-video windowing; returns updated fields + warnings."""
    warnings: list[str] = []
    if mode == "image" or storyboard:
        return window_frames, window_overlap, window_rope, window_blend, warnings

    beat_count = count_prompt_window_beats(prompt)
    if frames <= H3_MAX_SINGLE_PASS_FRAMES:
        # Short clips are usually single-pass, but Tela still auto-windows when
        # single-pass activations exceed the effective --vram-budget.  Tela maps
        # `||` beats to context windows and drops trailing beats when there are
        # more beats than windows, so guard that explicitly here.
        if beat_count >= 2:
            suggested_frames, suggested_overlap = compute_window_for_beats(
                frames, beat_count
            )
            frames_auto = window_frames in {"", "0"}
            overlap_auto = window_overlap in {"", "0"}
            if frames_auto != overlap_auto:
                raise ApiError(
                    "分窗需要将“窗口帧数”和“窗口重叠”同时留空，或同时填写手动值。"
                )
            if frames_auto:
                warnings.append(
                    f"提示词含 {beat_count} 段 ||，但窗口帧数留空：Tela 会按显存预算自动决定窗口数，"
                    "若自动窗口数少于段数，末尾几段提示词/台词会被直接丢弃。"
                    f"想逐段一一对应请把窗口帧数设为 {suggested_frames}、重叠设为 {suggested_overlap}；"
                    "若想单窗口整段生成，请去掉提示词中的 ||，并把显存预算设为 7gb/8gb。"
                )
            else:
                window_frames_value = int(window_frames)
                window_overlap_value = int(window_overlap)
                if window_overlap_value >= window_frames_value:
                    raise ApiError("窗口重叠必须小于窗口帧数。")
                actual_windows = count_h3_windows(
                    frames, window_frames_value, window_overlap_value
                )
                if actual_windows != beat_count:
                    detail = (
                        f"Tela 会直接丢弃后 {beat_count - actual_windows} 段提示词/台词。"
                        if actual_windows < beat_count
                        else "超出的窗口会重复使用最后一段提示词。"
                    )
                    raise ApiError(
                        f"提示词有 {beat_count} 段 ||，但当前手动分窗会生成 {actual_windows} 个窗口："
                        f"{detail}建议窗口帧数设为 {suggested_frames}、重叠设为 {suggested_overlap}，"
                        "或去掉提示词中的 || 按整段提示词渲染。"
                    )
        return window_frames, window_overlap, window_rope, window_blend, warnings

    recommended_beats = recommend_long_video_beats(frames)
    if beat_count < 2:
        raise ApiError(
            f"视频时长 {frames / H3_FPS:.1f} 秒，超过 Tela 约 22 秒的单次稳定上限。"
            "请在正向提示词中用 || 拆成多个连续镜头段，"
            f"当前时长建议至少 {recommended_beats} 段。"
        )
    if cfg > 1:
        raise ApiError("长视频分窗模式不支持 CFG > 1.0，请将 CFG 调整为 1.0。")

    frames_auto = window_frames in {"", "0"}
    overlap_auto = window_overlap in {"", "0"}
    if frames_auto != overlap_auto:
        raise ApiError(
            "长视频自动分窗需要将“窗口帧数”和“窗口重叠”同时留空，"
            "或同时填写手动值。"
        )
    if frames_auto:
        computed_frames, computed_overlap = compute_window_for_beats(
            frames, beat_count
        )
        window_frames = str(computed_frames)
        window_overlap = str(computed_overlap)
        window_rope = window_rope or "local"
        warnings.append(
            f"已按提示词的 {beat_count} 段 || 自动设置长视频分窗："
            f"{computed_frames} 帧/窗，重叠 {computed_overlap} 帧。"
        )

    window_frames_value = int(window_frames)
    window_overlap_value = int(window_overlap)
    if window_overlap_value >= window_frames_value:
        raise ApiError("窗口重叠必须小于窗口帧数。")
    if window_frames_value > H3_MAX_SINGLE_PASS_FRAMES:
        raise ApiError(
            f"当前 {beat_count} 段 || 会让单个窗口达到 "
            f"{window_frames_value / H3_FPS:.1f} 秒，超过约 22 秒上限；"
            f"建议至少拆为 {recommended_beats} 段。"
        )
    actual_windows = count_h3_windows(
        frames,
        window_frames_value,
        window_overlap_value,
    )
    if actual_windows != beat_count:
        raise ApiError(
            f"提示词有 {beat_count} 段 ||，但当前分窗会生成 "
            f"{actual_windows} 个窗口；请调整提示词分段或窗口参数。"
        )
    if beat_count < recommended_beats:
        warnings.append(
            f"当前 {beat_count} 段 || 偏少，建议扩展到约 "
            f"{recommended_beats} 段（每段 8–10 秒），以减少单窗负担。"
        )
    if (window_frames_value - 5) % 17 or (window_overlap_value - 5) % 17:
        warnings.append(
            "手动窗口参数未落在 17k+5 相位网格上，Tela 可能自动校正；"
            "建议窗口帧数使用 73/90/107…，重叠使用 22/39/56…。"
        )
    if sampler in {
        "res_multistep",
        "dpmpp_2m",
        "dpmpp_2m_sde",
        "er_sde",
        "dpmpp_3m_sde",
    }:
        if not window_blend or window_blend == "auto":
            window_blend = "pin"
            warnings.append(
                "多步采样器在分窗模式下已自动使用 pin 接缝策略。"
            )
        elif not window_blend.startswith("pin"):
            raise ApiError(
                "多步采样器在长视频分窗模式下需要使用 pin 接缝策略。"
            )
    return window_frames, window_overlap, window_rope, window_blend, warnings


def render_prompt_warnings(
    *,
    mode: str,
    prompt: str,
    refmods: list[Any],
    references: list[dict[str, Any]],
    video_swap: bool,
    audio: str,
    placeholder_removed: int,
) -> list[str]:
    """Warnings about prompt structure, dialogue tags and reference usage."""
    warnings: list[str] = []
    if placeholder_removed:
        warnings.append(
            f"已自动移除提示词中的 {placeholder_removed} 处【…】占位标签，"
            "避免模板说明被画进成片。"
        )
    prompt_lower = prompt.lower()
    if mode == "ref2va" and (refmods or references):
        if len(prompt) < 80:
            warnings.append(
                "人物替换提示词偏短。Ref2VA 在 CFG=1.0 下容易直接复刻参考画面，"
                "建议使用六段式模板补全主体、动作、镜头、环境与声音。"
            )
        if not re.search(r"<(?:picture|subject|video|audio)\s*1>", prompt, re.IGNORECASE):
            warnings.append(
                "提示词没有引用 <Picture 1>、<Subject 1> 或 <Video 1>，"
                "纯 RefMod 也应至少用 <Subject 1> 明确角色身份。"
            )
        if video_swap and not re.search(r"<Subject\s*1>", prompt, re.IGNORECASE):
            warnings.append(
                "视频换人提示词没有定义 <Subject 1>；只写「所选角色 RefMod」时，"
                "模型可能直接复刻原表演者。请重新套用「视频换人」提示词模板。"
            )
        has_image_reference = any(item.get("kind") == "image" for item in references)
        if (
            refmods
            and not has_image_reference
            and not video_swap
            and re.search(r"<Picture\s*1>", prompt, re.IGNORECASE)
        ):
            warnings.append(
                "当前只提供了 RefMod 和参考视频，没有人物图；"
                "提示词请删除 <Picture 1>，改用所选角色 RefMod 或 <Subject 1>。"
            )
        if not re.search(
            r"retention|preserv|identity|same person|consistent|一致|保持|同一人物",
            prompt_lower,
        ):
            warnings.append(
                "提示词没有描述身份保持范围。建议写明 fully_preserved、"
                "attribute_transfer 与允许变化的服装/表情/背景。"
            )

    speech_requested = bool(
        re.search(
            r"\b(?:say|says|said|speak|speaks|speaking|talk|talks|talking|"
            r"whisper|whispers|whispering|shout|shouts|shouting|sing|sings|"
            r"singing|dialogue|line)\b|对白|台词|说话|说道|耳语|低语|喊|唱",
            prompt,
            re.IGNORECASE,
        )
    )
    has_dialogue_tag = bool(
        re.search(r"<d>\s*\[[^\]]+\].*?</d>", prompt, re.IGNORECASE | re.DOTALL)
    )
    has_speaker_id = bool(re.search(r"\(S\d+\)", prompt, re.IGNORECASE))
    if speech_requested and audio != "forced" and not has_dialogue_tag:
        warnings.append(
            "提示词提到说话、耳语或演唱，但没有 <d>[Language] 原文</d>。"
            "这容易出现乱码音频或口型错误；请写出逐字台词并标注语言。"
        )
    if has_dialogue_tag and not has_speaker_id:
        warnings.append(
            "提示词包含 <d> 对白，但没有稳定的 (S1)/(S2) 说话人标记。"
            "请给每个说话角色绑定固定 ID。"
        )
    if audio == "forced" and (has_dialogue_tag or has_speaker_id):
        warnings.append(
            "当前音频模式为“沿用参考音频”（--audio forced）。"
            "该模式不要再写 (S1) 或 <d> 标签，应描述角色对 <Audio 1> 的对白口型同步。"
        )

    if mode == "ref2va" and any(item.get("kind") == "video" for item in references) and audio == "generate":
        warnings.append(
            "当前包含参考视频且音频模式为“自动生成”。如需沿用参考视频的声音，"
            "请把音频模式改为“沿用参考音频”（--audio forced）。"
        )
    return warnings


def build_structural_warnings(
    *,
    checkpoint: str,
    dit_quant_aligned: str,
    text_quant_aligned: str,
    ideogram_sampler_forced: str,
    ideogram_encoder_ignored: str,
    ideogram_quant_removed: list[str],
    is_ideogram: bool,
    references: list[dict[str, Any]],
    snapback: str,
    auto_codec_lora: str,
    ref_tokens: str,
    preset: str,
    loras: list[dict[str, Any]],
    preview_mode: str,
    video_swap: bool,
    h3_ref2va_swap: bool,
    auto_swap_lora: str,
    width: int,
    height: int,
    storyboard: list[dict[str, Any]],
    window_frames: str,
    window_overlap: str,
    window_rope: str,
    window_blend: str,
) -> tuple[list[str], str, str, str, str]:
    """Warnings about automatic corrections; storyboard clears manual window fields."""
    structural_warnings: list[str] = []
    if dit_quant_aligned:
        structural_warnings.append(
            f"主模型 {Path(checkpoint).name} 的 dit 量化已自动纠正为 "
            f"dit={dit_quant_aligned}（匹配当前主模型精度）。"
        )
    if text_quant_aligned:
        structural_warnings.append(
            "H3 主模型使用 INT8 文本编码器，已将 text=w4a8/int4/w4a4/nvfp4 "
            "自动纠正为 text=int8。"
        )
    if ideogram_sampler_forced:
        structural_warnings.append(
            f"Ideogram 4.6 仅支持 euler 采样器，已将 {ideogram_sampler_forced} 自动改为 euler。"
        )
    if ideogram_encoder_ignored:
        structural_warnings.append(
            f"Ideogram 4.6 使用 Qwen3-VL-8B 文本编码器，已忽略 {ideogram_encoder_ignored}，"
            "由引擎自动匹配 8B 编码器。"
        )
    if ideogram_quant_removed:
        structural_warnings.append(
            "Ideogram 4.6 的 dit 量化仅支持 int8 或 bf16，已移除不兼容参数："
            + "、".join(ideogram_quant_removed)
            + "。"
        )
    if is_ideogram and len(references) > 1:
        structural_warnings.append(
            "多参考 Ideogram 编辑已自动关闭 Snapback（--snapback off），"
            "避免把首图背景贴回融合画面。"
        )
    elif is_ideogram and snapback == "on" and references:
        structural_warnings.append(
            "单图局部编辑已省略 --size，自动匹配参考图尺寸以启用像素级背景保持（--snapback on）。"
        )
    if auto_codec_lora:
        structural_warnings.append(
            f"参考编码为 codec，已自动挂载 {auto_codec_lora}（强度 1.0，修饰符 ref）。"
        )
    elif ref_tokens.startswith("codec") and not preset and not any(
        "codecopsd" in Path(item["path"]).name.lower() for item in loras
    ):
        structural_warnings.append(
            "参考编码为 codec，但未找到 CodecOPSD LoRA；请安装 codecopsd_*.safetensors 到 loras 目录。"
        )
    if preview_mode == "off":
        structural_warnings.append(
            "已关闭采样预览（--preview off）：实时画面与 HUD 进度将不可用。"
        )
    if video_swap:
        if h3_ref2va_swap:
            if auto_swap_lora:
                structural_warnings.append(
                    f"H3 Ref2VA 换人已自动挂载 {auto_swap_lora}（6 步加速）。"
                )
            elif not loras and preset != "anyflow2-ref2va":
                structural_warnings.append(
                    "H3 Ref2VA 换人没有 Pika 6 步 LoRA；建议安装 "
                    f"{H3_REF2VA_SWAP_LORA} 并使用 6 步 Pika 参数。"
                )
        megapixels = width * height / 1_000_000
        if megapixels > CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS * 1.3:
            structural_warnings.append(
                f"当前换人输出约 {megapixels:.2f} MP，高于推荐的 "
                f"{CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS:.2f} MP；"
                "首测建议降低到 0.57 MP 附近。"
            )
    if storyboard:
        if window_frames not in {"", "0"} or window_overlap not in {"", "0"}:
            structural_warnings.append(
                "故事板由 Tela 按分镜逐段渲染，已忽略手动窗口帧数/重叠设置。"
            )
        window_frames = ""
        window_overlap = ""
        window_rope = ""
        window_blend = ""
    return structural_warnings, window_frames, window_overlap, window_rope, window_blend
