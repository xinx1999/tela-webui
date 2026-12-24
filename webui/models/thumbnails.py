"""Cached JPEG thumbnails for job outputs (``GET /api/thumb``).

Why not plain ``<video preload="metadata">`` in lists: every such element
spins up a video decoder and keeps GPU/CPU memory mapped, so a task list or
gallery with dozens of clips competes with renders for VRAM and RAM (the same
problem Tela-H3-Studio solved with a thumbnail cache).  This module renders a
small JPEG once and caches it on disk:

* images are resized with Pillow (already used by RefMod thumbnails),
* videos use the Windows Shell thumbnail provider (Media Foundation, no
  ffmpeg needed), with an ffmpeg fallback on other systems.

Callers pass a job output path; the cache key includes mtime and size so a
re-rendered or replaced output gets a fresh thumbnail automatically.
"""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from webui.base.core import ApiError, DATA_DIR

THUMB_CACHE_DIR = DATA_DIR / "thumb_cache"
MAX_CACHE_FILES = 1500
MAX_CACHE_AGE_DAYS = 7
CACHE_INDEX_NAME = "index.json"
IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".bmp"})
VIDEO_EXTS = frozenset({".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v"})
MIN_WIDTH = 96
MAX_WIDTH = 960

_LOCKS_GUARD = threading.Lock()
_KEY_LOCKS: dict[str, threading.Lock] = {}
_PRUNE_GUARD = threading.Lock()
_INDEX_GUARD = threading.Lock()
_LAST_PRUNE = 0.0


def _key_lock(key: str) -> threading.Lock:
    with _LOCKS_GUARD:
        if len(_KEY_LOCKS) > 1024:
            _KEY_LOCKS.clear()
        return _KEY_LOCKS.setdefault(key, threading.Lock())


def _clamp_width(width: Any) -> int:
    try:
        value = int(width)
    except (TypeError, ValueError):
        value = 360
    return max(MIN_WIDTH, min(MAX_WIDTH, value))


def _prune_cache_if_needed(cache_dir: Path) -> None:
    """Keep the cache bounded; oldest thumbnails are evicted first."""
    global _LAST_PRUNE
    now = time.monotonic()
    with _PRUNE_GUARD:
        if now - _LAST_PRUNE < 60.0:
            return
        _LAST_PRUNE = now
    try:
        files = [
            path
            for path in cache_dir.iterdir()
            if path.is_file() and path.suffix.lower() == ".jpg"
        ]
        if len(files) <= MAX_CACHE_FILES:
            return
        files.sort(key=lambda path: path.stat().st_mtime)
        remove_count = min(len(files), len(files) - MAX_CACHE_FILES + 200)
        for old in files[:remove_count]:
            try:
                old.unlink()
            except OSError:
                pass
    except OSError:
        pass


def _cache_index_path(cache_dir: Path) -> Path:
    return cache_dir / CACHE_INDEX_NAME


