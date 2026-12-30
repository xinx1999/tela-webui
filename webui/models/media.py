"""ffmpeg/ffprobe discovery, video frame extraction and watermark overlay."""
from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
from pathlib import Path
from typing import Any

from webui.base.core import WATERMARK_FONT_CANDIDATES, ApiError

WATERMARK_POSITION_COORDS = {
    "bottom_right": ("w-tw-24", "h-th-24"),
    "bottom_left": ("24", "h-th-24"),
    "top_right": ("w-tw-24", "24"),
    "top_left": ("24", "24"),
}


def _find_ffmpeg(settings: dict[str, Any]) -> str:
    configured = shutil.which("ffmpeg")
    if configured:
        return configured
    tela_path = str(settings.get("tela_path") or "").strip()
    if not tela_path:
        return ""
    tela = Path(tela_path)
    names = ("ffmpeg.exe", "ffmpeg") if os.name == "nt" else ("ffmpeg", "ffmpeg.exe")
    candidates = tuple(
        folder / name
        for folder in (tela.parent, tela.parent.parent)
        for name in names
    )
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return ""

def _find_ffprobe(settings: dict[str, Any], ffmpeg: str = "") -> str:
    configured = shutil.which("ffprobe")
    if configured:
        return configured
    candidates: list[Path] = []
    if ffmpeg:
        candidates.append(
            Path(ffmpeg).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
        )
    tela_path = str(settings.get("tela_path") or "").strip()
    if tela_path:
        tela = Path(tela_path)
        names = ("ffprobe.exe", "ffprobe") if os.name == "nt" else ("ffprobe", "ffprobe.exe")
        candidates.extend(
            folder / name
            for folder in (tela.parent, tela.parent.parent)
            for name in names
        )
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return ""

def _frame_rate_value(value: Any) -> float:
    text = str(value or "").strip()
    if not text:
        return 0.0
    try:
        if "/" in text:
            numerator, denominator = text.split("/", 1)
            denominator_value = float(denominator)
            return float(numerator) / denominator_value if denominator_value else 0.0
        return float(text)
    except (TypeError, ValueError):
        return 0.0

def _last_video_frame_timestamp(ffprobe: str, source: Path) -> float | None:
    command = [
        ffprobe,
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=avg_frame_rate,nb_frames,duration",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        str(source),
    ]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if completed.returncode != 0:
        return None
    try:
        payload = json.loads(completed.stdout or "{}")
    except json.JSONDecodeError:
        return None
    streams = payload.get("streams")
    stream = streams[0] if isinstance(streams, list) and streams else {}
    if not isinstance(stream, dict):
        stream = {}
    fps = _frame_rate_value(stream.get("avg_frame_rate") or stream.get("r_frame_rate"))
    try:
        frames = int(stream.get("nb_frames") or 0)
    except (TypeError, ValueError):
        frames = 0
    if frames > 0 and fps > 0:
        return max(0.0, (frames - 1) / fps)
    durations = [
        stream.get("duration"),
        (payload.get("format") or {}).get("duration")
        if isinstance(payload.get("format"), dict)
        else None,
    ]
    for raw_duration in durations:
        try:
            duration = float(raw_duration)
        except (TypeError, ValueError):
            continue
        if duration <= 0:
            continue
        return max(0.0, duration - (1.0 / fps if fps > 0 else 0.05))
    return None

