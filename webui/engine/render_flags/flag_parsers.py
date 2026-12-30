"""Declarative CLI flag parsers."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

from webui.base.core import PREVIEW_MODES, VIDEO_PRESET_NVENC, VIDEO_PRESET_X264, ApiError
from webui.base.field_meta import COLOR_MATCH_MODES

from .flag_validation import _validate_number, _validate_range
from .specs import _normalize_choice


def _parse_onoff(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text in {"auto"}:
        return ""
    if text not in {"on", "off"}:
        raise ApiError("开关取值仅支持 on 或 off。")
    return text


def _parse_cuda_graph(value: Any) -> str:
    """对齐 H3-Studio 默认：--cuda-graph auto（由引擎自行决定是否捕获图）。"""
    if value is None:
        return "auto"
    text = str(value).strip().lower()
    if not text or text == "auto":
        return "auto"
    if text not in {"on", "off"}:
        raise ApiError("CUDA Graph 取值仅支持 on、off 或 auto。")
    return text

def _parse_metadata(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"embed", "sidecar", "none"}:
        raise ApiError("元数据写入仅支持 embed、sidecar 或 none。")
    return text

def _parse_decode(value: Any) -> str:
    return _parse_onoff(value)

def _parse_save_dtype(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"f32", "f16", "bf16"}:
        raise ApiError("潜变量保存精度仅支持 f32、f16 或 bf16。")
    return text

def _parse_spark_tau(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() == "auto":
        return ""
    try:
        number = float(text)
    except (TypeError, ValueError) as error:
        raise ApiError("Spark tau 必须是数字。") from error
    if not math.isfinite(number) or number <= 0:
        raise ApiError("Spark tau 必须为正数。")
    return f"{number:g}"


def _parse_spark_warmup(value: Any) -> str:
    return _parse_float_in_range(value, "Spark 预热比例", 0.0, 1.0)


def _parse_spark_min_rows(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() == "auto":
        return ""
    try:
        number = int(text)
    except (TypeError, ValueError) as error:
        raise ApiError("Spark 最小稀疏行数必须是整数。") from error
    if number < 0 or number > 1_000_000:
        raise ApiError("Spark 最小稀疏行数应在 0 到 1000000 之间。")
    return str(number)


def _parse_spark_topk(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() == "auto":
        return ""
    try:
        number = float(text)
    except (TypeError, ValueError) as error:
        raise ApiError("Spark topk 必须是数字。") from error
    if not math.isfinite(number) or number <= 0.0 or number >= 1.0:
        raise ApiError("Spark topk 必须在 (0, 1) 范围内。")
    return f"{number:g}"


def _parse_color_match(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text in {"auto", "off", "none", "false", "0"}:
        return ""
    if text in set(COLOR_MATCH_MODES) | {"mean"}:
        return "reinhard"
    raise ApiError("色彩匹配仅支持 off 或 reinhard。")


_AUDIO_SLICE_RE = re.compile(
    r"^(.*?):(\d+(?:\.\d+)?(?:ms|s)?)-(\d+(?:\.\d+)?(?:ms|s)?)$", re.IGNORECASE
)


def _parse_audio_file(value: Any, *, check_files: bool = True) -> str:
    """Validate a custom ``--audio <path>[:<start>-<end>]`` source."""
    text = str(value or "").strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text = text
    suffix = ""
    match = _AUDIO_SLICE_RE.match(text)
    if match and not (len(match.group(1)) == 1 and match.group(1).isalpha()):
        path_text = match.group(1).strip()
        suffix = f":{match.group(2).lower()}-{match.group(3).lower()}"
    path = Path(path_text)
    if check_files and not path.is_file():
        raise ApiError(f"找不到自定义音频文件：{path_text}")
    resolved = str(path.resolve()) if check_files else str(path)
    return resolved + suffix


def _parse_step_number(value: Any, label: str, minimum: int = 1, maximum: int = 200) -> str:
    """Parse an integer step index (used by --stop-after-step / --resume-step)."""
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    try:
        number = int(text)
    except ValueError as error:
        raise ApiError(f"{label}必须是整数。") from error
    if number < minimum or number > maximum:
        raise ApiError(f"{label}应在 {minimum} 到 {maximum} 之间。")
    return str(number)

def _parse_float_in_range(
    value: Any, label: str, minimum: float, maximum: float
) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() == "auto":
        return ""
    try:
        number = float(text)
    except ValueError as error:
        raise ApiError(f"{label}必须是数字。") from error
    if not math.isfinite(number) or number < minimum or number > maximum:
        raise ApiError(f"{label}应在 {minimum:g} 到 {maximum:g} 之间。")
    return f"{number:g}"

def _parse_reuse_schedule(value: Any) -> str:
    return _normalize_choice(value, {"adaptive", "flat"})

def _parse_pix_fmt(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"yuv420p", "yuv444p"}:
        raise ApiError("像素格式仅支持 yuv420p 或 yuv444p。")
    return text

def _parse_video_codec(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"libx264", "h264_nvenc"}:
        raise ApiError("视频编码器仅支持 libx264、h264_nvenc 或 auto。")
    return text

def _parse_video_preset(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in VIDEO_PRESET_NVENC and text not in VIDEO_PRESET_X264:
        raise ApiError(
            "视频编码预设无效；NVENC 支持 p1–p7，libx264 支持 "
            + "、".join(VIDEO_PRESET_X264)
            + "。"
        )
    return text

def _parse_preview_mode(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in PREVIEW_MODES:
        raise ApiError(
            "采样预览仅支持 on、off、auto、linear 或 vae。"
        )
    return text

def _parse_vae_path(value: Any, label: str) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"auto", "off", "none"}:
        return ""
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到{label}：{text}")
    return str(path.resolve())

def _find_codecopsd_lora(models_dir: Path) -> str:
    """Locate the CodecOPSD reference-encoding LoRA in `models/loras`."""
    loras_dir = models_dir / "loras"
    if not loras_dir.is_dir():
        return ""
    try:
        for candidate in sorted(loras_dir.glob("*.safetensors")):
            if "codecopsd" in candidate.name.lower() and candidate.is_file():
                return str(candidate.resolve())
    except OSError:
        return ""
    return ""

def _parse_step_cache(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {
        "off",
        "reuse",
        "tea",
        "taylor",
        "reuse+tea",
        "reuse+taylor",
        "liteca",
    }:
        raise ApiError("Step cache 取值无效。")
    return text

def _parse_crf(value: Any) -> str:
    if value is None or value == "":
        return ""
    try:
        number = int(value)
    except (TypeError, ValueError) as error:
        raise ApiError("CRF 必须为整数。") from error
    if number < 0 or number > 51:
        raise ApiError("CRF 应在 0 到 51 之间。")
    return str(number)

def _parse_guidance(value: Any) -> str:
    """Validate ``--guidance``, including comma-separated stage combinations.

    Engine grammar (tela 0.5.26): comma-separated stages from ``off`` (alone
    only), ``linear``, ``tcfg``, ``zero-star[:zero-init]``,
    ``apg[:eta[:norm_thresh[:momentum]]]``, ``norm=<f>[:pre|:post]``.
    """
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    stages = [part.strip() for part in text.split(",")]
    if any(not part for part in stages):
        raise ApiError("组合引导存在空的阶段。")
    if len(stages) > 1 and "off" in stages:
        raise ApiError("off 不能与组合引导的其他阶段同时使用。")
    for stage in stages:
        _validate_guidance_stage(stage)
    return ",".join(stages)


def _validate_guidance_stage(stage: str) -> None:
    tokens = stage.split(":")
    base = tokens[0]
    if base in {"off", "linear", "tcfg"}:
        if len(tokens) != 1:
            raise ApiError(f"{base} 不支持附加参数。")
        return
    if base == "zero-star":
        if len(tokens) > 2 or (len(tokens) > 1 and tokens[1] != "zero-init"):
            raise ApiError("zero-star 仅支持 :zero-init 后缀。")
        return
    if base == "apg":
        if len(tokens) > 4:
            raise ApiError("apg 仅支持 :eta[:norm_thresh[:momentum]] 至多三个数值参数。")
        for token in tokens[1:]:
            try:
                float(token)
            except ValueError as error:
                raise ApiError("apg 的附加参数必须为数值。") from error
        return
    if base.startswith("norm="):
        try:
            float(base[5:])
        except ValueError as error:
            raise ApiError("norm= 后必须为数值。") from error
        if len(tokens) > 2:
            raise ApiError("norm 仅支持一个 :pre 或 :post 后缀。")
        for token in tokens[1:]:
            if token not in {"pre", "post"}:
                raise ApiError("norm 仅支持 :pre 或 :post 后缀。")
        return
    raise ApiError("引导模式无效。")

def _parse_slg(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    tokens = text.split(":")
    if not tokens[0]:
        raise ApiError("SLG 块定义无效。")
    for token in tokens[1:]:
        if token.startswith("scale="):
            _validate_number(token[6:], "SLG 缩放")
        elif token.startswith("range="):
            _validate_range(token[6:], "SLG 范围")
        elif token.startswith("rescale="):
            _validate_number(token[8:], "SLG 重缩放")
        else:
            raise ApiError(f"SLG 修饰符无效：{token}")
    return text
