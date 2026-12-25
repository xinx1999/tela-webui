"""Render parameter parsing, metric estimation and declarative CLI flag specs."""
from __future__ import annotations

import math
import os
import re
import shlex
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from webui.base.core import (
    ALLOWED_EXTENSIONS,
    APP_ROOT,
    ApiError,
    EXTRA_ARGS_FORBIDDEN_FLAGS,
    H3_FPS,
    H3_IMAGE_SECONDS_PER_MP_STEP,
    H3_INT4_SPEED_FACTOR,
    H3_MAX_SINGLE_PASS_FRAMES,
    H3_NVFP4_SPEED_FACTOR,
    H3_RECOMMENDED_WINDOW_FRAMES,
    H3_VIDEO_SECONDS_PER_FRAME_MP_STEP,
    H3_DEFAULT_WINDOW_OVERLAP,
    LATENT_UPSCALER_DIRECTORIES,
    MODEL_DIRECTORIES,
    MODEL_FILE_EXTENSIONS,
    PREVIEW_MODES,
    PROMPT_PLACEHOLDER_RE,
    RENDER_FLAG_SPECS,
    RENDER_REPEATED_FLAG_SPECS,
    RENDER_TAIL_FLAG_SPECS,
    UPSCALER_ALIASES,
    UPSCALER_DIRECTORIES,
    UPSCALER_MODIFIER_KEYS,
    VIDEO_PRESET_NVENC,
    VIDEO_PRESET_X264,
    _EXTRA_ARG_FLAG_RE,
    _upscaler_family,
    write_json_atomic,
)
from webui.base.field_meta import (
    COLOR_MATCH_MODES,
    LATENT_UPSCALER_MODES,
    MASK_PIXEL_MAX,
    MASK_PIXEL_MIN,
)
from webui.engine.tela_caps import supports_flag

def align_frames_up(value: int) -> int:
    if value <= 5:
        return 5
    steps = (value - 5 + 16) // 17
    return 17 * steps + 5

def count_prompt_window_beats(prompt: str) -> int:
    if not prompt or "||" not in prompt:
        return 1
    beats = [part.strip() for part in prompt.split("||") if part.strip()]
    return max(1, len(beats))

def snap_h3_window_frames(raw_frames: int) -> int:
    steps = max(4, int(round((int(raw_frames or 141) - 5) / 17.0)))
    return 17 * steps + 5