def extract_video_frame(
    source: Path,
    target: Path,
    position: str,
    settings: dict[str, Any],
    *,
    find_ffmpeg: Any = None,
    find_ffprobe: Any = None,
) -> None:
    normalized = str(position or "first").strip().lower()
    if normalized not in {"first", "last"}:
        raise ApiError("帧位置必须是 first 或 last。")
    ffmpeg = (find_ffmpeg or _find_ffmpeg)(settings)
    if not ffmpeg:
        raise ApiError("找不到 ffmpeg，无法从视频作品抽取帧。", 500)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(
        f".{target.stem}.{secrets.token_hex(4)}.tmp{target.suffix or '.png'}"
    )
    base = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
    if normalized == "first":
        attempts = [
            base
            + [
                "-i",
                str(source),
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                str(temporary),
            ]
        ]
    else:
        ffprobe = (find_ffprobe or _find_ffprobe)(settings, ffmpeg)
        timestamp = (
            _last_video_frame_timestamp(ffprobe, source) if ffprobe else None
        )
        attempts = []
        if timestamp is not None:
            attempts.append(
                base
                + [
                    "-ss",
                    f"{timestamp:.6f}",
                    "-i",
                    str(source),
                    "-map",
                    "0:v:0",
                    "-frames:v",
                    "1",
                    "-pix_fmt",
                    "rgb24",
                    str(temporary),
                ]
            )
        attempts.append(
            base
            + [
                "-sseof",
                "-0.15",
                "-i",
                str(source),
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                str(temporary),
            ]
        )
    errors: list[str] = []
    try:
        for command in attempts:
            try:
                completed = subprocess.run(
                    command,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=60,
                    creationflags=(
                        subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
                    ),
                )
            except (OSError, subprocess.SubprocessError) as error:
                errors.append(str(error))
                continue
            if (
                completed.returncode == 0
                and temporary.is_file()
                and temporary.stat().st_size > 0
            ):
                os.replace(temporary, target)
                return
            detail = (completed.stderr or completed.stdout or "").strip()
            errors.append(
                detail.splitlines()[-1]
                if detail
                else f"退出码 {completed.returncode}"
            )
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
        label = "首" if normalized == "first" else "尾"
        detail = errors[-1] if errors else "ffmpeg 没有生成图片。"
        raise ApiError(f"从视频抽取{label}帧失败：{detail}", 500)
    finally:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass

def _find_watermark_font() -> Path | None:
    for candidate in WATERMARK_FONT_CANDIDATES:
        if candidate.is_file():
            return candidate
    return None