def _load_cache_index(cache_dir: Path) -> dict[str, str]:
    """Read the best-effort mapping of cache key -> source output path."""
    try:
        payload = json.loads(_cache_index_path(cache_dir).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(payload, dict):
        return {}
    return {
        str(key): str(source)
        for key, source in payload.items()
        if isinstance(key, str) and isinstance(source, str)
    }


def _write_cache_index(cache_dir: Path, index: dict[str, str]) -> None:
    target = _cache_index_path(cache_dir)
    temporary = target.with_name(
        f".{target.name}.{os.getpid()}.{threading.get_ident()}.tmp"
    )
    try:
        temporary.write_text(
            json.dumps(index, ensure_ascii=False, sort_keys=True), encoding="utf-8"
        )
        os.replace(temporary, target)
    except OSError:
        temporary.unlink(missing_ok=True)


def _note_cache_source(cache_dir: Path, key: str, source: Path) -> None:
    """Record which output a cached thumbnail belongs to; never raises."""
    try:
        resolved = str(source.resolve())
        with _INDEX_GUARD:
            index = _load_cache_index(cache_dir)
            if index.get(key) == resolved:
                return
            index[key] = resolved
            _write_cache_index(cache_dir, index)
    except Exception:
        pass


def cleanup_cache_on_startup(
    cache_dir: Path | None = None,
    *,
    max_age_days: int = MAX_CACHE_AGE_DAYS,
) -> dict[str, int]:
    """Remove expired or orphaned JPEG thumbnails at WebUI startup.

    A thumbnail is expired when its mtime is older than ``max_age_days``, or
    orphaned when its recorded source output no longer exists.  Entries created
    before the source index existed are kept until they expire, so a fresh
    cache is never discarded.  Never raises for I/O errors.
    """
    cache = Path(cache_dir) if cache_dir is not None else THUMB_CACHE_DIR
    result = {"removed": 0, "expired": 0, "orphans": 0}
    if not cache.is_dir():
        return result
    try:
        with _INDEX_GUARD:
            index = _load_cache_index(cache)
            cutoff = time.time() - max(0, max_age_days) * 86400
            live_keys: set[str] = set()
            for path in cache.iterdir():
                if not path.is_file() or path.suffix.lower() != ".jpg":
                    continue
                key = path.stem
                try:
                    stat = path.stat()
                except OSError:
                    continue
                if stat.st_mtime < cutoff:
                    reason = "expired"
                elif key in index and not Path(index[key]).exists():
                    reason = "orphans"
                else:
                    live_keys.add(key)
                    continue
                try:
                    path.unlink()
                except OSError:
                    live_keys.add(key)
                    continue
                result["removed"] += 1
                result[reason] += 1
            cleaned = {key: index[key] for key in live_keys if key in index}
            if cleaned != index:
                _write_cache_index(cache, cleaned)
    except OSError:
        pass
    return result


def _pillow_thumbnail(source: Path, temporary: Path, max_side: int) -> bool:
    try:
        from PIL import Image, ImageOps
    except Exception:
        return False
    try:
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image)
            if image.mode in ("RGBA", "LA") or (
                image.mode == "P" and "transparency" in image.info
            ):
                background = Image.new("RGB", image.size, (15, 23, 42))
                rgba = image.convert("RGBA")
                background.paste(rgba, mask=rgba.split()[-1])
                canvas = background
            else:
                canvas = image.convert("RGB")
            resampling = getattr(Image, "Resampling", Image).LANCZOS
            canvas.thumbnail((max_side, max_side), resampling)
            canvas.save(temporary, format="JPEG", quality=82, optimize=True)
        return temporary.is_file() and temporary.stat().st_size > 0
    except Exception:
        temporary.unlink(missing_ok=True)
        return False


def _find_ffmpeg() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg  # optional bundled binary

        executable = imageio_ffmpeg.get_ffmpeg_exe()
        if executable and Path(executable).is_file():
            return str(executable)
    except Exception:
        pass
    return ""


