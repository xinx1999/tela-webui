from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from webui.base.core import (
    H3_IMAGE_DEFAULT_STEPS,
    IDEOGRAM_DEFAULT_SAMPLER,
    IDEOGRAM_DEFAULT_STEPS,
    SAMPLERS,
    ApiError,
    _upscaler_family,
    is_ideogram_checkpoint,
)
from webui.engine.render_features import _is_prequantized_checkpoint
from webui.engine.render_flags import (
    _is_character_swap_checkpoint,
    _is_h3_ref2va_swap_checkpoint,
    _normalize_storyboard,
    _normalize_upscaler_spec,
    _parse_watermark_options,
    _payload_bool,
    _split_model_spec,
    _structured_upscaler_modifiers,
    align_frames_up,
    engine_preset_family,
    parse_presets,
    strip_prompt_placeholder_labels,
)
from webui.engine.tela_caps import supports_flag

CHUNK_DEFAULT_SECONDS = 30.0
CHUNK_DEFAULT_THRESHOLD = 45.0


def _parse_chunk_number(
    value: Any,
    default: float,
    label: str,
    minimum: float,
    maximum: float,
) -> float:
    if value in (None, ""):
        return default
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}格式无效。") from error
    if number < minimum or number > maximum:
        raise ApiError(f"{label}应在 {minimum:g} 到 {maximum:g} 之间。")
    return number


def _parse_chunk_options(payload: dict[str, Any]) -> dict[str, Any]:
    """Parse RelayVSR long-video auto-chunking options (default on, 30s / >45s)."""
    nested = payload.get("chunking") if isinstance(payload.get("chunking"), dict) else {}
    enabled_raw = payload.get("chunk_enabled")
    if enabled_raw in (None, ""):
        enabled_raw = nested.get("enabled")
    enabled = True if enabled_raw in (None, "") else _payload_bool(enabled_raw, default=True)
    seconds_raw = payload.get("chunk_seconds")
    if seconds_raw in (None, ""):
        seconds_raw = nested.get("seconds")
    threshold_raw = payload.get("chunk_threshold")
    if threshold_raw in (None, ""):
        threshold_raw = nested.get("threshold")
    return {
        "enabled": enabled,
        "seconds": _parse_chunk_number(
            seconds_raw, CHUNK_DEFAULT_SECONDS, "分块时长", 5.0, 600.0
        ),
        "threshold": _parse_chunk_number(
            threshold_raw, CHUNK_DEFAULT_THRESHOLD, "分块阈值", 10.0, 3600.0
        ),
    }


def _parse_chained_upscale(raw: Any, settings: dict[str, Any]) -> dict[str, Any] | None:
    """Normalize the optional stage-2 upscale config attached to a render job."""
    if not isinstance(raw, dict) or not _payload_bool(raw.get("enabled"), default=False):
        return None
    upscaler_raw = str(raw.get("upscaler") or "").strip()
    if not upscaler_raw:
        raise ApiError("已开启两阶段超分，但还没有选择第二阶段超分模型。")
    models_dir = Path(settings["models_dir"])
    upscaler = _normalize_upscaler_spec(
        upscaler_raw,
        models_dir,
        extra_modifiers=_structured_upscaler_modifiers(
            raw,
            _upscaler_family(upscaler_raw),
        ),
    )
    scale = str(raw.get("scale") or "2").strip() or "2"
    if scale not in {"1", "2", "4"} and not scale.isdigit():
        raise ApiError("第二阶段超分倍数应为 1 到 8 的整数。")
    chunking = _parse_chunk_options(raw)
    return {
        "enabled": True,
        "upscaler": upscaler,
        "upscaler_base": _split_model_spec(upscaler)[0],
        "upscaler_modifiers": _split_model_spec(upscaler)[1],
        "scale": scale,
        "chunking": chunking,
    }


def _preset_has_fold_lora(preset: str, settings: dict[str, Any]) -> bool:
    """Whether a preset pins a :fold LoRA (incompatible with pre-quantized INT4/NVFP4)."""
    if not preset:
        return False
    for item in parse_presets(settings):
        if item.get("name") != preset:
            continue
        raw = str(item.get("values", {}).get("lora") or "").strip()
        if raw.lower() in {"", "none", "off"}:
            return False
        parts = raw.split(":")
        modifier = parts[-1].strip().lower() if len(parts) >= 3 else ""
        return modifier in {"", "fold"}
    return False