def _escape_ffmpeg_filter_path(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/").replace(":", r"\:").replace("'", r"\'")

def build_watermark_filter(
    font_path: Path,
    text_path: Path,
    position: str = "bottom_right",
) -> str:
    font = _escape_ffmpeg_filter_path(font_path)
    text = _escape_ffmpeg_filter_path(text_path)
    x_expr, y_expr = WATERMARK_POSITION_COORDS.get(
        str(position or "").strip().lower(),
        WATERMARK_POSITION_COORDS["bottom_right"],
    )
    return (
        f"drawtext=fontfile='{font}':textfile='{text}':"
        "fontcolor=0x9AA0A6@0.72:fontsize=32:"
        f"x={x_expr}:y={y_expr}:"
        "shadowcolor=black@0.40:shadowx=1:shadowy=1"
    )

def apply_watermark_to_file(
    output_path: Path,
    watermark: dict[str, Any],
    settings: dict[str, Any],
    *,
    find_ffmpeg: Any = None,
) -> tuple[bool, str]:
    if not watermark.get("applies"):
        return False, ""
    if not output_path.is_file() or output_path.stat().st_size <= 0:
        return False, "输出文件不存在或为空，水印未添加。"
    ffmpeg = (find_ffmpeg or _find_ffmpeg)(settings)
    if not ffmpeg:
        return False, "找不到 ffmpeg，水印未添加。"
    font = _find_watermark_font()
    if font is None:
        return False, "找不到可用字体，水印未添加。"

    token = secrets.token_hex(4)
    text_path = output_path.with_name(f".{output_path.stem}.watermark-{token}.txt")
    temporary = output_path.with_name(f"{output_path.stem}.watermark-{token}{output_path.suffix}")
    try:
        text_path.write_text(str(watermark.get("text") or "xin"), encoding="utf-8")
        filter_value = build_watermark_filter(font, text_path, watermark.get("position"))
        media_kind = str(watermark.get("media_kind") or "video")
        if media_kind == "image":
            command = [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(output_path),
                "-vf",
                filter_value,
                "-frames:v",
                "1",
                "-update",
                "1",
                str(temporary),
            ]
        else:
            command = [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(output_path),
                "-vf",
                filter_value,
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "copy",
            ]
            if output_path.suffix.lower() in {".mp4", ".mov"}:
                command.extend(["-movflags", "+faststart"])
            command.append(str(temporary))
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3600,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if completed.returncode != 0:
            detail = (completed.stderr or completed.stdout or "").strip()
            if len(detail) > 500:
                detail = detail[-500:]
            return False, f"ffmpeg 水印处理失败：{detail or f'退出码 {completed.returncode}'}"
        if not temporary.is_file() or temporary.stat().st_size <= 0:
            return False, "ffmpeg 未生成水印输出文件。"
        os.replace(temporary, output_path)
        return True, ""
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        return False, f"水印处理异常：{error}"
    finally:
        for path in (text_path, temporary):
            try:
                if path.is_file():
                    path.unlink()
            except OSError:
                pass

def probe_media_duration(
    source: Path,
    settings: dict[str, Any],
    *,
    find_ffprobe: Any = None,
    find_ffmpeg: Any = None,
) -> float | None:
    """Return the duration of a media file in seconds (None when unknown)."""
    ffmpeg = (find_ffmpeg or _find_ffmpeg)(settings)
    ffprobe = (find_ffprobe or _find_ffprobe)(settings, ffmpeg)
    if not ffprobe:
        return None
    command = [
        ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(source),
    ]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if completed.returncode == 0:
        try:
            value = float((completed.stdout or "").strip().splitlines()[0])
            if value > 0:
                return value
        except (ValueError, IndexError):
            pass
    timestamp = _last_video_frame_timestamp(ffprobe, source)
    return (timestamp + 1.0 / 24.0) if timestamp is not None else None


def _media_has_audio(ffprobe: str, source: Path) -> bool:
    command = [
        ffprobe,
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        str(source),
    ]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return completed.returncode == 0 and bool((completed.stdout or "").strip())


def split_video_chunks(
    source: Path,
    chunk_dir: Path,
    chunk_seconds: float,
    settings: dict[str, Any],
    *,
    find_ffmpeg: Any = None,
    find_ffprobe: Any = None,
    should_cancel: Any = None,
) -> list[Path]:
    """Losslessly split a video into fixed-length segments with ffmpeg."""
    ffmpeg = (find_ffmpeg or _find_ffmpeg)(settings)
    if not ffmpeg:
        raise ApiError("找不到 ffmpeg，无法对长视频自动分块。", 500)
    chunk_dir.mkdir(parents=True, exist_ok=True)
    for stale in chunk_dir.glob("chunk_*.mp4"):
        try:
            stale.unlink()
        except OSError:
            pass
    pattern = str(chunk_dir / "chunk_%04d.mp4")
    command = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-c",
        "copy",
        "-f",
        "segment",
        "-segment_time",
        f"{float(chunk_seconds):.3f}",
        "-reset_timestamps",
        "1",
        "-avoid_negative_ts",
        "make_zero",
        pattern,
    ]
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise ApiError(f"长视频分块失败：{error}", 500) from error
    stdout = stderr = ""
    try:
        while True:
            try:
                stdout, stderr = process.communicate(timeout=0.5)
                break
            except subprocess.TimeoutExpired:
                if callable(should_cancel) and should_cancel():
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.SubprocessError:
                        process.kill()
                    raise ApiError("长视频分块已取消。", 409)
                continue
    finally:
        if process.poll() is None:
            process.kill()
    if process.returncode != 0:
        detail = (stderr or stdout or "").strip()
        if len(detail) > 500:
            detail = detail[-500:]
        raise ApiError(f"长视频分块失败：{detail or f'退出码 {process.returncode}'}", 500)
    chunks = sorted(chunk_dir.glob("chunk_*.mp4"), key=lambda item: item.name)
    if not chunks:
        raise ApiError("长视频分块未生成任何分段文件。", 500)
    return chunks