def _ffmpeg_thumbnail(source: Path, temporary: Path, max_side: int) -> bool:
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        return False
    filter_graph = f"scale='min({max_side},iw)':-2"
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    attempts = (["-ss", "0.1"], []) if source.suffix.lower() in VIDEO_EXTS else ([],)
    for seek in attempts:
        command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *seek]
        command += [
            "-i",
            str(source),
            "-frames:v",
            "1",
            "-vf",
            filter_graph,
            "-q:v",
            "4",
            str(temporary),
        ]
        try:
            completed = subprocess.run(
                command,
                capture_output=True,
                timeout=20,
                creationflags=creationflags,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if (
            completed.returncode == 0
            and temporary.is_file()
            and temporary.stat().st_size > 0
        ):
            return True
        temporary.unlink(missing_ok=True)
    return False


def _windows_shell_thumbnail(source: Path, temporary: Path, max_side: int) -> bool:
    """Extract the Explorer thumbnail of a video/image via IShellItemImageFactory.

    Uses only OS APIs (Shell + GDI) and Pillow for JPEG encoding, so it works
    on machines where ffmpeg.exe is absent.
    """
    if os.name != "nt":
        return False
    try:
        from ctypes import wintypes
        from PIL import Image
    except Exception:
        return False

    class GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", ctypes.c_uint32),
            ("Data2", ctypes.c_uint16),
            ("Data3", ctypes.c_uint16),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    class SIZE(ctypes.Structure):
        _fields_ = [("cx", ctypes.c_long), ("cy", ctypes.c_long)]

    class BITMAP(ctypes.Structure):
        _fields_ = [
            ("bmType", ctypes.c_long),
            ("bmWidth", ctypes.c_long),
            ("bmHeight", ctypes.c_long),
            ("bmWidthBytes", ctypes.c_long),
            ("bmPlanes", wintypes.WORD),
            ("bmBitsPixel", wintypes.WORD),
            ("bmBits", ctypes.c_void_p),
        ]

    class BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [
            ("biSize", wintypes.DWORD),
            ("biWidth", ctypes.c_long),
            ("biHeight", ctypes.c_long),
            ("biPlanes", wintypes.WORD),
            ("biBitCount", wintypes.WORD),
            ("biCompression", wintypes.DWORD),
            ("biSizeImage", wintypes.DWORD),
            ("biXPelsPerMeter", ctypes.c_long),
            ("biYPelsPerMeter", ctypes.c_long),
            ("biClrUsed", wintypes.DWORD),
            ("biClrImportant", wintypes.DWORD),
        ]

    class BITMAPINFO(ctypes.Structure):
        _fields_ = [
            ("bmiHeader", BITMAPINFOHEADER),
            ("bmiColors", wintypes.DWORD * 3),
        ]

    ole32 = ctypes.OleDLL("ole32")
    shell32 = ctypes.OleDLL("shell32")
    gdi32 = ctypes.windll.gdi32
    user32 = ctypes.windll.user32
    initialized = False
    ppv = ctypes.c_void_p()
    hbmp = wintypes.HBITMAP()
    hdc = None
    try:
        hr_init = ole32.CoInitializeEx(None, 2)  # COINIT_APARTMENTTHREADED
        initialized = (hr_init & 0xFFFFFFFF) in (0, 1)
        if (hr_init & 0xFFFFFFFF) not in (0, 1, 0x80010106):
            return False

        iid = uuid.UUID("{bcc18b79-ba16-442f-80c4-8a59c30c463b}")
        guid = GUID()
        guid.Data1, guid.Data2, guid.Data3 = iid.fields[0], iid.fields[1], iid.fields[2]
        for index, byte in enumerate(iid.bytes[8:]):
            guid.Data4[index] = byte

        shell32.SHCreateItemFromParsingName.argtypes = [
            ctypes.c_wchar_p,
            ctypes.c_void_p,
            ctypes.POINTER(GUID),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        shell32.SHCreateItemFromParsingName.restype = ctypes.c_long
        hr = shell32.SHCreateItemFromParsingName(
            str(source.resolve()), None, ctypes.byref(guid), ctypes.byref(ppv)
        )
        if hr != 0 or not ppv.value:
            return False
        vtable = ctypes.cast(
            ppv, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))
        ).contents
        get_image_type = ctypes.CFUNCTYPE(
            ctypes.c_long,
            ctypes.c_void_p,
            SIZE,
            ctypes.c_uint,
            ctypes.POINTER(wintypes.HBITMAP),
        )
        get_image = get_image_type(vtable[3])
        hr = get_image(ppv.value, SIZE(max_side, max_side), 0, ctypes.byref(hbmp))
        if hr != 0 or not hbmp.value:
            return False

        bitmap = BITMAP()
        gdi32.GetObjectW(hbmp, ctypes.sizeof(BITMAP), ctypes.byref(bitmap))
        width, height = int(bitmap.bmWidth), int(bitmap.bmHeight)
        if width <= 0 or height <= 0:
            return False
        hdc = user32.GetDC(0)
        if not hdc:
            return False
        info = BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        info.bmiHeader.biWidth = width
        info.bmiHeader.biHeight = -height  # top-down rows
        info.bmiHeader.biPlanes = 1
        info.bmiHeader.biBitCount = 32
        info.bmiHeader.biCompression = 0  # BI_RGB
        buffer = ctypes.create_string_buffer(width * height * 4)
        if not gdi32.GetDIBits(hdc, hbmp, 0, height, buffer, ctypes.byref(info), 0):
            return False
        image = Image.frombuffer(
            "RGBA", (width, height), buffer, "raw", "BGRA", 0, 1
        ).convert("RGB")
        image.save(temporary, format="JPEG", quality=82, optimize=True)
        return temporary.is_file() and temporary.stat().st_size > 0
    except Exception:
        temporary.unlink(missing_ok=True)
        return False
    finally:
        try:
            if hdc:
                user32.ReleaseDC(0, hdc)
        except Exception:
            pass
        try:
            if hbmp.value:
                gdi32.DeleteObject(hbmp)
        except Exception:
            pass
        try:
            if ppv.value:
                vtable = ctypes.cast(
                    ppv, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))
                ).contents
                release = ctypes.CFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtable[2])
                release(ppv.value)
        except Exception:
            pass
        try:
            if initialized:
                ole32.CoUninitialize()
        except Exception:
            pass


