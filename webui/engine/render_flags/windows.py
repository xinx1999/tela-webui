"""Frame windows, render metrics and command display."""

from __future__ import annotations

import math
import os
import subprocess
from typing import Any

from webui.base.core import (
    H3_DEFAULT_WINDOW_OVERLAP,
    H3_FPS,
    H3_IMAGE_SECONDS_PER_MP_STEP,
    H3_INT4_SPEED_FACTOR,
    H3_MAX_SINGLE_PASS_FRAMES,
    H3_NVFP4_SPEED_FACTOR,
    H3_RECOMMENDED_WINDOW_FRAMES,
    H3_VIDEO_SECONDS_PER_FRAME_MP_STEP,
)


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

def command_display(arguments: list[str]) -> str:
    return subprocess.list2cmdline(arguments) if os.name == "nt" else " ".join(
        subprocess.list2cmdline([argument]) for argument in arguments
    )