def _resolve_render_checkpoint(
    payload: dict[str, Any],
    settings: dict[str, Any],
    mode: str,
    workflow: str,
) -> tuple[str, str, bool, bool]:
    """Validate checkpoint/preset and derive Ideogram / swap flags."""
    video_swap = workflow == "character"
    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    preset_names = {item["name"] for item in parse_presets(settings)}
    if preset and preset not in preset_names:
        raise ApiError("未知预设。")
    h3_ref2va_swap = False
    if checkpoint:
        checkpoint_path = Path(checkpoint)
        if not checkpoint_path.is_file():
            raise ApiError(f"找不到模型文件：{checkpoint}")
        checkpoint = str(checkpoint_path.resolve())
        if video_swap:
            h3_ref2va_swap = _is_h3_ref2va_swap_checkpoint(checkpoint)
            if not _is_character_swap_checkpoint(checkpoint):
                raise ApiError(
                    "视频换人需要使用 H3 Ref2VA（推荐 Singularity）主模型，"
                    "当前主模型无法完成换人。"
                )
    elif video_swap:
        raise ApiError(
            "视频换人缺少主模型。请选择 H3 Ref2VA（推荐 Singularity）checkpoint。"
        )

    is_ideogram = is_ideogram_checkpoint(checkpoint)
    if is_ideogram and mode != "image":
        raise ApiError("Ideogram 4.6 仅支持「图片创作」模式。")

    if (
        checkpoint
        and _is_prequantized_checkpoint(checkpoint)
        and _preset_has_fold_lora(preset, settings)
    ):
        raise ApiError(
            "当前是预量化 INT4/NVFP4 主模型，而所选预设内置 :fold LoRA，Tela 会拒绝执行。"
            "请改用该精度下的 8 步 / 6 步配方（LoRA 自动使用 :branch），或切换到 INT8 主模型后再用此预设。"
        )
    return checkpoint, preset, is_ideogram, h3_ref2va_swap


def _default_render_steps(mode: str, is_ideogram: bool) -> int:
    """Default sampling steps shared by precheck and command building."""
    if is_ideogram:
        return IDEOGRAM_DEFAULT_STEPS
    return H3_IMAGE_DEFAULT_STEPS if mode == "image" else 1


@dataclass(frozen=True, slots=True)
class RenderFoundation:
    tela: Path
    mode: str
    workflow: str
    video_swap: bool
    storyboard: list[dict[str, Any]]
    placeholder_removed: int
    prompt: str
    negative_prompt: str
    watermark: dict[str, Any]
    chained_upscale: dict[str, Any] | None
    checkpoint: str
    preset: str
    is_ideogram: bool
    h3_ref2va_swap: bool
    width: int
    height: int
    frames: int
    steps: int
    cfg: float
    seed: int
    auto_schedule: bool
    sampler: str
    ideogram_sampler_forced: str