def generate_thumbnail(source: Path, destination: Path, max_side: int) -> bool:
    """Generate a JPEG thumbnail for an image or video; never raises for I/O."""
    extension = source.suffix.lower()
    if extension not in IMAGE_EXTS and extension not in VIDEO_EXTS:
        return False
    temporary = destination.with_name(
        f".{destination.stem}.{os.getpid()}.{threading.get_ident()}.tmp.jpg"
    )
    try:
        ok = False
        if extension in IMAGE_EXTS:
            ok = _pillow_thumbnail(source, temporary, max_side)
        if not ok and os.name == "nt":
            ok = _windows_shell_thumbnail(source, temporary, max_side)
        if not ok:
            ok = _ffmpeg_thumbnail(source, temporary, max_side)
        if ok and temporary.is_file() and temporary.stat().st_size > 0:
            os.replace(temporary, destination)
            return True
        return False
    except Exception:
        return False
    finally:
        temporary.unlink(missing_ok=True)


def thumbnail_for(
    source: Path, width: Any = 360, *, cache_dir: Path | None = None
) -> Path:
    """Return the cached JPEG thumbnail path for a job output file."""
    path = Path(source)
    if not path.is_file():
        raise ApiError("任务暂无可用输出。", 404)
    if path.suffix.lower() not in IMAGE_EXTS and path.suffix.lower() not in VIDEO_EXTS:
        raise ApiError("该任务输出类型不支持缩略图。", 404)
    resolved_width = _clamp_width(width)
    cache = Path(cache_dir) if cache_dir is not None else THUMB_CACHE_DIR
    try:
        cache.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise ApiError(f"无法创建缩略图缓存目录：{error}", 500) from error
    try:
        stat = path.stat()
    except OSError as error:
        raise ApiError("任务输出已不可用。", 404) from error
    seed = (
        f"{path.resolve()}|{stat.st_mtime_ns}|{stat.st_size}|{resolved_width}"
    )
    key = hashlib.sha1(seed.encode("utf-8", "replace")).hexdigest()[:24]
    target = cache / f"{key}.jpg"
    if target.is_file() and target.stat().st_size > 0:
        _note_cache_source(cache, key, path)
        return target
    with _key_lock(key):
        if target.is_file() and target.stat().st_size > 0:
            _note_cache_source(cache, key, path)
            return target
        if not generate_thumbnail(path, target, resolved_width):
            raise ApiError("无法生成缩略图。", 404)
        _prune_cache_if_needed(cache)
    _note_cache_source(cache, key, path)
    return target