def snap_h3_window_overlap(raw_overlap: int, window_frames: int) -> int:
    max_steps = max(1, (int(window_frames) - 5) // 17 - 1)
    steps = max(1, min(max_steps, int(round((int(raw_overlap or 39) - 5) / 17.0))))
    return 17 * steps + 5

def count_h3_windows(frames: int, window_frames: int, window_overlap: int) -> int:
    if frames <= window_frames:
        return 1
    stride = max(17, int(window_frames) - int(window_overlap))
    return 1 + int(math.ceil((frames - window_frames) / float(stride)))

def compute_window_for_beats(
    frames: int,
    beat_count: int,
    default_overlap: int = H3_DEFAULT_WINDOW_OVERLAP,
) -> tuple[int, int]:
    if beat_count <= 1 or frames <= 73:
        window_frames = snap_h3_window_frames(max(73, frames))
        return window_frames, snap_h3_window_overlap(default_overlap, window_frames)

    total_steps = max(4, (frames - 5) // 17)
    preferred_overlap = max(
        1,
        (snap_h3_window_overlap(default_overlap, frames) - 5) // 17,
    )
    overlap_candidates = [preferred_overlap]
    overlap_candidates.extend(
        steps for steps in (2, 1, 3) if steps != preferred_overlap
    )

    for overlap_steps in overlap_candidates:
        first_window = max(
            4,
            overlap_steps + 1,
            int(math.ceil(
                (total_steps + (beat_count - 1) * overlap_steps) / float(beat_count)
            )),
        )
        for window_steps in (first_window, first_window - 1, first_window + 1):
            if window_steps < max(4, overlap_steps + 1):
                continue
            window_frames = 17 * window_steps + 5
            window_overlap = 17 * overlap_steps + 5
            if count_h3_windows(frames, window_frames, window_overlap) == beat_count:
                return window_frames, window_overlap

    overlap_steps = 1
    window_steps = max(
        4,
        int(math.ceil(
            (total_steps + (beat_count - 1) * overlap_steps) / float(beat_count)
        )),
    )
    window_frames = 17 * window_steps + 5
    return window_frames, snap_h3_window_overlap(17 * overlap_steps + 5, window_frames)

def recommend_long_video_beats(frames: int) -> int:
    if frames <= H3_RECOMMENDED_WINDOW_FRAMES:
        return 1
    return max(
        2,
        count_h3_windows(
            frames,
            H3_RECOMMENDED_WINDOW_FRAMES,
            H3_DEFAULT_WINDOW_OVERLAP,
        ),
    )

def estimate_video_memory_gb(
    width: int,
    height: int,
    frames: int,
    *,
    reference_count: int = 0,
    has_video_reference: bool = False,
    window_frames: int = 0,
) -> float:
    """Approximate Tela's single-window activation footprint in GiB."""
    active_frames = min(max(73, int(frames)), int(window_frames)) if window_frames else max(73, int(frames))
    megapixels = max(0.001, (int(width) * int(height)) / 1_000_000.0)
    patch_per_step = max(16.0, megapixels * 977.0)
    time_chunks = max(4, (active_frames - 5) // 17)
    total_tokens = 5 * time_chunks + 2
    video_tokens = (total_tokens + 1) * patch_per_step
    ref_count = max(0, int(reference_count))
    reference_tokens = (
        ref_count * (760 if ref_count <= 1 else 620)
        + (320 if has_video_reference else 0)
        + 256
    )
    effective_tokens = video_tokens + 3.0 * reference_tokens
    return round(2.91 + (effective_tokens * 79_872.0) / (1024.0 ** 3), 1)

def _normalize_storyboard(value: Any) -> list[dict[str, Any]]:
    if value in (None, "", []):
        return []
    if not isinstance(value, list):
        raise ApiError("故事板格式无效，应为分镜数组。")
    if len(value) > 64:
        raise ApiError("故事板最多支持 64 个分镜。")
    shots: list[dict[str, Any]] = []
    for index, raw in enumerate(value, 1):
        if not isinstance(raw, dict):
            raise ApiError(f"第 {index} 镜格式无效。")
        prompt = str(raw.get("prompt") or "").strip()
        if not prompt:
            raise ApiError(f"第 {index} 镜缺少提示词。")
        if len(prompt) > 4000:
            raise ApiError(f"第 {index} 镜提示词过长。")
        raw_frames = raw.get("frames")
        if raw_frames not in (None, ""):
            try:
                shot_frames = int(raw_frames)
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜帧数无效。") from error
        else:
            try:
                seconds = float(raw.get("seconds") or 5.0)
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜时长无效。") from error
            if not math.isfinite(seconds) or seconds <= 0 or seconds > 120:
                raise ApiError(f"第 {index} 镜时长应在 0 到 120 秒之间。")
            shot_frames = align_frames_up(round(seconds * H3_FPS))
        if shot_frames < 5:
            raise ApiError(f"第 {index} 镜帧数不能小于 5。")
        shot: dict[str, Any] = {
            "prompt": prompt,
            "frames": shot_frames,
            "chain": bool(raw.get("chain", index > 1)),
        }
        negative = str(raw.get("prompt_neg") or raw.get("negative_prompt") or "").strip()
        if negative:
            if len(negative) > 4000:
                raise ApiError(f"第 {index} 镜负向提示词过长。")
            shot["prompt_neg"] = negative
        refmod = raw.get("refmod")
        if isinstance(refmod, list):
            clear_refmod = any(
                str(item or "").strip().lower() in {"none", "off"}
                for item in refmod
            )
            refmod_values = _normalize_refmod_specs(
                refmod,
                f"第 {index} 镜 RefMod",
            )
            if refmod_values:
                shot["refmod"] = refmod_values
            elif clear_refmod:
                shot["refmod"] = "none"
        elif refmod not in (None, ""):
            if not isinstance(refmod, str):
                raise ApiError(f"第 {index} 镜 RefMod 格式无效。")
            refmod_text = refmod.strip()
            if len(refmod_text) > 500:
                raise ApiError(f"第 {index} 镜 RefMod 过长。")
            if refmod_text.lower() in {"none", "off"}:
                shot["refmod"] = "none"
            elif refmod_text:
                refmod_values = _normalize_refmod_specs(
                    refmod_text,
                    f"第 {index} 镜 RefMod",
                )
                if refmod_values:
                    shot["refmod"] = refmod_values
        raw_refs = raw.get("ref", raw.get("refs"))
        if raw_refs not in (None, ""):
            ref_items = raw_refs if isinstance(raw_refs, list) else [raw_refs]
            resolved_refs: list[str] = []
            for item in ref_items[:16]:
                value = item.get("path") if isinstance(item, dict) else item
                text = str(value or "").strip()
                if not text:
                    continue
                resolved = _resolve_file_payload(
                    text,
                    f"第 {index} 镜参考素材",
                )
                if resolved and resolved not in resolved_refs:
                    resolved_refs.append(resolved)
            if resolved_refs:
                shot["ref"] = resolved_refs
        for key in ("first_frame", "last_frame"):
            value = str(raw.get(key) or "").strip()
            if not value:
                continue
            if value.lower() in {"prev", "chain", "none", "off"}:
                shot[key] = value.lower()
            else:
                shot[key] = _resolve_file_payload(
                    value,
                    f"第 {index} 镜{'首帧' if key == 'first_frame' else '尾帧'}",
                )
        for key in ("seed", "steps"):
            if raw.get(key) in (None, ""):
                continue
            try:
                number = int(raw[key])
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜 {key} 无效。") from error
            if key == "steps" and number < 1:
                raise ApiError(f"第 {index} 镜步数必须大于 0。")
            if key == "steps" and number > 200:
                raise ApiError(f"第 {index} 镜步数不能超过 200。")
            if key == "seed" and (number < -1 or number > 4294967295):
                raise ApiError(f"第 {index} 镜种子应为 -1 或 0 到 4294967295。")
            shot[key] = number
        if raw.get("cfg") not in (None, ""):
            try:
                cfg_value = float(raw["cfg"])
            except (TypeError, ValueError) as error:
                raise ApiError(f"第 {index} 镜 CFG 无效。") from error
            if not math.isfinite(cfg_value) or cfg_value < 0 or cfg_value > 20:
                raise ApiError(f"第 {index} 镜 CFG 应在 0 到 20 之间。")
            shot["cfg"] = cfg_value
        shots.append(shot)
    return shots

def _write_storyboard_file(output_path: Path, shots: list[dict[str, Any]]) -> Path:
    path = output_path.with_name(f"{output_path.stem}.storyboard.json")
    write_json_atomic(path, {"shots": shots})
    return path

def estimate_render_metrics(normalized: dict[str, Any]) -> dict[str, Any]:
    """Build the pre-flight estimate shown before a job is submitted."""
    mode = str(normalized.get("mode") or "t2va")
    width = int(normalized.get("width") or 0)
    height = int(normalized.get("height") or 0)
    frames = int(normalized.get("frames") or 1)
    references = normalized.get("refs") or []
    refmod_values = normalized.get("refmods") or []
    refmod_count = (
        len(
            [
                item
                for item in refmod_values
                if str(item).strip().lower() not in {"", "none", "off"}
            ]
        )
        if isinstance(refmod_values, list)
        else 0
    )
    ref_count = (len(references) if isinstance(references, list) else 0) + refmod_count
    has_video_reference = any(
        isinstance(item, dict) and item.get("kind") == "video"
        for item in (references if isinstance(references, list) else [])
    )
    storyboard = normalized.get("storyboard") or []
    window_frames = 0
    try:
        window_frames = int(normalized.get("window_frames") or 0)
    except (TypeError, ValueError):
        window_frames = 0

    shot_frames: list[int] = []
    if storyboard:
        for shot in storyboard:
            if not isinstance(shot, dict):
                continue
            try:
                shot_frames.append(max(5, int(shot.get("frames") or 0)))
            except (TypeError, ValueError):
                continue
    peak_shot_frames = max(shot_frames) if shot_frames else 0

    if mode == "image":
        windows = 1
    elif storyboard:
        windows = len(storyboard)
    elif frames > H3_MAX_SINGLE_PASS_FRAMES and window_frames > 0:
        try:
            window_overlap = int(normalized.get("window_overlap") or 0)
        except (TypeError, ValueError):
            window_overlap = 0
        windows = count_h3_windows(frames, window_frames, window_overlap)
    else:
        windows = 1

    if storyboard:
        memory_gb = estimate_video_memory_gb(
            width,
            height,
            peak_shot_frames or frames,
            reference_count=ref_count,
            has_video_reference=has_video_reference,
        )
    else:
        memory_gb = estimate_video_memory_gb(
            width,
            height,
            frames,
            reference_count=ref_count,
            has_video_reference=has_video_reference,
            window_frames=window_frames,
        )
    seconds = frames / H3_FPS if mode != "image" else 0.0
    effective_steps = max(1, int(normalized.get("steps") or 6))
    precision_text = " ".join(
        [
            str(normalized.get("checkpoint") or ""),
            *[str(item) for item in (normalized.get("quant") or [])],
        ]
    ).lower()
    if "int4" in precision_text or "w4a8" in precision_text:
        precision_factor = H3_INT4_SPEED_FACTOR
    elif "nvfp4" in precision_text:
        precision_factor = H3_NVFP4_SPEED_FACTOR
    else:
        precision_factor = 1.0
    megapixels = max(0.05, (width * height) / 1_000_000)
    beat_count = max(1, count_prompt_window_beats(str(normalized.get("prompt") or "")))
    if mode == "image":
        estimated_seconds = (
            megapixels
            * effective_steps
            * H3_IMAGE_SECONDS_PER_MP_STEP
            * precision_factor
        )
    else:
        estimated_seconds = (
            frames
            * megapixels
            * effective_steps
            * H3_VIDEO_SECONDS_PER_FRAME_MP_STEP
            * precision_factor
            * (1.0 + 0.08 * max(0, windows - 1))
        )
        if storyboard:
            estimated_seconds *= 0.92
    if storyboard:
        window_seconds = round((peak_shot_frames or frames) / H3_FPS, 2)
    elif window_frames:
        window_seconds = round(window_frames / H3_FPS, 2)
    else:
        window_seconds = round(seconds, 2)
    return {
        "windows": windows,
        "window_seconds": window_seconds,
        "beat_count": beat_count,
        "total_seconds": round(seconds, 2),
        "estimated_vram_gb": memory_gb,
        "estimated_seconds": max(1, int(round(estimated_seconds))),
        "storyboard": bool(storyboard),
        "extend": bool(normalized.get("extend_clip")),
    }

def _parse_extend_clip(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到前续视频：{text}")
    if path.suffix.lower() not in {".mp4", ".mov", ".webm", ".mkv"}:
        raise ApiError("视频续写仅支持 MP4、MOV、WEBM 或 MKV。")
    return str(path.resolve())

def _parse_nonnegative_int(value: Any, label: str) -> int:
    if value in (None, ""):
        return 0
    try:
        number = int(value)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须为整数。") from error
    if number < 0:
        raise ApiError(f"{label}不能为负数。")
    return number

def _payload_bool(value: Any, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() not in {"", "0", "false", "off", "no", "none"}

def strip_prompt_placeholder_labels(text: str) -> tuple[str, int]:
    source = str(text or "")
    cleaned, count = PROMPT_PLACEHOLDER_RE.subn("", source)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\s+([,.;:!?，。；：])", r"\1", cleaned)
    return cleaned.strip(), count

def _parse_watermark_options(payload: dict[str, Any], media_kind: str) -> dict[str, Any]:
    kind = "image" if media_kind == "image" else "video"
    enabled = _payload_bool(payload.get("watermark_enabled"), default=True)
    image_enabled = _payload_bool(payload.get("watermark_image"), default=True)
    video_enabled = _payload_bool(payload.get("watermark_video"), default=True)
    text = str(payload.get("watermark_text") or "xin").replace("\r", " ").replace("\n", " ").strip()
    if len(text) > 40:
        raise ApiError("水印文字过长，请控制在 40 字以内。")
    if not text:
        text = "xin"
    applies = enabled and (image_enabled if kind == "image" else video_enabled)
    return {
        "enabled": enabled,
        "text": text,
        "image": image_enabled,
        "video": video_enabled,
        "media_kind": kind,
        "applies": applies,
    }

def build_extend_spec(
    path: str,
    *,
    frames: int = 0,
    at: int | None = None,
    no_audio: bool = False,
    soft: bool = False,
) -> str:
    if not path:
        return ""
    spec = path
    if frames > 0:
        spec += f":{frames}"
    if at is not None:
        spec += f":at={at}"
    if no_audio:
        spec += ":no-audio"
    if soft:
        spec += ":soft"
    return spec

def _gib_field(pattern: str, text: str) -> float | None:
    match = re.search(pattern, text)
    if not match:
        return None
    try:
        return float(match.group(1))
    except ValueError:
        return None


def _host_ram_hint(text: str) -> str:
    """Explain a Tela ``require_host_ram`` failure using the numbers it prints.

    The engine message looks like:
      ``h3 decoded video frames: needs 0.56 GiB host RAM, but only 0.31 GiB
      headroom is available (available=3.00 GiB, commit_available=1.20 GiB,
      effective=1.20 GiB, reserve=1.00 GiB, total=8.00 GiB,
      --ram-budget=8.00 GiB); shorten the clip, ...``
    """
    need = _gib_field(r"needs\s+([\d.]+)\s*gib\s+host ram", text)
    headroom = _gib_field(r"only\s+([\d.]+)\s*gib\s+headroom", text)
    available = _gib_field(r"(?<![a-z_])available=([\d.]+)\s*gib", text)
    commit = _gib_field(r"commit_available=([\d.]+)\s*gib", text)
    total = _gib_field(r"(?<![a-z_])total=([\d.]+)\s*gib", text)
    budget = _gib_field(r"--ram-budget=([\d.]+)\s*gib", text)
    parts: list[str] = []
    if need is not None and headroom is not None:
        parts.append(
            f"解码阶段要一次性预留 {need:.2f} GiB 主机内存（整段 RGB 帧），"
            f"当时只有 {headroom:.2f} GiB 余量。"
        )
    else:
        parts.append("解码阶段系统内存余量不足（日志含 host RAM / headroom）。")
    if commit is not None and available is not None and commit + 0.25 < available:
        parts.append(
            f"提交内存是瓶颈：可用物理内存还有 {available:.2f} GiB，"
            f"但可提交余量只剩 {commit:.2f} GiB。"
            "请把 Windows 虚拟内存（页面文件）调到 45–65 GB 并放到 SSD 上，"
            "或关闭占用提交内存的程序。"
        )
    elif available is not None:
        parts.append(
            f"可用物理内存仅剩 {available:.2f} GiB（新版 Tela 解码前只看物理内存余量，不把页面文件算作余量）；"
            "Tela 自己在采样阶段会把大量模型权重与流式缓冲驻留到主机内存，"
            "请关闭浏览器、本地 LLM 等占内存程序，把显存预算设为显卡推荐值"
            "（如 8 GB 卡 7–8 GB，减少权重卸载到主机内存），或缩短步数/降低分辨率后重试。"
        )
    else:
        parts.append(
            "新版 Tela 在 VAE 解码前会硬性检查物理内存余量（可用物理内存减去约 1/8 系统预留），"
            "而它自己在采样阶段就会占用大量主机内存，开跑时余量充足也可能在解码前跌破安全线。"
            "请关闭浏览器、本地 LLM 等占内存程序；保持「内存预算」为自动（不要调低），"
            "把显存预算设为显卡推荐值（如 8 GB 卡 7–8 GB）以减少权重卸载到主机内存；"
            "也可缩短步数或降低分辨率/帧数后重试。"
        )
    if budget is not None and total is not None and budget >= total - 0.05:
        parts.append(
            f"当前 --ram-budget={budget:.2f} GiB 也会把 Tela 的可用提交量限制在预算内，"
            "内存充足时可在设置里适当调高内存预算再试。"
        )
    parts.append("点「一键重试」会自动缩小分辨率与帧数降载，适合先拿到成片。")
    return "".join(parts)


def diagnose_job_error(job: dict[str, Any]) -> dict[str, str]:
    status = str(job.get("status") or "")
    if status == "canceled":
        return {
            "code": "canceled",
            "label": "已取消",
            "hint": "任务被手动停止，可直接重试或复用参数重新生成。",
        }
    if status == "interrupted":
        return {
            "code": "interrupted",
            "label": "任务中断",
            "hint": "WebUI 或渲染进程异常退出，建议检查日志后重试。",
        }
    if status != "failed":
        return {"code": "", "label": "", "hint": ""}
    text = f"{job.get('error') or ''}\n{job.get('error_detail') or ''}".lower()
    if any(
        needle in text
        for needle in ("host ram", "headroom", "decoded video frames", "ram-budget")
    ):
        return {
            "code": "host_ram",
            "label": "主机内存不足",
            "hint": _host_ram_hint(text),
        }
    if any(
        needle in text
        for needle in (
            "winerror 206",
            "filename or extension is too long",
            "command line too long",
            "命令行过长",
            "文件名或扩展名太长",
            "参数列表太长",
        )
    ):
        return {
            "code": "command_too_long",
            "label": "命令行超长",
            "hint": (
                "提示词、分镜或路径过长。WebUI 已自动把长提示词改为 @ 文件、"
                "Windows 下自动切换 --metadata sidecar；仍失败时请缩短提示词/分镜，"
                "或把模型与输出目录移到更短的路径。"
            ),
        }
    patterns = [
        (
            "oom",
            "显存不足",
            "降低输出像素、缩短时长，或提高显存预算/开启换出后重试。",
            (
                "out of memory",
                "cuda_error_out_of_memory",
                "cublas_status_alloc_failed",
                "allocation failed",
                "显存不足",
                "oom",
            ),
        ),
        (
            "model_missing",
            "模型或权重缺失",
            "检查主模型、文本编码器和 VAE 是否完整，损坏文件会被模型预检排除。",
            ("not found", "找不到", "no such file", "missing", "无法打开"),
        ),
        (
            "unsupported",
            "参数或版本不兼容",
            "当前 Tela 可能不支持该参数，请升级 Tela 或关闭对应高级选项。",
            ("not supported", "unsupported", "unknown argument", "unrecognized", "不支持"),
        ),
        (
            "window",
            "长视频分窗错误",
            "检查提示词 || 段数、窗口帧数和重叠是否匹配，建议恢复自动分窗。",
            ("window", "phase", "分窗", "multi-diffusion", "multidiffusion"),
        ),
        (
            "reference",
            "参考素材错误",
            "检查参考图/视频/音频是否存在、格式是否受支持，并减少多视频参考数量。",
            ("reference", "ref:", "参考素材", "参考视频", "参考图"),
        ),
    ]
    for code, label, hint, needles in patterns:
        if any(
            (
                re.search(r"(?<![a-z0-9])oom(?![a-z0-9])", text)
                if needle == "oom"
                else needle in text
            )
            for needle in needles
        ):
            return {"code": code, "label": label, "hint": hint}
    return {
        "code": "unknown",
        "label": "渲染失败",
        "hint": "查看实时日志中的最后一条 Tela 错误；可一键重试或复用参数调整后重试。",
    }

def command_display(arguments: list[str]) -> str:
    return subprocess.list2cmdline(arguments) if os.name == "nt" else " ".join(
        subprocess.list2cmdline([argument]) for argument in arguments
    )

def _normalize_choice(value: Any, allowed: set[str]) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text in {"auto", "off", "none"}:
        return text if text else ""
    if text not in allowed:
        raise ApiError(f"取值无效，仅支持：{'、'.join(sorted(allowed))}。")
    return text

def _parse_pins(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    tokens = [token.strip().lower() for token in text.split(",")]
    valid_tokens: list[str] = []
    for token in tokens:
        if not token:
            continue
        if token == "none":
            valid_tokens.append(token)
            continue
        if token.startswith("f") and token[1:].isdigit():
            valid_tokens.append(token)
            continue
        raise ApiError("关键帧固定仅支持 f0、f1 等帧号或 none。")
    return ",".join(valid_tokens)

def _parse_keyframe_until(value: Any) -> str:
    if value is None or value == "":
        return ""
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ApiError("关键帧延续比例无效。") from error
    if number < 0 or number > 1:
        raise ApiError("关键帧延续比例应在 0 到 1 之间。")
    return f"{number:g}"

def _parse_knots(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    tokens = [token.strip() for token in text.split(",") if token.strip()]
    for token in tokens:
        try:
            float(token)
        except ValueError as error:
            raise ApiError("关键帧间隔必须为逗号分隔的数值。") from error
    return ",".join(tokens)

def _parse_shift(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text in {"none", "off"}:
        return ""
    # tela 的 --shift 严格要求 video/audio 两段数值（video/audio），
    # 单值 vid/aud 会在引擎里触发 "wanted video/audio" 失败，不能放行。
    if not re.fullmatch(r"\d+(?:\.\d+)?/\d+(?:\.\d+)?", text):
        raise ApiError("偏移校正需为 video/audio 两段数值比值（如 12/3、6/3）。")
    return text

def _parse_denoise(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ApiError("重绘强度无效。") from error
    if number < 0 or number > 1:
        raise ApiError("重绘强度应在 0 到 1 之间。")
    return number

def _split_mask_raw(value: Any) -> tuple[str, list[str]]:
    """Split ``mask[:invert][:grow=N][:feather=N]`` (also accepts ``|``)."""
    text = str(value or "").strip()
    if not text:
        return "", []
    start = 2 if len(text) >= 2 and text[1] == ":" and text[0].isalpha() else 0
    index = text.find(":", start)
    while index >= 0:
        candidate = text[index + 1 :].strip().lower()
        if candidate.startswith(("invert", "inv", "grow=", "feather=")):
            path_part = text[:index].strip()
            tokens = [token.strip() for token in re.split(r"[:|]", candidate) if token.strip()]
            return path_part, tokens
        index = text.find(":", index + 1)
    return text, []


def _validate_mask_number(text: str, label: str) -> int:
    try:
        number = float(text)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须为数值。") from error
    if number < MASK_PIXEL_MIN or number > MASK_PIXEL_MAX:
        raise ApiError(f"{label}应在 {MASK_PIXEL_MIN} 到 {MASK_PIXEL_MAX} 之间。")
    if abs(number - round(number)) > 1e-9:
        raise ApiError(f"{label}必须为整数。")
    return int(round(number))


def _normalize_mask_tokens(tokens: list[str]) -> tuple[bool, int, int]:
    invert = False
    grow = 0
    feather = 0
    for raw_token in tokens:
        token = raw_token.strip().lower()
        if token in {"invert", "inv"}:
            invert = True
        elif token.startswith("grow="):
            grow = _validate_mask_number(token[5:], "扩展像素")
        elif token.startswith("feather="):
            feather = _validate_mask_number(token[8:], "羽化像素")
        else:
            raise ApiError(f"遮罩修饰符无效：{raw_token}")
    return invert, grow, feather


def _format_mask_spec(resolved: str, invert: bool, grow: int, feather: int) -> str:
    """Emit Tela's fixed-order colon modifiers: invert → grow → feather."""
    spec = resolved
    if invert:
        spec += ":invert"
    if grow > 0:
        spec += f":grow={grow}"
    if feather > 0:
        spec += f":feather={feather}"
    return spec


def _parse_mask(value: Any, *, check_files: bool = True) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text, tokens = _split_mask_raw(text)
    path = Path(path_text.strip())
    if check_files and not path.is_file():
        raise ApiError(f"找不到遮罩图片：{path_text.strip()}")
    resolved = str(path.resolve()) if check_files else str(path)
    if not tokens:
        return resolved
    invert, grow, feather = _normalize_mask_tokens(tokens)
    return _format_mask_spec(resolved, invert, grow, feather)


def build_mask_spec(payload: dict[str, Any], *, check_files: bool = True) -> str:
    """Resolve ``--mask`` from the raw field plus structured modifier fields."""
    raw = str(payload.get("mask") or "").strip()
    if not raw or raw.lower() in {"none", "off"}:
        return ""
    grow_raw = str(payload.get("mask_grow") or "").strip()
    feather_raw = str(payload.get("mask_feather") or "").strip()
    invert = _payload_bool(payload.get("mask_invert"), default=False)
    structured = bool(invert) or grow_raw not in {"", "0"} or feather_raw not in {"", "0", "0.0"}
    if not structured:
        return _parse_mask(raw, check_files=check_files)
    path_text, existing_tokens = _split_mask_raw(raw)
    path = Path(path_text.strip())
    if check_files and not path.is_file():
        raise ApiError(f"找不到遮罩图片：{path_text.strip()}")
    # Validate any legacy suffix still present on the raw field.
    if existing_tokens:
        _normalize_mask_tokens(existing_tokens)
    grow = _validate_mask_number(grow_raw, "扩展像素") if grow_raw else 0
    feather = _validate_mask_number(feather_raw, "羽化像素") if feather_raw else 0
    resolved = str(path.resolve()) if check_files else str(path)
    return _format_mask_spec(resolved, invert, grow, feather)


def _parse_controlnet_modifiers(parts: list[str]) -> tuple[float, float, float]:
    strength = 1.0
    start = 0.0
    end = 1.0
    if len(parts) > 3:
        raise ApiError("ControlNet 修饰符最多为 强度:起始:结束。")
    if parts:
        try:
            strength = float(parts[0])
        except ValueError as error:
            raise ApiError("ControlNet 强度无效。") from error
        if strength < 0 or strength > 5:
            raise ApiError("ControlNet 强度应在 0 到 5 之间。")
    if len(parts) >= 2:
        try:
            start = float(parts[1])
        except ValueError as error:
            raise ApiError("ControlNet 起始比例无效。") from error
        if start < 0 or start > 1:
            raise ApiError("ControlNet 起始比例应在 0 到 1 之间。")
    if len(parts) >= 3:
        try:
            end = float(parts[2])
        except ValueError as error:
            raise ApiError("ControlNet 结束比例无效。") from error
        if end < 0 or end > 1:
            raise ApiError("ControlNet 结束比例应在 0 到 1 之间。")
    if start > end:
        raise ApiError("ControlNet 起始比例不能大于结束比例。")
    return strength, start, end


def _resolve_controlnet_path(
    text: str, models_dir: Path | None = None, *, check_files: bool = True
) -> str:
    candidate = Path(str(text).strip())
    if candidate.is_file():
        return str(candidate.resolve())
    if models_dir is not None:
        match = _find_in_models(candidate.name, models_dir, ("model_patches",))
        if match:
            return match
    if not check_files:
        return str(candidate)
    raise ApiError(f"找不到 ControlNet 模型：{text}")


def _parse_controlnet(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text, modifier_text = _split_model_spec(text)
    resolved = _resolve_controlnet_path(path_text)
    parts = [part for part in modifier_text.split(":") if part != ""]
    if not parts:
        return resolved
    strength, start, end = _parse_controlnet_modifiers(parts)
    return f"{resolved}:{strength:g}:{start:g}:{end:g}"


def build_controlnet_spec(
    payload: dict[str, Any],
    models_dir: Path | None = None,
    *,
    check_files: bool = True,
) -> str:
    """Resolve ``--controlnet`` from the raw field or structured fields.

    ``controlnet_strength`` / ``controlnet_start`` / ``controlnet_end`` are
    feature-level overrides; when all three are empty the legacy
    ``model[:strength[:start[:end]]]`` string is preserved untouched.
    """
    raw = str(payload.get("controlnet") or "").strip()
    if not raw or raw.lower() in {"none", "off"}:
        return ""
    base_text, suffix = _split_model_spec(raw)
    raw_parts = [part for part in suffix.split(":") if part.strip()]
    structured_fields = (
        payload.get("controlnet_strength"),
        payload.get("controlnet_start"),
        payload.get("controlnet_end"),
    )
    structured = any(
        value is not None and not (isinstance(value, str) and not value.strip())
        for value in structured_fields
    )
    resolved = _resolve_controlnet_path(base_text, models_dir, check_files=check_files)
    if not structured:
        if not raw_parts:
            return resolved
        strength, start, end = _parse_controlnet_modifiers(raw_parts)
        return f"{resolved}:{strength:g}:{start:g}:{end:g}"

    def parse_field(value: Any, label: str, default: float, low: float, high: float) -> float:
        if value is None or (isinstance(value, str) and not value.strip()):
            return default
        try:
            number = float(str(value).strip())
        except (TypeError, ValueError) as error:
            raise ApiError(f"ControlNet {label}无效。") from error
        if number < low or number > high:
            raise ApiError(f"ControlNet {label}应在 {low:g} 到 {high:g} 之间。")
        return number

    strength = parse_field(payload.get("controlnet_strength"), "强度", 1.0, 0.0, 5.0)
    start = parse_field(payload.get("controlnet_start"), "起始比例", 0.0, 0.0, 1.0)
    end = parse_field(payload.get("controlnet_end"), "结束比例", 1.0, 0.0, 1.0)
    if start > end:
        raise ApiError("ControlNet 起始比例不能大于结束比例。")
    return f"{resolved}:{strength:g}:{start:g}:{end:g}"

def _resolve_file_payload(value: Any, label: str) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到{label}：{text}")
    return str(path.resolve())

def _split_model_spec(value: str) -> tuple[str, str]:
    """Split a model path from Tela's colon-separated modifiers.

    The first colon of a Windows drive path is not a modifier separator.
    """
    text = str(value or "").strip()
    start = 2 if len(text) >= 2 and text[1] == ":" and text[0].isalpha() else 0
    index = text.find(":", start)
    if index < 0:
        return text, ""
    return text[:index], text[index + 1 :]

def _split_upscaler_modifiers(text: str) -> list[str]:
    value = str(text or "").strip()
    if not value:
        return []

    keys = tuple(key.lower() for key in UPSCALER_MODIFIER_KEYS)

    def starts_modifier(raw: str) -> bool:
        lowered = raw.lower()
        if re.match(r"x\d+(?::|$)", lowered):
            return True
        return any(lowered.startswith(key + "=") for key in keys)

    modifiers: list[str] = []
    while value:
        if value.startswith(":"):
            value = value[1:]
            continue
        if value.lower().startswith("x") and re.match(r"x\d+", value, re.IGNORECASE):
            match = re.match(r"(x\d+)(?::|$)", value, re.IGNORECASE)
            if not match:
                raise ApiError("超分缩放修饰符无效。")
            modifiers.append(match.group(1).lower())
            value = value[match.end() :]
            continue
        separator = value.find("=")
        if separator <= 0:
            raise ApiError(f"无法识别超分修饰符：{value[:40]}")
        key = value[:separator].strip().lower()
        if key not in keys:
            raise ApiError(f"不支持的超分修饰符：{key}")
        cursor = separator + 1
        end = len(value)
        while True:
            index = value.find(":", cursor)
            if index < 0:
                break
            if starts_modifier(value[index + 1 :]):
                end = index
                break
            cursor = index + 1
        modifiers.append(f"{key}={value[separator + 1 : end]}")
        value = value[end:]
    return modifiers

def _upscaler_modifier_value(modifier: str) -> tuple[str, str]:
    if modifier.lower().startswith("x") and "=" not in modifier:
        return "x", modifier[1:]
    key, _, value = modifier.partition("=")
    return key.lower(), value

_UPSCALER_FAMILY_KEYS: dict[str, set[str]] = {
    "common": {"x", "quant", "seed", "vae"},
    "relayvsr": {"detail", "interval"},
    "seedvr2": {"color-fix", "batch", "overlap", "tile", "tile-overlap", "noise"},
}


def _upscaler_family_allowed_keys(upscaler_family: str) -> set[str]:
    if upscaler_family in _UPSCALER_FAMILY_KEYS:
        return _UPSCALER_FAMILY_KEYS["common"] | _UPSCALER_FAMILY_KEYS[upscaler_family]
    if upscaler_family == "custom":
        return set(UPSCALER_MODIFIER_KEYS) | {"x"}
    return set(UPSCALER_MODIFIER_KEYS)


def _validate_upscaler_modifiers(
    modifiers: list[str],
    *,
    upscaler_family: str = "custom",
) -> list[str]:
    normalized: list[str] = []
    seen: dict[str, int] = {}
    allowed_keys = _upscaler_family_allowed_keys(upscaler_family)
    for modifier in modifiers:
        key, value = _upscaler_modifier_value(modifier)
        if key not in allowed_keys:
            label = "RelayVSR" if upscaler_family == "relayvsr" else "SeedVR2"
            raise ApiError(f"{label} 不支持超分修饰符：{key}。")
        text = value.strip()
        if key == "x":
            try:
                scale = int(text)
            except ValueError as error:
                raise ApiError("超分缩放倍数必须为整数。") from error
            if scale < 1 or scale > 8:
                raise ApiError("超分缩放倍数应在 1 到 8 之间。")
            canonical = f"x{scale}"
        elif key == "quant":
            if text.lower() not in {"auto", "int8", "bf16"}:
                raise ApiError("超分量仅支持 auto、int8 或 bf16。")
            canonical = f"quant={text.lower()}"
        elif key == "seed":
            try:
                seed = int(text)
            except ValueError as error:
                raise ApiError("超分种子必须为整数。") from error
            if seed < 0 or seed > 4294967295:
                raise ApiError("超分种子应为 0 到 4294967295 的非负整数；随机/默认请留空（不支持 -1）。")
            canonical = f"seed={seed}"
        elif key == "detail":
            try:
                detail = float(text)
            except ValueError as error:
                raise ApiError("RelayVSR 细节强度必须为数值。") from error
            if not math.isfinite(detail) or detail < 0 or detail > 1:
                raise ApiError("RelayVSR 细节强度应在 0 到 1 之间。")
            canonical = f"detail={detail:g}"
        elif key == "interval":
            try:
                interval = int(text)
            except ValueError as error:
                raise ApiError("RelayVSR 关键帧间隔必须为整数。") from error
            if interval < 1 or interval > 1000:
                raise ApiError("RelayVSR 关键帧间隔应在 1 到 1000 之间。")
            canonical = f"interval={interval}"
        elif key == "color-fix":
            if text.lower() not in {"lab", "wavelet", "adain", "off"}:
                raise ApiError("SeedVR2 校色仅支持 lab、wavelet、adain 或 off。")
            canonical = f"color-fix={text.lower()}"
        elif key == "batch":
            try:
                batch = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 批次必须为整数。") from error
            if batch != 0 and (batch < 5 or (batch - 1) % 4 or batch > 257):
                raise ApiError("SeedVR2 批次必须为 0 或 4k+1（例如 5、9、13）。")
            canonical = f"batch={batch}"
        elif key == "overlap":
            try:
                overlap = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 重叠帧必须为整数。") from error
            if overlap < 0 or overlap > 64:
                raise ApiError("SeedVR2 重叠帧应在 0 到 64 之间。")
            canonical = f"overlap={overlap}"
        elif key == "tile":
            try:
                tile = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 分块尺寸必须为整数。") from error
            if tile != 0 and (tile < 64 or tile > 4096):
                raise ApiError("SeedVR2 分块尺寸应为 0 或 64 到 4096 之间。")
            canonical = f"tile={tile}"
        elif key == "tile-overlap":
            try:
                overlap = int(text)
            except ValueError as error:
                raise ApiError("SeedVR2 分块重叠必须为整数。") from error
            if overlap < 0 or overlap > 2048:
                raise ApiError("SeedVR2 分块重叠应在 0 到 2048 之间。")
            canonical = f"tile-overlap={overlap}"
        elif key == "noise":
            try:
                noise = float(text)
            except ValueError as error:
                raise ApiError("SeedVR2 噪声强度必须为数值。") from error
            if not math.isfinite(noise) or noise < 0 or noise > 10:
                raise ApiError("SeedVR2 噪声强度应在 0 到 10 之间。")
            canonical = f"noise={noise:g}"
        elif key == "vae":
            if not text or "\n" in text or "\r" in text:
                raise ApiError("超分 VAE 路径无效。")
            candidate = Path(text)
            if candidate.is_file():
                text = str(candidate.resolve())
            canonical = f"vae={text}"
        else:
            raise ApiError(f"不支持的超分修饰符：{key}")

        if key in seen:
            normalized[seen[key]] = canonical
        else:
            seen[key] = len(normalized)
            normalized.append(canonical)
    return normalized

def _structured_upscaler_modifiers(
    payload: dict[str, Any],
    upscaler_family: str = "custom",
) -> list[str]:
    modifiers: list[str] = []
    allowed_keys = _upscaler_family_allowed_keys(upscaler_family)
    for key, item in (
        ("x", payload.get("scale")),
        ("quant", payload.get("upscaler_quant")),
        ("seed", payload.get("upscaler_seed")),
        ("detail", payload.get("upscaler_detail")),
        ("interval", payload.get("upscaler_interval")),
        ("color-fix", payload.get("upscaler_color_fix")),
        ("batch", payload.get("upscaler_batch")),
        ("overlap", payload.get("upscaler_overlap")),
        ("tile", payload.get("upscaler_tile")),
        ("tile-overlap", payload.get("upscaler_tile_overlap")),
        ("noise", payload.get("upscaler_noise")),
        ("vae", payload.get("upscaler_vae")),
    ):
        if key not in allowed_keys:
            continue
        if item in (None, ""):
            continue
        text = str(item).strip()
        if not text or text.lower() == "auto":
            continue
        if key == "seed" and text.lower() in {"-1", "random"}:
            continue
        if key == "x":
            modifiers.append(f"x{text}")
        else:
            modifiers.append(f"{key}={text}")
    return modifiers

def _normalize_upscaler_spec(
    value: Any,
    models_dir: Path,
    *,
    allow_off: bool = False,
    extra_modifiers: list[str] | None = None,
) -> str:
    raw = str(value or "").strip()
    if not raw or raw.lower() in {"off", "none", "auto"}:
        if allow_off:
            return ""
        raise ApiError("请选择超分模型或别名。")
    base, suffix = _split_model_spec(raw)
    base = base.strip()
    lowered = base.lower()

    if lowered in UPSCALER_ALIASES:
        base = lowered
    else:
        candidate = Path(base)
        if candidate.is_file():
            base = str(candidate.resolve())
        else:
            match = _find_in_models(candidate.name, models_dir, UPSCALER_DIRECTORIES)
            if match:
                base = match
            elif any(token in base for token in ("/", "\\")) or (
                len(base) >= 2 and base[1] == ":"
            ):
                raise ApiError(f"找不到超分模型：{base}")
            elif not lowered.endswith(".safetensors"):
                raise ApiError(
                    "超分模型请填写 relayvsr、seedvr2、seedvr2-7b，"
                    "或模型目录中的 .safetensors 文件名。"
                )

    modifiers = list(extra_modifiers or [])
    modifiers.extend(_split_upscaler_modifiers(suffix))
    modifiers = _validate_upscaler_modifiers(
        modifiers,
        upscaler_family=_upscaler_family(base),
    )
    return base + (":" + ":".join(modifiers) if modifiers else "")

def _normalize_latent_upscaler_spec(value: Any, models_dir: Path) -> str:
    """Resolve the model part of --latent-upscaler, keeping its modifiers.

    Accepts a bare model name from ``latent_upscale_models/``, a model path,
    ``none:denoise=<d>`` (same-size refine), or an empty/off value.
    """
    raw = str(value or "").strip()
    if not raw or raw.lower() in {"off", "none"}:
        return ""
    base, suffix = _split_model_spec(raw)
    base = base.strip()
    lowered = base.lower()
    if lowered == "none":
        # 同尺寸 refine：none:denoise=<d>
        return raw
    candidate = Path(base)
    if candidate.is_file():
        resolved = str(candidate.resolve())
    else:
        match = _find_in_models(candidate.name, models_dir, LATENT_UPSCALER_DIRECTORIES)
        if match:
            resolved = match
        elif any(token in base for token in ("/", "\\")) or (
            len(base) >= 2 and base[1] == ":"
        ):
            raise ApiError(f"找不到潜空间超分模型：{base}")
        elif not lowered.endswith(".safetensors"):
            raise ApiError(
                "潜空间超分模型请填写 latent_upscale_models 目录中的 .safetensors 文件名。"
            )
        else:
            resolved = base
    return resolved + (":" + suffix if suffix else "")

def _latent_upscaler_split(spec: str) -> tuple[int, int] | None:
    """Return (S1, S2) for the ``:<S1>+<S2>`` split form, else None."""
    match = re.search(r":(\d+)\+(\d+)(?=:|$)", str(spec or ""))
    if not match:
        return None
    return int(match.group(1)), int(match.group(2))

def _validate_latent_upscaler(
    spec: str,
    *,
    mode: str,
    upscaler: str,
    facefix: bool,
    spectral: str,
    dub: str,
    extend_clip: str,
    extend_soft: bool,
    window_frames: str,
    controlnet: str,
    denoise: float | None,
    dwd_adapter: str,
    steps: int,
    knots: str,
) -> None:
    """Mirror tela's --latent-upscaler guards with clear messages."""
    if not spec:
        return
    if mode == "image":
        raise ApiError("潜空间超分只支持视频工作流。")
    if upscaler:
        raise ApiError("潜空间超分不能与像素超分（--upscaler）同时使用。")
    if facefix:
        raise ApiError("潜空间超分不能与人脸修复（facefix）同时使用。")
    if spectral:
        raise ApiError("潜空间超分不能与 Spectral 同时使用。")
    if dub:
        raise ApiError("潜空间超分不能与配音视频同时使用。")
    if extend_clip and not extend_soft:
        raise ApiError("潜空间超分与视频续写同时使用时，需要开启续写软引导（:soft）。")
    split = _latent_upscaler_split(spec)
    two_stage = bool(split) or "denoise=" in spec
    if controlnet and two_stage:
        raise ApiError("潜空间超分两阶段模式不能与 ControlNet 同时使用（仅 upscale-only :x2 可用）。")
    if not two_stage and dwd_adapter:
        raise ApiError("潜空间超分 upscale-only 模式不能与 DWD 适配器同时使用（请加 :<S1>+<S2> 或 :denoise=<d>）。")
    if split:
        total = split[0] + split[1]
        try:
            window = int(window_frames or 0)
        except (TypeError, ValueError):
            window = 0
        if window > 0:
            raise ApiError("潜空间超分 split 模式（:<S1>+<S2>）不能与分窗同时使用，请把窗口帧数设为 0，或改用 :denoise=<d>。")
        if denoise is not None and denoise < 1:
            raise ApiError("潜空间超分 split 模式（:<S1>+<S2>）不能与重绘强度 < 1 同时使用。")
        if knots:
            knot_steps = len([item for item in str(knots).split(",") if item.strip()]) - 1
            if knot_steps != total:
                raise ApiError(f"潜空间超分 split 需要 {total} 步（{split[0]}+{split[1]}），当前 knots 为 {knot_steps} 步。")
        elif steps != total:
            raise ApiError(f"潜空间超分 split 需要 {total} 步（{split[0]}+{split[1]}），请把步数设为 {total}。")


LATENT_UPSCALER_STRUCTURED_KEYS = (
    "latent_upscaler_mode",
    "latent_upscaler_s1",
    "latent_upscaler_s2",
    "latent_upscaler_split_sigma",
    "latent_upscaler_denoise",
    "latent_upscaler_scale",
    "latent_upscaler_size",
    "latent_upscaler_steps",
)


def has_latent_upscaler_options(payload: dict[str, Any]) -> bool:
    """Whether any structured ``latent_upscaler_*`` option is supplied."""
    for key in LATENT_UPSCALER_STRUCTURED_KEYS:
        value = payload.get(key)
        if value is None:
            continue
        if isinstance(value, str) and not value.strip():
            continue
        return True
    return False


def _latent_structured_requested(payload: dict[str, Any], raw: str) -> bool:
    """Whether structured latent-upscaler fields should override the raw spec.

    A legacy raw spec (``model:6+2``) loaded by the UI still sends the default
    ``latent_upscaler_mode="split"`` with all other structured fields empty;
    keep that on the legacy path so saved raw modifiers are not dropped.
    """
    if not has_latent_upscaler_options(payload):
        return False
    mode = str(payload.get("latent_upscaler_mode") or "split").strip().lower()
    has_other = False
    for key in LATENT_UPSCALER_STRUCTURED_KEYS:
        if key == "latent_upscaler_mode":
            continue
        value = payload.get(key)
        if value is None:
            continue
        if isinstance(value, str) and not value.strip():
            continue
        has_other = True
        break
    _base, suffix = _split_model_spec(raw)
    if suffix and not has_other and mode in {"", "split"}:
        return False
    return True


def _auto_split_latent_steps(total_steps: int) -> tuple[int, int]:
    """Allocate high-noise (S1) and low-noise high-res (S2) steps cleanly."""
    total = int(total_steps or 0)
    if total < 2:
        return 2, 1
    presets = {
        2: (1, 1),
        3: (2, 1),
        4: (3, 1),
        5: (3, 2),
        6: (4, 2),
        8: (6, 2),
        15: (10, 5),
        25: (17, 8),
    }
    if total in presets:
        return presets[total]
    s2 = max(1, int(round(total * 0.3)))
    return max(1, total - s2), s2


def _latent_upscaler_int(value: Any, label: str, minimum: int = 0, maximum: int = 200) -> int:
    if value is None or (isinstance(value, str) and not value.strip()):
        return 0
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须是整数。") from error
    if number < minimum or number > maximum:
        raise ApiError(f"{label}应在 {minimum} 到 {maximum} 之间。")
    return number


def _latent_upscaler_float(
    value: Any,
    label: str,
    default: float,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
    exclusive_min: bool = False,
) -> float:
    if value is None or (isinstance(value, str) and not value.strip()):
        number = float(default)
    else:
        try:
            number = float(str(value).strip())
        except (TypeError, ValueError) as error:
            raise ApiError(f"{label}必须是数字。") from error
    if minimum is not None:
        if exclusive_min and number <= minimum:
            raise ApiError(f"{label}必须大于 {minimum:g}。")
        if not exclusive_min and number < minimum:
            raise ApiError(f"{label}不能小于 {minimum:g}。")
    if maximum is not None and number > maximum:
        raise ApiError(f"{label}不能大于 {maximum:g}。")
    return number


def build_latent_upscaler_spec(
    payload: dict[str, Any],
    models_dir: Path,
    *,
    steps: int = 0,
    knots: str = "",
) -> tuple[str, dict[str, Any]]:
    """Resolve ``--latent-upscaler`` from the legacy raw spec or structured fields.

    Structured ``latent_upscaler_mode`` / ``_s1`` / ``_s2`` / ``_split_sigma`` /
    ``_denoise`` / ``_scale`` / ``_size`` / ``_steps`` mirror Tela-H3-Studio's
    feature-level wrapper and compile to the same colon-delimited CLI spec.
    """
    meta: dict[str, Any] = {
        "enabled": False,
        "structured": False,
        "base": "",
        "mode": "split",
        "s1": 0,
        "s2": 0,
        "split_sigma": None,
        "denoise": 0.45,
        "scale": 2.0,
        "size": "",
        "steps": 0,
    }
    raw = str(payload.get("latent_upscaler") or "").strip()
    low = raw.lower()
    if not raw or low == "off":
        return "", meta

    if not _latent_structured_requested(payload, raw):
        # Legacy raw spec (pre-structured payloads and direct API callers).
        if low == "none":
            return "", meta
        spec = _normalize_latent_upscaler_spec(raw, models_dir)
        if not spec:
            return "", meta
        base, suffix = _split_model_spec(spec)
        meta.update(enabled=True, base=base)
        split = _latent_upscaler_split(spec)
        if split:
            meta.update(mode="split", s1=split[0], s2=split[1])
        elif "denoise=" in suffix:
            meta.update(mode="refine")
            match = re.search(r"denoise=([0-9.]+)", suffix, re.I)
            if match:
                meta["denoise"] = float(match.group(1))
        else:
            meta.update(mode="upscale_only")
        match = re.search(r"size=(\d+)x(\d+)", suffix, re.I)
        if match:
            meta["size"] = f"{match.group(1)}x{match.group(2)}"
        match = re.search(r"(?:^|:)x(\d+(?:\.\d+)?)(?=:|$)", suffix, re.I)
        if match:
            try:
                meta["scale"] = float(match.group(1))
            except ValueError:
                pass
        return spec, meta

    mode_raw = str(payload.get("latent_upscaler_mode") or "split").strip().lower()
    aliases = {
        "denoise": "refine",
        "upscale-only": "upscale_only",
        "upscaleonly": "upscale_only",
    }
    mode = aliases.get(mode_raw, mode_raw)
    if mode not in LATENT_UPSCALER_MODES:
        raise ApiError("潜空间超分模式仅支持 split、refine 或 upscale_only。")

    base_raw, _suffix = _split_model_spec(raw)
    base_raw = base_raw.strip()
    if base_raw.lower() == "none":
        if mode != "refine":
            raise ApiError("潜空间超分的 none 模型仅支持 refine（同尺寸二采）模式。")
        base = "none"
    else:
        base = _normalize_latent_upscaler_spec(base_raw, models_dir)
    if not base:
        return "", meta

    parts = [base]
    denoise_val = _latent_upscaler_float(
        payload.get("latent_upscaler_denoise"),
        "潜空间精修强度 denoise",
        0.45,
        minimum=0.0,
        maximum=1.0,
        exclusive_min=True,
    )
    scale_val = _latent_upscaler_float(
        payload.get("latent_upscaler_scale"),
        "潜空间超分倍率",
        2.0,
        minimum=1.0,
        maximum=4.0,
        exclusive_min=True,
    )
    lu_steps = _latent_upscaler_int(payload.get("latent_upscaler_steps"), "潜空间精修步数", 0, 2)
    meta.update(mode=mode, denoise=denoise_val, scale=scale_val, steps=lu_steps)

    if mode == "split":
        if base == "none":
            raise ApiError("潜空间超分 split 模式需要选择具体模型，不能使用 none。")
        knot_values = [item for item in str(knots or "").split(",") if item.strip()]
        total_steps = (len(knot_values) - 1) if len(knot_values) >= 2 else int(steps or 0)
        s1 = _latent_upscaler_int(payload.get("latent_upscaler_s1"), "潜空间第一段步数 S1", 0, 200)
        s2 = _latent_upscaler_int(payload.get("latent_upscaler_s2"), "潜空间第二段步数 S2", 0, 200)
        if s1 == 0 and s2 == 0:
            if total_steps < 2:
                raise ApiError("潜空间超分 split 模式需要至少 2 步（请先设置采样步数或关键帧间隔 knots）。")
            s1, s2 = _auto_split_latent_steps(total_steps)
        elif s1 == 0:
            if total_steps < 2 or total_steps <= s2:
                raise ApiError("潜空间超分 S1 留空时需要总步数大于 S2。")
            s1 = max(1, total_steps - s2)
        elif s2 == 0:
            if total_steps < 2 or total_steps <= s1:
                raise ApiError("潜空间超分 S2 留空时需要总步数大于 S1。")
            s2 = max(1, total_steps - s1)
        parts.append(f"{s1}+{s2}")
        meta.update(s1=s1, s2=s2)
        sigma_raw = payload.get("latent_upscaler_split_sigma")
        if sigma_raw not in (None, "") and not (isinstance(sigma_raw, str) and not sigma_raw.strip()):
            try:
                sigma = float(str(sigma_raw).strip())
            except (TypeError, ValueError) as error:
                raise ApiError("潜空间分界噪声 split_sigma 必须是数字。") from error
            if not (0.0 < sigma < 1.0):
                raise ApiError("潜空间分界噪声 split_sigma 必须在 (0, 1) 范围内。")
            parts.append(f"split={sigma:g}")
            meta["split_sigma"] = sigma
    elif mode == "refine":
        parts.append(f"denoise={denoise_val:g}")
        if lu_steps:
            parts.append(f"steps={lu_steps}")
    else:
        if base == "none":
            raise ApiError("潜空间超分 upscale_only 模式需要选择具体模型，不能使用 none。")
        if abs(scale_val - 2.0) > 1e-3:
            parts.append(f"x{scale_val:g}")

    size_raw = str(payload.get("latent_upscaler_size") or "").strip().lower()
    if size_raw:
        match = re.fullmatch(r"(\d+)x(\d+)", size_raw)
        if (
            not match
            or int(match.group(1)) <= 0
            or int(match.group(2)) <= 0
            or int(match.group(1)) % 32
            or int(match.group(2)) % 32
        ):
            raise ApiError(
                f"潜空间超分目标分辨率 {size_raw} 无效：宽高必须为正整数且均为 32 的倍数（示例 1920x1088）。"
            )
        parts.append(f"size={size_raw}")
        meta["size"] = size_raw

    spec = ":".join(parts)
    meta.update(enabled=True, structured=True, base=base)
    return spec, meta


def _find_in_models(name: str, models_dir: Path, directory_names: tuple[str, ...]) -> str | None:
    lowered = name.lower()
    for directory_name in directory_names:
        directory = models_dir / directory_name
        if not directory.is_dir():
            continue
        try:
            for candidate in directory.rglob("*.safetensors"):
                if candidate.name.lower() == lowered and candidate.is_file():
                    return str(candidate.resolve())
        except OSError:
            continue
    return None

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

def _parse_spectral(value: Any) -> str:
    """Validate ``--spectral`` per the tela 0.5.26 grammar.

    ``off``, ``on`` / ``speed`` with optional ``:<delta>[:<min_scale>]``
    (``delta`` in ``(0, 0.25]``, ``min_scale`` in ``{0} U (0, 1]``) or a fixed
    schedule ``:scale@step[,scale@step...]`` (e.g. ``on:0.65@0,1.0@8``).
    """
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    tokens = text.split(":")
    if tokens[0] not in {"on", "speed"}:
        raise ApiError("Spectral 取值无效（仅支持 off、on、speed；调度表请写成 on:0.65@0,1.0@8）。")
    if len(tokens) == 1:
        return text
    if len(tokens) > 3:
        raise ApiError("Spectral 参数格式为 on:<delta>[:<min_scale>] 或 on:<调度表>。")
    if len(tokens) == 2 and "@" in tokens[1]:
        _validate_spectral_schedule(tokens[1])
        return text
    for token in tokens[1:]:
        _validate_number(token, "Spectral 参数")
    delta = float(tokens[1])
    if not 0 < delta <= 0.25:
        raise ApiError("Spectral delta 需在 (0, 0.25] 之间（固定比例请用 on:0.65@0,1.0@8）。")
    if len(tokens) == 3:
        min_scale = float(tokens[2])
        if not (min_scale == 0 or 0 < min_scale <= 1):
            raise ApiError("Spectral min_scale 需为 0（自动）或 (0, 1] 之间。")
    return text


def _validate_spectral_schedule(spec: str) -> None:
    items = spec.split(",")
    if not items or any(not item for item in items):
        raise ApiError("Spectral 调度表格式如 0.65@0,1.0@8（逗号分隔的 比例@步号）。")
    steps: list[int] = []
    for item in items:
        if "@" not in item:
            raise ApiError(f"Spectral 调度项缺少 @步号：{item}。")
        size_part, _, step_part = item.partition("@")
        try:
            step = int(step_part)
        except ValueError as error:
            raise ApiError(f"Spectral 调度步号必须为整数：{step_part}。") from error
        if step < 0:
            raise ApiError("Spectral 调度步号不能为负数。")
        steps.append(step)
        if "x" in size_part:
            h_text, _, w_text = size_part.partition("x")
            try:
                h_val, w_val = int(h_text), int(w_text)
            except ValueError as error:
                raise ApiError(f"Spectral 尺寸格式无效：{size_part}。") from error
            if h_val <= 0 or w_val <= 0 or h_val % 2 or w_val % 2:
                raise ApiError("Spectral 尺寸必须为正偶数。")
        else:
            try:
                scale = float(size_part)
            except ValueError as error:
                raise ApiError(f"Spectral 调度比例无效：{size_part}。") from error
            if not 0 < scale <= 1:
                raise ApiError("Spectral 调度比例需在 (0, 1] 之间。")
    if len(set(steps)) != len(steps):
        raise ApiError("Spectral 调度表存在重复步号。")
    if min(steps) != 0:
        raise ApiError("Spectral 调度表必须从第 0 步开始。")

def _parse_window_blend(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    tokens = text.split(":")
    if tokens[0] not in {"average", "pin", "warmup"}:
        raise ApiError("窗口混合仅支持 average、pin 或 warmup。")
    for token in tokens[1:]:
        _validate_number(token, "窗口混合参数")
    return text

def _parse_window_rope(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"local", "global"}:
        raise ApiError("窗口 RoPE 仅支持 local 或 global。")
    return text

def _parse_window_number(value: Any, label: str) -> str:
    if value is None or value == "":
        return ""
    try:
        number = int(value)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须为整数。") from error
    if number < 0:
        raise ApiError(f"{label}不能为负数。")
    return str(number)

def _parse_ref_tokens(value: Any) -> str:
    """Validate ``--ref-tokens`` against the engine grammar.

    Accepted: ``full``, ``codec[:drop|threshold]``, ``pcrg[:drop[:sigma]]``.
    ``drop`` is a literal ratio in ``(0, 1)`` (default ``0.70``), not the
    word "drop"; ``sigma`` is in ``[0, 1]`` (default ``0.40``).
    """
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    tokens = text.split(":")
    mode = tokens[0]
    if mode not in {"full", "codec", "pcrg"}:
        raise ApiError("参考编码仅支持 full、codec 或 pcrg。")
    if mode == "full":
        if len(tokens) > 1:
            raise ApiError("full 模式不接受参数。")
        return text
    if len(tokens) > (2 if mode == "codec" else 3):
        raise ApiError(f"{mode} 模式参数过多。")
    if mode == "codec" and len(tokens) == 2 and tokens[1] == "threshold":
        return text
    for index, token in enumerate(tokens[1:]):
        if not token:
            continue
        try:
            number = float(token)
        except ValueError as error:
            raise ApiError("参考编码参数必须为数值（drop 为 0~1 小数，或 codec:threshold）。") from error
        if mode == "codec" or index == 0:
            if not 0 < number < 1:
                raise ApiError("参考编码 drop 需大于 0 且小于 1。")
        elif not 0 <= number <= 1:
            raise ApiError("参考编码 sigma 需在 0 到 1 之间。")
    return text

def _parse_ref_cache(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text in {"off", "dna"}:
        return text
    if text.startswith("dna:"):
        _validate_number(text[4:], "参考缓存步数")
        return text
    raise ApiError("参考缓存仅支持 off、auto、dna 或 dna:<步数>。")

def _parse_gpu_limit(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    suffix = ""
    if text.endswith("%"):
        suffix = "%"
        text = text[:-1]
    try:
        number = int(text)
    except ValueError as error:
        raise ApiError("显存占用上限必须为数值。") from error
    if number < 10 or number > 100:
        raise ApiError("显存占用上限应在 10 到 100 之间。")
    return f"{number}{suffix}"

def _parse_qkv_chunk(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    try:
        number = int(text)
    except ValueError as error:
        raise ApiError("QKV 分块必须为 auto、off 或整数。") from error
    if number < 1:
        raise ApiError("QKV 分块必须为正整数。")
    return text

def _parse_repeatable(value: Any, label: str) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        raw = [value]
    elif isinstance(value, list):
        raw = value
    else:
        raise ApiError(f"{label}格式无效。")
    result: list[str] = []
    for item in raw:
        text = str(item).strip()
        if not text or text.lower() == "none":
            continue
        result.append(text)
    return result

def _normalize_refmod_specs(value: Any, label: str = "RefMod") -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        raw_items = value.split()
    elif isinstance(value, list):
        raw_items = []
        for item in value:
            if isinstance(item, str):
                raw_items.extend(item.split())
            else:
                raw_items.append(str(item).strip())
    else:
        raise ApiError(f"{label}格式无效。")

    result: list[str] = []
    for raw in raw_items:
        text = str(raw or "").strip()
        if not text or text.lower() in {"none", "off"}:
            continue
        if len(text) > 1000:
            raise ApiError(f"{label}参数过长。")
        base, suffix = _split_model_spec(text)
        base = base.strip()
        if not base:
            raise ApiError(f"{label}名称不能为空。")
        if not suffix:
            result.append(base)
            continue

        parts = suffix.split(":")
        if len(parts) > 2:
            raise ApiError(f"{label}格式应为 name[:strength[:copies]]。")
        strength_text = parts[0].strip() if parts else ""
        copies_text = parts[1].strip() if len(parts) > 1 else ""
        if not strength_text and copies_text:
            raise ApiError(f"{label}设置 copies 前必须填写 strength。")

        normalized = base
        if strength_text:
            try:
                strength = float(strength_text)
            except ValueError as error:
                raise ApiError(f"{label} strength 必须是 0 到 1 的数值。") from error
            if not math.isfinite(strength) or strength < 0 or strength > 1:
                raise ApiError(f"{label} strength 应在 0 到 1 之间。")
            normalized += f":{strength:g}"
        if copies_text:
            try:
                copies = int(copies_text)
            except ValueError as error:
                raise ApiError(f"{label} copies 必须是 1 到 10 的整数。") from error
            if copies < 1 or copies > 10:
                raise ApiError(f"{label} copies 应在 1 到 10 之间。")
            normalized += f":{copies}"
        result.append(normalized)
    return result

def _parse_quant(value: Any) -> list[str]:
    parts = _parse_repeatable(value, "量化设置")
    allowed = {
        "dit": {"bf16", "int8", "w4a4", "w4a8", "nvfp4", "nvfp4a8"},
        "attn": {"fp4", "fp8", "int8"},
        "attn-dense": {"f16", "fp4", "fp8", "int8"},
        "attn-sparse": {"fp4", "fp8", "int8"},
        "vae-video-enc": {"int8", "fp16"},
        "vae-video-dec": {"int8", "int8:bf16", "int4", "fp16"},
        "text": {"auto", "int8", "int4", "w4a8", "w4a16", "nvfp4", "nvfp4a8", "bf16"},
    }
    for spec in parts:
        key, eq, quant_type = spec.partition("=")
        if not eq or key not in allowed or not quant_type:
            raise ApiError(f"量化设置无效：{spec}")
        if quant_type.strip().lower() not in allowed[key]:
            raise ApiError(
                f"量化类型无效：{spec}；{key} 支持 "
                + "、".join(sorted(allowed[key]))
            )
    return parts

def _parse_ref_mask(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    lowered = text.lower()
    if lowered in {"off", "none"}:
        return lowered
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到参考遮罩：{text}")
    return str(path.resolve())

def _parse_required_path(value: Any, label: str) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    path = Path(text)
    if not path.exists():
        raise ApiError(f"找不到{label}：{text}")
    return str(path.resolve())

def _validate_number(text: str, label: str) -> None:
    try:
        float(text)
    except ValueError as error:
        raise ApiError(f"{label}必须为数值。") from error

def _validate_range(text: str, label: str) -> None:
    if ".." not in text:
        raise ApiError(f"{label}需要 a..b 格式。")
    start, _, end = text.partition("..")
    _validate_number(start, label)
    _validate_number(end, label)

def _append_supported_flag(
    command: list[str],
    flag: str,
    values: tuple[str, ...],
    capabilities: dict[str, Any] | None,
    warnings: list[str],
    *,
    critical: bool = False,
) -> bool:
    if supports_flag(capabilities, flag):
        command.extend([flag, *values])
        return True
    if critical:
        raise ApiError(
            f"当前 Tela 不支持 {flag}，无法应用所选功能；请升级 Tela 或关闭该选项。",
            409,
        )
    warnings.append(f"当前 Tela 不支持 {flag}，该参数已忽略。")
    return False

def _apply_flag_specs(
    command: list[str],
    specs: tuple[RenderFlagSpec, ...],
    normalized: dict[str, Any],
    capabilities: dict[str, Any] | None,
    warnings: list[str],
) -> None:
    """Append every flag declared in `specs`, honouring capability gating."""
    for spec in specs:
        if spec.condition is not None and not spec.condition(normalized):
            continue
        value = normalized.get(spec.key)
        if spec.emit_when_true:
            if value:
                _append_supported_flag(
                    command,
                    spec.flag,
                    (),
                    capabilities,
                    warnings,
                    critical=spec.critical,
                )
            continue
        if spec.repeat:
            for item in value or []:
                text = str(item).strip()
                if text:
                    _append_supported_flag(
                        command,
                        spec.flag,
                        (text,),
                        capabilities,
                        warnings,
                        critical=spec.critical,
                    )
            continue
        if spec.allow_zero:
            if value is None or value == "":
                continue
        elif spec.formatter is not None:
            if value is None:
                continue
        elif not value:
            continue
        text = spec.formatter(value) if spec.formatter else str(value)
        if not str(text).strip():
            continue
        _append_supported_flag(
            command,
            spec.flag,
            (text,),
            capabilities,
            warnings,
            critical=spec.critical,
        )

def _parse_extra_args(value: Any) -> list[str]:
    """Parse the user-supplied extra CLI args text into tokens."""
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        tokens = [str(item).strip() for item in value]
    else:
        text = str(value).strip()
        if not text:
            return []
        try:
            tokens = shlex.split(text, posix=True)
        except ValueError as error:
            raise ApiError(f"额外参数格式无效（引号未闭合？）：{error}") from error
    cleaned = [token for token in tokens if token]
    if len(cleaned) > 64:
        raise ApiError("额外参数过长，请控制在 64 个参数以内。")
    return cleaned

def _extra_arg_flag_names(tokens: list[str]) -> list[str]:
    names: list[str] = []
    for token in tokens:
        if not token.startswith("-"):
            continue
        name = token.split("=", 1)[0].lower()
        if _EXTRA_ARG_FLAG_RE.match(name):
            names.append(name)
    return names

def _audit_extra_args(
    tokens: list[str],
    existing_flags: list[str],
    capabilities: dict[str, Any] | None = None,
) -> tuple[list[str], list[str]]:
    """Validate extra CLI tokens against the command the WebUI already built."""
    warnings: list[str] = []
    existing = {str(item).lower() for item in existing_flags}
    provided_set = set(_extra_arg_flag_names(tokens))

    forbidden = sorted(flag for flag in provided_set if flag in EXTRA_ARGS_FORBIDDEN_FLAGS)
    if forbidden:
        raise ApiError(
            "额外参数不能包含 "
            + "、".join(forbidden)
            + "；这些参数由界面统一管理，请在对应设置中修改。"
        )

    combined = existing | provided_set
    if ("--steps" in provided_set and "--knots" in combined) or (
        "--knots" in provided_set and "--steps" in combined
    ):
        raise ApiError("额外参数与采样设置冲突：Tela 规定 --steps 与 --knots 互斥。")
    if "--lora" in provided_set and "--lora" in existing:
        warnings.append("额外参数中的 --lora 会追加在界面 LoRA 之后，Tela 以靠后的值为准。")

    for flag in sorted(provided_set):
        if flag in existing:
            warnings.append(f"额外参数 {flag} 与界面设置重复，Tela 以靠后的值为准。")

    if isinstance(capabilities, dict) and capabilities.get("probed"):
        known = {str(item).lower() for item in (capabilities.get("flags") or [])}
        unknown = sorted(flag for flag in provided_set if flag not in known)
        if unknown:
            warnings.append(
                "额外参数中的 "
                + "、".join(unknown)
                + " 不在当前 Tela 参数表中，请确认拼写或引擎版本。"
            )

    return list(tokens), warnings



def _is_h3_ref2va_swap_checkpoint(path: str | Path) -> bool:
    name = Path(path).name
    lowered = name.lower()
    return (
        bool(re.search(r"ref2va|ref2v", lowered))
        and "image" not in lowered
        and "edit" not in lowered
    )


def _is_character_swap_checkpoint(path: str | Path) -> bool:
    return _is_h3_ref2va_swap_checkpoint(path)


def _is_int4_text_encoder(path: str | Path) -> bool:
    return bool(
        re.search(r"int4|w4a8|w4a4|nvfp4", Path(path).name, re.IGNORECASE)
    )


def _align_h3_dit_quant(
    quants: list[str],
    checkpoint: str,
) -> tuple[list[str], str]:
    """Keep ``--quant dit=`` compatible with pre-quantized INT4/NVFP4 checkpoints.

    Tela rejects ``dit=int8`` on a self-contained INT4/NVFP4 checkpoint and asks
    for ``dit=w4a8``/``dit=w4a4`` (or ``dit=nvfp4``/``dit=nvfp4a8``).  Saved
    project configs can still carry the old INT8 value after switching the main
    model; return the corrected list plus the replacement type ("" if unchanged).
    """
    name = Path(checkpoint).name.lower() if checkpoint else ""
    if "nvfp4" in name:
        required = "nvfp4"
        allowed = {"nvfp4", "nvfp4a8"}
    elif "int4" in name or "w4a4" in name:
        required = "w4a8"
        allowed = {"w4a8", "w4a4"}
    elif "int8" in name and "ideogram" not in name:
        # H3 INT8 主模型（含 Singularity / convrot）不能套用残留的 w4a8/w4a4/nvfp4 参数；
        # Ideogram 由 _ideogram_quant_filter 单独处理。
        required = "int8"
        allowed = {"int8", "bf16"}
    else:
        return quants, ""
    aligned: list[str] = []
    changed = False
    for spec in quants:
        key, _, value = spec.partition("=")
        if key == "dit" and value.strip().lower() not in allowed:
            aligned.append(f"dit={required}")
            changed = True
        else:
            aligned.append(spec)
    return (aligned, required) if changed else (quants, "")


def _align_h3_text_quant(
    quants: list[str],
    checkpoint: str,
    text_encoder: str,
) -> tuple[list[str], bool]:
    model_name = Path(checkpoint).name.lower() if checkpoint else ""
    if not text_encoder or not ("h3" in model_name or "minimax" in model_name):
        return quants, False
    if _is_int4_text_encoder(text_encoder):
        return quants, False
    aligned: list[str] = []
    changed = False
    for spec in quants:
        key, _, value = spec.partition("=")
        if key == "text" and value.strip().lower() in {
            "int4",
            "w4a8",
            "w4a4",
            "nvfp4",
        }:
            aligned.append("text=int8")
            changed = True
        else:
            aligned.append(spec)
    return aligned, changed



def preset_directories(settings: dict[str, Any] | None = None) -> list[Path]:
    directories = [APP_ROOT / "presets"]
    if settings:
        tela_path = Path(str(settings.get("tela_path") or "")).expanduser()
        if tela_path.name:
            directories.append(tela_path.resolve().parent.parent / "presets")
        models_dir = Path(str(settings.get("models_dir") or "")).expanduser()
        if models_dir.name:
            directories.append(models_dir.resolve().parent / "presets")
    unique: list[Path] = []
    seen: set[str] = set()
    for directory in directories:
        key = str(directory).lower()
        if key in seen:
            continue
        seen.add(key)
        unique.append(directory)
    return unique


# Engine-native presets shipped in `native/presets/` (sfumato-ai/tela v0.5.26).
# Keys match the preset file stem exactly; the WebUI uses this to align its
# quick recipes with the engine's canonical names and to reject H3 presets on
# Ideogram 4.6 while still allowing the engine's own `ideogram4.6` preset.
ENGINE_PRESETS: dict[str, dict[str, Any]] = {
    "default": {
        "label": "default（Singularity 6 步）",
        "family": "h3",
        "description": "Tela 缺省配方：Singularity + Pika 6 步 LoRA + Pika knots + spark。",
    },
    "anyflow2-ref2va": {
        "label": "anyflow2-ref2va（4 步）",
        "family": "h3",
        "description": "AnyFlow 2.0 Ref2VA 4 步 euler 配方（cfg=1.0，shift 12/3）。",
    },
    "anyflow2-t2va": {
        "label": "anyflow2-t2va（4 步）",
        "family": "h3",
        "description": "AnyFlow 2.0 T2VA 4 步 euler 配方（cfg=1.0，shift 12/3）。",
    },
    "viggle-remake": {
        "label": "viggle-remake（换人）",
        "family": "h3",
        "description": "Viggle Remake 6 步换人/编辑配方（remake=on，关键帧延续 0.9）。",
    },
    "ideogram4.6": {
        "label": "ideogram4.6（12 步）",
        "family": "ideogram4",
        "description": "Ideogram 4.6 官方 12 步 CFG-free Euler 配方（euler，dit/text=int8）。",
    },
}


def engine_preset_family(name: str) -> str:
    """Return the model family a named engine preset targets ('' if unknown)."""
    return str(ENGINE_PRESETS.get(str(name or "").strip(), {}).get("family") or "")


def parse_presets(settings: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    presets: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for presets_dir in preset_directories(settings):
        if not presets_dir.is_dir():
            continue
        for path in sorted(presets_dir.glob("*.txt")):
            if path.stem in seen_names:
                continue
            values: dict[str, Any] = {}
            try:
                lines = path.read_text(encoding="utf-8").splitlines()
            except OSError:
                continue
            for raw_line in lines:
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("--"):
                    parts = line[2:].split(None, 1)
                    if len(parts) == 2:
                        values[parts[0]] = parts[1].strip()
                    continue
                if "=" in line:
                    key, value = line.split("=", 1)
                    values[key.strip()] = value.strip()
            seen_names.add(path.stem)
            meta = ENGINE_PRESETS.get(path.stem, {})
            presets.append(
                {
                    "name": path.stem,
                    "label": str(meta.get("label") or path.name),
                    "family": str(meta.get("family") or ""),
                    "description": str(meta.get("description") or ""),
                    "native": bool(meta),
                    "values": values,
                }
            )
    return presets