def plan_render_foundation(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> RenderFoundation:
    """Validate prompt/model/sampling decisions without building CLI arguments."""
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    mode = str(payload.get("mode") or "").lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        raise ApiError("未知生成模式。")
    workflow = str(payload.get("workflow") or "").strip().lower()
    video_swap = workflow == "character"

    storyboard = _normalize_storyboard(payload.get("storyboard") or payload.get("shots"))
    if storyboard and mode == "image":
        raise ApiError("H3-Image 模式不支持故事板分镜。")
    if storyboard and video_swap:
        raise ApiError("视频换人暂不支持故事板分镜，请改用单段参考视频。")

    placeholder_removed = 0
    for shot in storyboard:
        shot["prompt"], removed = strip_prompt_placeholder_labels(shot["prompt"])
        placeholder_removed += removed

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt and storyboard:
        prompt = " || ".join(str(shot["prompt"]) for shot in storyboard)
    prompt, removed = strip_prompt_placeholder_labels(prompt)
    placeholder_removed += removed
    if not prompt:
        raise ApiError("请填写正向提示词，不能只保留【…】占位标签。")
    if len(prompt) > 20000:
        raise ApiError("提示词过长，请控制在 20000 字以内。")
    negative_prompt = str(payload.get("negative_prompt") or "").strip()
    negative_prompt, removed = strip_prompt_placeholder_labels(negative_prompt)
    placeholder_removed += removed
    if len(negative_prompt) > 10000:
        raise ApiError("负向提示词过长。")
    watermark = _parse_watermark_options(
        settings,
        "image" if mode == "image" else "video",
    )
    chained_upscale = _parse_chained_upscale(payload.get("chained_upscale"), settings)
    if chained_upscale and not supports_flag(capabilities, "--upscaler"):
        raise ApiError(
            "当前 Tela 不支持 --upscaler，无法执行第二阶段超分；请升级 Tela 或关闭两阶段超分。",
            409,
        )

    checkpoint, preset, is_ideogram, h3_ref2va_swap = _resolve_render_checkpoint(
        payload, settings, mode, workflow
    )

    try:
        width = int(payload.get("width") or 0)
        height = int(payload.get("height") or 0)
    except (TypeError, ValueError) as error:
        raise ApiError("输出分辨率无效。") from error
    size_alignment = 16 if is_ideogram else 32
    if (
        width < 64
        or height < 64
        or width > 16384
        or height > 16384
        or width % size_alignment
        or height % size_alignment
    ):
        raise ApiError(
            f"输出宽高必须是 {size_alignment} 的倍数，且位于 64 到 16384 之间。"
        )

    try:
        frames = int(payload.get("frames") or 1)
        default_steps = _default_render_steps(mode, is_ideogram)
        steps = int(payload.get("steps") or default_steps)
        cfg = float(payload.get("cfg") if payload.get("cfg") is not None else 1.0)
        seed = int(payload.get("seed") if payload.get("seed") is not None else -1)
    except (TypeError, ValueError) as error:
        raise ApiError("帧数、步数、CFG 或种子格式无效。") from error
    if (
        storyboard
        and abs(cfg - 1.0) < 1e-9
        and storyboard[0].get("cfg") is not None
    ):
        cfg = float(storyboard[0]["cfg"])
    if mode == "image":
        frames = 1
    elif storyboard:
        storyboard_frames = sum(int(shot["frames"]) for shot in storyboard)
        if frames != storyboard_frames:
            frames = storyboard_frames
    else:
        frames = align_frames_up(frames)
    if frames > 5000:
        raise ApiError("帧数过大，请控制在 5000 帧以内。")
    if steps < 1 or steps > 200:
        raise ApiError("采样步数应在 1 到 200 之间。")
    if cfg < 0 or cfg > 20:
        raise ApiError("CFG 应在 0 到 20 之间。")
    if seed < -1 or seed > 4294967295:
        raise ApiError("种子应为 -1 或 0 到 4294967295。")
    if storyboard:
        for index, shot in enumerate(storyboard, 1):
            shot_cfg = shot.get("cfg", cfg)
            if shot_cfg > 1.0 and not shot.get("prompt_neg"):
                raise ApiError(
                    f"第 {index} 镜 CFG 大于 1.0 时必须填写该镜负向提示词（Tela 要求）。"
                )
    elif cfg > 1.0 and not negative_prompt:
        raise ApiError("CFG 大于 1.0 时必须填写负向提示词（Tela 要求）。")

    auto_schedule_request = payload.get("auto_schedule")
    if auto_schedule_request is None:
        checkpoint_name = Path(checkpoint).name.lower() if checkpoint else ""
        auto_schedule = (
            mode == "image"
            and not is_ideogram
            and steps == H3_IMAGE_DEFAULT_STEPS
            and not preset
            and "image" in checkpoint_name
        )
    else:
        auto_schedule = (
            bool(auto_schedule_request)
            and mode == "image"
            and not is_ideogram
            and steps == H3_IMAGE_DEFAULT_STEPS
        )

    sampler = str(
        payload.get("sampler")
        or (IDEOGRAM_DEFAULT_SAMPLER if is_ideogram else "lcm")
    )
    if sampler not in SAMPLERS:
        raise ApiError("不支持该采样器。")
    ideogram_sampler_forced = ""
    if is_ideogram and sampler != IDEOGRAM_DEFAULT_SAMPLER:
        ideogram_sampler_forced = sampler
        sampler = IDEOGRAM_DEFAULT_SAMPLER
    if is_ideogram:
        if cfg > 1.0:
            raise ApiError("Ideogram 4.6 是 CFG-free 模型，请将 CFG 设为 1.0。")
        if negative_prompt:
            raise ApiError("Ideogram 4.6 是 CFG-free 模型，不支持负向提示词，请清空。")
        if preset and engine_preset_family(preset) != "ideogram4":
            raise ApiError(
                "Ideogram 4.6 只支持引擎自带的 ideogram4.6 预设，"
                "H3 预设（default / anyflow2-* / viggle-remake）不适用，请清空或改用 ideogram4.6。"
            )

    return RenderFoundation(
        tela=tela,
        mode=mode,
        workflow=workflow,
        video_swap=video_swap,
        storyboard=storyboard,
        placeholder_removed=placeholder_removed,
        prompt=prompt,
        negative_prompt=negative_prompt,
        watermark=watermark,
        chained_upscale=chained_upscale,
        checkpoint=checkpoint,
        preset=preset,
        is_ideogram=is_ideogram,
        h3_ref2va_swap=h3_ref2va_swap,
        width=width,
        height=height,
        frames=frames,
        steps=steps,
        cfg=cfg,
        seed=seed,
        auto_schedule=auto_schedule,
        sampler=sampler,
        ideogram_sampler_forced=ideogram_sampler_forced,
    )