def concat_video_chunks(
    chunks: list[Path],
    output_path: Path,
    settings: dict[str, Any],
    *,
    original_audio: Path | None = None,
    find_ffmpeg: Any = None,
    find_ffprobe: Any = None,
    should_cancel: Any = None,
    label: str = "超分分段",
) -> None:
    """Losslessly concatenate chunks, keeping the original audio track.

    Also used to assemble per-shot drama clips into one episode; ``label`` only
    affects error messages.
    """
    if not chunks:
        raise ApiError(f"没有可拼接的{label}。", 500)
    ffmpeg = (find_ffmpeg or _find_ffmpeg)(settings)
    if not ffmpeg:
        raise ApiError(f"找不到 ffmpeg，无法拼接{label}。", 500)
    ffprobe = (find_ffprobe or _find_ffprobe)(settings, ffmpeg)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = output_path.with_name(f".{output_path.stem}.{secrets.token_hex(4)}.concat{output_path.suffix}")
    list_path = output_path.with_name(f".{output_path.stem}.{secrets.token_hex(4)}.concat.txt")
    lines = []
    for chunk in chunks:
        escaped = str(chunk.resolve()).replace("\\", "/").replace("'", "'\\''")
        lines.append(f"file '{escaped}'")
    list_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    command = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(list_path),
    ]
    keep_original_audio = bool(
        original_audio
        and original_audio.is_file()
        and ffprobe
        and _media_has_audio(ffprobe, original_audio)
    )
    if keep_original_audio:
        command.extend(["-i", str(original_audio), "-map", "0:v:0", "-map", "1:a:0?"])
    else:
        command.extend(["-map", "0:v:0", "-map", "0:a:0?"])
    command.extend(["-c", "copy"])
    if output_path.suffix.lower() in {".mp4", ".mov"}:
        command.extend(["-movflags", "+faststart"])
    command.append(str(temporary))
    try:
        try:
            process = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise ApiError(f"{label}拼接异常：{error}", 500) from error
        stdout = stderr = ""
        while True:
            try:
                stdout, stderr = process.communicate(timeout=0.5)
                break
            except subprocess.TimeoutExpired:
                if callable(should_cancel) and should_cancel():
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.SubprocessError:
                        process.kill()
                    raise ApiError(f"{label}拼接已取消。", 409)
                continue
        if process.returncode != 0:
            detail = (stderr or stdout or "").strip()
            if len(detail) > 500:
                detail = detail[-500:]
            raise ApiError(f"{label}拼接失败：{detail or f'退出码 {process.returncode}'}", 500)
        if not temporary.is_file() or temporary.stat().st_size <= 0:
            raise ApiError(f"{label}拼接未生成输出文件。", 500)
        os.replace(temporary, output_path)
    except (OSError, subprocess.SubprocessError) as error:
        raise ApiError(f"{label}拼接异常：{error}", 500) from error
    finally:
        for path in (temporary, list_path):
            try:
                if path.is_file():
                    path.unlink()
            except OSError:
                pass


def color_match_image(out_path: Path, src_path: Path, mode: str = "reinhard") -> tuple[bool, str]:
    """Match an output image's per-channel mean/std to a reference image (Reinhard)."""
    mode = str(mode or "off").strip().lower()
    if mode not in {"reinhard", "mean"}:
        return False, "色彩匹配模式无效"
    if not out_path.is_file():
        return False, "输出图片不存在"
    if not src_path.is_file():
        return False, f"找不到参考图片：{src_path}"
    try:
        from PIL import Image, ImageStat
    except ImportError:
        return False, "缺少 Pillow 依赖，已跳过色彩匹配"
    temporary = out_path.with_name(f"{out_path.stem}.color{out_path.suffix}")
    try:
        resampling = getattr(Image, "Resampling", Image).LANCZOS
        with Image.open(out_path) as image:
            alpha = image.getchannel("A") if image.mode == "RGBA" else None
            out_rgb = image.convert("RGB")
            width, height = out_rgb.size
        with Image.open(src_path) as source:
            ref_rgb = source.convert("RGB").resize((width, height), resampling)
        out_stat = ImageStat.Stat(out_rgb)
        ref_stat = ImageStat.Stat(ref_rgb)
        bands = out_rgb.split()
        matched_bands = []
        for index, band in enumerate(bands):
            out_mean = float(out_stat.mean[index])
            out_std = max(1e-6, float(out_stat.stddev[index]))
            ref_mean = float(ref_stat.mean[index])
            ref_std = max(1e-6, float(ref_stat.stddev[index]))
            scale = ref_std / out_std
            lut = [
                max(0, min(255, int(round((value - out_mean) * scale + ref_mean))))
                for value in range(256)
            ]
            matched_bands.append(band.point(lut))
        matched = Image.merge("RGB", matched_bands)
        if alpha is not None:
            matched = matched.convert("RGBA")
            matched.putalpha(alpha)
        save_format = "PNG" if out_path.suffix.lower() == ".png" else None
        matched.save(temporary, format=save_format)
        os.replace(temporary, out_path)
        return True, ""
    except Exception as error:  # noqa: BLE001
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        return False, str(error)
