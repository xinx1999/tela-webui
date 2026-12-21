from __future__ import annotations

import argparse
import json
import math
import mimetypes
import os
import queue
import re
import secrets
import shlex
import shutil
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

try:
    from .model_files import (
        checkpoint_mode_check,
        compute_model_readiness,
        inspect_model_entry,
    )
    from .model_downloads import ModelDownloadManager
    from .engine_upgrade import check_latest, compare, start_upgrade, status as upgrade_status
    from . import tela_pull
    from .tela_caps import (
        derive_capabilities,
        probe_tela_capabilities,
        supports_flag,
    )
    from .tela_hud import TelaHudParser, is_placeholder_frame, split_hud_row
    from .tela_runtime import prepare_tela_command
except ImportError:
    from model_files import (
        checkpoint_mode_check,
        compute_model_readiness,
        inspect_model_entry,
    )
    from model_downloads import ModelDownloadManager
    from engine_upgrade import check_latest, compare, start_upgrade, status as upgrade_status
    import tela_pull
    from tela_caps import (
        derive_capabilities,
        probe_tela_capabilities,
        supports_flag,
    )
    from tela_hud import TelaHudParser, is_placeholder_frame, split_hud_row
    from tela_runtime import prepare_tela_command


WEBUI_DIR = Path(__file__).resolve().parent
APP_ROOT = WEBUI_DIR.parent
STATIC_DIR = WEBUI_DIR / "static"
DATA_DIR = WEBUI_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
SETTINGS_FILE = DATA_DIR / "settings.json"
JOBS_FILE = DATA_DIR / "jobs.json"
DRAMA_PROJECTS_DIR = DATA_DIR / "drama_projects"
DRAMA_SERIES_DIR = DATA_DIR / "drama_series"

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8790
MAX_JSON_BYTES = 2 * 1024 * 1024
MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
DEFAULT_AI_BASE_URL = "http://127.0.0.1:3425/v1"
DEFAULT_AI_MODEL = "opencode-zen-free/deepseek-v4.1-flash-free"

WATERMARK_FONT_CANDIDATES = (
    Path("C:/Windows/Fonts/msyh.ttc"),
    Path("C:/Windows/Fonts/simhei.ttf"),
    Path("C:/Windows/Fonts/arial.ttf"),
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    Path("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"),
)
PROMPT_PLACEHOLDER_RE = re.compile(r"【[^】\n]{1,160}】")

ALLOWED_EXTENSIONS = {
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".webp": "image",
    ".bmp": "image",
    ".mp4": "video",
    ".mov": "video",
    ".webm": "video",
    ".mkv": "video",
    ".wav": "audio",
    ".mp3": "audio",
    ".flac": "audio",
    ".ogg": "audio",
    ".m4a": "audio",
}

SAMPLERS = [
    "lcm",
    "euler",
    "piflow",
    "res_multistep",
    "res_2s",
    "er_sde",
    "euler_ancestral",
    "dpmpp_2m",
    "dpmpp_2m_sde",
    "dpmpp_3m_sde",
]

MODEL_DIRECTORIES = {
    "checkpoints": ("diffusion_models", "checkpoints", "unet"),
    "loras": ("loras",),
    "text_encoders": ("text_encoders", "text_encoder", "clip"),
    "vaes": ("vae",),
    "upscalers": ("upscale_models", "video_upscale_models", "upscalers"),
    "latent_upscalers": ("latent_upscale_models",),
    "controlnet": ("model_patches",),
}

MODEL_FILE_EXTENSIONS = {".safetensors", ".pth", ".pt", ".gguf"}

UPSCALER_DIRECTORIES = (
    "upscale_models",
    "video_upscale_models",
    "upscalers",
    # Tela also accepts standalone RelayVSR/SeedVR2 files from this folder.
    "diffusion_models",
)
LATENT_UPSCALER_DIRECTORIES = ("latent_upscale_models",)
UPSCALER_ALIASES = {
    "relayvsr",
    "relayvsr-x2",
    "relayvsr-x4",
    "seedvr2",
    "seedvr2-3b",
    "seedvr2-7b",
}
UPSCALER_MODIFIER_KEYS = (
    "tile-overlap",
    "color-fix",
    "interval",
    "overlap",
    "detail",
    "quant",
    "noise",
    "batch",
    "tile",
    "seed",
    "vae",
)


def _upscaler_family(value: str) -> str:
    lowered = str(value or "").lower()
    if "seedvr2" in lowered:
        return "seedvr2"
    if "relayvsr" in lowered:
        return "relayvsr"
    return "custom"
REFMOD_RETENTION_PRESETS = {
    "fully_preserved": 1.0,
    "partially_preserved": 0.7,
    "attribute_transfer": 0.4,
    "weak_reference": 0.15,
}
UPSCALE_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
UPSCALE_VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv"}
REFMOD_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

ANSI_RE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))")


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def read_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return fallback


def write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporary, path)


def strip_ansi(value: str) -> str:
    return ANSI_RE.sub("", value).replace("\r", "")


def json_dumps(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


BUDGET_RE = re.compile(r"^\d+(?:\.\d+)?(gb|mb)$", re.IGNORECASE)

AI_WORKFLOW_LABELS = {
    "text": "文生视频",
    "frames": "首尾帧",
    "character": "视频换人",
    "reference": "参考生视频",
    "storyboard": "短剧分镜 / 故事板",
    "extend": "视频续写",
    "dub": "配音重制",
    "edit": "局部重绘",
    "image": "图片创作",
}

CHARACTER_SWAP_RECOMMENDED_MEGAPIXELS = 0.57
H3_REF2VA_SWAP_GUIDE_SIZE = "0.23mp"
H3_REF2VA_SWAP_IMAGE_SIZE = "0.92mp"
H3_REF2VA_SWAP_LORA = "pika_h3_flex_ref2va_v1_bf16.safetensors"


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


def _validate_budget(value: str) -> bool:
    if value == "auto":
        return True
    return bool(BUDGET_RE.match(value.strip()))


def browse_paths(
    raw_path: str,
    kind: str = "directory",
    extensions: list[str] | None = None,
) -> dict[str, Any]:
    """列出本机目录（可选文件），供设置弹窗中的路径选择器使用。"""
    if kind not in {"directory", "file"}:
        raise ApiError("不支持的路径类型。")

    requested = str(raw_path or "").strip()
    if requested in {"", "@drives"}:
        if os.name == "nt":
            roots = [
                {"name": f"{letter}:\\", "path": f"{letter}:\\", "kind": "directory"}
                for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                if os.path.exists(f"{letter}:\\")
            ]
        else:
            roots = [{"name": "/", "path": "/", "kind": "directory"}]
        return {"current": "", "parent": "", "entries": roots, "kind": kind}

    expanded = os.path.abspath(os.path.expanduser(os.path.expandvars(requested)))
    target = Path(expanded)
    if target.is_file():
        target = target.parent
    if not target.exists():
        raise ApiError(f"路径不存在：{requested}")
    if not target.is_dir():
        raise ApiError(f"不是有效目录：{requested}")

    resolved = target.resolve()
    allowed = None
    if kind == "file" and extensions:
        allowed = {
            str(item).lower() for item in extensions if str(item).startswith(".")
        }

    folders: list[dict[str, str]] = []
    files: list[dict[str, str]] = []
    try:
        children = list(resolved.iterdir())
    except OSError as error:
        raise ApiError(f"无法读取目录：{error}") from error
    for child in children:
        try:
            is_dir = child.is_dir()
        except OSError:
            continue
        if is_dir:
            folders.append(
                {"name": child.name, "path": str(child), "kind": "directory"}
            )
            continue
        if kind != "file":
            continue
        try:
            is_file = child.is_file()
        except OSError:
            continue
        if not is_file:
            continue
        if allowed is not None and child.suffix.lower() not in allowed:
            continue
        files.append({"name": child.name, "path": str(child), "kind": "file"})

    def sort_key(item: dict[str, str]) -> str:
        return item["name"].casefold()

    folders.sort(key=sort_key)
    files.sort(key=sort_key)
    parent = resolved.parent if resolved.parent != resolved else None
    return {
        "current": str(resolved),
        "parent": str(parent) if parent else "",
        "entries": [*folders, *files],
        "kind": kind,
    }


class SettingsStore:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.values = self._defaults()
        loaded = read_json(SETTINGS_FILE, {})
        if isinstance(loaded, dict):
            for key in self.values:
                if key in loaded and isinstance(loaded[key], type(self.values[key])):
                    self.values[key] = loaded[key]
        # 旧配置里的空字符串代表 auto，会重新踩到解码阶段 headroom 归零的问题；
        # 迁移到按物理内存计算出的默认档位。用户显式填 "auto" 时保持不动。
        if not self.values.get("ram_budget"):
            self.values["ram_budget"] = self._default_ram_budget()

    @staticmethod
    def _default_tela() -> str:
        bundled = APP_ROOT / "bin" / "tela.exe"
        if bundled.is_file():
            return str(bundled)
        found = shutil_which("tela")
        return found or str(bundled)

    @staticmethod
    def _default_ram_budget() -> str:
        """给 Tela 的内存预算留出系统余量。

        ``--ram-budget`` 是 Tela 允许使用的 host RAM 上限，不是"越大越好"：
        Tela 会按这个上限的 12.5% 预留 headroom，上限设成物理内存满值时，
        解码前进程 RSS 很容易顶满预算，可用余量反而小于预留量而失败。
        桌面系统要留出 OS/浏览器余量；16 GiB 机器默认给 8gb 更稳，低内存机器再配合 spill-dir。
        """
        total_gb = 0.0
        try:
            if os.name == "nt":
                import ctypes

                class _MemoryStatus(ctypes.Structure):
                    _fields_ = [
                        ("dwLength", ctypes.c_ulong),
                        ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong),
                        ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong),
                        ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong),
                        ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                    ]

                status = _MemoryStatus()
                status.dwLength = ctypes.sizeof(_MemoryStatus)
                ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
                total_gb = status.ullTotalPhys / (1024 ** 3)
            else:
                pages = os.sysconf("SC_PHYS_PAGES")
                page_size = os.sysconf("SC_PAGE_SIZE")
                total_gb = float(pages * page_size) / (1024 ** 3)
        except (AttributeError, OSError, TypeError, ValueError):
            return ""
        # (物理内存上限, 给 Tela 的预算)。预算明显低于物理内存，留出 OS 余量。
        # 16 GiB 桌面机默认 8gb，给系统/浏览器留足空间，避免 decode 阶段 headroom 归零。
        for limit_gb, budget_gb in (
            (4.5, 3),
            (8.5, 6),
            (16.5, 8),
            (24.5, 16),
            (34.0, 24),
            (68.0, 48),
        ):
            if total_gb <= limit_gb:
                return f"{budget_gb}gb"
        return "64gb"

    def _defaults(self) -> dict[str, Any]:
        models_dir = os.environ.get("TELA_MODELS")
        if not models_dir:
            models_dir = str(Path.home() / ".tela" / "models")
        return {
            "tela_path": self._default_tela(),
            "models_dir": os.path.abspath(os.path.expanduser(models_dir)),
            "output_dir": str(DATA_DIR / "outputs"),
            "offline": os.environ.get("TELA_OFFLINE", "") == "1",
            "device": os.environ.get("TELA_DEVICE", "0"),
            "vram_budget": os.environ.get("TELA_VRAM_BUDGET", ""),
            "ram_budget": os.environ.get("TELA_RAM_BUDGET") or self._default_ram_budget(),
            "spill_dir": "",
            "ai_base_url": os.environ.get("TELA_AI_BASE_URL", DEFAULT_AI_BASE_URL),
            "ai_api_key": os.environ.get("TELA_AI_API_KEY", ""),
            "ai_model": os.environ.get("TELA_AI_MODEL", DEFAULT_AI_MODEL),
        }

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            value = dict(self.values)
        tela = Path(value["tela_path"])
        models = Path(value["models_dir"])
        output = Path(value["output_dir"])
        value["tela_exists"] = tela.is_file()
        value["models_exists"] = models.is_dir()
        value["output_exists"] = output.is_dir()
        return value

    def update(self, incoming: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            candidate = dict(self.values)
            if "tela_path" in incoming:
                candidate["tela_path"] = str(incoming["tela_path"]).strip()
            if "models_dir" in incoming:
                candidate["models_dir"] = str(incoming["models_dir"]).strip()
            if "output_dir" in incoming:
                candidate["output_dir"] = str(incoming["output_dir"]).strip()
            if "offline" in incoming:
                candidate["offline"] = bool(incoming["offline"])
            if "device" in incoming:
                candidate["device"] = str(incoming["device"]).strip()
            if "vram_budget" in incoming:
                candidate["vram_budget"] = str(incoming["vram_budget"]).strip()
            if "ram_budget" in incoming:
                candidate["ram_budget"] = str(incoming["ram_budget"]).strip()
            if "spill_dir" in incoming:
                candidate["spill_dir"] = str(incoming["spill_dir"]).strip()

            if candidate["device"] not in ("", "auto"):
                try:
                    device_index = int(candidate["device"])
                except ValueError as error:
                    raise ApiError("显卡编号必须为整数。") from error
                if device_index < 0:
                    raise ApiError("显卡编号不能为负数。")
                candidate["device"] = str(device_index)

            for key, label, validate in (
                ("vram_budget", "显存预算", _validate_budget),
                ("ram_budget", "内存预算", _validate_budget),
            ):
                value = candidate[key]
                if not value or value == "auto":
                    continue
                if not validate(value):
                    raise ApiError(f"{label}格式无效，请使用 3gb / 8gb / 12345mb 等格式。")

            if candidate["spill_dir"]:
                spill = self._resolve(candidate["spill_dir"])
                if not spill:
                    raise ApiError("溢出目录路径无效。")
                try:
                    spill.mkdir(parents=True, exist_ok=True)
                except OSError as error:
                    raise ApiError(f"无法创建溢出目录：{error}") from error
                candidate["spill_dir"] = str(spill)

            tela = self._resolve(candidate["tela_path"])
            if not tela or not tela.is_file():
                raise ApiError("找不到 Tela 可执行文件，请检查路径。")
            candidate["tela_path"] = str(tela)

            models = self._resolve(candidate["models_dir"])
            if not models:
                raise ApiError("模型根目录不能为空。")
            try:
                models.mkdir(parents=True, exist_ok=True)
            except OSError as error:
                raise ApiError(f"无法创建模型目录：{error}") from error
            candidate["models_dir"] = str(models)

            output = self._resolve(candidate["output_dir"])
            if not output:
                raise ApiError("输出目录不能为空。")
            try:
                output.mkdir(parents=True, exist_ok=True)
            except OSError as error:
                raise ApiError(f"无法创建输出目录：{error}") from error
            candidate["output_dir"] = str(output)

            self.values = candidate
            write_json_atomic(SETTINGS_FILE, self.values)
            return self.snapshot()

    @staticmethod
    def _normalize_ai_base_url(value: Any) -> str:
        text = str(value or "").strip()
        if not text:
            return ""
        if "://" not in text:
            text = f"http://{text}"
        parsed = urllib.parse.urlsplit(text)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ApiError("AI 接口地址无效，请填写 http:// 或 https:// 开头的完整地址。")
        return text.rstrip("/")

    @staticmethod
    def _normalize_ai_model(value: Any) -> str:
        text = str(value or "").strip()
        if len(text) > 200:
            raise ApiError("AI 模型名称过长（最多 200 字）。")
        return text

    def update_ai(self, incoming: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            candidate = dict(self.values)
            if "ai_base_url" in incoming:
                candidate["ai_base_url"] = self._normalize_ai_base_url(
                    incoming.get("ai_base_url")
                )
            if "ai_api_key" in incoming:
                api_key = str(incoming.get("ai_api_key") or "").strip()
                if len(api_key) > 1000:
                    raise ApiError("AI API Key 过长。")
                candidate["ai_api_key"] = api_key
            if "ai_model" in incoming:
                candidate["ai_model"] = self._normalize_ai_model(
                    incoming.get("ai_model")
                )
            self.values = candidate
            write_json_atomic(SETTINGS_FILE, self.values)
            return self.snapshot()

    @staticmethod
    def _resolve(value: str) -> Path | None:
        if not value:
            return None
        try:
            return Path(os.path.abspath(os.path.expanduser(value)))
        except (OSError, ValueError):
            return None


def _ai_settings_from_payload(
    payload: dict[str, Any],
    fallback: dict[str, Any] | None = None,
) -> dict[str, Any]:
    fallback = fallback or {}

    def pick(*names: str, default: Any = "") -> Any:
        for name in names:
            if name in payload:
                return payload[name]
            if name in fallback:
                return fallback[name]
        return default

    return {
        "ai_base_url": SettingsStore._normalize_ai_base_url(
            pick("ai_base_url", "base_url")
        ),
        "ai_api_key": str(pick("ai_api_key", "api_key") or "").strip(),
        "ai_model": SettingsStore._normalize_ai_model(
            pick("ai_model", "model")
        ),
    }


def _ai_chat_endpoint(base_url: str) -> str:
    cleaned = str(base_url or "").strip().rstrip("/")
    if cleaned.endswith("/chat/completions"):
        return cleaned
    return f"{cleaned}/chat/completions"


def _ai_models_endpoint(base_url: str) -> str:
    cleaned = str(base_url or "").strip().rstrip("/")
    if cleaned.endswith("/chat/completions"):
        cleaned = cleaned[: -len("/chat/completions")]
    return f"{cleaned}/models"


def _ai_http_error_detail(error: urllib.error.HTTPError) -> str:
    try:
        raw = error.read()
    except OSError:
        raw = b""
    text = ""
    if raw:
        try:
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            detail = parsed.get("error")
            if isinstance(detail, dict):
                text = str(detail.get("message") or detail.get("code") or "")
            elif detail:
                text = str(detail)
            if not text:
                text = str(parsed.get("message") or "")
        if not text:
            text = raw.decode("utf-8", errors="replace")
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > 600:
        text = text[:600] + "…"
    return text or "接口未返回错误详情"


def _extract_ai_message(payload: dict[str, Any]) -> str:
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return ""
    first = choices[0] if isinstance(choices[0], dict) else {}
    message = first.get("message") if isinstance(first.get("message"), dict) else {}
    content = message.get("content")
    if content is None:
        content = first.get("text")
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict):
                parts.append(str(item.get("text") or item.get("content") or ""))
            else:
                parts.append(str(item))
        content = "".join(parts)
    return str(content or "").strip()


def _extract_ai_models(payload: dict[str, Any]) -> list[dict[str, str]]:
    raw = payload.get("data")
    if isinstance(raw, dict):
        raw = raw.get("models")
    if not isinstance(raw, list):
        raw = payload.get("models")
    if not isinstance(raw, list):
        return []

    models: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, str):
            model_id = item.strip()
            owned_by = ""
        elif isinstance(item, dict):
            model_id = str(
                item.get("id") or item.get("name") or item.get("model") or ""
            ).strip()
            owned_by = str(item.get("owned_by") or item.get("owner") or "").strip()
        else:
            continue
        if not model_id or model_id in seen:
            continue
        seen.add(model_id)
        models.append({"id": model_id, "owned_by": owned_by})
    models.sort(key=lambda item: item["id"].lower())
    return models


def call_ai_chat(
    settings: dict[str, Any],
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.6,
    max_tokens: int = 1800,
    timeout: int = 120,
) -> tuple[str, dict[str, Any], str]:
    base_url = str(settings.get("ai_base_url") or "").strip()
    model = str(settings.get("ai_model") or "").strip()
    api_key = str(settings.get("ai_api_key") or "").strip()
    if not base_url:
        raise ApiError("尚未配置 AI 接口地址，请先在顶栏「AI 模型」中填写。", 409)
    if not model:
        raise ApiError("尚未配置 AI 模型名称，请先在顶栏「AI 模型」中填写。", 409)

    request_body: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": max(0.0, min(float(temperature), 2.0)),
        "stream": False,
    }
    if max_tokens > 0:
        request_body["max_tokens"] = int(max_tokens)
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Tela-WebUI/1.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    endpoint = _ai_chat_endpoint(base_url)
    request = urllib.request.Request(
        endpoint,
        data=json_dumps(request_body),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        detail = _ai_http_error_detail(error)
        raise ApiError(f"AI 接口返回 HTTP {error.code}：{detail}", 502) from error
    except urllib.error.URLError as error:
        reason = getattr(error, "reason", error)
        raise ApiError(f"无法连接 AI 接口：{reason}", 502) from error
    except (TimeoutError, OSError) as error:
        raise ApiError(f"AI 接口请求失败：{error}", 502) from error

    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise ApiError("AI 接口返回的不是有效 JSON。", 502) from error
    if not isinstance(parsed, dict):
        raise ApiError("AI 接口返回格式无效。", 502)
    usage = parsed.get("usage") if isinstance(parsed.get("usage"), dict) else {}
    choices = parsed.get("choices")
    first = choices[0] if isinstance(choices, list) and choices else {}
    finish_reason = str(
        first.get("finish_reason") if isinstance(first, dict) else ""
    ).strip()
    return _extract_ai_message(parsed), usage, finish_reason


def fetch_ai_models(
    settings: dict[str, Any],
    *,
    timeout: int = 30,
) -> list[dict[str, str]]:
    base_url = str(settings.get("ai_base_url") or "").strip()
    api_key = str(settings.get("ai_api_key") or "").strip()
    if not base_url:
        raise ApiError("尚未配置 AI 接口地址，请先在顶栏「AI 模型」中填写。", 409)

    headers = {
        "Accept": "application/json",
        "User-Agent": "Tela-WebUI/1.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    endpoint = _ai_models_endpoint(base_url)
    request = urllib.request.Request(endpoint, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        detail = _ai_http_error_detail(error)
        raise ApiError(f"模型列表接口返回 HTTP {error.code}：{detail}", 502) from error
    except urllib.error.URLError as error:
        reason = getattr(error, "reason", error)
        raise ApiError(f"无法连接 AI 接口：{reason}", 502) from error
    except (TimeoutError, OSError) as error:
        raise ApiError(f"读取模型列表失败：{error}", 502) from error

    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise ApiError("模型列表接口返回的不是有效 JSON。", 502) from error
    if not isinstance(parsed, dict):
        raise ApiError("模型列表接口返回格式无效。", 502)
    return _extract_ai_models(parsed)


def clean_ai_prompt(value: Any) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if text.startswith("```"):
        lines = text.split("\n")
        if lines and lines[0].strip().startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    for prefix in (
        "优化后的提示词：",
        "优化后的提示词:",
        "生成的提示词：",
        "生成的提示词:",
        "提示词：",
        "提示词:",
        "Prompt:",
        "prompt:",
    ):
        if text.startswith(prefix):
            text = text[len(prefix) :].lstrip(" \n：:")
            break
    quote_pairs = {'"': '"', "'": "'", "“": "”", "‘": "’"}
    if len(text) >= 2 and quote_pairs.get(text[0]) == text[-1]:
        text = text[1:-1].strip()
    text = re.sub(r"\n{4,}", "\n\n\n", text)
    return text.strip()


_CJK_PATTERN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
_AI_DIALOGUE_TAG_PATTERN = re.compile(
    r"<d(?:\s[^>]*)?>[\s\S]*?</d>",
    re.IGNORECASE,
)
_AI_SEGMENT_COUNT_WORDS = {
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
    "十": 10,
}
H3_PROMPT_MAX_CHARS = 7000
H3_BASIC_SECTIONS = (
    "integrated_multimodal_description",
    "overall_soundscape",
    "non_diegetic_music",
)
H3_REFERENCE_SECTIONS = (
    "subject_definitions",
    "summary",
    "retention_analysis",
    "detailed_description",
    "overall_soundscape",
    "non_diegetic_music",
)
H3_RETENTION_KEYWORDS = frozenset(
    {
        "fully_preserved",
        "partially_preserved",
        "attribute_transfer",
        "weak_reference",
    }
)
_AI_H3_SECTION_HEADER_PATTERN = re.compile(
    r"^[ \t]*("
    r"subject_definitions|summary|retention_analysis|detailed_description|"
    r"integrated_multimodal_description|overall_soundscape|non_diegetic_music"
    r")[ \t]*[:：][ \t]*",
    re.MULTILINE,
)
_AI_VALID_SEPARATOR_PATTERN = re.compile(r"(?<=\s)\|\|(?=\s)")
_AI_BARE_SEPARATOR_PATTERN = re.compile(r"(?<!\s)\|\||\|\|(?!\s)")
_AI_RETENTION_TOKEN_PATTERN = re.compile(
    r"\b(?:fully|partially|attribute|weak)_[a-z][a-z_]*\b",
    re.IGNORECASE,
)
_AI_SHOT_MARKER_PATTERN = re.compile(r"\[(Shot|Segment)\s+(\d+)\]")
_AI_AT_TIMESTAMP_PATTERN = re.compile(
    r"At\s+(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?",
    re.IGNORECASE,
)
_AI_RANGE_TIMESTAMP_PATTERN = re.compile(
    r"(?<!\d)(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\s*"
    r"(?:-|–|—|~|to)\s*"
    r"(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?",
    re.IGNORECASE,
)
_AI_SEGMENT_INSTRUCTION_PATTERN = re.compile(
    r"分镜|分段|多段|多镜头|分成.{0,4}镜头|故事板|"
    r"\b(?:storyboard|segments?|multiple shots|multi[- ]shot|shot list)\b",
    re.IGNORECASE,
)


def split_ai_prompt_beats(value: Any) -> list[str]:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
    return [
        part.strip()
        for part in _AI_VALID_SEPARATOR_PATTERN.split(text)
        if part.strip()
    ]


def ai_prompt_segment_count(value: Any) -> int:
    return max(1, len(split_ai_prompt_beats(value)))


def has_bare_ai_prompt_separator(value: Any) -> bool:
    return bool(_AI_BARE_SEPARATOR_PATTERN.search(str(value or "")))


def parse_ai_prompt_sections(beat: str) -> list[tuple[str, str]]:
    text = str(beat or "").replace("\r\n", "\n").replace("\r", "\n")
    matches = list(_AI_H3_SECTION_HEADER_PATTERN.finditer(text))
    sections: list[tuple[str, str]] = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        sections.append((match.group(1), text[match.end() : end].strip()))
    return sections


def ai_prompt_section_names(value: Any) -> list[str]:
    names: list[str] = []
    for beat in split_ai_prompt_beats(value) or [str(value or "")]:
        names.extend(name for name, _ in parse_ai_prompt_sections(beat))
    return names


def ai_prompt_schema(value: Any) -> tuple[str, ...] | None:
    beats = split_ai_prompt_beats(value) or [str(value or "").strip()]
    schemas: list[tuple[str, ...]] = []
    for beat in beats:
        names = tuple(name for name, _ in parse_ai_prompt_sections(beat))
        if names:
            schemas.append(names)
    if not schemas:
        return None
    if schemas[0] in (H3_BASIC_SECTIONS, H3_REFERENCE_SECTIONS) and all(
        schema == schemas[0] for schema in schemas
    ):
        return schemas[0]
    return None


def requested_ai_segment_count(value: Any) -> int | None:
    text = str(value or "").strip()
    if not text:
        return None
    match = re.search(
        r"(?:分成|分为|拆成|拆为|划分成|划为|切成|切为)\s*"
        r"([0-9]+|[一二两三四五六七八九十]+)\s*"
        r"(?:个|段|镜|镜头|部分)",
        text,
    )
    if not match:
        match = re.search(
            r"([0-9]+)\s*(?:shots?|segments?|parts?)",
            text,
            re.IGNORECASE,
        )
    if not match:
        return None
    raw = match.group(1)
    if raw.isdigit():
        count = int(raw)
    else:
        count = _AI_SEGMENT_COUNT_WORDS.get(raw, 0)
    return count if 1 < count <= 20 else None


def ai_generate_allows_segments(value: Any) -> bool:
    text = str(value or "").strip()
    return bool(requested_ai_segment_count(text)) or bool(
        _AI_SEGMENT_INSTRUCTION_PATTERN.search(text)
    )


def ai_output_language_ok(value: Any, language: str) -> bool:
    text = str(value or "")
    if not text.strip():
        return True
    visible = _AI_DIALOGUE_TAG_PATTERN.sub("", text)
    if language == "en":
        return not _CJK_PATTERN.search(visible)
    return bool(_CJK_PATTERN.search(visible))


def ai_prompt_invalid_retention_words(value: Any) -> list[str]:
    text = str(value or "")
    invalid = {
        match.group(0).lower()
        for match in _AI_RETENTION_TOKEN_PATTERN.finditer(text)
        if match.group(0).lower() not in H3_RETENTION_KEYWORDS
    }
    return sorted(invalid)


def _parse_ai_timestamp(
    minutes: str,
    seconds: str,
    fraction: str | None,
) -> float | None:
    try:
        minute_value = int(minutes)
        second_value = int(seconds)
    except (TypeError, ValueError):
        return None
    if minute_value > 59 or second_value > 59:
        return None
    fraction_text = str(fraction or "0")
    milliseconds = int(fraction_text.ljust(3, "0")[:3])
    return minute_value * 60 + second_value + milliseconds / 1000.0


def _ai_timeline_issues(text: str) -> list[str]:
    issues: list[str] = []
    depths: list[int] = []
    depth = 0
    for character in text:
        depths.append(depth)
        if character in "(（":
            depth += 1
        elif character in ")）":
            depth = max(0, depth - 1)
    markers = [
        match
        for match in _AI_SHOT_MARKER_PATTERN.finditer(text)
        if depths[match.start()] == 0
    ]
    grouped: dict[str, list[re.Match[str]]] = {}
    for match in markers:
        grouped.setdefault(match.group(1), []).append(match)
    for kind, group in grouped.items():
        label = "Shot" if kind.lower() == "shot" else "Segment"
        numbers = [int(match.group(2)) for match in group]
        if len(set(numbers)) != len(numbers):
            issues.append(f"[{label} N] 编号重复")
        elif numbers != list(range(1, len(numbers) + 1)):
            issues.append(f"[{label} N] 编号必须从 1 开始连续递增")
        timestamps: list[tuple[int, float]] = []
        for index, match in enumerate(group):
            end = (
                group[index + 1].start()
                if index + 1 < len(group)
                else len(text)
            )
            chunk = text[match.end() : end]
            timestamp_match = re.match(
                r"\s*" + _AI_AT_TIMESTAMP_PATTERN.pattern,
                chunk,
                re.IGNORECASE,
            )
            if not timestamp_match:
                continue
            number = int(match.group(2))
            value = _parse_ai_timestamp(
                timestamp_match.group(1),
                timestamp_match.group(2),
                timestamp_match.group(3),
            )
            if value is None:
                issues.append(f"[{label} {number}] 时间码格式无效")
                continue
            timestamps.append((number, value))
        if timestamps:
            first_number, first_time = timestamps[0]
            if first_number == 1 and abs(first_time) > 1e-6:
                issues.append(f"[{label} 1] 时间轴必须从 00:00.000 开始")
            previous_time = first_time
            for number, value in timestamps[1:]:
                if value <= previous_time:
                    issues.append(f"[{label} {number}] 时间轴重叠或未递增")
                previous_time = value
    ranges: list[tuple[float, float]] = []
    for match in _AI_RANGE_TIMESTAMP_PATTERN.finditer(text):
        start = _parse_ai_timestamp(
            match.group(1),
            match.group(2),
            match.group(3),
        )
        end = _parse_ai_timestamp(
            match.group(4),
            match.group(5),
            match.group(6),
        )
        if start is None or end is None:
            issues.append("时间码区间格式无效")
            continue
        if end <= start:
            issues.append("时间码区间必须起点早于终点")
            continue
        ranges.append((start, end))
    for (_, previous_end), (start, _) in zip(ranges, ranges[1:]):
        if start < previous_end - 1e-6:
            issues.append("时间码区间重叠")
        elif abs(start - previous_end) > 1e-6:
            issues.append("时间码区间不连续")
    return issues


def _ai_h3_beat_issues(
    beat: str,
    *,
    require_sections: bool,
) -> tuple[list[str], tuple[str, ...] | None]:
    sections = parse_ai_prompt_sections(beat)
    if not sections:
        return (
            ["缺少 MiniMax H3 字段（基础三段式或参考六段式）"]
            if require_sections
            else []
        ), None
    names = tuple(name for name, _ in sections)
    issues: list[str] = []
    duplicate_names = sorted(
        {name for name in names if names.count(name) > 1}
    )
    if duplicate_names:
        issues.append("字段重复：" + "、".join(duplicate_names))
    reference_only = {
        "subject_definitions",
        "summary",
        "retention_analysis",
        "detailed_description",
    }
    expected = (
        H3_REFERENCE_SECTIONS
        if reference_only.intersection(names)
        else H3_BASIC_SECTIONS
    )
    missing = [name for name in expected if name not in names]
    unexpected = [name for name in names if name not in expected]
    if missing:
        issues.append("缺少字段：" + "、".join(missing))
    if unexpected:
        issues.append(
            "字段不属于同一套结构：" + "、".join(sorted(set(unexpected)))
        )
    if (
        not duplicate_names
        and not missing
        and not unexpected
        and names != expected
    ):
        issues.append("字段顺序错误，应为：" + " → ".join(expected))
    for name, content in sections:
        if not content.strip():
            issues.append(f"字段内容为空：{name}")
    schema = (
        names
        if names in (H3_BASIC_SECTIONS, H3_REFERENCE_SECTIONS)
        else None
    )
    return issues, schema


def ai_prompt_validation_issues(
    value: Any,
    *,
    language: str = "zh",
    source_prompt: str = "",
    mode: str = "optimize",
    explicit_segments: int | None = None,
    require_sections: bool = True,
) -> list[str]:
    text = str(value or "")
    issues: list[str] = []
    if not text.strip():
        return ["提示词为空"]
    if len(text) > H3_PROMPT_MAX_CHARS:
        issues.append(
            f"提示词超过 {H3_PROMPT_MAX_CHARS} 字符上限"
        )
    if has_bare_ai_prompt_separator(text):
        issues.append("|| 前后必须有空格或换行，字段内不能出现 ||")
    if not ai_output_language_ok(text, language):
        language_label = "English" if language == "en" else "简体中文"
        issues.append(
            "输出语言错误，除参考标签和明确保留的台词外"
            f"必须全部使用 {language_label}"
        )
    segments = ai_prompt_segment_count(text)
    if explicit_segments and segments != explicit_segments:
        issues.append(
            f"没有按要求输出 {explicit_segments} 个由 || 分隔的非空分段"
            f"（当前 {segments} 段）"
        )
    source_names: list[str] = []
    source_schema: tuple[str, ...] | None = None
    if mode == "optimize":
        source_prompt = str(source_prompt or "")
        if source_prompt:
            source_segments = ai_prompt_segment_count(source_prompt)
            if segments != source_segments:
                issues.append(
                    "改变了提示词的 || 分段结构"
                    f"（原文 {source_segments} 段，返回 {segments} 段）"
                )
        source_names = ai_prompt_section_names(source_prompt)
        source_schema = ai_prompt_schema(source_prompt)
    invalid_retention = ai_prompt_invalid_retention_words(text)
    if invalid_retention:
        issues.append(
            "使用了非标准保留词："
            + "、".join(invalid_retention)
            + "，只能使用 fully_preserved、partially_preserved、"
            "attribute_transfer、weak_reference"
        )
    beats = split_ai_prompt_beats(text)
    if not beats and text.strip():
        beats = [text.strip()]
    first_beat_schema: tuple[str, ...] | None = None
    for index, beat in enumerate(beats, start=1):
        prefix = f"第 {index} 段" if len(beats) > 1 else ""
        beat_issues, beat_schema = _ai_h3_beat_issues(
            beat,
            require_sections=require_sections or bool(source_names),
        )
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in beat_issues
        )
        if beat_schema:
            if first_beat_schema is None:
                first_beat_schema = beat_schema
            elif beat_schema != first_beat_schema:
                message = "各分段的字段结构必须一致"
                issues.append(f"{prefix}：{message}" if prefix else message)
        if source_schema and beat_schema and beat_schema != source_schema:
            message = "字段结构与原文不一致，请保持原文的字段结构与顺序"
            issues.append(f"{prefix}：{message}" if prefix else message)
        timeline_issues = _ai_timeline_issues(beat)
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in timeline_issues
        )
    if mode == "optimize" and source_names:
        output_names = set(ai_prompt_section_names(text))
        missing_source = list(
            dict.fromkeys(
                name for name in source_names if name not in output_names
            )
        )
        if missing_source and not any("缺少字段" in issue for issue in issues):
            issues.append("缺少原文已有字段：" + "、".join(missing_source))
    return issues


def normalize_explicit_ai_segments(value: Any, count: int | None) -> str:
    text = str(value or "").strip()
    if not count or count < 2 or ai_prompt_segment_count(text) == count:
        return text
    blocks = [
        re.sub(r"\s*\|+\s*", " ", block).strip()
        for block in re.split(r"\n\s*\n+", text)
        if block.strip()
    ]
    if len(blocks) != count:
        return text
    return " || ".join(blocks)


def build_ai_prompt_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    mode = str(payload.get("mode") or "optimize").strip().lower()
    if mode not in {"optimize", "generate"}:
        raise ApiError("AI 提示词模式无效。")
    language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
    language_label = "English" if language == "en" else "简体中文"
    dialogue_language = "English" if language == "en" else "Chinese"
    prompt = str(payload.get("prompt") or "").strip()
    instruction = str(payload.get("instruction") or "").strip()
    if len(prompt) > H3_PROMPT_MAX_CHARS:
        raise ApiError(
            f"当前提示词过长（{len(prompt)} 字符），"
            f"请控制在 {H3_PROMPT_MAX_CHARS} 字符以内。"
        )
    if len(instruction) > 4000:
        raise ApiError("补充要求过长，请控制在 4000 字以内。")
    if mode == "optimize" and not prompt:
        raise ApiError("当前提示词为空，请先填写提示词，或改用“一句话生成”。")
    if mode == "generate" and not instruction:
        raise ApiError("请先写一句你想生成的画面或剧情。")
    source_segments = ai_prompt_segment_count(prompt)

    workflow = str(payload.get("workflow") or "text").strip()
    is_video_prompt = workflow.lower() not in {"image", "upscale", "storyboard"}
    workflow_label = AI_WORKFLOW_LABELS.get(workflow, workflow or "文生视频")
    raw_context = payload.get("context")
    context = raw_context if isinstance(raw_context, dict) else {}
    context_lines = [f"工作流：{workflow_label}"]
    if context.get("aspect"):
        context_lines.append(f"画面比例：{context['aspect']}")
    if context.get("frames"):
        context_lines.append(f"计划时长：{context['frames']} 帧")
    if context.get("seconds"):
        try:
            seconds = float(context["seconds"])
        except (TypeError, ValueError):
            seconds = 0
        if seconds > 0:
            context_lines.append(f"约 {seconds:.2f} 秒")
    audio = str(context.get("audio") or "")
    if audio:
        context_lines.append(
            "音频："
            + {
                "generate": "自动生成声音",
                "forced": "沿用参考音频",
                "none": "静音",
            }.get(audio, audio)
        )
    reference_kinds = context.get("reference_kinds")
    if isinstance(reference_kinds, dict):
        labels = {"image": "图片", "video": "视频", "audio": "音频"}
        parts: list[str] = []
        for kind, count in reference_kinds.items():
            try:
                amount = int(count or 0)
            except (TypeError, ValueError):
                amount = 0
            if amount > 0:
                parts.append(f"{labels.get(str(kind), str(kind))} {amount} 个")
        if parts:
            context_lines.append("已提供素材：" + "、".join(parts))
    if context.get("storyboard"):
        context_lines.append("当前使用分段故事板，请保持分段结构与镜头连续性。")

    if is_video_prompt:
        structure_rule = (
            "视频提示词必须遵循 MiniMax H3 规范，只能二选一："
            "基础三段式 integrated_multimodal_description、overall_soundscape、non_diegetic_music；"
            "或参考六段式 subject_definitions、summary、retention_analysis、"
            "detailed_description、overall_soundscape、non_diegetic_music。"
            "字段顺序固定，不缺失、不重复、不留空；每个字段用行首“字段名: 内容”书写，"
            "字段之间只用换行分隔。原文已有参考六段式字段时保持参考六段式，"
            "否则使用基础三段式。"
            "标准保留词只能使用 fully_preserved、partially_preserved、attribute_transfer、"
            "weak_reference，禁止 fully_copy 等非标准保留词。"
            "参考标签必须完整：<Picture 1>、<Subject 1>、<Video 1>、<Audio 1>，"
            "用到 <Picture n>、<Subject n>、<Video n>、<Audio n> 时在对应字段中说明其定义；"
            "对白用 (S1)/(S2) 标记说话人。"
            "多个镜头或分段时，[Shot N] / [Segment N] 编号从 1 连续递增且不重复；"
            "切镜时间写成 [Shot 2] At 00:06.000，时间轴从 00:00.000 起连续递增、不重叠。"
        )
    else:
        structure_rule = (
            "图片/风格提示词使用简洁、具体的自然语言描述，不输出音频字段；"
            "若原文已经包含 MiniMax H3 字段，则保留原有字段顺序、名称与内容结构。"
        )
    rules = (
        "你是一名 MiniMax H3 / Tela 视频与图片提示词专家。"
        "只输出最终提示词正文，不要解释、不要标题、不要 Markdown 代码块、不要包在引号里。"
        "保持所有参考语法原样：<Picture 1>、<Subject 1>、<Video 1>、<Audio 1>、"
        "(S1)/(S2)。"
        f"新写对白时使用 <d>[{dialogue_language}]...</d>；"
        "如果用户原文已经明确指定台词语种，则保留其指定。"
        "保留原提示词的结构、字段名和段落标签，例如 subject_definitions、summary、"
        "retention_analysis、detailed_description、integrated_multimodal_description、"
        "overall_soundscape、non_diegetic_music 以及 [Shot N] / [Segment N] 编号。"
        f"{structure_rule}"
        "字段之间只用换行分隔，字段内不能出现 ||。"
        "|| 只能用于窗口/分段边界，前后必须有空格或换行（写成“ || ”），"
        "禁止写成裸 ||、禁止紧贴文字，每个 || 前后都必须保留空格或换行。"
        "保留用户原有的 || 分段数量和顺序；只有一段时不要擅自拆成多段。"
        "整条提示词（包含所有分段）不得超过 7000 字符。"
        "提示词要具体、可拍摄：主体外观、动作因果、景别与机位、镜头运动、光线、环境、同步声音。"
        "优化时把“第一个动作、第二个动作、the first action beat、"
        "the intended final state、a clear main action”等模板泛化词，"
        "替换成与用户主体和场景一致的具体动作、对象、材质或运动，不要原样保留。"
        "避免空泛形容词、互相冲突的描述，以及用户没有提供的新角色、品牌、文字或剧情。"
        f"本次所有叙述性正文必须使用 {language_label}，即使原文是另一种语言也要完整改写；"
        "参考标签、字段名、用户明确要求保留的台词不翻译。"
    )
    if mode == "optimize":
        system = (
            f"{rules}"
            "任务：在不改变用户创作意图的前提下优化给出的提示词。"
            "补全缺失的视觉与声音信息，去掉重复和无效描述，让结果可以直接提交渲染。"
            "优化后长度通常控制在原文的 1.5 倍以内，不要为了变长而堆砌形容词。"
            f"原文共有 {source_segments} 段；输出必须保持完全相同的 || 分段数量，"
            "单段原文不得新增 ||；每个分段都要保留完整字段结构。"
        )
        user = "\n".join(
            [
                *context_lines,
                f"补充优化要求：{instruction or '无'}",
                "",
                "待优化提示词：",
                prompt,
            ]
        )
    else:
        requested_segments = requested_ai_segment_count(instruction)
        if requested_segments:
            segment_rule = (
                f"用户明确要求输出 {requested_segments} 个镜头/分段。必须输出恰好 "
                f"{requested_segments} 个非空分段，相邻分段之间只能使用 || 分隔"
                "（前后各保留空格或换行）；"
                "不要用空行、Markdown 标题或镜头清单代替 ||。"
                "每个 || 分段内部保持一个连贯镜头。"
            )
            if is_video_prompt:
                segment_rule += (
                    "每个 || 分段都要写全基础三段式字段"
                    "（integrated_multimodal_description、overall_soundscape、"
                    "non_diegetic_music），不要只写一个字段。"
                )
        elif is_video_prompt:
            segment_rule = (
                "默认只写一个连续镜头：主体、动作、镜头、光线、环境和声音要完整，"
                "并使用基础三段式（integrated_multimodal_description、overall_soundscape、"
                "non_diegetic_music）；不要输出 subject_definitions、retention_analysis "
                "等参考分析字段，不要输出时间码、镜头清单或多个 [Shot N]，"
                "字段之间和单个镜头内都不要使用 ||。"
                "中文通常控制在 280–700 字，英文通常控制在 700–1600 个字符。"
            )
        else:
            segment_rule = (
                "默认只写一个连续画面：主体、景别、场景、光线、镜头与材质要完整；"
                "不要输出音频字段、时间码、镜头清单或多个 [Shot N]，不要使用 ||。"
                "中文通常控制在 80–300 字，英文通常控制在 200–700 个字符。"
            )
        system = (
            f"{rules}"
            "任务：根据用户的一句话创意，从零写一条可直接提交渲染的完整提示词。"
            "先在内部确定主体、场景、动作、镜头、光线和声音，再输出成片所需的提示词。"
            "不要输出分析过程，不要写“根据你的描述”等前言。"
            f"{segment_rule}"
        )
        user = "\n".join(
            [
                *context_lines,
                f"一句话创意：{instruction}",
                "",
                "请直接输出最终提示词。",
            ]
        )
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]


def shutil_which(program: str) -> str | None:
    paths = os.environ.get("PATH", "").split(os.pathsep)
    extensions = [""]
    if os.name == "nt":
        extensions = os.environ.get("PATHEXT", ".EXE;.CMD;.BAT").split(";")
    for directory in paths:
        for extension in extensions:
            candidate = Path(directory) / (program + extension.lower())
            if candidate.is_file():
                return str(candidate)
            candidate = Path(directory) / (program + extension.upper())
            if candidate.is_file():
                return str(candidate)
    return None


def tela_environment(settings: dict[str, Any]) -> dict[str, str]:
    environment = os.environ.copy()
    environment["TELA_MODELS"] = settings["models_dir"]
    environment["TELA_OUTPUT_DIR"] = settings["output_dir"]
    environment["TELA_PREVIEW_PROTO"] = "off"
    environment["NO_COLOR"] = "1"
    if settings.get("vram_budget"):
        environment["TELA_VRAM_BUDGET"] = str(settings["vram_budget"])
    if settings.get("ram_budget"):
        environment["TELA_RAM_BUDGET"] = str(settings["ram_budget"])
    if settings.get("spill_dir"):
        environment["TELA_SPILL_DIR"] = str(settings["spill_dir"])
    if settings.get("offline"):
        environment["TELA_OFFLINE"] = "1"
    return environment


def scan_model_directory(models_dir: Path) -> dict[str, list[dict[str, Any]]]:
    result: dict[str, list[dict[str, Any]]] = {}
    for category, directory_names in MODEL_DIRECTORIES.items():
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        for directory_name in directory_names:
            directory = models_dir / directory_name
            if not directory.is_dir():
                continue
            try:
                candidates = [
                    candidate
                    for candidate in directory.rglob("*")
                    if candidate.is_file()
                    and candidate.suffix.lower() in MODEL_FILE_EXTENSIONS
                ]
            except OSError:
                continue
            for candidate in candidates:
                key = str(candidate).lower()
                if key in seen:
                    continue
                seen.add(key)
                try:
                    size = candidate.stat().st_size
                    relative = candidate.relative_to(models_dir)
                except (OSError, ValueError):
                    size = 0
                    relative = Path(candidate.name)
                items.append(
                    {
                        "name": candidate.name,
                        "path": str(candidate),
                        "relative": str(relative).replace("\\", "/"),
                        "size": size,
                    }
                )
            if category == "text_encoders":
                try:
                    children = list(directory.iterdir())
                except OSError:
                    children = []
                for child in children:
                    if not child.is_dir() or child.name.startswith("."):
                        continue
                    has_weights = any((child / name).is_file() for name in ("config.json", "model.safetensors"))
                    if not has_weights:
                        continue
                    key = str(child).lower()
                    if key in seen:
                        continue
                    seen.add(key)
                    items.append(
                        {
                            "name": child.name,
                            "path": str(child),
                            "relative": str(child.relative_to(models_dir)).replace("\\", "/"),
                            "size": 0,
                        }
                    )
        result[category] = sorted(items, key=lambda item: item["name"].lower())
    return result


def scan_and_validate_models(
    models_dir: Path,
    scanned: dict[str, list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """Scan model folders, validate safetensors headers, and build readiness."""
    scanned = scanned if scanned is not None else scan_model_directory(models_dir)
    valid_models: dict[str, list[dict[str, Any]]] = {}
    invalid_models: list[dict[str, Any]] = []
    for category, items in scanned.items():
        valid_items: list[dict[str, Any]] = []
        for raw in items:
            inspected = inspect_model_entry(
                Path(str(raw.get("path") or "")),
                category,
                relative=str(raw.get("relative") or raw.get("name") or ""),
            )
            target_category = category
            if category == "checkpoints" and inspected.get("role") == "upscaler":
                target_category = "upscalers"
                inspected["category"] = target_category
            if inspected.get("valid"):
                if target_category == category:
                    valid_items.append(inspected)
                else:
                    valid_models.setdefault(target_category, []).append(inspected)
            else:
                invalid_models.append(inspected)
        valid_models.setdefault(category, []).extend(valid_items)
    for items in valid_models.values():
        items.sort(key=lambda item: str(item.get("name") or "").lower())
    return {
        "models": valid_models,
        "invalid_models": invalid_models,
        "model_readiness": compute_model_readiness(valid_models),
    }


def merge_doctor_models(
    scanned: dict[str, list[dict[str, Any]]],
    doctor: dict[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    models = doctor.get("models") if isinstance(doctor.get("models"), dict) else {}
    mapping = {
        "checkpoints": "checkpoints",
        "loras": "loras",
        "text_encoders": "text_encoders",
        "vaes": "vaes",
    }
    for target, source in mapping.items():
        existing = scanned.setdefault(target, [])
        keys = {item["name"].lower() for item in existing}
        keys.update(Path(item["path"]).name.lower() for item in existing)
        for raw in models.get(source, []) or []:
            if isinstance(raw, str):
                name = Path(raw).name
                path = raw
                size = 0
            elif isinstance(raw, dict):
                name = str(raw.get("name") or raw.get("file") or raw.get("id") or "")
                path = str(raw.get("path") or raw.get("file") or name)
                size = int(raw.get("size") or raw.get("bytes") or 0)
                name = Path(name).name
            else:
                continue
            if not name or name.lower() in keys:
                continue
            existing.append(
                {
                    "name": name,
                    "path": path,
                    "relative": name,
                    "size": size,
                }
            )
            keys.add(name.lower())
        existing.sort(key=lambda item: item["name"].lower())
    return scanned


def run_doctor_json(
    tela: Path,
    settings: dict[str, Any],
    device_index: int | None = None,
) -> dict[str, Any]:
    command = [str(tela), "doctor", "--json", "--models", settings["models_dir"]]
    if device_index is not None:
        command.extend(["--device", str(device_index)])
    completed = subprocess.run(
        command,
        cwd=str(APP_ROOT),
        env=tela_environment(settings),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=20,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    output = strip_ansi(completed.stdout)
    start = output.find("{")
    end = output.rfind("}")
    if start >= 0 and end >= start:
        parsed = json.loads(output[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    return {}


class ModelInspector:
    def __init__(self, settings_store: SettingsStore) -> None:
        self.settings_store = settings_store
        self.lock = threading.RLock()
        self.cache_key: tuple[Any, ...] | None = None
        self.cache_value: dict[str, Any] | None = None
        self.cache_time = 0.0

    def get(self, force: bool = False) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        key = (
            settings["tela_path"],
            settings["models_dir"],
            settings["offline"],
            settings.get("device", "0"),
        )
        with self.lock:
            if (
                not force
                and self.cache_value is not None
                and self.cache_key == key
                and time.monotonic() - self.cache_time < 12
            ):
                return self.cache_value

            models = scan_model_directory(Path(settings["models_dir"]))
            system: dict[str, Any] = {
                "ok": False,
                "gpu": {},
                "host": {},
                "media": {},
                "version": "",
                "error": "",
                "capabilities": {
                    "probed": False,
                    "flags": [],
                    "version": "",
                    "error": "Tela 能力尚未探测。",
                },
            }
            tela = Path(settings["tela_path"])
            if not tela.is_file():
                system["error"] = "找不到 Tela 可执行文件。"
                system["capabilities"] = derive_capabilities(
                    probe_tela_capabilities(
                        tela,
                        cwd=APP_ROOT,
                        env=tela_environment(settings),
                    ),
                    system,
                )
            else:
                try:
                    parsed = run_doctor_json(tela, settings)
                    if parsed:
                        system.update(parsed)
                        models = merge_doctor_models(models, parsed)
                    if not system.get("version"):
                        system["error"] = "Tela doctor 未返回有效结果。"
                except (OSError, subprocess.SubprocessError, ValueError) as error:
                    system["error"] = str(error)

                system["gpus"] = self._probe_gpus(tela, settings, system)
                system["capabilities"] = derive_capabilities(
                    probe_tela_capabilities(
                        tela,
                        cwd=APP_ROOT,
                        env=tela_environment(settings),
                    ),
                    system,
                )

            validated = scan_and_validate_models(
                Path(settings["models_dir"]),
                scanned=models,
            )

            self.cache_key = key
            self.cache_time = time.monotonic()
            self.cache_value = {
                "system": system,
                "models": validated["models"],
                "invalid_models": validated["invalid_models"],
                "model_readiness": validated["model_readiness"],
                "checked_at": utc_now(),
            }
            return self.cache_value

    def _probe_gpus(
        self,
        tela: Path,
        settings: dict[str, Any],
        system: dict[str, Any],
    ) -> list[dict[str, Any]]:
        base_gpu = system.get("gpu") or {}
        devices: list[dict[str, Any]] = []
        if isinstance(base_gpu, dict) and base_gpu.get("ok"):
            devices.append(_gpu_entry(base_gpu, 0))
        primary = devices[0] if devices else None
        candidates = [0, 1, 2, 3]
        seen = {entry.get("index") for entry in devices}
        for index in candidates:
            if index in seen:
                continue
            try:
                probe = run_doctor_json(tela, settings, device_index=index)
            except (OSError, subprocess.SubprocessError, ValueError):
                continue
            gpu = probe.get("gpu") if isinstance(probe.get("gpu"), dict) else {}
            if gpu.get("ok"):
                devices.append(_gpu_entry(gpu, index))
                seen.add(index)
            if len(devices) >= 4:
                break
        if primary is None and devices:
            primary = devices[0]
        return devices


def _gpu_entry(gpu: dict[str, Any], index: int) -> dict[str, Any]:
    return {
        "index": index,
        "name": gpu.get("name", ""),
        "ok": bool(gpu.get("ok")),
        "vram_total_mb": int(gpu.get("vram_total_mb") or 0),
        "vram_free_mb": int(gpu.get("vram_free_mb") or 0),
        "driver_version": gpu.get("driver_version", ""),
        "support": gpu.get("support", ""),
        "cc": int(gpu.get("cc") or 0),
        "kernel_image_ok": bool(gpu.get("kernel_image_ok", True)),
    }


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
            presets.append(
                {
                    "name": path.stem,
                    "label": path.name,
                    "values": values,
                }
            )
    return presets


def align_frames_up(value: int) -> int:
    if value <= 5:
        return 5
    steps = (value - 5 + 16) // 17
    return 17 * steps + 5


H3_FPS = 24
H3_MAX_SINGLE_PASS_FRAMES = 532
H3_RECOMMENDED_WINDOW_FRAMES = 209
H3_DEFAULT_WINDOW_OVERLAP = 39
H3_VIDEO_SECONDS_PER_FRAME_MP_STEP = 0.55
H3_IMAGE_SECONDS_PER_MP_STEP = 5.0
H3_IMAGE_DEFAULT_STEPS = 6
# W4A8/INT4 trades VRAM for speed: measured on sm_89 (RTX 4060 Laptop) it is
# ~15% slower overall than INT8 (DiT ~22% slower, partly offset by a faster
# 4-bit text encoder). The old 0.65 factor predicted the opposite.
H3_INT4_SPEED_FACTOR = 1.15
H3_NVFP4_SPEED_FACTOR = 0.55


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
    patterns = [
        (
            "host_ram",
            "主机内存不足",
            "解码阶段系统内存余量不足（日志含 host RAM / headroom）。"
            "点「一键重试」会自动缩小分辨率与帧数降载；也可关闭其他程序，"
            "或在设置里把内存预算调低到 12GB/8GB/6GB（桌面系统不要设成物理内存满值），"
            "并配置内存换出目录到NVMe后重试。",
            ("host ram", "headroom", "decoded video frames", "ram-budget"),
        ),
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


def _parse_mask(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text = text
    options = ""
    split_index = -1
    index = text.find(":")
    while index >= 0:
        candidate = text[index + 1 :].strip().lower()
        if candidate.startswith(("invert", "grow=", "feather=")):
            split_index = index
            break
        index = text.find(":", index + 1)
    if split_index >= 0:
        path_text = text[:split_index]
        options = text[split_index + 1 :].strip()
    path = Path(path_text.strip())
    if not path.is_file():
        raise ApiError(f"找不到遮罩图片：{path_text.strip()}")
    resolved = str(path.resolve())
    if not options:
        return resolved
    tokens = [token.strip().lower() for token in options.split("|") if token.strip()]
    for token in tokens:
        if token == "invert":
            continue
        if token.startswith("grow="):
            _validate_mask_number(token[5:], "扩展像素")
            continue
        if token.startswith("feather="):
            _validate_mask_number(token[8:], "羽化像素")
            continue
        raise ApiError(f"遮罩修饰符无效：{token}")
    return f"{resolved}:{options.strip().lower()}"


def _validate_mask_number(text: str, label: str) -> None:
    try:
        number = float(text)
    except ValueError as error:
        raise ApiError(f"{label}必须为数值。") from error
    if number < 0 or number > 4096:
        raise ApiError(f"{label}应在 0 到 4096 之间。")


def _parse_controlnet(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text, modifier_text = _split_model_spec(text)
    path = Path(path_text)
    if not path.is_file():
        raise ApiError(f"找不到 ControlNet 模型：{path_text}")
    strength = 1.0
    start = 0.0
    end = 1.0
    parts = [part for part in modifier_text.split(":") if part != ""]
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
    if parts:
        return f"{path.resolve()}:{strength:g}:{start:g}:{end:g}"
    return str(path.resolve())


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


def _validate_upscaler_modifiers(
    modifiers: list[str],
    *,
    upscaler_family: str = "custom",
) -> list[str]:
    normalized: list[str] = []
    seen: dict[str, int] = {}
    common_keys = {"x", "quant", "seed", "vae"}
    family_keys = {
        "custom": set(UPSCALER_MODIFIER_KEYS),
        "relayvsr": common_keys | {"detail", "interval"},
        "seedvr2": common_keys
        | {"color-fix", "batch", "overlap", "tile", "tile-overlap", "noise"},
    }
    allowed_keys = family_keys.get(upscaler_family, set(UPSCALER_MODIFIER_KEYS))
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
            if seed < -1 or seed > 4294967295:
                raise ApiError("超分种子应为 -1 或 0 到 4294967295。")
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


def _structured_upscaler_modifiers(payload: dict[str, Any]) -> list[str]:
    modifiers: list[str] = []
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
        if item in (None, ""):
            continue
        text = str(item).strip()
        if not text or text.lower() == "auto":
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


def _parse_metadata(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"embed", "sidecar", "none"}:
        raise ApiError("元数据写入仅支持 embed、sidecar 或 none。")
    return text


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


VIDEO_PRESET_NVENC = ("p1", "p2", "p3", "p4", "p5", "p6", "p7")
VIDEO_PRESET_X264 = (
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
    "placebo",
)
PREVIEW_MODES = ("on", "off", "auto", "taeh3_12", "taeh3_24", "linear")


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
            "采样预览仅支持 on、off、auto、taeh3_12、taeh3_24 或 linear。"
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
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    tokens = text.split(":")
    base = tokens[0]
    if base in {"off", "linear", "tcfg"}:
        return text
    if base == "zero-star":
        if len(tokens) > 1 and tokens[1] != "zero-init":
            raise ApiError("zero-star 仅支持 :zero-init 后缀。")
        return text
    if base == "apg":
        for token in tokens[1:]:
            try:
                float(token)
            except ValueError as error:
                raise ApiError("apg 的附加参数必须为数值。") from error
        return text
    if base.startswith("norm="):
        try:
            float(base[5:])
        except ValueError as error:
            raise ApiError("norm= 后必须为数值。") from error
        for token in tokens[1:]:
            if token not in {"pre", "post"}:
                raise ApiError("norm 仅支持 :pre 或 :post 后缀。")
        return text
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
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    tokens = text.split(":")
    if tokens[0] in {"on", "speed"}:
        for token in tokens[1:]:
            _validate_number(token, "Spectral 参数")
        return text
    if tokens[0] == "fixed":
        if len(tokens) < 2 or "@" not in tokens[1]:
            raise ApiError("Spectral fixed 需要 @ 调度，如 fixed:0.65@0,1.0@2。")
        return text
    raise ApiError("Spectral 取值无效。")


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
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    tokens = text.split(":")
    if tokens[0] not in {"full", "codec", "pcrg"}:
        raise ApiError("参考编码仅支持 full、codec 或 pcrg。")
    for token in tokens[1:]:
        _validate_number(token, "参考编码参数")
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


@dataclass(frozen=True)
class RenderFlagSpec:
    """Declarative binding from a normalized payload field to a render CLI flag."""

    flag: str
    key: str
    critical: bool = False
    repeat: bool = False
    emit_when_true: bool = False
    allow_zero: bool = False
    formatter: Callable[[Any], str] | None = None
    condition: Callable[[dict[str, Any]], bool] | None = None


# Ordered declaration of the render flags that simply mirror a normalized field.
# Special cases (preset ordering, --steps/--knots mutex, --ref/--lora loops,
# first/last frame, storyboard, extend, audio) stay explicit in build_render_command.
RENDER_FLAG_SPECS: tuple[RenderFlagSpec, ...] = (
    RenderFlagSpec("--checkpoint", "checkpoint", critical=True),
    RenderFlagSpec(
        "--remake",
        "remake",
        condition=lambda normalized: str(normalized.get("remake") or "").lower() == "on",
        formatter=lambda value: "on",
    ),
    RenderFlagSpec("--prompt-neg", "negative_prompt", critical=True),
    RenderFlagSpec("--text-encoder", "text_encoder", critical=True),
    RenderFlagSpec(
        "--image-vae",
        "image_vae",
        critical=True,
        formatter=lambda value: value or "auto",
        condition=lambda normalized: normalized.get("mode") == "image",
    ),
    # Explicit VAE paths must precede `--quant vae-video-dec=...` (tela resets
    # the decode VAE to its default filename when the quant flag is parsed).
    RenderFlagSpec("--video-vae", "video_vae"),
    RenderFlagSpec("--video-vae-decode", "video_vae_decode"),
    RenderFlagSpec("--audio-vae", "audio_vae"),
    RenderFlagSpec("--pins", "pins"),
    RenderFlagSpec("--keyframe-until", "keyframe_until"),
    RenderFlagSpec(
        "--knots", "knots", condition=lambda normalized: not normalized.get("auto_schedule")
    ),
    RenderFlagSpec(
        "--shift", "shift", condition=lambda normalized: not normalized.get("auto_schedule")
    ),
    RenderFlagSpec("--upscaler", "upscaler", critical=True),
    RenderFlagSpec("--latent-upscaler", "latent_upscaler", critical=True),
    RenderFlagSpec("--canvas", "canvas", critical=True),
    RenderFlagSpec("--mask", "mask", critical=True),
    RenderFlagSpec(
        "--denoise",
        "denoise",
        critical=True,
        allow_zero=True,
        formatter=lambda value: f"{float(value):g}",
    ),
    RenderFlagSpec("--diff-diffusion", "diff_diffusion"),
    RenderFlagSpec("--facefix", "facefix", critical=True, emit_when_true=True),
    RenderFlagSpec("--controlnet", "controlnet", critical=True),
    RenderFlagSpec("--control", "control", critical=True),
)

RENDER_REPEATED_FLAG_SPECS: tuple[RenderFlagSpec, ...] = (
    RenderFlagSpec("--dial", "dials", repeat=True),
    RenderFlagSpec("--refmod", "refmods", repeat=True),
    RenderFlagSpec("--quant", "quant", repeat=True),
)

RENDER_TAIL_FLAG_SPECS: tuple[RenderFlagSpec, ...] = (
    RenderFlagSpec("--guidance", "guidance"),
    RenderFlagSpec("--slg", "slg"),
    RenderFlagSpec("--spectral", "spectral"),
    RenderFlagSpec("--ref-tokens", "ref_tokens"),
    RenderFlagSpec("--ref-mask", "ref_mask"),
    RenderFlagSpec("--ref-vlm-drop", "ref_vlm_drop"),
    RenderFlagSpec("--ref-cache", "ref_cache"),
    RenderFlagSpec("--crf", "crf"),
    RenderFlagSpec("--pix-fmt", "pix_fmt"),
    RenderFlagSpec("--video-codec", "video_codec"),
    RenderFlagSpec("--video-preset", "video_preset"),
    RenderFlagSpec("--step-cache", "step_cache"),
    RenderFlagSpec("--metadata", "metadata"),
    RenderFlagSpec("--name", "name"),
    RenderFlagSpec("--window-frames", "window_frames"),
    RenderFlagSpec("--window-overlap", "window_overlap"),
    RenderFlagSpec("--window-rope", "window_rope"),
    RenderFlagSpec("--window-blend", "window_blend"),
    RenderFlagSpec("--cuda-graph", "cuda_graph"),
    RenderFlagSpec("--swiglu-quant", "swiglu_quant"),
    RenderFlagSpec("--spark-reblock-reuse", "spark_reblock_reuse"),
    RenderFlagSpec("--gpu-limit", "gpu_limit"),
    RenderFlagSpec("--qkv-chunk", "qkv_chunk"),
    RenderFlagSpec("--preload-codecs", "preload_codecs"),
    RenderFlagSpec("--refiner-residency", "refiner_residency"),
    RenderFlagSpec("--dub", "dub"),
    RenderFlagSpec("--plato-key", "plato_key"),
    RenderFlagSpec("--dwd-adapter", "dwd_adapter"),
)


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


# Core flags owned by the WebUI contract; extra_args must not override them.
EXTRA_ARGS_FORBIDDEN_FLAGS: frozenset[str] = frozenset(
    {
        "--models",
        "--checkpoint",
        "--text-encoder",
        "--image-vae",
        "--prompt",
        "--prompt-neg",
        "-o",
        "--output",
        "--device",
        "--shots",
        "--offline",
        "-h",
        "--help",
        "--version",
    }
)
_EXTRA_ARG_FLAG_RE = re.compile(r"^--[a-z0-9][a-z0-9-]*$|^-[a-zA-Z]$", re.IGNORECASE)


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


def _upscale_source_kind(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in UPSCALE_IMAGE_EXTENSIONS:
        return "image"
    if suffix in UPSCALE_VIDEO_EXTENSIONS:
        return "video"
    raise ApiError("独立超分仅支持常见图片或视频文件。")


def _upscale_output_extension(source: Path) -> str:
    suffix = source.suffix.lower()
    _upscale_source_kind(source)
    if suffix in {".jpg", ".jpeg"}:
        return ".jpg"
    if suffix == ".webp":
        return ".webp"
    if suffix == ".png":
        return ".png"
    if suffix == ".bmp":
        return ".png"
    # Tela's standalone video upscaler writes MP4 and preserves FPS/audio.
    return ".mp4"


def build_upscale_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
) -> tuple[list[str], dict[str, Any]]:
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    source = _resolve_file_payload(
        payload.get("source") or payload.get("input"),
        "超分源文件",
    )
    if not source:
        raise ApiError("请先选择要放大的图片或视频。")
    source_path = Path(source)
    source_kind = _upscale_source_kind(source_path)
    watermark = _parse_watermark_options(payload, source_kind)
    extension = _upscale_output_extension(source_path)
    if output_path.suffix.lower() != extension:
        raise ApiError("超分输出扩展名与源文件类型不匹配。")

    upscaler = _normalize_upscaler_spec(
        payload.get("upscaler"),
        Path(settings["models_dir"]),
        extra_modifiers=_structured_upscaler_modifiers(payload),
    )
    warnings: list[str] = []
    command = [
        str(tela),
        "render",
        "--models",
        settings["models_dir"],
        "-i",
        source,
    ]
    _append_supported_flag(
        command,
        "--upscaler",
        (upscaler,),
        capabilities,
        warnings,
        critical=True,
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
    for flag, setting_key in (
        ("--vram-budget", "vram_budget"),
        ("--ram-budget", "ram_budget"),
        ("--spill-dir", "spill_dir"),
    ):
        value = str(settings.get(setting_key) or "").strip()
        if value:
            _append_supported_flag(command, flag, (value,), capabilities, warnings)
    if settings.get("offline"):
        _append_supported_flag(command, "--offline", (), capabilities, warnings)
    command.extend(["-o", str(output_path)])

    upscaler_lower = upscaler.lower()
    if "seedvr2" in upscaler_lower and "7b" in upscaler_lower:
        warnings.append(
            "SeedVR2 7B 质量最高，但在 8 GB 显存上风险较大；"
            "建议先用短片段测试，或改用 RelayVSR。"
        )
    if source_kind == "video":
        warnings.append("独立超分会保留原视频 FPS 与音轨，并输出 MP4。")
    if watermark["applies"]:
        warnings.append(
            f"水印将在超分完成后由 ffmpeg 叠加到右下角：{watermark['text']}"
        )

    normalized: dict[str, Any] = {
        "kind": "upscale",
        "mode": "upscale",
        "source": source,
        "source_name": str(payload.get("source_name") or source_path.name),
        "source_url": str(payload.get("source_url") or ""),
        "source_kind": source_kind,
        "upscaler": upscaler,
        "upscaler_base": _split_model_spec(upscaler)[0],
        "upscaler_modifiers": _split_model_spec(upscaler)[1],
        "output_extension": extension,
        "warnings": list(dict.fromkeys(warnings)),
        "prompt": "",
        "checkpoint": "",
        "refs": [],
        "frames": 0,
        "width": 0,
        "height": 0,
        "watermark": watermark,
        "watermark_enabled": watermark["enabled"],
        "watermark_text": watermark["text"],
        "watermark_image": watermark["image"],
        "watermark_video": watermark["video"],
    }
    return command, normalized


def preview_upscale_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    source = _resolve_file_payload(
        payload.get("source") or payload.get("input"),
        "超分源文件",
    )
    if not source:
        raise ApiError("请先选择要放大的图片或视频。")
    extension = _upscale_output_extension(Path(source))
    output_path = Path(settings["output_dir"]) / f"tela-upscale-preview{extension}"
    command, normalized = build_upscale_command(
        payload,
        settings,
        output_path,
        capabilities=capabilities,
    )
    return {
        "command": command_display(command),
        "arguments": command[1:],
        "warnings": normalized.get("warnings", []),
        "output_path": str(output_path),
        "estimate": {},
    }


def refmods_directory(models_dir: Path) -> Path:
    return models_dir / "refmods"


def _read_safetensors_header(path: Path) -> dict[str, Any]:
    with path.open("rb") as handle:
        raw_length = handle.read(8)
        if len(raw_length) != 8:
            raise ValueError("文件头不完整。")
        (length,) = struct.unpack("<Q", raw_length)
        if length <= 0 or length > 32 * 1024 * 1024:
            raise ValueError("文件头长度无效。")
        raw_header = handle.read(length)
        if len(raw_header) != length:
            raise ValueError("文件头不完整。")
    parsed = json.loads(raw_header.decode("utf-8"))
    if not isinstance(parsed, dict):
        raise ValueError("文件头不是对象。")
    return parsed


def _refmod_metadata(header: dict[str, Any]) -> dict[str, Any]:
    metadata = header.get("__metadata__")
    if not isinstance(metadata, dict):
        metadata = {}
    value = metadata.get("refmod_meta")
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            value = None
    merged = dict(metadata) if isinstance(metadata, dict) else {}
    if isinstance(value, dict):
        merged.update(value)
    if not str(merged.get("retention") or "").strip():
        config = merged.get("refmod_config")
        if isinstance(config, str):
            try:
                config = json.loads(config)
            except ValueError:
                config = {}
        if isinstance(config, dict) and config.get("retention") is not None:
            merged["retention"] = config["retention"]
    return merged


def _refmod_sidecar_metadata(path: Path) -> dict[str, Any]:
    """Read ComfyUI-compatible RefMod sidecar JSON when present."""
    candidates = (
        path.with_name(f"{path.name}.json"),
        path.with_suffix(".json"),
    )
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            value = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError):
            continue
        if not isinstance(value, dict):
            continue
        if isinstance(value.get("__metadata__"), dict):
            value = value["__metadata__"]
        nested = value.get("refmod_meta")
        if isinstance(nested, str):
            try:
                nested = json.loads(nested)
            except ValueError:
                nested = None
        merged = dict(value)
        merged.pop("refmod_meta", None)
        if isinstance(nested, dict):
            merged.update(nested)
        return merged
    return {}


def _refmod_tensor_tokens(tensor: dict[str, Any]) -> int:
    shape = tensor.get("shape")
    if not isinstance(shape, list) or len(shape) < 4:
        return 0
    try:
        if len(shape) >= 5:
            _, _, frames, height, width = shape[-5:]
            return max(0, int(frames)) * max(0, (int(height) + 1) // 2) * max(
                0, (int(width) + 1) // 2
            )
        height, width = shape[-2:]
        return max(0, (int(height) + 1) // 2) * max(0, (int(width) + 1) // 2)
    except (TypeError, ValueError):
        return 0


def inspect_refmod(path: Path, models_dir: Path) -> dict[str, Any]:
    result: dict[str, Any] = {
        "name": path.stem,
        "file": path.name,
        "relative": f"refmods/{path.name}",
        "size": 0,
        "modified": "",
        "valid": False,
        "error": "",
        "kind": "single",
        "source_kind": "",
        "format_version": 0,
        "concept": "",
        "description": "",
        "label": "",
        "retention": "",
        "dtype": "",
        "members": 0,
        "tokens": 0,
        "metadata_source": "none",
        "thumb": "",
    }
    thumb_path = path.with_name(path.stem + ".thumb.png")
    if thumb_path.is_file():
        result["thumb"] = f"/api/refmods/thumb/{urllib.parse.quote(thumb_path.name)}"
    try:
        stat = path.stat()
        result["size"] = stat.st_size
        result["modified"] = datetime.fromtimestamp(
            stat.st_mtime, tz=timezone.utc
        ).isoformat(timespec="seconds")
        header = _read_safetensors_header(path)
    except (OSError, ValueError, json.JSONDecodeError) as error:
        result["error"] = f"无法读取 RefMod：{error}"
        return result

    tensors = {
        key: value
        for key, value in header.items()
        if key != "__metadata__" and isinstance(value, dict)
    }
    if not tensors:
        result["error"] = "文件中没有 RefMod 张量。"
        return result

    embedded_meta = _refmod_metadata(header)
    sidecar_meta = _refmod_sidecar_metadata(path)
    meta = {**sidecar_meta, **embedded_meta}
    if embedded_meta and sidecar_meta:
        result["metadata_source"] = "embedded+sidecar"
    elif embedded_meta:
        result["metadata_source"] = "embedded"
    elif sidecar_meta:
        result["metadata_source"] = "sidecar"
    label = meta.get("name") or meta.get("label") or meta.get("title")
    if isinstance(label, str) and label.strip():
        result["label"] = label.strip()[:160]
    for key in ("concept", "concept_type", "description", "retention", "dtype"):
        raw = meta.get(key)
        if raw is not None and str(raw).strip():
            target = "concept" if key == "concept_type" else key
            result[target] = str(raw).strip()[:500]
    format_version = meta.get("_format_version") or meta.get("format_version")
    try:
        result["format_version"] = int(format_version or 0)
    except (TypeError, ValueError):
        result["format_version"] = 0
    members = meta.get("members")
    if isinstance(members, list):
        result["members"] = len(members)
    elif isinstance(members, dict):
        result["members"] = len(members)
    kind = str(meta.get("kind") or "").strip().lower()
    if kind in {"image", "video", "audio"}:
        result["source_kind"] = kind
    if kind == "bundle" or len(tensors) > 1 or result["members"] > 1:
        result["kind"] = "bundle"
        if not result["members"]:
            result["members"] = len(tensors)
    result["members"] = int(result["members"] or (1 if result["kind"] == "single" else 0))

    primary = tensors.get("latent")
    if not isinstance(primary, dict):
        primary = next(iter(tensors.values()))
    if isinstance(primary, dict):
        dtype = str(primary.get("dtype") or "").upper()
        if dtype:
            result["dtype"] = dtype.lower() if not result["dtype"] else result["dtype"]
        result["tokens"] = _refmod_tensor_tokens(primary)
    result["valid"] = True
    return result


def rewrite_refmod_metadata(path: Path, updates: dict[str, Any]) -> dict[str, Any]:
    """原地改写 RefMod 的 metadata，保留张量数据区与所有 tensor 定义。

    safetensors 布局：8 字节小端 header 长度 + JSON header + 张量数据区。
    tensor.data_offsets 相对数据区起点，因此 header 变长不影响数据。
    写临时文件后原子替换，失败时原文件不受影响。
    """
    header = _read_safetensors_header(path)
    metadata = header.get("__metadata__")
    if not isinstance(metadata, dict):
        metadata = {}
    raw_meta = metadata.get("refmod_meta")
    if isinstance(raw_meta, str):
        try:
            meta = json.loads(raw_meta)
        except ValueError:
            meta = {}
    else:
        meta = dict(raw_meta) if isinstance(raw_meta, dict) else {}

    for key in ("name", "label", "description", "concept", "concept_type"):
        if key in updates:
            meta[key] = updates[key]
    if "retention" in updates:
        retention = updates["retention"]
        config_raw = meta.get("refmod_config")
        if isinstance(config_raw, str):
            try:
                config = json.loads(config_raw)
            except ValueError:
                config = {}
        else:
            config = dict(config_raw) if isinstance(config_raw, dict) else {}
        if retention == "":
            config.pop("retention", None)
        else:
            try:
                config["retention"] = float(retention)
            except (TypeError, ValueError):
                config["retention"] = retention
        meta["refmod_config"] = json.dumps(config, ensure_ascii=False)
        meta["retention"] = retention

    metadata["refmod_meta"] = json.dumps(meta, ensure_ascii=False)
    header["__metadata__"] = metadata
    encoded = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > 32 * 1024 * 1024:
        raise ApiError("改写后的 RefMod 文件头过大。")
    raw_length = struct.pack("<Q", len(encoded))

    with path.open("rb") as handle:
        old_length = struct.unpack("<Q", handle.read(8))[0]
        handle.seek(8 + old_length)
        tensor_data = handle.read()

    temporary = path.with_name(path.name + ".tmp-meta")
    try:
        with temporary.open("wb") as handle:
            handle.write(raw_length)
            handle.write(encoded)
            handle.write(tensor_data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except OSError as error:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        raise ApiError(f"无法写入 RefMod：{error}") from error
    return inspect_refmod(path, path.parent.parent)


def make_refmod_thumbnail(job: dict[str, Any]) -> None:
    """烘焙成功后，用第一张图片参考生成一张列表缩略图。

    缩略图与 safetensors 同名、后缀 .thumb.png，位于 refmods 目录。
    依赖 Pillow，未安装时静默跳过，不影响烘焙主流程。
    """
    if job.get("kind") != "refmod":
        return
    output = Path(job.get("output_path") or "")
    if not output.is_file():
        return
    thumb = output.with_name(output.stem + ".thumb.png")
    references = job.get("params", {}).get("refs") or []
    source: Path | None = None
    for raw in references:
        spec = str(raw).strip()
        head, sep, tail = spec.rpartition(":")
        if sep and re.fullmatch(r"(?:\d+(?:\.\d+)?mp|\d{2,5}x\d{2,5}|match|max)", tail, re.IGNORECASE):
            spec = head
        candidate = Path(spec)
        if candidate.is_file() and candidate.suffix.lower() in UPSCALE_IMAGE_EXTENSIONS:
            source = candidate
            break
    if source is None:
        return
    try:
        from PIL import Image, ImageOps
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((256, 256), Image.LANCZOS)
            image.save(thumb, "PNG", optimize=True)
    except Exception:
        pass


def scan_refmods(models_dir: Path) -> dict[str, Any]:
    directory = refmods_directory(models_dir)
    result = {
        "directory": str(directory),
        "exists": directory.is_dir(),
        "refmods": [],
    }
    if not directory.is_dir():
        return result
    try:
        candidates = sorted(directory.glob("*.safetensors"), key=lambda item: item.name.lower())
    except OSError:
        candidates = []
    result["refmods"] = [inspect_refmod(path, models_dir) for path in candidates if path.is_file()]
    return result


def _refmod_ref_spec(raw: Any, index: int) -> tuple[str, str, str]:
    if isinstance(raw, dict):
        path_value = str(raw.get("path") or "").strip()
        size_value = str(raw.get("size") or raw.get("sizeMode") or "").strip()
    else:
        path_value = str(raw or "").strip()
        size_value = ""
    if not path_value:
        raise ApiError(f"第 {index} 个 RefMod 参考素材缺少路径。")
    path = Path(path_value)
    if not path.is_file():
        raise ApiError(f"找不到 RefMod 参考素材：{path_value}")
    suffix = path.suffix.lower()
    size = size_value.lower()
    if size in {"match", "max"}:
        if suffix not in UPSCALE_IMAGE_EXTENSIONS:
            raise ApiError(f"第 {index} 个参考素材不是图片，不能使用 :{size}。")
    elif size:
        if re.fullmatch(r"\d+(?:\.\d+)?mp", size):
            pass
        elif re.fullmatch(r"\d{2,5}x\d{2,5}", size):
            width, height = (int(part) for part in size.split("x", 1))
            if width < 64 or height < 64 or width > 16384 or height > 16384:
                raise ApiError(f"第 {index} 个参考素材尺寸超出范围。")
            size = f"{width}x{height}"
        else:
            raise ApiError(f"第 {index} 个参考素材尺寸格式无效。")
        if suffix in {".wav", ".mp3", ".flac", ".ogg", ".m4a"}:
            raise ApiError(f"第 {index} 个参考素材是音频，不能带尺寸修饰。")
    resolved = str(path.resolve())
    spec = resolved
    if size:
        spec += f":{size}"
    return spec, resolved, suffix


def _validate_refmod_name(name: str) -> str:
    cleaned = str(name or "").strip()
    if not REFMOD_NAME_RE.fullmatch(cleaned):
        raise ApiError("RefMod 名称只能包含字母、数字、点、下划线和短横线，且不能以符号开头。")
    return cleaned


def _parse_retention(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text:
        return ""
    if text in REFMOD_RETENTION_PRESETS:
        return text
    try:
        number = float(text)
    except ValueError as error:
        raise ApiError("RefMod 保留度必须是 0 到 1，或预设名称。") from error
    if not math.isfinite(number) or number < 0 or number > 1:
        raise ApiError("RefMod 保留度应在 0 到 1 之间。")
    return f"{number:g}"


def build_refmod_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
) -> tuple[list[str], dict[str, Any]]:
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    raw_refs = payload.get("refs")
    if not isinstance(raw_refs, list) or not raw_refs:
        raise ApiError("烘焙 RefMod 至少需要一个参考图片、视频或音频。")
    if len(raw_refs) > 256:
        raise ApiError("一个 RefMod 最多支持 256 个参考素材。")
    refs: list[dict[str, Any]] = []
    for index, raw in enumerate(raw_refs, 1):
        spec, resolved, suffix = _refmod_ref_spec(raw, index)
        refs.append(
            {
                "path": resolved,
                "spec": spec,
                "suffix": suffix,
            }
        )

    name = _validate_refmod_name(str(payload.get("name") or ""))
    models_dir = Path(settings["models_dir"])
    directory = refmods_directory(models_dir)
    output_path = output_path.resolve()
    if output_path.parent != directory.resolve() or output_path.suffix.lower() != ".safetensors":
        raise ApiError("RefMod 输出必须位于模型目录的 refmods 文件夹内。")
    if output_path.exists() and not bool(payload.get("overwrite")):
        raise ApiError(
            f"RefMod「{name}」已存在。请开启“覆盖同名 RefMod”、删除旧文件或换一个名称。",
            409,
        )

    label = str(payload.get("label") or "").strip()
    concept = str(payload.get("concept") or "").strip()
    description = str(payload.get("description") or "").strip()
    if len(label) > 160 or len(concept) > 40 or len(description) > 1000:
        raise ApiError("RefMod 标签、概念或描述过长。")
    retention = _parse_retention(payload.get("retention"))
    dtype = str(payload.get("dtype") or "f32").strip().lower()
    if dtype not in {"f32", "f16", "bf16"}:
        raise ApiError("RefMod dtype 仅支持 f32、f16 或 bf16。")
    mask = _resolve_file_payload(payload.get("mask"), "RefMod 遮罩")
    max_seconds = payload.get("max_seconds")
    frames = payload.get("frames")
    size = str(payload.get("size") or "").strip()

    command = [
        str(tela),
        "refmod",
        "--models",
        settings["models_dir"],
    ]
    for item in refs:
        command.extend(["--ref", item["spec"]])
    if label:
        command.extend(["--name", label])
    if concept:
        command.extend(["--concept", concept])
    if description:
        command.extend(["--description", description])
    if retention:
        command.extend(["--retention", retention])
    if mask:
        command.extend(["--mask", mask])
    if dtype != "f32":
        command.extend(["--dtype", dtype])
    if max_seconds not in (None, ""):
        try:
            max_seconds_value = float(max_seconds)
        except (TypeError, ValueError) as error:
            raise ApiError("RefMod 音频最长秒数无效。") from error
        if not math.isfinite(max_seconds_value) or max_seconds_value <= 0 or max_seconds_value > 600:
            raise ApiError("RefMod 音频最长秒数应在 0 到 600 之间。")
        command.extend(["--max-seconds", f"{max_seconds_value:g}"])
    if frames not in (None, ""):
        try:
            frames_value = int(frames)
        except (TypeError, ValueError) as error:
            raise ApiError("RefMod 视频帧数上限无效。") from error
        if frames_value < 1 or frames_value > 10000:
            raise ApiError("RefMod 视频帧数上限应在 1 到 10000 之间。")
        command.extend(["--frames", str(frames_value)])
    if size:
        if not re.fullmatch(r"\d+(?:\.\d+)?mp|\d{2,5}x\d{2,5}", size.lower()):
            raise ApiError("RefMod 烘焙尺寸格式无效，请使用 1.0mp 或 1024x1024。")
        command.extend(["--size", size.lower()])
    device = str(settings.get("device", "0"))
    if device and device != "auto":
        command.extend(["--device", device])
    command.extend(["-o", str(output_path)])

    normalized: dict[str, Any] = {
        "kind": "refmod",
        "mode": "refmod",
        "name": name,
        "label": label,
        "concept": concept,
        "description": description,
        "retention": retention,
        "dtype": dtype,
        "mask": mask,
        "refs": [item["spec"] for item in refs],
        "max_seconds": max_seconds,
        "frames": frames,
        "size": size,
        "output_file": output_path.name,
        "warnings": [],
        "prompt": "",
        "checkpoint": "",
    }
    return command, normalized


def build_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
) -> tuple[list[str], dict[str, Any]]:
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    mode = str(payload.get("mode") or "").lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        raise ApiError("未知生成模式。")
    workflow = str(payload.get("workflow") or "").strip().lower()
    video_swap = workflow == "character"
    h3_ref2va_swap = False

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
        payload,
        "image" if mode == "image" else "video",
    )

    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    preset_names = {item["name"] for item in parse_presets(settings)}
    if preset and preset not in preset_names:
        raise ApiError("未知预设。")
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

    # tela 明确禁止在自包含 INT4/NVFP4 checkpoint 上挂 :fold LoRA（会抛错）。
    # preset 内置的 LoRA 无法被 WebUI 改写成 :branch，所以预量化主模型 + 含 fold 的 preset
    # 必须拦截；提示改走该精度下的官方 8 步 / 6 步配方（用 :branch）。
    if (
        checkpoint
        and _is_prequantized_checkpoint(checkpoint)
        and _preset_has_fold_lora(preset, settings)
    ):
        raise ApiError(
            "当前是预量化 INT4/NVFP4 主模型，而所选预设内置 :fold LoRA，Tela 会拒绝执行。"
            "请改用该精度下的 8 步 / 6 步配方（LoRA 自动使用 :branch），或切换到 INT8 主模型后再用此预设。"
        )

    try:
        width = int(payload.get("width") or 0)
        height = int(payload.get("height") or 0)
    except (TypeError, ValueError) as error:
        raise ApiError("输出分辨率无效。") from error
    if (
        width < 64
        or height < 64
        or width > 16384
        or height > 16384
        or width % 32
        or height % 32
    ):
        raise ApiError("输出宽高必须是 32 的倍数，且位于 64 到 16384 之间。")

    try:
        frames = int(payload.get("frames") or 1)
        default_steps = H3_IMAGE_DEFAULT_STEPS if mode == "image" else 1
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
    # 故事板每镜自带 cfg / prompt_neg（写入 storyboard.json），不能用顶层负向提示词
    # 去套每镜；这里按镜校验，顶层校验只覆盖单次渲染。
    if storyboard:
        for index, shot in enumerate(storyboard, 1):
            shot_cfg = shot.get("cfg", cfg)
            if shot_cfg > 1.0 and not shot.get("prompt_neg") and not negative_prompt:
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
            and steps == H3_IMAGE_DEFAULT_STEPS
            and not preset
            and ("image" in checkpoint_name or "ideogram" in checkpoint_name)
        )
    else:
        auto_schedule = (
            bool(auto_schedule_request)
            and mode == "image"
            and steps == H3_IMAGE_DEFAULT_STEPS
        )

    sampler = str(payload.get("sampler") or "lcm")
    if sampler not in SAMPLERS:
        raise ApiError("不支持该采样器。")
    spark = bool(payload.get("spark", True))
    audio = str(payload.get("audio") or "generate")
    if audio not in {"generate", "forced", "none"}:
        raise ApiError("音频模式无效。")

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

    loras: list[dict[str, Any]] = []
    prequantized_checkpoint = _is_prequantized_checkpoint(checkpoint)
    for raw in payload.get("loras") or []:
        if not isinstance(raw, dict):
            continue
        path = Path(str(raw.get("path") or ""))
        if not path.is_file():
            raise ApiError(f"找不到 LoRA 文件：{path}")
        try:
            strength = float(raw.get("strength", 1.0))
        except (TypeError, ValueError) as error:
            raise ApiError("LoRA 强度无效。") from error
        if strength < 0 or strength > 5:
            raise ApiError("LoRA 强度应在 0 到 5 之间。")
        modifier = str(raw.get("modifier") or "").strip().lower()
        if modifier and modifier not in {"fold", "branch", "ref"}:
            raise ApiError("LoRA 修饰符仅支持 fold、branch 或 ref。")
        if prequantized_checkpoint and modifier in {"", "fold"}:
            modifier = "branch"
        loras.append(
            {
                "path": str(path.resolve()),
                "strength": strength,
                "modifier": modifier,
            }
        )
    auto_swap_lora = ""
    if h3_ref2va_swap and not loras and preset != "anyflow2-ref2va":
        pika_lora = Path(settings["models_dir"]) / "loras" / H3_REF2VA_SWAP_LORA
        if pika_lora.is_file():
            loras = [{
                "path": str(pika_lora.resolve()),
                "strength": 1.0,
                "modifier": "",
            }]
            auto_swap_lora = pika_lora.name

    text_encoder = str(payload.get("text_encoder") or "").strip()
    if text_encoder:
        encoder_path = Path(text_encoder)
        if not encoder_path.exists():
            raise ApiError(f"找不到文本编码器：{text_encoder}")
        text_encoder = str(encoder_path.resolve())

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
    latent_upscaler = _normalize_latent_upscaler_spec(
        payload.get("latent_upscaler"), Path(settings["models_dir"])
    )

    canvas = _resolve_file_payload(payload.get("canvas"), "画布素材")
    mask = _parse_mask(payload.get("mask"))
    denoise = _parse_denoise(payload.get("denoise"))
    diff_diffusion = _normalize_choice(payload.get("diff_diffusion"), {"auto", "on", "off"})
    facefix = bool(payload.get("facefix"))

    if facefix and not (canvas and mask):
        raise ApiError("人脸修复需要同时提供画布与遮罩。")
    if denoise is not None and denoise < 1 and not canvas:
        raise ApiError("局部重绘需要在画布上进行，请先提供画布素材。")

    controlnet = _parse_controlnet(payload.get("controlnet"))
    control = _resolve_file_payload(payload.get("control"), "控制素材")

    guidance = _parse_guidance(payload.get("guidance"))
    slg = _parse_slg(payload.get("slg"))
    spectral = _parse_spectral(payload.get("spectral"))
    dials = _parse_repeatable(payload.get("dials"), "方向调节")

    quants = _parse_quant(payload.get("quant"))
    quants, text_quant_aligned = _align_h3_text_quant(
        quants, checkpoint, text_encoder
    )
    crf = _parse_crf(payload.get("crf"))
    pix_fmt = _parse_pix_fmt(payload.get("pix_fmt"))
    video_codec = _parse_video_codec(payload.get("video_codec"))
    video_preset = _parse_video_preset(payload.get("video_preset"))
    preview_mode = _parse_preview_mode(payload.get("preview"))
    remake = _parse_onoff(payload.get("remake"))
    if remake == "on" and not video_swap:
        raise ApiError("Viggle Remake（--remake on）仅支持「视频换人」工作流。")
    step_cache = _parse_step_cache(payload.get("step_cache"))
    metadata = _parse_metadata(payload.get("metadata"))
    name_template = str(payload.get("name") or "").strip()
    ref_tokens = _parse_ref_tokens(payload.get("ref_tokens"))
    auto_codec_lora = ""
    if ref_tokens.startswith("codec") and not preset:
        has_codec_lora = any(
            "codecopsd" in Path(item["path"]).name.lower() for item in loras
        )
        if not has_codec_lora:
            codec_lora = _find_codecopsd_lora(Path(settings["models_dir"]))
            if codec_lora:
                loras.append(
                    {"path": codec_lora, "strength": 1.0, "modifier": "ref"}
                )
                auto_codec_lora = Path(codec_lora).name
    ref_mask = _parse_ref_mask(payload.get("ref_mask"))
    ref_vlm_drop = _parse_onoff(payload.get("ref_vlm_drop"))
    ref_cache = _parse_ref_cache(payload.get("ref_cache"))
    window_frames = _parse_window_number(payload.get("window_frames"), "窗口帧数")
    window_overlap = _parse_window_number(payload.get("window_overlap"), "窗口重叠")
    window_rope = _parse_window_rope(payload.get("window_rope"))
    window_blend = _parse_window_blend(payload.get("window_blend"))
    cuda_graph = _parse_onoff(payload.get("cuda_graph"))
    swiglu = _parse_onoff(payload.get("swiglu_quant"))
    spark_reblock = _parse_onoff(payload.get("spark_reblock_reuse"))
    gpu_limit = _parse_gpu_limit(payload.get("gpu_limit"))
    qkv_chunk = _parse_qkv_chunk(payload.get("qkv_chunk"))
    preload_codecs = _parse_onoff(payload.get("preload_codecs"))
    refiner_residency = str(payload.get("refiner_residency") or "").strip().lower()
    if refiner_residency and refiner_residency not in {"auto", "host"}:
        raise ApiError("Refiner 驻留仅支持 auto 或 host。")
    dub = _resolve_file_payload(payload.get("dub"), "配音视频")
    extend_clip = _parse_extend_clip(payload.get("extend_clip"))
    extend_frames = _parse_nonnegative_int(payload.get("extend_frames"), "续写帧数")
    extend_at_raw = payload.get("extend_at")
    extend_at = (
        _parse_nonnegative_int(extend_at_raw, "续写衔接帧")
        if extend_at_raw not in (None, "")
        else None
    )
    extend_no_audio = bool(payload.get("extend_no_audio"))
    extend_soft = bool(payload.get("extend_soft"))
    if extend_clip and mode == "image":
        raise ApiError("H3-Image 模式不支持视频续写。")
    if extend_clip and storyboard:
        raise ApiError("故事板分镜与视频续写暂不支持同时使用，请二选一。")
    if extend_clip and dub:
        raise ApiError("视频续写与配音视频不能同时使用。")
    if extend_clip and canvas and not extend_soft:
        raise ApiError("视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。")
    if not extend_clip and any(
        (extend_frames > 0, extend_at is not None, extend_no_audio, extend_soft)
    ):
        raise ApiError("已填写续写选项，但还没有选择前续视频。")
    plato_key = _parse_required_path(payload.get("plato_key"), "Plato 密钥")
    dwd_adapter = _parse_required_path(payload.get("dwd_adapter"), "DWD 适配器")
    if latent_upscaler:
        _validate_latent_upscaler(
            latent_upscaler,
            mode=mode,
            upscaler=upscaler,
            facefix=facefix,
            spectral=spectral,
            dub=dub,
            extend_clip=extend_clip,
            extend_soft=extend_soft,
            window_frames=window_frames,
            controlnet=controlnet,
            denoise=denoise,
            dwd_adapter=dwd_adapter,
            steps=steps,
            knots=knots,
        )

    structural_warnings: list[str] = []
    if text_quant_aligned:
        structural_warnings.append(
            "H3 主模型使用 INT8 文本编码器，已将 text=w4a8/int4/w4a4/nvfp4 "
            "自动纠正为 text=int8。"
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

    long_video_warnings: list[str] = []
    if mode != "image" and not storyboard and frames > H3_MAX_SINGLE_PASS_FRAMES:
        beat_count = count_prompt_window_beats(prompt)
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
            long_video_warnings.append(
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
            long_video_warnings.append(
                f"当前 {beat_count} 段 || 偏少，建议扩展到约 "
                f"{recommended_beats} 段（每段 8–10 秒），以减少单窗负担。"
            )
        if (window_frames_value - 5) % 17 or (window_overlap_value - 5) % 17:
            long_video_warnings.append(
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
                long_video_warnings.append(
                    "多步采样器在分窗模式下已自动使用 pin 接缝策略。"
                )
            elif not window_blend.startswith("pin"):
                raise ApiError(
                    "多步采样器在长视频分窗模式下需要使用 pin 接缝策略。"
                )

    extra_args = _parse_extra_args(payload.get("extra_args"))
    normalized: dict[str, Any] = {
        "mode": mode,
        "workflow": workflow,
        "swap_pipeline": "ref2va" if h3_ref2va_swap else "",
        "prompt": prompt,
        "negative_prompt": negative_prompt,
        "checkpoint": checkpoint,
        "preset": preset,
        "width": width,
        "height": height,
        "frames": frames,
        "sampler": sampler,
        "steps": steps,
        "cfg": cfg,
        "seed": seed,
        "spark": spark,
        "audio": audio if mode != "image" else "none",
        "refs": references,
        "first_frame": first_frame,
        "last_frame": last_frame,
        "loras": loras,
        "text_encoder": text_encoder,
        "image_vae": image_vae if mode == "image" else "",
        "video_vae": video_vae,
        "video_vae_decode": video_vae_decode,
        "audio_vae": audio_vae,
        "pins": pins,
        "keyframe_until": keyframe_until,
        "knots": knots,
        "shift": shift,
        "upscaler": upscaler,
        "latent_upscaler": latent_upscaler,
        "canvas": canvas,
        "mask": mask,
        "denoise": denoise,
        "diff_diffusion": diff_diffusion,
        "facefix": facefix,
        "controlnet": controlnet,
        "control": control,
        "guidance": guidance,
        "slg": slg,
        "spectral": spectral,
        "dials": dials,
        "refmods": refmods,
        "quant": quants,
        "crf": crf,
        "pix_fmt": pix_fmt,
        "video_codec": video_codec,
        "video_preset": video_preset,
        "preview": preview_mode,
        "remake": remake,
        "step_cache": step_cache,
        "metadata": metadata,
        "name": name_template,
        "ref_tokens": ref_tokens,
        "ref_mask": ref_mask,
        "ref_vlm_drop": ref_vlm_drop,
        "ref_cache": ref_cache,
        "window_frames": window_frames,
        "window_overlap": window_overlap,
        "window_rope": window_rope,
        "window_blend": window_blend,
        "cuda_graph": cuda_graph,
        "swiglu_quant": swiglu,
        "spark_reblock_reuse": spark_reblock,
        "gpu_limit": gpu_limit,
        "qkv_chunk": qkv_chunk,
        "preload_codecs": preload_codecs,
        "refiner_residency": refiner_residency,
        "dub": dub,
        "extend_clip": extend_clip,
        "extend_frames": extend_frames,
        "extend_at": extend_at,
        "extend_no_audio": extend_no_audio,
        "extend_soft": extend_soft,
        "plato_key": plato_key,
        "dwd_adapter": dwd_adapter,
        "storyboard": storyboard,
        "storyboard_path": "",
        "auto_schedule": auto_schedule,
        "watermark": watermark,
        "watermark_enabled": watermark["enabled"],
        "watermark_text": watermark["text"],
        "watermark_image": watermark["image"],
        "watermark_video": watermark["video"],
        "extra_args": extra_args,
    }

    if storyboard:
        storyboard_path = _write_storyboard_file(output_path, storyboard)
        normalized["storyboard_path"] = str(storyboard_path)

    prompt_warnings: list[str] = []
    if placeholder_removed:
        prompt_warnings.append(
            f"已自动移除提示词中的 {placeholder_removed} 处【…】占位标签，"
            "避免模板说明被画进成片。"
        )
    prompt_lower = prompt.lower()
    if mode == "ref2va" and (refmods or references):
        if len(prompt) < 80:
            prompt_warnings.append(
                "人物替换提示词偏短。Ref2VA 在 CFG=1.0 下容易直接复刻参考画面，"
                "建议使用六段式模板补全主体、动作、镜头、环境与声音。"
            )
        if not re.search(r"<(?:picture|subject|video|audio)\s*1>", prompt, re.IGNORECASE):
            prompt_warnings.append(
                "提示词没有引用 <Picture 1>、<Subject 1> 或 <Video 1>，"
                "纯 RefMod 也应至少用 <Subject 1> 明确角色身份。"
            )
        if video_swap and not re.search(r"<Subject\s*1>", prompt, re.IGNORECASE):
            prompt_warnings.append(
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
            prompt_warnings.append(
                "当前只提供了 RefMod 和参考视频，没有人物图；"
                "提示词请删除 <Picture 1>，改用所选角色 RefMod 或 <Subject 1>。"
            )
        if not re.search(
            r"retention|preserv|identity|same person|consistent|一致|保持|同一人物",
            prompt_lower,
        ):
            prompt_warnings.append(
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
        prompt_warnings.append(
            "提示词提到说话、耳语或演唱，但没有 <d>[Language] 原文</d>。"
            "这容易出现乱码音频或口型错误；请写出逐字台词并标注语言。"
        )
    if has_dialogue_tag and not has_speaker_id:
        prompt_warnings.append(
            "提示词包含 <d> 对白，但没有稳定的 (S1)/(S2) 说话人标记。"
            "请给每个说话角色绑定固定 ID。"
        )
    if audio == "forced" and (has_dialogue_tag or has_speaker_id):
        prompt_warnings.append(
            "当前音频模式为“沿用参考音频”（--audio forced）。"
            "该模式不要再写 (S1) 或 <d> 标签，应描述角色对 <Audio 1> 的对白口型同步。"
        )

    if mode == "ref2va" and any(item.get("kind") == "video" for item in references) and audio == "generate":
        prompt_warnings.append(
            "当前包含参考视频且音频模式为“自动生成”。如需沿用参考视频的声音，"
            "请把音频模式改为“沿用参考音频”（--audio forced）。"
        )

    warnings: list[str] = [*structural_warnings, *long_video_warnings, *prompt_warnings]
    if watermark["applies"]:
        warnings.append(
            f"水印将在 Tela 完成后由 ffmpeg 叠加到右下角：{watermark['text']}"
        )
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
    command.extend(
        [
            "--prompt",
            prompt,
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
    for flag, setting_key in (
        ("--vram-budget", "vram_budget"),
        ("--ram-budget", "ram_budget"),
        ("--spill-dir", "spill_dir"),
    ):
        value = str(settings.get(setting_key) or "").strip()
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
            _append_supported_flag(
                command,
                "--lora",
                (f"{lora['path']}:{suffix}",),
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
    command.extend(["-o", str(output_path)])
    normalized["warnings"] = list(dict.fromkeys(warnings))
    metrics = estimate_render_metrics(normalized)
    normalized["estimate"] = metrics
    normalized["estimated_vram_gb"] = metrics["estimated_vram_gb"]
    normalized["estimated_seconds"] = metrics["estimated_seconds"]
    normalized["window_count"] = metrics["windows"]
    return command, normalized


def _is_prequantized_checkpoint(path: str) -> bool:
    name = Path(path).name.lower()
    return any(token in name for token in ("int4", "w4a4", "nvfp4"))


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
        # preset 里的 lora 形如 file.safetensors:1.0:fold；第三段是 modifier。
        parts = raw.split(":")
        modifier = parts[-1].strip().lower() if len(parts) >= 3 else ""
        # 无显式 modifier 时 tela 默认 fold；显式 :fold 也是 fold。
        return modifier in {"", "fold"}
    return False


# Payload field -> (flag, fix value, fix label) for capabilities that
# build_render_command treats as critical (an unsupported flag aborts the render).
PRECHECK_CRITICAL_CAPABILITY_FIELDS: tuple[tuple[str, str, Any, str], ...] = (
    ("checkpoint", "--checkpoint", "", "清空主模型"),
    ("negative_prompt", "--prompt-neg", "", "清空负向提示词"),
    ("text_encoder", "--text-encoder", "", "清除文本编码器"),
    ("image_vae", "--image-vae", "", "清除图像 VAE"),
    ("upscaler", "--upscaler", "", "关闭像素超分"),
    ("latent_upscaler", "--latent-upscaler", "", "关闭潜空间超分"),
    ("canvas", "--canvas", "", "清除画布素材"),
    ("mask", "--mask", "", "清除遮罩"),
    ("denoise", "--denoise", "", "清除重绘强度"),
    ("facefix", "--facefix", False, "关闭人脸修复"),
    ("controlnet", "--controlnet", "", "清除 ControlNet"),
    ("control", "--control", "", "清除控制素材"),
)


def _precheck_conflict(
    code: str,
    severity: str,
    message: str,
    fix_label: str = "",
    fix_patch: dict[str, Any] | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {"code": code, "severity": severity, "message": message}
    if fix_label and fix_patch:
        item["fix_label"] = fix_label
        item["fix_patch"] = dict(fix_patch)
    return item


def _precheck_float(value: Any, default: float | None = None) -> float | None:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _precheck_clean(value: Any) -> str:
    text = str(value or "").strip()
    return "" if text.lower() in {"off", "none"} else text


def precheck_render_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Collect render conflicts without building the command.

    Returns `{ok, errors, warnings, conflicts}`; each conflict may carry a
    `fix_label` + `fix_patch` (payload-shaped fields) for one-click repair.
    """
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def add(
        severity: str,
        code: str,
        message: str,
        fix_label: str = "",
        fix_patch: dict[str, Any] | None = None,
    ) -> None:
        item = _precheck_conflict(code, severity, message, fix_label, fix_patch)
        (errors if severity == "error" else warnings).append(item)

    mode = str(payload.get("mode") or "").strip().lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        add("error", "mode_invalid", "未知生成模式。")
        return {"ok": False, "errors": errors, "warnings": warnings, "conflicts": list(errors)}

    workflow = str(payload.get("workflow") or "").strip().lower()
    video_swap = workflow == "character"
    raw_storyboard = payload.get("storyboard")
    storyboard_active = isinstance(raw_storyboard, list) and len(raw_storyboard) > 0
    prompt = str(payload.get("prompt") or "").strip()
    negative_prompt = str(payload.get("negative_prompt") or "").strip()
    refs = payload.get("refs") if isinstance(payload.get("refs"), list) else []
    refmods = payload.get("refmods") if isinstance(payload.get("refmods"), list) else []
    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    canvas = str(payload.get("canvas") or "").strip()
    mask = str(payload.get("mask") or "").strip()
    dub = str(payload.get("dub") or "").strip()
    extend_clip = str(payload.get("extend_clip") or "").strip()
    extend_soft = bool(payload.get("extend_soft"))
    facefix = bool(payload.get("facefix"))
    latent_upscaler_raw = str(payload.get("latent_upscaler") or "").strip()
    upscaler_raw = str(payload.get("upscaler") or "").strip()
    spectral = str(payload.get("spectral") or "").strip()
    controlnet = str(payload.get("controlnet") or "").strip()
    dwd_adapter = str(payload.get("dwd_adapter") or "").strip()
    audio = str(payload.get("audio") or "generate").strip().lower()

    # --- Mode / media dependencies ---
    if storyboard_active and mode == "image":
        add("error", "storyboard_image", "H3-Image 模式不支持故事板分镜。",
            "关闭故事板", {"storyboard": []})
    if storyboard_active and video_swap:
        add("error", "storyboard_swap", "视频换人暂不支持故事板分镜。",
            "关闭故事板", {"storyboard": []})
    if not storyboard_active and not prompt:
        add("error", "prompt_missing", "请填写正向提示词。")
    if mode == "ref2va" and not refs and not refmods:
        add("error", "ref2va_refs_missing",
            "Ref2VA 至少需要一张参考图、一个视频、一段音频，或一个已烘焙的 RefMod。",
            "切换为文生视频", {"mode": "t2va", "workflow": "text"})
    if (
        mode == "fl2va"
        and not str(payload.get("first_frame") or "").strip()
        and not str(payload.get("last_frame") or "").strip()
    ):
        add("error", "fl2va_frames_missing", "FL2VA 模式至少需要首帧或尾帧图片。",
            "切换为文生视频", {"mode": "t2va", "workflow": "text"})
    if mode == "image" and any(
        isinstance(item, dict) and str(item.get("kind") or "") != "image" for item in refs
    ):
        add("error", "image_refs_invalid", "H3-Image 模式仅接受图片参考素材。")
    if not checkpoint:
        add("error", "checkpoint_missing", "还没有可用的主模型，请先选择主模型。")
    elif video_swap and not _is_character_swap_checkpoint(checkpoint):
        add("error", "swap_model_invalid",
            "视频换人需要使用 H3 Ref2VA（推荐 Singularity）主模型。",
            "清空主模型", {"checkpoint": ""})
    if video_swap:
        video_refs = [
            item for item in refs if isinstance(item, dict) and item.get("kind") == "video"
        ]
        image_refs = [
            item for item in refs if isinstance(item, dict) and item.get("kind") == "image"
        ]
        if not video_refs:
            add("error", "swap_video_missing", "视频换人需要上传一段带表演的参考视频。")
        elif len(video_refs) > 1:
            add("error", "swap_video_multiple", "视频换人一次只能使用一段表演参考视频。")
        if not image_refs and not refmods:
            add("error", "swap_image_missing", "视频换人需要人物参考图或角色 RefMod。")
    if str(payload.get("remake") or "").strip().lower() == "on" and not video_swap:
        add("error", "remake_requires_swap",
            "Viggle Remake（--remake on）仅支持「视频换人」工作流。",
            "关闭 Remake", {"remake": ""})

    # --- Numeric ranges ---
    steps_raw = payload.get("steps")
    try:
        steps_value = int(steps_raw) if steps_raw not in (None, "") else (6 if mode == "image" else 1)
    except (TypeError, ValueError):
        steps_value = 1
    cfg = _precheck_float(payload.get("cfg"), 1.0)
    if cfg is None:
        cfg = 1.0
    if steps_value < 1 or steps_value > 200:
        add("error", "steps_range", "采样步数应在 1 到 200 之间。")
    if cfg < 0 or cfg > 20:
        add("error", "cfg_range", "CFG 应在 0 到 20 之间。")
    if cfg > 1.0 and not storyboard_active and not negative_prompt:
        add("error", "cfg_requires_negative",
            "CFG 大于 1.0 时必须填写负向提示词（Tela 要求）。",
            "将 CFG 设为 1.0", {"cfg": 1.0, "guidance": "", "slg": ""})

    # --- Long video windowing ---
    try:
        frames_value = int(payload.get("frames") or 1)
    except (TypeError, ValueError):
        frames_value = 1
    if mode == "image":
        frames_value = 1
    long_video = (
        mode != "image"
        and not storyboard_active
        and frames_value > H3_MAX_SINGLE_PASS_FRAMES
    )
    if long_video:
        beat_count = count_prompt_window_beats(prompt)
        if beat_count < 2:
            add("error", "long_video_beats_missing",
                f"视频约 {frames_value / H3_FPS:.1f} 秒，超过约 22 秒单次稳定上限；"
                f"请在正向提示词中用 || 拆成至少 2 段（建议约 {recommend_long_video_beats(frames_value)} 段）。")
        if cfg > 1:
            add("error", "long_video_cfg_gt1", "长视频分窗模式不支持 CFG > 1.0。",
                "将 CFG 设为 1.0", {"cfg": 1})
        raw_frames = str(payload.get("window_frames") or "").strip()
        raw_overlap = str(payload.get("window_overlap") or "").strip()
        frames_auto = raw_frames in {"", "0"}
        overlap_auto = raw_overlap in {"", "0"}
        if frames_auto != overlap_auto:
            add("error", "window_half_filled",
                "长视频自动分窗需要将窗口帧数与窗口重叠同时留空，或同时填写手动值。",
                "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
        else:
            try:
                window_frames_value = int(raw_frames) if raw_frames else 0
                window_overlap_value = int(raw_overlap) if raw_overlap else 0
            except ValueError:
                window_frames_value, window_overlap_value = 0, 0
            if window_frames_value and window_overlap_value >= window_frames_value:
                add("error", "window_overlap_too_big", "窗口重叠必须小于窗口帧数。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})
            elif window_frames_value > H3_MAX_SINGLE_PASS_FRAMES:
                add("error", "window_frames_too_big",
                    f"单个窗口不能超过约 22 秒（{H3_MAX_SINGLE_PASS_FRAMES} 帧）。",
                    "清空窗口参数（自动）", {"window_frames": "", "window_overlap": ""})

    # --- Local edit / facefix ---
    denoise = _precheck_float(payload.get("denoise"), None)
    if denoise is not None and denoise < 1 and not canvas:
        add("error", "denoise_needs_canvas", "局部重绘需要在画布上进行，请先提供画布素材。",
            "清除重绘强度", {"denoise": ""})
    if facefix and not (canvas and mask):
        add("error", "facefix_needs_canvas_mask", "人脸修复需要同时提供画布与遮罩。",
            "关闭人脸修复", {"facefix": False})

    # --- Extend / dub ---
    if extend_clip and storyboard_active:
        add("error", "extend_storyboard", "故事板分镜与视频续写暂不支持同时使用，请二选一。",
            "清除续写视频", {"extend_clip": ""})
    if extend_clip and dub:
        add("error", "extend_dub", "视频续写与配音视频不能同时使用。",
            "清除续写视频", {"extend_clip": ""})
    if extend_clip and canvas and not extend_soft:
        add("error", "extend_canvas_soft",
            "视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。",
            "开启续写软引导", {"extend_soft": True})
    if not extend_clip and (
        str(payload.get("extend_frames") or "").strip()
        or payload.get("extend_at") not in (None, "")
        or payload.get("extend_no_audio")
        or extend_soft
    ):
        add("error", "extend_options_without_clip", "已填写续写选项，但还没有选择前续视频。",
            "清空续写选项",
            {"extend_frames": "", "extend_at": None, "extend_no_audio": False, "extend_soft": False})
    if workflow == "dub" and not dub:
        add("error", "dub_missing", "配音重制需要先上传源视频。")

    # --- Format checks ---
    for field, parser, label in (
        ("pins", _parse_pins, "关键帧固定"),
        ("knots", _parse_knots, "关键帧间隔"),
        ("shift", _parse_shift, "偏移校正"),
        ("video_preset", _parse_video_preset, "视频编码预设"),
        ("preview", _parse_preview_mode, "采样预览"),
    ):
        raw = payload.get(field)
        if raw in (None, ""):
            continue
        try:
            parser(raw)
        except ApiError as error:
            add("error", f"{field}_invalid", error.message, f"清除{label}", {field: ""})

    # --- Latent upscaler mutex (mirrors tela guards) ---
    if latent_upscaler_raw.lower() not in {"", "off", "none"}:
        try:
            latent_spec = _normalize_latent_upscaler_spec(
                payload.get("latent_upscaler"), Path(settings["models_dir"])
            )
            _validate_latent_upscaler(
                latent_spec,
                mode=mode,
                upscaler=_precheck_clean(upscaler_raw),
                facefix=facefix,
                spectral=_precheck_clean(spectral),
                dub=dub,
                extend_clip=extend_clip,
                extend_soft=extend_soft,
                window_frames=str(payload.get("window_frames") or ""),
                controlnet=_precheck_clean(controlnet),
                denoise=denoise,
                dwd_adapter=dwd_adapter,
                steps=steps_value,
                knots=str(payload.get("knots") or ""),
            )
        except ApiError as error:
            add("error", "latent_upscaler_conflict", error.message,
                "关闭潜空间超分", {"latent_upscaler": ""})

    # --- Pre-quantized checkpoint vs preset LoRA ---
    if (
        checkpoint
        and _is_prequantized_checkpoint(checkpoint)
        and _preset_has_fold_lora(preset, settings)
    ):
        add("error", "prequant_preset_fold",
            "当前是预量化 INT4/NVFP4 主模型，所选预设内置 :fold LoRA，Tela 会拒绝执行。",
            "清除预设", {"preset": ""})

    # --- Fixable warnings ---
    if (
        mode == "ref2va"
        and audio == "generate"
        and any(isinstance(item, dict) and item.get("kind") == "video" for item in refs)
    ):
        add("warning", "ref_video_audio_generate",
            "当前包含参考视频且音频模式为“自动生成”。如需沿用参考视频的声音，请改为“沿用参考音频”。",
            "沿用参考音频", {"audio": "forced"})

    # --- Engine capability gating (critical flags only) ---
    if isinstance(capabilities, dict) and capabilities.get("probed"):
        for field, flag, fix_value, label in PRECHECK_CRITICAL_CAPABILITY_FIELDS:
            raw = payload.get(field)
            if field == "image_vae" and mode != "image":
                continue
            if not raw:
                continue
            if supports_flag(capabilities, flag):
                continue
            add("error", f"unsupported_{field}",
                f"当前 Tela 不支持 {flag}，无法应用所选功能；请升级 Tela 或关闭该选项。",
                label, {field: fix_value})

    conflicts = [*errors, *warnings]
    return {"ok": not errors, "errors": errors, "warnings": warnings, "conflicts": conflicts}


def preview_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if str(payload.get("kind") or "").strip().lower() == "upscale":
        return preview_upscale_command(payload, settings, capabilities)
    extension = ".png" if str(payload.get("mode") or "").lower() == "image" else ".mp4"
    output_path = Path(settings["output_dir"]) / f"tela-preview{extension}"
    command, normalized = build_render_command(
        payload,
        settings,
        output_path,
        capabilities=capabilities,
    )
    if normalized["checkpoint"]:
        valid, message, _ = checkpoint_mode_check(
            Path(normalized["checkpoint"]),
            normalized["mode"],
        )
        if not valid:
            raise ApiError(message)
        if message:
            normalized["warnings"].append(message)
    return {
        "command": command_display(command),
        "arguments": command[1:],
        "warnings": normalized.get("warnings", []),
        "output_path": str(output_path),
        "estimate": normalized.get("estimate") or {},
    }


def upload_preview_url(value: Any) -> str:
    """Return the WebUI media URL for a file stored in the uploads cache."""
    try:
        path = Path(str(value or "").strip()).resolve()
        path.relative_to(UPLOADS_DIR.resolve())
    except (OSError, RuntimeError, ValueError):
        return ""
    if not path.is_file():
        return ""
    return "/api/uploads/" + urllib.parse.quote(path.name)


def public_job_params(params: Any) -> Any:
    if not isinstance(params, dict):
        return params
    value = dict(params)
    refs = params.get("refs")
    if isinstance(refs, list):
        public_refs = []
        for raw in refs:
            if not isinstance(raw, dict):
                public_refs.append(raw)
                continue
            item = dict(raw)
            if not str(item.get("url") or "").strip():
                item["url"] = upload_preview_url(item.get("path"))
            public_refs.append(item)
        value["refs"] = public_refs
    for path_key, url_key in (
        ("first_frame", "first_frame_url"),
        ("last_frame", "last_frame_url"),
        ("canvas", "canvas_url"),
        ("mask", "mask_url"),
        ("control", "control_url"),
        ("dub", "dub_url"),
        ("extend_clip", "extend_clip_url"),
        ("source", "source_url"),
    ):
        if not str(value.get(url_key) or "").strip() and value.get(path_key):
            value[url_key] = upload_preview_url(value.get(path_key))
    return value


def public_job(job: dict[str, Any], origin: str | None = None) -> dict[str, Any]:
    value = {
        key: item
        for key, item in job.items()
        if key not in {"output_path", "log_path", "hud_lines", "hud_status"}
    }
    value["params"] = public_job_params(job.get("params"))
    value["kind"] = job.get("kind") or "render"
    value["origin"] = _job_origin(job) if origin is None else origin
    output_path = Path(job.get("output_path") or "")
    value["output_available"] = output_path.is_file()
    if (
        value["output_available"]
        and job.get("status") == "completed"
        and job.get("expose_output", True)
    ):
        value["output_url"] = f"/api/jobs/{job['id']}/output"
    else:
        value["output_url"] = ""
    if job.get("status") == "running" and job.get("started_epoch"):
        value["elapsed_s"] = round(max(0.0, time.time() - float(job["started_epoch"])), 2)
    value["peak_vram_mb"] = int(job.get("peak_vram_mb") or 0)
    value["diagnosis"] = diagnose_job_error(job)
    return value


# 与前端 workflows.js 的 workflowLabel(shortTitle) 保持一致，供作品库服务端筛选。
JOB_WORKFLOW_LABELS = {
    "text": "文生视频",
    "frames": "首尾帧",
    "character": "视频换人",
    "reference": "参考生视频",
    "storyboard": "短剧分镜",
    "extend": "续写",
    "dub": "配音重制",
    "edit": "局部重绘",
    "image": "图片创作",
    "upscale": "超分",
}


def _job_basename(value: Any) -> str:
    return str(value or "").replace("\\", "/").rsplit("/", 1)[-1].strip()


def _job_workflow_id(params: dict[str, Any]) -> str:
    """Mirror workflows.js workflowForParams so the library can filter server-side."""
    if params.get("kind") == "upscale" or params.get("mode") == "upscale":
        return "upscale"
    mode = params.get("mode") or "t2va"
    if params.get("workflow") == "character":
        return "character"
    refmods = params.get("refmods")
    if isinstance(refmods, list):
        has_refmods = len(refmods) > 0
    else:
        has_refmods = bool(str(refmods or "").split())
    storyboard = params.get("storyboard")
    if isinstance(storyboard, list) and len(storyboard) > 0:
        return "storyboard"
    if params.get("extend_clip"):
        return "extend"
    if params.get("dub"):
        return "dub"
    if params.get("canvas"):
        return "edit"
    if mode == "ref2va" and has_refmods:
        return "character"
    if mode == "ref2va":
        return "reference"
    if mode == "image":
        return "image"
    if mode == "fl2va":
        return "frames"
    return "text"


def _job_is_image(job: dict[str, Any]) -> bool:
    """Mirror LibraryPage.jsx isImageJob."""
    params = job.get("params") if isinstance(job.get("params"), dict) else {}
    if params.get("kind") == "upscale" or params.get("mode") == "upscale":
        return params.get("source_kind") == "image"
    extension = str(job.get("output_extension") or "").lower()
    if extension:
        return extension in UPSCALE_IMAGE_EXTENSIONS
    return params.get("mode") == "image"


def _job_lora_names(params: dict[str, Any]) -> list[str]:
    loras = params.get("loras")
    if not isinstance(loras, list):
        return []
    names = []
    for item in loras:
        name = _job_basename(item.get("path") if isinstance(item, dict) else "")
        if name:
            names.append(name)
    return names


JOB_ORIGIN_STUDIO = "studio"
JOB_ORIGIN_DRAMA = "drama"


def _normalized_origin(payload: Any) -> str:
    value = payload.get("origin") if isinstance(payload, dict) else ""
    text = str(value or "").strip().lower()
    return JOB_ORIGIN_DRAMA if text == JOB_ORIGIN_DRAMA else JOB_ORIGIN_STUDIO


def _job_origin(job: dict[str, Any], drama_job_ids: set[str] | None = None) -> str:
    """Return which workspace created a job: ``studio`` (创作台) or ``drama`` (短剧)."""
    explicit = str(job.get("origin") or "").strip().lower()
    if explicit in {JOB_ORIGIN_STUDIO, JOB_ORIGIN_DRAMA}:
        return explicit
    params = job.get("params") if isinstance(job.get("params"), dict) else {}
    params_origin = str(params.get("origin") or "").strip().lower()
    if params_origin in {JOB_ORIGIN_STUDIO, JOB_ORIGIN_DRAMA}:
        return params_origin
    if drama_job_ids and str(job.get("id") or "") in drama_job_ids:
        return JOB_ORIGIN_DRAMA
    return JOB_ORIGIN_STUDIO


def collect_drama_job_ids(
    projects: Any = None,
    series_list: Any = None,
) -> set[str]:
    """Collect job ids that belong to short-drama projects/series.

    Only generation references count (asset generation, shot render/keyframe,
    extension, episode render). ``source_job_id`` is deliberately ignored:
    picking a 创作台 work from the library as a drama reference must not
    reclassify that original work as a drama output.
    """
    ids: set[str] = set()

    def add(value: Any) -> None:
        text = str(value or "").strip()
        if text:
            ids.add(text)

    def visit_assets(items: Any) -> None:
        if not isinstance(items, list):
            return
        for asset in items:
            if isinstance(asset, dict):
                add(asset.get("generation_job_id"))

    if isinstance(projects, list):
        for project in projects:
            if not isinstance(project, dict):
                continue
            add(project.get("render_job_id"))
            visit_assets(project.get("characters"))
            visit_assets(project.get("scenes"))
            for shot in project.get("shots") or []:
                if isinstance(shot, dict):
                    add(shot.get("job_id"))
                    add(shot.get("keyframe_job_id"))
            for extension in project.get("extensions") or []:
                if isinstance(extension, dict):
                    add(extension.get("job_id"))
    if isinstance(series_list, list):
        for series in series_list:
            if not isinstance(series, dict):
                continue
            visit_assets(series.get("characters"))
            visit_assets(series.get("scenes"))
    return ids


def _query_int(
    query: dict[str, list[str]],
    name: str,
    default: int,
    minimum: int = 0,
    maximum: int | None = None,
) -> int:
    raw = (query.get(name) or [""])[0]
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    value = max(minimum, value)
    if maximum is not None:
        value = min(maximum, value)
    return value


def _pid_alive(pid: Any) -> bool:
    try:
        value = int(pid)
    except (TypeError, ValueError):
        return False
    if value <= 0:
        return False
    if os.name == "nt":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, value)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return exit_code.value == 259
            return False
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(value, 0)
        return True
    except OSError:
        return False


def _query_gpu_memory_used_mb(device: Any) -> int:
    executable = shutil.which("nvidia-smi")
    if not executable:
        return 0
    command = [
        executable,
        "--query-gpu=memory.used",
        "--format=csv,noheader,nounits",
    ]
    device_text = str(device or "").strip()
    if device_text and device_text != "auto":
        command.extend(["-i", device_text])
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return 0
    if completed.returncode != 0:
        return 0
    values: list[int] = []
    for line in completed.stdout.splitlines():
        try:
            values.append(int(line.strip()))
        except ValueError:
            continue
    return max(values) if values else 0


def _find_ffmpeg(settings: dict[str, Any]) -> str:
    configured = shutil.which("ffmpeg")
    if configured:
        return configured
    tela_path = str(settings.get("tela_path") or "").strip()
    if not tela_path:
        return ""
    tela = Path(tela_path)
    candidates = (
        tela.with_name("ffmpeg.exe"),
        tela.parent / "ffmpeg.exe",
        tela.parent.parent / "ffmpeg.exe",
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
        candidates.extend(
            (
                tela.with_name("ffprobe.exe"),
                tela.parent / "ffprobe.exe",
                tela.parent.parent / "ffprobe.exe",
            )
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
) -> None:
    normalized = str(position or "first").strip().lower()
    if normalized not in {"first", "last"}:
        raise ApiError("帧位置必须是 first 或 last。")
    ffmpeg = _find_ffmpeg(settings)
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
        ffprobe = _find_ffprobe(settings, ffmpeg)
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


def build_watermark_filter(font_path: Path, text_path: Path) -> str:
    font = _escape_ffmpeg_filter_path(font_path)
    text = _escape_ffmpeg_filter_path(text_path)
    return (
        f"drawtext=fontfile='{font}':textfile='{text}':"
        "fontcolor=0x9AA0A6@0.72:fontsize=32:"
        "x=w-tw-24:y=h-th-24:"
        "shadowcolor=black@0.40:shadowx=1:shadowy=1"
    )


def apply_watermark_to_file(
    output_path: Path,
    watermark: dict[str, Any],
    settings: dict[str, Any],
) -> tuple[bool, str]:
    if not watermark.get("applies"):
        return False, ""
    if not output_path.is_file() or output_path.stat().st_size <= 0:
        return False, "输出文件不存在或为空，水印未添加。"
    ffmpeg = _find_ffmpeg(settings)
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
        filter_value = build_watermark_filter(font, text_path)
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


def _drama_text(value: Any, limit: int = 4000) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    return text[:limit]


def _drama_id(value: Any, prefix: str) -> str:
    text = str(value or "").strip()
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", text):
        return text
    return f"{prefix}-{secrets.token_hex(6)}"


def _drama_asset(raw: Any, kind: str) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    prefix = "character" if kind == "character" else "scene"
    asset = {
        "id": _drama_id(raw.get("id"), prefix),
        "name": _drama_text(raw.get("name"), 120) or ("未命名角色" if kind == "character" else "未命名场景"),
        "description": _drama_text(raw.get("description"), 6000),
        "style": _drama_text(raw.get("style"), 2000),
        "ref_path": _drama_text(raw.get("ref_path"), 2000),
        "ref_url": _drama_text(raw.get("ref_url"), 2000),
        "refmod": _drama_text(raw.get("refmod"), 500),
        "generation_job_id": _drama_text(raw.get("generation_job_id"), 120),
        "source_job_id": _drama_text(raw.get("source_job_id"), 120),
        "status": _drama_text(raw.get("status"), 40) or "draft",
    }
    if kind == "character":
        asset["appearance"] = _drama_text(raw.get("appearance"), 3000)
        asset["voice"] = _drama_text(raw.get("voice"), 1000)
    return asset


def _drama_shot(raw: Any, index: int) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    prompt = _drama_text(raw.get("prompt"), 4000)
    try:
        seconds = float(raw.get("seconds") or 5)
    except (TypeError, ValueError):
        seconds = 5.0
    if not math.isfinite(seconds):
        seconds = 5.0
    seconds = min(120.0, max(0.2, seconds))
    character_ids = raw.get("character_ids")
    if not isinstance(character_ids, list):
        character_ids = []
    cleaned_ids: list[str] = []
    for item in character_ids[:16]:
        value = _drama_text(item, 80)
        if value and value not in cleaned_ids:
            cleaned_ids.append(value)
    return {
        "id": _drama_id(raw.get("id"), f"shot-{index + 1}"),
        "prompt": prompt,
        "seconds": round(seconds, 2),
        "chain": bool(raw.get("chain", index > 0)),
        "character_ids": cleaned_ids,
        "scene_id": _drama_text(raw.get("scene_id"), 80),
        "negative_prompt": _drama_text(raw.get("negative_prompt"), 4000),
        "seed": raw.get("seed") if raw.get("seed") not in (None, "") else None,
        "steps": raw.get("steps") if raw.get("steps") not in (None, "") else None,
        "cfg": raw.get("cfg") if raw.get("cfg") not in (None, "") else None,
        "status": _drama_text(raw.get("status"), 40) or "draft",
        "job_id": _drama_text(raw.get("job_id"), 120),
        "output_url": _drama_text(raw.get("output_url"), 2000),
        "output_path": _drama_text(raw.get("output_path"), 2000),
        "output_name": _drama_text(raw.get("output_name"), 500),
        "source_job_id": _drama_text(raw.get("source_job_id"), 120),
        "keyframe_url": _drama_text(raw.get("keyframe_url"), 2000),
        "keyframe_path": _drama_text(raw.get("keyframe_path"), 2000),
        "keyframe_job_id": _drama_text(raw.get("keyframe_job_id"), 120),
        "keyframe_status": _drama_text(raw.get("keyframe_status"), 40),
    }


def _drama_extension(raw: Any, index: int) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    try:
        seconds = float(raw.get("seconds") or 5)
    except (TypeError, ValueError):
        seconds = 5.0
    if not math.isfinite(seconds):
        seconds = 5.0
    return {
        "id": _drama_id(raw.get("id"), f"extension-{index + 1}"),
        "source_path": _drama_text(raw.get("source_path"), 2000),
        "source_name": _drama_text(raw.get("source_name"), 500),
        "source_url": _drama_text(raw.get("source_url"), 2000),
        "prompt": _drama_text(raw.get("prompt"), 4000),
        "seconds": round(min(120.0, max(0.2, seconds)), 2),
        "status": _drama_text(raw.get("status"), 40) or "draft",
        "job_id": _drama_text(raw.get("job_id"), 120),
        "output_url": _drama_text(raw.get("output_url"), 2000),
        "output_path": _drama_text(raw.get("output_path"), 2000),
        "output_name": _drama_text(raw.get("output_name"), 500),
        "created_at": _drama_text(raw.get("created_at"), 80),
    }


def _normalize_drama_model(model: Any) -> dict[str, Any]:
    model = model if isinstance(model, dict) else {}
    model_loras: list[dict[str, Any]] = []
    raw_loras = model.get("loras")
    if isinstance(raw_loras, list):
        for raw in raw_loras[:32]:
            if not isinstance(raw, dict):
                continue
            path = _drama_text(raw.get("path"), 2000)
            if not path:
                continue
            try:
                strength = float(raw.get("strength", 1.0))
            except (TypeError, ValueError):
                strength = 1.0
            if not math.isfinite(strength):
                strength = 1.0
            modifier = _drama_text(raw.get("modifier"), 20).lower()
            if modifier not in {"", "fold", "branch", "ref"}:
                modifier = ""
            model_loras.append(
                {
                    "path": path,
                    "strength": round(min(5.0, max(0.0, strength)), 3),
                    "modifier": modifier,
                }
            )
    quant_value = model.get("quant")
    if isinstance(quant_value, list):
        quant_text = " ".join(_drama_text(item, 80) for item in quant_value[:16])
    else:
        quant_text = _drama_text(quant_value, 500)
    return {
        "checkpoint": _drama_text(model.get("checkpoint"), 2000),
        "text_encoder": _drama_text(model.get("text_encoder"), 2000),
        "sampler": _drama_text(model.get("sampler"), 60),
        "steps": _drama_text(model.get("steps"), 20),
        "cfg": _drama_text(model.get("cfg"), 20),
        "preset": _drama_text(model.get("preset"), 500),
        "knots": _drama_text(model.get("knots"), 2000),
        "shift": _drama_text(model.get("shift"), 500),
        "quant": quant_text,
        "spark": bool(model.get("spark", True)),
        "loras": model_loras,
    }


def _normalize_drama_series(payload: dict[str, Any], series_id: str = "") -> dict[str, Any]:
    now = utc_now()
    characters = payload.get("characters")
    scenes = payload.get("scenes")
    return {
        "id": _drama_id(series_id or payload.get("id"), "series"),
        "title": _drama_text(payload.get("title"), 120) or "未命名短剧",
        "style": _drama_text(payload.get("style"), 6000),
        "aspect": _drama_text(payload.get("aspect"), 20) or "16:9",
        "megapixels": _drama_text(payload.get("megapixels"), 20) or "1.5",
        "precision": _drama_text(payload.get("precision"), 20) or "int4",
        "audio": _drama_text(payload.get("audio"), 40) or "generate",
        "state_carry": _drama_text(payload.get("state_carry"), 4000),
        "model": _normalize_drama_model(payload.get("model")),
        "characters": [
            item
            for item in (
                _drama_asset(raw, "character")
                for raw in (characters if isinstance(characters, list) else [])[:64]
            )
            if item
        ],
        "scenes": [
            item
            for item in (
                _drama_asset(raw, "scene")
                for raw in (scenes if isinstance(scenes, list) else [])[:64]
            )
            if item
        ],
        "created_at": _drama_text(payload.get("created_at"), 80) or now,
        "updated_at": now,
    }


def _normalize_drama_project(payload: dict[str, Any], project_id: str = "") -> dict[str, Any]:
    now = utc_now()
    characters = payload.get("characters")
    scenes = payload.get("scenes")
    shots = payload.get("shots")
    extensions = payload.get("extensions")
    model = payload.get("model")
    project = {
        "id": _drama_id(project_id or payload.get("id"), "drama"),
        "series_id": _drama_id(payload.get("series_id"), "series") if payload.get("series_id") else "",
        "title": _drama_text(payload.get("title"), 120) or "未命名短剧",
        "script": _drama_text(payload.get("script"), 12000),
        "style": _drama_text(payload.get("style"), 6000),
        "aspect": _drama_text(payload.get("aspect"), 20) or "16:9",
        "megapixels": _drama_text(payload.get("megapixels"), 20) or "1.5",
        "precision": _drama_text(payload.get("precision"), 20) or "int4",
        "audio": _drama_text(payload.get("audio"), 40) or "generate",
        "model": _normalize_drama_model(model),
        "characters": [
            item
            for item in (
                _drama_asset(raw, "character")
                for raw in (characters if isinstance(characters, list) else [])[:64]
            )
            if item
        ],
        "scenes": [
            item
            for item in (
                _drama_asset(raw, "scene")
                for raw in (scenes if isinstance(scenes, list) else [])[:64]
            )
            if item
        ],
        "shots": [
            item
            for item in (
                _drama_shot(raw, index)
                for index, raw in enumerate((shots if isinstance(shots, list) else [])[:128])
            )
            if item
        ],
        "extensions": [
            item
            for item in (
                _drama_extension(raw, index)
                for index, raw in enumerate((extensions if isinstance(extensions, list) else [])[:64])
            )
            if item
        ],
        "render_job_id": _drama_text(payload.get("render_job_id"), 120),
        "render_status": _drama_text(payload.get("render_status"), 40),
        "render_output_url": _drama_text(payload.get("render_output_url"), 2000),
        "status": _drama_text(payload.get("status"), 40) or "draft",
        "created_at": _drama_text(payload.get("created_at"), 80) or now,
        "updated_at": now,
    }
    return project


def validate_drama_project(project: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    model = project.get("model") if isinstance(project.get("model"), dict) else {}
    checkpoint = project.get("checkpoint") or model.get("checkpoint")
    if not checkpoint:
        errors.append("请选择视频主模型。")

    characters = project.get("characters") or []
    scenes = project.get("scenes") or []
    shots = project.get("shots") or []
    extensions = project.get("extensions") or []
    if not shots and not extensions:
        errors.append("请先添加分镜或续写段。")
    if shots:
        if not project.get("style"):
            warnings.append("未填写统一影像风格，各镜头的视觉一致性可能不足。")
        missing_characters: list[str] = []
        missing_scenes: list[str] = []
        promptless_shots: list[int] = []
        for index, shot in enumerate(shots, 1):
            if not shot.get("prompt"):
                promptless_shots.append(index)
            for character_id in shot.get("character_ids") or []:
                character = next(
                    (item for item in characters if item.get("id") == character_id),
                    None,
                )
                if character and not character.get("ref_path"):
                    name = character.get("name") or "未命名角色"
                    if name not in missing_characters:
                        missing_characters.append(name)
            if shot.get("scene_id"):
                scene = next(
                    (item for item in scenes if item.get("id") == shot.get("scene_id")),
                    None,
                )
                if scene and not scene.get("ref_path"):
                    name = scene.get("name") or "未命名场景"
                    if name not in missing_scenes:
                        missing_scenes.append(name)
        if promptless_shots:
            preview = "、".join(f"第 {i} 镜" for i in promptless_shots[:6])
            more = f" 等 {len(promptless_shots)} 镜" if len(promptless_shots) > 6 else ""
            errors.append(f"{preview}{more}缺少提示词。")
        if missing_characters:
            errors.append(f"以下角色还没有参考图：{'、'.join(missing_characters)}。请在「角色」页补齐。")
        if missing_scenes:
            errors.append(f"以下场景还没有参考图：{'、'.join(missing_scenes)}。请在「场景」页补齐。")
        if not characters:
            warnings.append("尚未创建角色，人物身份连续性会依赖提示词描述。")
        if not scenes:
            warnings.append("尚未创建场景，空间与光线连续性会依赖提示词描述。")
        if all(not item.get("refmod") for item in characters):
            warnings.append("角色尚未绑定 RefMod，跨镜头人物一致性可能不够稳定。")

    for index, extension in enumerate(extensions, 1):
        if not extension.get("source_path"):
            errors.append(f"第 {index} 个续写段缺少前续视频。")
        if not extension.get("prompt"):
            errors.append(f"第 {index} 个续写段缺少提示词。")

    status = "blocked" if errors else ("ready" if not warnings else "attention")
    return {
        "ok": not errors,
        "status": status,
        "errors": errors,
        "warnings": warnings,
        "counts": {
            "characters": len(characters),
            "scenes": len(scenes),
            "shots": len(shots),
            "extensions": len(extensions),
        },
    }


def _extract_json_array(content: str) -> list[Any]:
    """Extract the first JSON array from an AI response, tolerating code fences."""
    text = str(content or "").strip()
    if text.startswith("```"):
        text = text[3:]
        if text.lower().startswith("json"):
            text = text[4:]
        text = text.strip()
        if text.endswith("```"):
            text = text[:-3].strip()
    start = text.find("[")
    end = text.rfind("]")
    if start < 0 or end <= start:
        raise ApiError("AI 没有返回分镜列表（JSON 数组）。", 502)
    try:
        parsed = json.loads(text[start:end + 1])
    except (ValueError, UnicodeDecodeError) as error:
        raise ApiError("AI 返回的分镜格式无效，请重试。", 502) from error
    return parsed if isinstance(parsed, list) else []


def _normalize_ai_storyboard(
    raw_shots: list[Any],
    characters: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
    max_shots: int = 24,
) -> list[dict[str, Any]]:
    """Turn AI-returned shot dicts into editable shot payloads, mapping names to ids."""
    char_by_name = {
        str(item.get("name", "")).strip(): str(item.get("id", ""))
        for item in characters if isinstance(item, dict) and item.get("id")
    }
    scene_by_name = {
        str(item.get("name", "")).strip(): str(item.get("id", ""))
        for item in scenes if isinstance(item, dict) and item.get("id")
    }
    result: list[dict[str, Any]] = []
    for raw in raw_shots[:max_shots]:
        if not isinstance(raw, dict):
            continue
        prompt = _drama_text(raw.get("prompt") or raw.get("画面") or raw.get("shot"), 4000)
        if not prompt:
            continue
        dialogue = _drama_text(raw.get("dialogue") or raw.get("台词"), 1200)
        if dialogue and dialogue not in prompt:
            prompt = f"{prompt}\n台词：{dialogue}"
        raw_chars = raw.get("characters") or raw.get("角色") or []
        if isinstance(raw_chars, str):
            raw_chars = [part for part in re.split(r"[、,，/]", raw_chars) if part.strip()]
        char_ids: list[str] = []
        for name in raw_chars if isinstance(raw_chars, list) else []:
            key = str(name).strip()
            matched = char_by_name.get(key)
            if not matched:
                matched = next((cid for cname, cid in char_by_name.items() if key and (key in cname or cname in key)), "")
            if matched and matched not in char_ids:
                char_ids.append(matched)
        scene_name = _drama_text(raw.get("scene") or raw.get("场景"), 120)
        scene_id = scene_by_name.get(scene_name, "")
        if not scene_id and scene_name:
            scene_id = next((sid for sname, sid in scene_by_name.items() if scene_name in sname or sname in scene_name), "")
        try:
            seconds = float(raw.get("seconds") or raw.get("时长") or 5)
        except (TypeError, ValueError):
            seconds = 5.0
        if not math.isfinite(seconds):
            seconds = 5.0
        result.append({
            "prompt": prompt,
            "seconds": round(min(15.0, max(1.0, seconds)), 2),
            "character_ids": char_ids,
            "scene_id": scene_id,
        })
    return result


class DramaProjectStore:
    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or DRAMA_PROJECTS_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()

    def _path(self, project_id: str) -> Path:
        value = str(project_id or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ApiError("短剧项目 ID 无效。", 400)
        path = (self.directory / f"{value}.json").resolve()
        if path.parent != self.directory.resolve():
            raise ApiError("短剧项目路径无效。", 403)
        return path

    def list(self) -> list[dict[str, Any]]:
        with self.lock:
            projects = []
            for path in self.directory.glob("*.json"):
                value = read_json(path, None)
                if isinstance(value, dict) and value.get("id"):
                    projects.append(value)
            projects.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
            return projects

    def get(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("短剧项目不存在。", 404)
        return value

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        project = _normalize_drama_project(payload)
        with self.lock:
            write_json_atomic(self._path(project["id"]), project)
        return project

    def update(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        existing = self.get(project_id)
        merged = {**existing, **payload, "id": project_id, "created_at": existing.get("created_at")}
        project = _normalize_drama_project(merged, project_id)
        with self.lock:
            write_json_atomic(self._path(project_id), project)
        return project

    def delete(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        if not path.is_file():
            raise ApiError("短剧项目不存在。", 404)
        with self.lock:
            path.unlink()
        return {"ok": True, "id": project_id}

    def preflight(self, project_id: str) -> dict[str, Any]:
        project = self.get(project_id)
        validation = validate_drama_project(project)
        validation["project"] = project
        return validation


class DramaSeriesStore:
    """Shared asset library for a drama series (characters, scenes, style and model).

    An episode project references a series by id; the series is the single source of
    truth for reusable assets, so editing a character once updates every episode.
    """

    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or DRAMA_SERIES_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()

    def _path(self, series_id: str) -> Path:
        value = str(series_id or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ApiError("短剧系列 ID 无效。", 400)
        path = (self.directory / f"{value}.json").resolve()
        if path.parent != self.directory.resolve():
            raise ApiError("短剧系列路径无效。", 403)
        return path

    def list(self) -> list[dict[str, Any]]:
        with self.lock:
            series = []
            for path in self.directory.glob("*.json"):
                value = read_json(path, None)
                if isinstance(value, dict) and value.get("id"):
                    series.append(value)
            series.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
            return series

    def get(self, series_id: str) -> dict[str, Any]:
        path = self._path(series_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("短剧系列不存在。", 404)
        return value

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        series = _normalize_drama_series(payload)
        with self.lock:
            write_json_atomic(self._path(series["id"]), series)
        return series

    def update(self, series_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        existing = self.get(series_id)
        merged = {**existing, **payload, "id": series_id, "created_at": existing.get("created_at")}
        series = _normalize_drama_series(merged, series_id)
        with self.lock:
            write_json_atomic(self._path(series_id), series)
        return series

    def delete(self, series_id: str) -> dict[str, Any]:
        path = self._path(series_id)
        if not path.is_file():
            raise ApiError("短剧系列不存在。", 404)
        with self.lock:
            path.unlink()
        return {"ok": True, "id": series_id}


class JobManager:
    def __init__(
        self,
        settings_store: SettingsStore,
        jobs_file: Path | None = None,
    ) -> None:
        self.settings_store = settings_store
        self.jobs_file = jobs_file or JOBS_FILE
        self.lock = threading.RLock()
        self.jobs: dict[str, dict[str, Any]] = {}
        self.queue: queue.Queue[str | None] = queue.Queue()
        self.current_process: subprocess.Popen[str] | None = None
        self.current_id: str | None = None
        self.stop_event = threading.Event()
        # 由 App 注入：返回所有被短剧项目/系列引用的生成任务 id，用于归类旧任务。
        self.drama_job_ids_provider: Any = None
        self._load()
        self.worker = threading.Thread(target=self._worker_loop, name="tela-worker", daemon=True)
        self.worker.start()

    def _load(self) -> None:
        loaded = read_json(self.jobs_file, [])
        if not isinstance(loaded, list):
            return
        changed = False
        for job in loaded:
            if not isinstance(job, dict) or not job.get("id"):
                continue
            if job.get("status") in {"queued", "running"}:
                output_path = Path(job.get("output_path") or "")
                output_ready = output_path.is_file() and output_path.stat().st_size > 0
                if job.get("status") == "running" and _pid_alive(job.get("pid")) and not output_ready:
                    # 渲染进程在服务重启后仍在运行，保留 running 状态由 _reconcile_orphans 追踪
                    pass
                elif output_ready:
                    job["status"] = "completed"
                    job["progress"] = 100.0
                    job["error"] = ""
                    job["finished_at"] = job.get("finished_at") or utc_now()
                    if job.get("started_epoch"):
                        job["elapsed_s"] = round(
                            max(0.0, time.time() - float(job["started_epoch"])), 2
                        )
                    changed = True
                else:
                    job["status"] = "interrupted"
                    job["error"] = "WebUI 上次关闭时任务尚未完成。"
                    job["finished_at"] = utc_now()
                    changed = True
            self.jobs[str(job["id"])] = job
        if changed:
            self._persist()

    def _reconcile_orphans(self) -> None:
        """收尾服务重启后遗留的任务：进程已退出或输出文件已生成时更新状态。"""
        changed = False
        with self.lock:
            for job in self.jobs.values():
                if self.current_id and self.current_id == job.get("id"):
                    # 本进程正在执行的任务由 worker 收尾
                    continue
                status = job.get("status")
                if status not in {"running", "interrupted"}:
                    continue
                output_path = Path(job.get("output_path") or "")
                output_ready = output_path.is_file() and output_path.stat().st_size > 0
                if status == "running":
                    if job.get("pid"):
                        if _pid_alive(job["pid"]):
                            continue
                    else:
                        started_epoch = job.get("started_epoch")
                        if started_epoch and time.time() - float(started_epoch) < 30:
                            continue
                    if output_ready:
                        job["status"] = "completed"
                        job["progress"] = 100.0
                        job["error"] = ""
                        job["finished_at"] = job.get("finished_at") or utc_now()
                        if job.get("started_epoch"):
                            job["elapsed_s"] = round(
                                max(0.0, time.time() - float(job["started_epoch"])), 2
                            )
                        self._append_log(job, f"[done] 输出完成：{output_path.name}")
                        self._write_sidecar(job)
                    else:
                        job["status"] = "interrupted"
                        job["error"] = job.get("error") or "渲染进程已退出，未生成输出。"
                        job["finished_at"] = job.get("finished_at") or utc_now()
                    changed = True
                elif status == "interrupted" and output_ready:
                    job["status"] = "completed"
                    job["progress"] = 100.0
                    job["error"] = ""
                    job["finished_at"] = job.get("finished_at") or utc_now()
                    if job.get("started_epoch"):
                        job["elapsed_s"] = round(
                            max(0.0, time.time() - float(job["started_epoch"])), 2
                        )
                    self._append_log(job, f"[done] 输出完成：{output_path.name}")
                    self._write_sidecar(job)
                    changed = True
        if changed:
            self._persist()

    def _persist(self) -> None:
        with self.lock:
            ordered = sorted(
                self.jobs.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            persisted = [
                {
                    key: value
                    for key, value in job.items()
                    if key not in {"hud_lines", "hud_status"}
                }
                for job in ordered
            ]
            write_json_atomic(self.jobs_file, persisted)

    def list_jobs(self, include_internal: bool = False) -> list[dict[str, Any]]:
        return self.list_jobs_page(include_internal=include_internal)["jobs"]

    def list_jobs_page(
        self,
        include_internal: bool = False,
        offset: int = 0,
        limit: int = 200,
        category: str = "",
        workflow: str = "",
        checkpoint: str = "",
        lora: str = "",
        status: str = "",
        origin: str = "",
        q: str = "",
        sort: str = "newest",
    ) -> dict[str, Any]:
        """分页返回任务列表，并附带分类计数与筛选项。

        不带参数调用时等价于旧的 ``list_jobs()``（按创建时间倒序的前 200 条），
        作品库通过 offset/limit 与筛选参数逐页读取，不再受 200 条上限限制。

        计数与筛选项按「除自身维度外」的其他条件动态收敛：选中「短剧」后，
        视频/图片计数和工作流、主模型、LoRA 选项只反映短剧作品，避免出现
        顶部计数与筛选结果互相矛盾。
        """
        self._reconcile_orphans()
        with self.lock:
            jobs = sorted(
                (
                    job
                    for job in self.jobs.values()
                    if include_internal or job.get("kind") != "refmod"
                ),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )

        provider = self.drama_job_ids_provider
        drama_ids = set(provider() or ()) if callable(provider) else set()
        origins = {job.get("id"): _job_origin(job, drama_ids) for job in jobs}

        def job_params(job: dict[str, Any]) -> dict[str, Any]:
            params = job.get("params")
            return params if isinstance(params, dict) else {}

        def workflow_label(job: dict[str, Any]) -> str:
            return JOB_WORKFLOW_LABELS.get(_job_workflow_id(job_params(job)), "")

        def checkpoint_name(job: dict[str, Any]) -> str:
            return _job_basename(job_params(job).get("checkpoint"))

        def lora_names(job: dict[str, Any]) -> list[str]:
            return _job_lora_names(job_params(job))

        query_tokens = [token for token in str(q or "").strip().lower().split() if token]

        def job_search_text(job: dict[str, Any]) -> str:
            params = job_params(job)
            return " ".join(
                (
                    str(job.get("title") or ""),
                    str(job.get("id") or ""),
                    str(params.get("prompt") or ""),
                    str(params.get("negative_prompt") or ""),
                    str(params.get("name") or ""),
                )
            ).lower()

        def match_query(job: dict[str, Any]) -> bool:
            if not query_tokens:
                return True
            haystack = job_search_text(job)
            return all(token in haystack for token in query_tokens)

        def match_origin(job: dict[str, Any]) -> bool:
            if origin not in {JOB_ORIGIN_STUDIO, JOB_ORIGIN_DRAMA}:
                return True
            return origins.get(job.get("id")) == origin

        def match_category(job: dict[str, Any]) -> bool:
            if category == "image":
                return _job_is_image(job)
            if category == "video":
                return not _job_is_image(job)
            return True

        def match_workflow(job: dict[str, Any]) -> bool:
            return not workflow or workflow_label(job) == workflow

        def match_checkpoint(job: dict[str, Any]) -> bool:
            return not checkpoint or checkpoint_name(job) == checkpoint

        def match_lora(job: dict[str, Any]) -> bool:
            return not lora or lora in lora_names(job)

        def match_status(job: dict[str, Any]) -> bool:
            job_status = job.get("status")
            if status == "success":
                return job_status == "completed"
            if status == "failed":
                return job_status == "failed"
            if status == "active":
                return job_status in {"queued", "running"}
            if status == "canceled":
                return job_status in {"canceled", "interrupted"}
            return True

        predicates = {
            "origin": match_origin,
            "category": match_category,
            "workflow": match_workflow,
            "checkpoint": match_checkpoint,
            "lora": match_lora,
            "status": match_status,
            "q": match_query,
        }

        def matches(job: dict[str, Any], skip: tuple[str, ...] = ()) -> bool:
            return all(
                predicate(job)
                for name, predicate in predicates.items()
                if name not in skip
            )

        # 分类计数与筛选项基于全部任务，但会按其他已选条件收敛。
        counts = {"all": 0, "video": 0, "image": 0}
        origin_counts = {"all": 0, JOB_ORIGIN_STUDIO: 0, JOB_ORIGIN_DRAMA: 0}
        workflows: set[str] = set()
        checkpoints: set[str] = set()
        loras: set[str] = set()
        for job in jobs:
            if matches(job, skip=("category",)):
                counts["all"] += 1
                counts["image" if _job_is_image(job) else "video"] += 1
            if matches(job, skip=("origin",)):
                job_origin = origins.get(job.get("id")) or JOB_ORIGIN_STUDIO
                origin_counts["all"] += 1
                origin_counts[job_origin] += 1
            if matches(job, skip=("workflow",)):
                label = workflow_label(job)
                if label:
                    workflows.add(label)
            if matches(job, skip=("checkpoint",)):
                name = checkpoint_name(job)
                if name:
                    checkpoints.add(name)
            if matches(job, skip=("lora",)):
                loras.update(lora_names(job))

        # 已选中的值即使暂时没有匹配项也保留在选项里，避免下拉框显示为空。
        if workflow:
            workflows.add(workflow)
        if checkpoint:
            checkpoints.add(checkpoint)
        if lora:
            loras.add(lora)

        filtered = [job for job in jobs if matches(job)]
        sort_key = str(sort or "newest").strip().lower()
        if sort_key == "oldest":
            filtered = sorted(
                filtered,
                key=lambda job: job.get("created_at") or "",
            )
        elif sort_key == "elapsed":
            def elapsed_value(job: dict[str, Any]) -> float:
                if job.get("status") == "running" and job.get("started_epoch"):
                    return max(0.0, time.time() - float(job["started_epoch"]))
                return float(job.get("elapsed_s") or 0)

            filtered = sorted(
                filtered,
                key=lambda job: (
                    elapsed_value(job),
                    job.get("created_at") or "",
                ),
                reverse=True,
            )
        total = len(filtered)
        offset = max(0, offset)
        limit = max(1, limit)
        page = filtered[offset : offset + limit]
        return {
            "jobs": [
                public_job(job, origin=origins.get(job.get("id")))
                for job in page
            ],
            "total": total,
            "total_all": len(jobs),
            "offset": offset,
            "limit": limit,
            "has_more": offset + len(page) < total,
            "counts": counts,
            "origin_counts": origin_counts,
            "facets": {
                "workflows": sorted(workflows),
                "checkpoints": sorted(checkpoints),
                "loras": sorted(loras),
            },
        }

    def get_job(self, job_id: str) -> dict[str, Any]:
        self._reconcile_orphans()
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            return public_job(job)

    def history_stats(self, mode: str) -> dict[str, Any]:
        """Summarize recent jobs of the same mode for the pre-flight panel."""
        with self.lock:
            jobs = [
                job
                for job in self.jobs.values()
                if job.get("kind") != "refmod"
                and str((job.get("params") or {}).get("mode") or "") == mode
            ]
        jobs.sort(key=lambda job: job.get("created_at") or "", reverse=True)
        recent = jobs[:20]
        completed = [job for job in recent if job.get("status") == "completed"]
        failed = [
            job
            for job in recent
            if job.get("status") in {"failed", "interrupted"}
        ]
        durations = [
            float(job.get("elapsed_s") or 0)
            for job in completed
            if float(job.get("elapsed_s") or 0) > 0
        ]
        last_failure = failed[0] if failed else None
        return {
            "total": len(recent),
            "completed": len(completed),
            "failed": len(failed),
            "average_elapsed_s": round(sum(durations) / len(durations), 1)
            if durations
            else 0.0,
            "last_error": str((last_failure or {}).get("error") or ""),
        }

    def _recent_log_tail(self, job: dict[str, Any], limit: int = 30) -> str:
        try:
            lines = Path(job["log_path"]).read_text(
                encoding="utf-8", errors="replace"
            ).splitlines()
        except OSError:
            return ""
        return "\n".join(lines[-limit:])

    def retry_job(
        self,
        job_id: str,
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self.lock:
            source = self.jobs.get(job_id)
            if not source:
                raise ApiError("任务不存在。", 404)
            if source.get("status") in {"queued", "running"}:
                raise ApiError("任务正在排队或运行中，无需重试。", 409)
            params = json.loads(
                json.dumps(source.get("params") or {}, ensure_ascii=False)
            )
            error_text = (
                f"{source.get('error') or ''} {source.get('error_detail') or ''}"
            ).lower()
        if not params:
            raise ApiError("该任务没有可复用的参数快照。", 409)
        # 主机内存不足发生在解码/写文件阶段，前面几分钟的采样全部白跑。
        # 复用参数时自动降载，让「一键重试」直接可用，不必手动改分辨率。
        if any(
            needle in error_text
            for needle in ("host ram", "headroom", "decoded video frames")
        ):
            width = max(64, int(params.get("width") or 0) * 3 // 4)
            height = max(64, int(params.get("height") or 0) * 3 // 4)
            params["width"] = width - width % 32
            params["height"] = height - height % 32
            params["frames"] = max(1, int(params.get("frames") or 1) * 3 // 4)
            # seed 保留原值，降载后的画面才可和原任务对照。
        return self.create_job(params, capabilities=capabilities)

    @staticmethod
    def _new_job_id() -> str:
        return datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)

    def _create_command_job(
        self,
        command: list[str],
        normalized: dict[str, Any],
        *,
        title: str,
        output_path: Path,
        output_extension: str,
        job_id: str | None = None,
        delete_output: bool = True,
        expose_output: bool = True,
        write_sidecar: bool = True,
    ) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        output_dir = Path(settings["output_dir"])
        output_dir.mkdir(parents=True, exist_ok=True)
        job_id = job_id or self._new_job_id()
        log_path = output_dir / f"{job_id}.log"
        clean_title = str(title or "").replace("\n", " ").strip() or "Tela 任务"
        if len(clean_title) > 72:
            clean_title = clean_title[:71] + "…"
        job: dict[str, Any] = {
            "id": job_id,
            "kind": str(normalized.get("kind") or "render"),
            "origin": str(normalized.get("origin") or JOB_ORIGIN_STUDIO),
            "title": clean_title,
            "status": "queued",
            "progress": 0,
            "error": "",
            "created_at": utc_now(),
            "started_at": "",
            "finished_at": "",
            "elapsed_s": 0.0,
            "params": normalized,
            "command": command[1:],
            "command_display": command_display(command),
            "output_path": str(output_path),
            "output_extension": output_extension,
            "log_path": str(log_path),
            "hud_lines": [],
            "hud_status": "",
            "watermark": normalized.get("watermark") or {},
            "watermark_applied": False,
            "watermark_error": "",
            "delete_output": bool(delete_output),
            "expose_output": bool(expose_output),
            "write_sidecar": bool(write_sidecar),
        }
        log_lines = [
            f"[queued] {datetime.now().strftime('%H:%M:%S')} 任务已加入队列",
            f"[command] {job['command_display']}",
        ]
        log_lines.extend(f"[warning] {warning}" for warning in normalized.get("warnings", []))
        log_path.write_text("\n".join(log_lines) + "\n\n", encoding="utf-8")
        with self.lock:
            self.jobs[job_id] = job
        self._persist()
        self.queue.put(job_id)
        return public_job(job)

    def create_upscale_job(
        self,
        payload: dict[str, Any],
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        source = _resolve_file_payload(
            payload.get("source") or payload.get("input"),
            "超分源文件",
        )
        if not source:
            raise ApiError("请先选择要放大的图片或视频。")
        extension = _upscale_output_extension(Path(source))
        job_id = self._new_job_id()
        output_dir = Path(settings["output_dir"])
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"{job_id}{extension}"
        command, normalized = build_upscale_command(
            payload,
            settings,
            output_path,
            capabilities=capabilities,
        )
        normalized["origin"] = _normalized_origin(payload)
        title = f"超分 · {normalized.get('source_name') or Path(source).name}"
        return self._create_command_job(
            command,
            normalized,
            title=title,
            output_path=output_path,
            output_extension=extension,
            job_id=job_id,
        )

    def create_refmod_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        models_dir = Path(settings["models_dir"])
        name = _validate_refmod_name(str(payload.get("name") or ""))
        directory = refmods_directory(models_dir)
        directory.mkdir(parents=True, exist_ok=True)
        output_path = (directory / f"{name}.safetensors").resolve()
        command, normalized = build_refmod_command(payload, settings, output_path)
        title = f"RefMod · {normalized.get('label') or name}"
        return self._create_command_job(
            command,
            normalized,
            title=title,
            output_path=output_path,
            output_extension=".safetensors",
            delete_output=False,
            expose_output=False,
            write_sidecar=False,
        )

    def create_job(
        self,
        payload: dict[str, Any],
        capabilities: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        kind = str(payload.get("kind") or "").strip().lower()
        if kind == "upscale":
            return self.create_upscale_job(payload, capabilities=capabilities)
        if kind == "refmod":
            return self.create_refmod_job(payload)
        settings = self.settings_store.snapshot()
        job_id = self._new_job_id()
        extension = ".png" if payload.get("mode") == "image" else ".mp4"
        output_dir = Path(settings["output_dir"])
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"{job_id}{extension}"
        log_path = output_dir / f"{job_id}.log"
        command, normalized = build_render_command(
            payload,
            settings,
            output_path,
            capabilities=capabilities,
        )
        origin = _normalized_origin(payload)
        normalized["origin"] = origin
        drama_project_id = str(payload.get("drama_project_id") or "").strip()
        if origin == JOB_ORIGIN_DRAMA and drama_project_id:
            normalized["drama_project_id"] = drama_project_id[:120]
        if normalized["checkpoint"]:
            valid, message, _ = checkpoint_mode_check(
                Path(normalized["checkpoint"]),
                normalized["mode"],
            )
            if not valid:
                raise ApiError(message, 409)
            if message:
                normalized["warnings"].append(message)
        title = normalized["prompt"].replace("\n", " ").strip()
        if len(title) > 72:
            title = title[:71] + "…"
        job: dict[str, Any] = {
            "id": job_id,
            "kind": "render",
            "origin": origin,
            "title": title,
            "status": "queued",
            "progress": 0,
            "error": "",
            "created_at": utc_now(),
            "started_at": "",
            "finished_at": "",
            "elapsed_s": 0.0,
            "params": normalized,
            "command": command[1:],
            "command_display": command_display(command),
            "output_path": str(output_path),
            "output_extension": extension,
            "log_path": str(log_path),
            "hud_lines": [],
            "hud_status": "",
            "watermark": normalized.get("watermark") or {},
            "watermark_applied": False,
            "watermark_error": "",
        }
        log_lines = [
            f"[queued] {datetime.now().strftime('%H:%M:%S')} 任务已加入队列",
            f"[command] {job['command_display']}",
        ]
        log_lines.extend(f"[warning] {warning}" for warning in normalized["warnings"])
        log_path.write_text("\n".join(log_lines) + "\n\n", encoding="utf-8")
        with self.lock:
            self.jobs[job_id] = job
        self._persist()
        self.queue.put(job_id)
        return public_job(job)

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        process: subprocess.Popen[str] | None = None
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if job["status"] == "queued":
                job["status"] = "canceled"
                job["error"] = "任务在开始前已取消。"
                job["finished_at"] = utc_now()
                self._append_log(job, "[canceled] 任务已取消")
                self._persist()
                return public_job(job)
            if job["status"] != "running":
                raise ApiError("该任务当前无法取消。", 409)
            job["cancel_requested"] = True
            if self.current_id == job_id:
                process = self.current_process
            self._append_log(job, "[cancel] 正在停止 Tela 进程…")
        if process is not None and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass
            threading.Timer(3.0, self._force_kill, args=(process,)).start()
        return self.get_job(job_id)

    def delete_job(self, job_id: str) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if job["status"] in {"queued", "running"} or self.current_id == job_id:
                raise ApiError("任务正在排队或运行中，请先停止后再删除。", 409)
            self.jobs.pop(job_id, None)
            candidates = [job.get("log_path")]
            if job.get("delete_output", True):
                candidates.append(job.get("output_path"))
            output_path = job.get("output_path")
            if output_path and job.get("delete_output", True):
                candidates.append(str(Path(output_path).with_suffix(".meta.json")))
                candidates.append(
                    str(Path(output_path).with_name(f"{Path(output_path).stem}.storyboard.json"))
                )
            storyboard_path = (job.get("params") or {}).get("storyboard_path")
            if storyboard_path:
                candidates.append(str(storyboard_path))
            removed: list[str] = []
            for raw in candidates:
                if not raw:
                    continue
                path = Path(raw)
                try:
                    if path.is_file():
                        path.unlink()
                        removed.append(str(path))
                except OSError:
                    pass
            self._persist()
        return {"ok": True, "id": job_id, "removed": removed}

    @staticmethod
    def _force_kill(process: subprocess.Popen[str]) -> None:
        try:
            if process.poll() is None:
                process.kill()
        except OSError:
            pass

    def _append_log(self, job: dict[str, Any], line: str) -> None:
        log_path = Path(job["log_path"])
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8", errors="replace") as handle:
                handle.write(line.rstrip("\n") + "\n")
        except OSError:
            pass

    @staticmethod
    def _write_sidecar(job: dict[str, Any]) -> None:
        """在输出文件旁写入参数快照，便于脱离 jobs.json 复现。"""
        if not job.get("write_sidecar", True):
            return
        output_path = Path(job["output_path"])
        sidecar = output_path.with_suffix(".meta.json")
        payload = {
            "id": job["id"],
            "title": job["title"],
            "status": job["status"],
            "created_at": job.get("created_at", ""),
            "started_at": job.get("started_at", ""),
            "finished_at": job.get("finished_at", ""),
            "elapsed_s": job.get("elapsed_s", 0.0),
            "peak_vram_mb": job.get("peak_vram_mb", 0),
            "diagnosis": diagnose_job_error(job),
            "output": output_path.name,
            "params": job.get("params", {}),
            "command": job.get("command", []),
        }
        try:
            write_json_atomic(sidecar, payload)
        except OSError:
            pass

    def read_logs(self, job_id: str, tail: int = 300) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            log_path = Path(job["log_path"])
            status = job["status"]
            hud_lines = list(job.get("hud_lines") or [])
            hud_status = str(job.get("hud_status") or "")
        try:
            lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            lines = []
        tail = max(20, min(2000, tail))
        return {
            "id": job_id,
            "status": status,
            "text": "\n".join(lines[-tail:]),
            "line_count": len(lines),
            "hud_lines": hud_lines,
            "hud_status": hud_status,
        }

    def _update_progress(self, job: dict[str, Any], line: str) -> None:
        new_progress: float | None = None
        percent_match = re.search(r"(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%", line)
        if percent_match:
            try:
                candidate = float(percent_match.group(1))
                if 0 <= candidate <= 100:
                    new_progress = candidate
            except ValueError:
                pass
        if new_progress is None:
            step_match = re.search(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", line, re.IGNORECASE)
            if step_match:
                current = int(step_match.group(1))
                total = max(1, int(step_match.group(2)))
                new_progress = min(96.0, current / total * 96.0)
        if new_progress is not None:
            self._apply_progress(job, new_progress)

    @staticmethod
    def _apply_progress(job: dict[str, Any], candidate: float) -> None:
        current_progress = float(job.get("progress") or 0)
        job["progress"] = max(current_progress, min(96.0, candidate))

    def _update_hud_progress(self, job: dict[str, Any], rows: list[str]) -> None:
        """Tela HUD reports `step N/M` plus a bar; it has no numeric percent.

        Spark percentages and VRAM numbers also appear in the same frame, so a
        generic `N%` scan would produce bogus values.  Only the stage label and
        step counter are trustworthy here.
        """
        for row in rows:
            plain = strip_ansi(row).replace("▀", "")
            step_match = re.search(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", plain, re.IGNORECASE)
            if step_match:
                current = int(step_match.group(1))
                total = max(1, int(step_match.group(2)))
                self._apply_progress(job, min(96.0, current / total * 96.0))
                continue
            if re.search(r"\bdone\s+\d+\s*/\s*\d+\b", plain, re.IGNORECASE):
                self._apply_progress(job, 96.0)
            elif re.search(r"\bdecode\b", plain, re.IGNORECASE):
                self._apply_progress(job, 92.0)

    def _worker_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                job_id = self.queue.get(timeout=0.5)
            except queue.Empty:
                continue
            if job_id is None:
                break
            with self.lock:
                job = self.jobs.get(job_id)
                if not job or job.get("status") != "queued":
                    self.queue.task_done()
                    continue
                job["status"] = "running"
                job["started_at"] = utc_now()
                job["started_epoch"] = time.time()
                job["progress"] = 1.0
                job["hud_lines"] = []
                job["hud_status"] = ""
                job["peak_vram_mb"] = 0
                job["error_detail"] = ""
                settings = self.settings_store.snapshot()
                command = [settings["tela_path"], *job["command"]]
                self._append_log(job, f"[start] {datetime.now().strftime('%H:%M:%S')} Tela 已启动")
                self._persist()
            process: subprocess.Popen[str] | None = None
            prepared = None
            vram_stop = threading.Event()
            vram_thread: threading.Thread | None = None
            try:
                prepared = prepare_tela_command(command)
                command = prepared.arguments
                if prepared.warnings:
                    with self.lock:
                        for warning in prepared.warnings:
                            self._append_log(job, f"[compat] {warning}")
                process = subprocess.Popen(
                    command,
                    cwd=str(APP_ROOT),
                    env=tela_environment(settings),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
                with self.lock:
                    self.current_process = process
                    self.current_id = job_id
                    job["pid"] = process.pid
                    self._persist()

                def monitor_vram() -> None:
                    while not vram_stop.is_set():
                        used = _query_gpu_memory_used_mb(settings.get("device"))
                        if used > 0:
                            with self.lock:
                                job["peak_vram_mb"] = max(
                                    int(job.get("peak_vram_mb") or 0),
                                    used,
                                )
                        vram_stop.wait(2.0)

                if shutil.which("nvidia-smi"):
                    vram_thread = threading.Thread(
                        target=monitor_vram,
                        name=f"vram-{job_id}",
                        daemon=True,
                    )
                    vram_thread.start()
                logged_hud_keys: set[str] = set()

                def hud_log_key(text: str) -> str:
                    match = re.search(r"\b(step|done)\s+\d+\s*/\s*\d+\b", text, re.IGNORECASE)
                    if match:
                        return match.group(0).lower()
                    match = re.search(r"\b(encode|decode|calibrate|vram|compute)\b", text, re.IGNORECASE)
                    if match:
                        return match.group(1).lower()
                    return text.split("(")[0].strip()[:80]

                def on_hud(rows: list[str]) -> None:
                    pictures: list[str] = []
                    texts: list[str] = []
                    for row in rows:
                        picture, text = split_hud_row(row)
                        pictures.append(picture)
                        plain = strip_ansi(text).replace("▀", "").strip()
                        if plain:
                            texts.append(plain)
                    with self.lock:
                        # 预览区只保留半块采样画面；右侧状态列写进实时日志。
                        # Tela 首帧是固定棋盘占位图，跳过直到第一张真实采样画面。
                        if not is_placeholder_frame(pictures):
                            job["hud_lines"] = pictures
                        self._update_hud_progress(job, texts)
                        for text in texts:
                            key = hud_log_key(text)
                            if key not in logged_hud_keys and len(logged_hud_keys) < 200:
                                logged_hud_keys.add(key)
                                self._append_log(job, f"[hud] {text}")

                def on_hud_status(raw: str) -> None:
                    plain = strip_ansi(raw).strip()[:200]
                    with self.lock:
                        job["hud_status"] = plain
                        if plain:
                            self._update_progress(job, plain)

                def on_hud_log(raw: str) -> None:
                    line = strip_ansi(raw).strip()
                    if not line:
                        return
                    with self.lock:
                        self._append_log(job, line)
                        self._update_progress(job, line)

                hud_parser = TelaHudParser(
                    on_frame=on_hud,
                    on_status=on_hud_status,
                    on_log=on_hud_log,
                )
                if process.stdout is not None:
                    reader = process.stdout
                    while True:
                        chunk = reader.read1(8192) if hasattr(reader, "read1") else reader.read(1)
                        if not chunk:
                            break
                        hud_parser.feed(chunk)
                    hud_parser.flush()
                return_code = process.wait()
                vram_stop.set()
                if vram_thread is not None:
                    vram_thread.join(timeout=3)
                output_error = ""
                watermark_applied = False
                watermark_error = ""
                if return_code == 0:
                    try:
                        prepared.finalize()
                    except OSError as error:
                        output_error = str(error)
                if return_code == 0 and not output_error:
                    watermark = (job.get("params") or {}).get("watermark") or {}
                    with self.lock:
                        canceled_before_watermark = bool(job.get("cancel_requested"))
                    if watermark.get("applies") and not canceled_before_watermark:
                        with self.lock:
                            job["progress"] = max(float(job.get("progress") or 0), 98.0)
                            self._append_log(job, "[watermark] 正在叠加右下角灰色水印…")
                        watermark_applied, watermark_error = apply_watermark_to_file(
                            Path(job["output_path"]),
                            watermark,
                            settings,
                        )
                with self.lock:
                    canceled = bool(job.get("cancel_requested"))
                    output_exists = Path(job["output_path"]).is_file()
                    job["watermark_applied"] = watermark_applied
                    job["watermark_error"] = watermark_error
                    job["elapsed_s"] = round(time.time() - float(job.get("started_epoch") or time.time()), 2)
                    if canceled:
                        job["status"] = "canceled"
                        job["error"] = "任务已取消。"
                        self._append_log(job, "[canceled] Tela 进程已停止")
                    elif return_code == 0 and output_exists:
                        job["status"] = "completed"
                        job["progress"] = 100.0
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[done] 输出完成：{Path(job['output_path']).name}")
                        if watermark_applied:
                            self._append_log(job, "[watermark] 已添加右下角灰色水印。")
                        elif watermark_error:
                            self._append_log(job, f"[warning] {watermark_error}")
                        if job.get("kind") == "refmod":
                            make_refmod_thumbnail(job)
                    elif output_error:
                        job["status"] = "failed"
                        job["error"] = f"输出文件写入失败：{output_error}"
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[error] {job['error']}")
                    elif return_code == 0:
                        job["status"] = "failed"
                        job["error"] = "Tela 已结束，但未找到输出文件。"
                        job["error_detail"] = self._recent_log_tail(job)
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[error] {job['error']}")
                    else:
                        job["status"] = "failed"
                        job["error"] = f"Tela 退出码：{return_code}"
                        job["error_detail"] = self._recent_log_tail(job)
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[error] {job['error']}")
                    if job["status"] != "completed":
                        job["finished_at"] = job.get("finished_at") or utc_now()
                    self._write_sidecar(job)
                    self._persist()
            except OSError as error:
                vram_stop.set()
                if vram_thread is not None:
                    vram_thread.join(timeout=2)
                with self.lock:
                    job["status"] = "failed"
                    job["error"] = f"无法启动 Tela：{error}"
                    job["finished_at"] = utc_now()
                    self._append_log(job, f"[error] {job['error']}")
                    job["error_detail"] = self._recent_log_tail(job)
                    self._write_sidecar(job)
                    self._persist()
            except Exception as error:
                vram_stop.set()
                if vram_thread is not None:
                    vram_thread.join(timeout=2)
                if process is not None and process.poll() is None:
                    try:
                        process.terminate()
                    except OSError:
                        pass
                with self.lock:
                    job["status"] = "failed"
                    job["error"] = f"渲染任务异常：{error}"
                    job["finished_at"] = utc_now()
                    self._append_log(job, f"[error] {job['error']}")
                    job["error_detail"] = self._recent_log_tail(job)
                    self._write_sidecar(job)
                    self._persist()
            finally:
                vram_stop.set()
                if vram_thread is not None and vram_thread.is_alive():
                    vram_thread.join(timeout=2)
                if process is not None:
                    try:
                        if process.stdout is not None:
                            process.stdout.close()
                    except OSError:
                        pass
                if prepared is not None:
                    prepared.cleanup()
                with self.lock:
                    if self.current_id == job_id:
                        self.current_process = None
                        self.current_id = None
                    self.queue.task_done()

    def shutdown(self) -> None:
        self.stop_event.set()
        with self.lock:
            job_id = self.current_id
            process = self.current_process
            if job_id and job_id in self.jobs:
                self.jobs[job_id]["cancel_requested"] = True
        if process is not None and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass
        self.queue.put(None)
        self.worker.join(timeout=4)


class App:
    def __init__(self) -> None:
        for directory in (UPLOADS_DIR, DATA_DIR / "outputs"):
            directory.mkdir(parents=True, exist_ok=True)
        self.settings = SettingsStore()
        self.settings.snapshot()
        self.inspector = ModelInspector(self.settings)
        self.jobs = JobManager(self.settings)
        self.drama = DramaProjectStore()
        self.drama_series = DramaSeriesStore()
        self.jobs.drama_job_ids_provider = lambda: collect_drama_job_ids(
            self.drama.list(),
            self.drama_series.list(),
        )
        self.downloads = ModelDownloadManager(
            self.settings,
            DATA_DIR / "model_downloads.json",
        )
        self.presets = parse_presets(self.settings.snapshot())

    def capabilities(self) -> dict[str, Any]:
        inspection = self.inspector.get()
        capabilities = inspection.get("system", {}).get("capabilities")
        return capabilities if isinstance(capabilities, dict) else {}

    def create_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.jobs.create_job(payload, capabilities=self.capabilities())

    def retry_job(self, job_id: str) -> dict[str, Any]:
        return self.jobs.retry_job(job_id, capabilities=self.capabilities())

    def start_model_download(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.downloads.start(payload)
        except ValueError as error:
            raise ApiError(str(error)) from error

    def _referenced_uploads(self) -> set[str]:
        names: set[str] = set()

        def visit(value: Any) -> None:
            if isinstance(value, str):
                normalized = value.replace("\\", "/")
                if "/uploads/" in normalized:
                    names.add(Path(value).name)
            elif isinstance(value, dict):
                for item in value.values():
                    visit(item)
            elif isinstance(value, (list, tuple, set)):
                for item in value:
                    visit(item)

        with self.jobs.lock:
            visit(list(self.jobs.jobs.values()))
        visit(self.drama.list())
        visit(self.drama_series.list())
        return names

    def uploads_stats(self) -> dict[str, Any]:
        used = self._referenced_uploads()
        files = []
        for path in sorted(UPLOADS_DIR.glob("*")):
            if not path.is_file():
                continue
            files.append(
                {
                    "name": path.name,
                    "size": path.stat().st_size,
                    "used": path.name in used,
                }
            )
        unused = [item for item in files if not item["used"]]
        return {
            "count": len(files),
            "bytes": sum(item["size"] for item in files),
            "used_count": len(files) - len(unused),
            "unused_count": len(unused),
            "unused_bytes": sum(item["size"] for item in unused),
            "unused": unused[:200],
        }

    def cleanup_uploads(self, payload: dict[str, Any]) -> dict[str, Any]:
        candidates = {item["name"] for item in self.uploads_stats()["unused"]}
        requested = payload.get("names")
        if requested is None:
            targets = candidates
        elif isinstance(requested, list):
            targets = candidates.intersection({str(name) for name in requested})
        else:
            raise ApiError("文件列表格式无效。")
        removed: list[str] = []
        freed = 0
        for name in sorted(targets):
            path = (UPLOADS_DIR / name).resolve()
            if UPLOADS_DIR not in path.parents or not path.is_file():
                continue
            size = path.stat().st_size
            try:
                path.unlink()
            except OSError:
                continue
            removed.append(name)
            freed += size
        return {"removed": removed, "bytes": freed}

    def engine_upgrade_info(self, force: bool = False) -> dict[str, Any]:
        # 根据显卡驱动版本选 cu134 / cu128 安装包（CUDA 13.0+ 才可用 cu134）。
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            driver_version = int(gpu.get("driver_version") or 0)
        except (TypeError, ValueError):
            driver_version = 0
        info = check_latest(force, driver_version)
        current = str(self.capabilities().get("version") or "").lstrip("v")
        info.update(
            {
                "current_version": current,
                "tela_path": self.settings.snapshot()["tela_path"],
                "update_available": bool(info.get("ok") and compare(current, str(info.get("version") or ""))),
                "busy": bool(self.jobs.current_process and self.jobs.current_process.poll() is None),
                "progress": upgrade_status(),
            }
        )
        return info

    def start_engine_upgrade(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.jobs.lock:
            active = any(job.get("status") in {"queued", "running"} for job in self.jobs.jobs.values())
            process_running = bool(self.jobs.current_process and self.jobs.current_process.poll() is None)
        if active or process_running:
            raise ApiError("请先停止正在生成或排队中的任务，再升级引擎。", 409)
        try:
            return start_upgrade(payload, str(self.settings.snapshot()["tela_path"]))
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def tela_pull_info(self) -> dict[str, Any]:
        settings = self.settings.snapshot()
        info = tela_pull.list_recipes(str(settings["tela_path"]))
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            cc = int(gpu.get("cc") or 0)
        except (TypeError, ValueError):
            cc = 0
        info["arch"] = tela_pull.arch_class(cc)
        info["status"] = tela_pull.status()
        return info

    def start_tela_pull(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            cc = int(gpu.get("cc") or 0)
        except (TypeError, ValueError):
            cc = 0
        try:
            environment = tela_environment(settings)
            # 配方下载本身就是显式联网操作，不受离线模式限制。
            environment.pop("TELA_OFFLINE", None)
            return tela_pull.start_pull(
                payload,
                str(settings["tela_path"]),
                str(settings["models_dir"]),
                env=environment,
                cc=cc,
            )
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def cancel_tela_pull(self) -> dict[str, Any]:
        try:
            return tela_pull.cancel()
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def precheck_command(self, payload: dict[str, Any]) -> dict[str, Any]:
        if str(payload.get("kind") or "").strip().lower() == "upscale":
            return {"ok": True, "errors": [], "warnings": [], "conflicts": []}
        return precheck_render_payload(
            payload,
            self.settings.snapshot(),
            self.capabilities(),
        )

    def preview_command(self, payload: dict[str, Any]) -> dict[str, Any]:
        result = preview_render_command(
            payload,
            self.settings.snapshot(),
            self.capabilities(),
        )
        mode = (
            "upscale"
            if str(payload.get("kind") or "").strip().lower() == "upscale"
            else str(payload.get("mode") or "t2va")
        )
        history = self.jobs.history_stats(mode)
        result["history"] = history
        estimate = result.get("estimate")
        if isinstance(estimate, dict):
            average = float(history.get("average_elapsed_s") or 0)
            if average > 0:
                estimate["estimated_seconds"] = max(1, int(round(average)))
                estimate["estimate_source"] = "history"
            else:
                estimate["estimate_source"] = "theoretical"
        return result

    def drama_preflight(self, project_id: str) -> dict[str, Any]:
        return self.drama.preflight(project_id)

    def update_ai_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        return {"settings": self.settings.update_ai(payload)}

    def test_ai_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError as error:
            return {
                "ok": False,
                "error": error.message,
                "model": str(fallback.get("ai_model") or ""),
                "latency_ms": 0,
            }
        started = time.monotonic()
        try:
            content, _usage, _finish_reason = call_ai_chat(
                candidate,
                [{"role": "user", "content": "只回复 OK"}],
                temperature=0,
                max_tokens=32,
                timeout=60,
            )
            latency = int(round((time.monotonic() - started) * 1000))
            return {
                "ok": True,
                "message": content or "接口已响应（模型返回了空内容）",
                "model": candidate["ai_model"],
                "latency_ms": latency,
            }
        except ApiError as error:
            latency = int(round((time.monotonic() - started) * 1000))
            return {
                "ok": False,
                "error": error.message,
                "model": candidate["ai_model"],
                "latency_ms": latency,
            }

    def list_ai_models(self, payload: dict[str, Any]) -> dict[str, Any]:
        fallback = self.settings.snapshot()
        try:
            candidate = _ai_settings_from_payload(payload, fallback)
        except ApiError as error:
            return {"ok": False, "error": error.message, "models": []}
        started = time.monotonic()
        try:
            models = fetch_ai_models(candidate)
            return {
                "ok": True,
                "models": models,
                "count": len(models),
                "latency_ms": int(round((time.monotonic() - started) * 1000)),
            }
        except ApiError as error:
            return {
                "ok": False,
                "error": error.message,
                "models": [],
                "latency_ms": int(round((time.monotonic() - started) * 1000)),
            }

    def ai_prompt(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        messages = build_ai_prompt_messages(payload)
        mode = str(payload.get("mode") or "optimize").strip().lower()
        language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
        instruction = str(payload.get("instruction") or "")
        workflow = str(payload.get("workflow") or "text").strip().lower()
        source_prompt = (
            str(payload.get("prompt") or "") if mode == "optimize" else ""
        )
        explicit_segments = (
            requested_ai_segment_count(instruction)
            if mode == "generate"
            else None
        )
        allows_segments = (
            explicit_segments is not None
            or ai_generate_allows_segments(instruction)
        )
        requires_sections = (
            workflow not in {"image", "upscale", "storyboard"}
            or bool(ai_prompt_section_names(source_prompt))
        )

        def prepare(
            raw_content: str,
            finish_reason: str,
            *,
            retry: bool = False,
        ) -> tuple[str, list[str]]:
            if finish_reason == "length":
                raise ApiError(
                    "AI 修正输出达到长度上限，提示词可能不完整。请重试，"
                    "或在「AI 模型」中更换支持更长输出的模型。"
                    if retry
                    else "AI 输出达到长度上限，提示词可能不完整。请重试，"
                    "或在「AI 模型」中更换支持更长输出的模型。",
                    502,
                )
            candidate = clean_ai_prompt(raw_content)
            if not candidate:
                raise ApiError(
                    "AI 修正后返回了空提示词，请重试或更换模型。"
                    if retry
                    else "AI 模型返回了空提示词，请重试，或在「AI 模型」中更换模型。",
                    502,
                )
            if mode == "generate":
                if explicit_segments:
                    candidate = normalize_explicit_ai_segments(
                        candidate,
                        explicit_segments,
                    )
                elif not allows_segments and "||" in candidate:
                    candidate = re.sub(
                        r"\s*\|\|\s*",
                        "\n\n",
                        candidate,
                    ).strip()
            issues = ai_prompt_validation_issues(
                candidate,
                language=language,
                source_prompt=source_prompt,
                mode=mode,
                explicit_segments=explicit_segments,
                require_sections=requires_sections,
            )
            return candidate, issues

        content, usage, finish_reason = call_ai_chat(
            settings,
            messages,
            temperature=0.55,
            max_tokens=4096,
            timeout=180,
        )
        prompt, issues = prepare(content, finish_reason)
        if issues:
            corrections = issues[:8]
            retry_messages = [
                *messages,
                {"role": "assistant", "content": content},
                {
                    "role": "user",
                    "content": (
                        "上一次输出不符合要求："
                        + "；".join(corrections)
                        + "。请只重新输出修正后的完整提示词，"
                        "保留参考语法、字段名、用户原意和已有分段内容；"
                        "每个分段字段顺序固定、不缺失、不重复、不留空；"
                        "不要解释，不要输出前言。"
                    ),
                },
            ]
            content, usage, finish_reason = call_ai_chat(
                settings,
                retry_messages,
                temperature=0.35,
                max_tokens=4096,
                timeout=180,
            )
            prompt, remaining_issues = prepare(
                content,
                finish_reason,
                retry=True,
            )
            if remaining_issues:
                detail = "；".join(remaining_issues[:8])
                if len(remaining_issues) == 1 and remaining_issues[0].startswith(
                    "输出语言错误"
                ):
                    message = (
                        "AI 连续两次未按要求输出目标语言，请重试或更换模型。"
                    )
                elif len(remaining_issues) == 1 and remaining_issues[0].startswith(
                    "没有按要求输出"
                ):
                    message = (
                        f"AI 连续两次未按请求生成 {explicit_segments} 个 || 分段，"
                        "请重试或更换模型。"
                    )
                else:
                    message = (
                        f"AI 连续两次未按要求输出（{detail}），"
                        "请重试或更换模型。"
                    )
                raise ApiError(message, 502)
        return {
            "prompt": prompt,
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
        }

    def ai_storyboard(self, payload: dict[str, Any]) -> dict[str, Any]:
        script = _drama_text(payload.get("script"), 12000)
        if not script:
            raise ApiError("剧本内容为空，无法拆解。", 400)
        try:
            shot_count = int(payload.get("shot_count") or 8)
        except (TypeError, ValueError):
            shot_count = 8
        shot_count = min(24, max(1, shot_count))
        characters = payload.get("characters") if isinstance(payload.get("characters"), list) else []
        scenes = payload.get("scenes") if isinstance(payload.get("scenes"), list) else []
        char_names = [
            str(item.get("name", "")).strip()
            for item in characters if isinstance(item, dict) and item.get("name")
        ]
        scene_names = [
            str(item.get("name", "")).strip()
            for item in scenes if isinstance(item, dict) and item.get("name")
        ]
        style = _drama_text(payload.get("style"), 2000)
        system = (
            "你是短剧分镜师。把剧本拆成可生成的镜头列表，只输出 JSON 数组，不要任何解释文字。"
            "每个元素字段：prompt（画面描述，含动作/景别/光线/氛围，不含角色外貌，因为外貌由参考图提供）、"
            "dialogue（该镜台词，没有则空字符串）、characters（出场角色名数组，只能从给定角色名单里选）、"
            "scene（场景名，只能从给定场景名单里选，没有则空字符串）、seconds（镜头时长，数字，2-8）。"
            "镜头之间要能连成连贯剧情，节奏紧凑。"
        )
        context_lines = [f"目标镜头数：{shot_count} 个。"]
        if style:
            context_lines.append(f"统一影像风格：{style}")
        if char_names:
            context_lines.append("可用角色名单：" + "、".join(char_names))
        if scene_names:
            context_lines.append("可用场景名单：" + "、".join(scene_names))
        context_lines.append("只使用上面名单里的角色名和场景名，不要自造新名字。")
        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": "\n".join(context_lines) + "\n\n剧本：\n" + script},
        ]
        settings = self.settings.snapshot()
        content, usage, finish_reason = call_ai_chat(
            settings, messages, temperature=0.4, max_tokens=6000, timeout=240,
        )
        if finish_reason == "length":
            raise ApiError("AI 输出达到长度上限，请减少镜头数后重试。", 502)
        raw_shots = _extract_json_array(content)
        shots = _normalize_ai_storyboard(raw_shots, characters, scenes, max_shots=shot_count)
        if not shots:
            raise ApiError("AI 没有返回可用的分镜，请重试或换模型。", 502)
        return {
            "shots": shots,
            "model": str(settings.get("ai_model") or ""),
            "usage": usage,
        }

    def refmods_info(self) -> dict[str, Any]:
        settings = self.settings.snapshot()
        return scan_refmods(Path(settings["models_dir"]))

    def _adoptable_job_output(
        self, job_id: str
    ) -> tuple[dict[str, Any], Path, str, str]:
        with self.jobs.lock:
            job = self.jobs.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            if job.get("status") != "completed":
                raise ApiError("任务尚未完成，暂时不能采用为素材。", 409)
            if not job.get("expose_output", True):
                raise ApiError("该任务没有可复用的输出。", 409)
            source = Path(job.get("output_path") or "")
            extension = str(job.get("output_extension") or source.suffix).lower()
            delete_output = bool(job.get("delete_output", True))
        if not source.is_file() or source.stat().st_size <= 0:
            raise ApiError("任务输出文件不存在。", 404)
        if not delete_output:
            raise ApiError("该任务输出不是可复用的媒体素材。", 409)
        if not extension.startswith("."):
            extension = f".{extension}"
        kind = ALLOWED_EXTENSIONS.get(extension, "")
        if not kind:
            raise ApiError("该任务输出类型不能作为参考素材。", 409)
        return job, source, extension, kind

    def adopt_job_output(self, job_id: str) -> dict[str, Any]:
        _job, source, extension, kind = self._adoptable_job_output(job_id)
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        target = UPLOADS_DIR / f"asset-{job_id}{extension}"
        if not target.is_file() or target.stat().st_size <= 0:
            if target.is_file():
                try:
                    target.unlink()
                except OSError:
                    pass
            try:
                os.link(source, target)
            except FileExistsError:
                pass
            except OSError:
                temporary = UPLOADS_DIR / (
                    f".{target.name}.{secrets.token_hex(4)}.tmp"
                )
                try:
                    shutil.copy2(source, temporary)
                    os.replace(temporary, target)
                finally:
                    try:
                        temporary.unlink(missing_ok=True)
                    except OSError:
                        pass
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("无法把作品输出保存为参考素材。", 500)
        return {
            "name": target.name,
            "path": str(target.resolve()),
            "url": "/api/uploads/" + urllib.parse.quote(target.name),
            "kind": kind,
            "size": target.stat().st_size,
            "source_job_id": job_id,
        }

    def adopt_job_frame(self, job_id: str, position: str) -> dict[str, Any]:
        normalized = str(position or "first").strip().lower()
        if normalized not in {"first", "last"}:
            raise ApiError("帧位置必须是 first 或 last。")
        _job, source, _extension, kind = self._adoptable_job_output(job_id)
        if kind == "image":
            value = self.adopt_job_output(job_id)
            value["source_kind"] = "image"
            value["frame_position"] = normalized
            return value
        if kind != "video":
            raise ApiError("只有图片或视频作品可以作为首尾帧。", 409)
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        target = UPLOADS_DIR / f"asset-{job_id}-{normalized}.png"
        if not target.is_file() or target.stat().st_size <= 0:
            if target.is_file():
                try:
                    target.unlink()
                except OSError:
                    pass
            extract_video_frame(source, target, normalized, self.settings.snapshot())
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("无法从视频作品保存首尾帧。", 500)
        return {
            "name": target.name,
            "path": str(target.resolve()),
            "url": "/api/uploads/" + urllib.parse.quote(target.name),
            "kind": "image",
            "size": target.stat().st_size,
            "source_job_id": job_id,
            "source_kind": "video",
            "frame_position": normalized,
        }

    def delete_refmod(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"])).resolve()
        requested = str(payload.get("file") or payload.get("name") or "").strip()
        if not requested:
            raise ApiError("缺少要删除的 RefMod 名称。")
        if requested.lower().endswith(".safetensors"):
            filename = Path(requested).name
        else:
            filename = _validate_refmod_name(requested) + ".safetensors"
        target = (directory / filename).resolve()
        if target.parent != directory or target.suffix.lower() != ".safetensors":
            raise ApiError("只能删除 refmods 目录内的 RefMod 文件。", 403)
        if not target.is_file():
            raise ApiError("RefMod 文件不存在。", 404)
        # 缩略图与模型同名、后缀 .thumb.png，随 RefMod 一并清理，避免遗留孤儿图片。
        thumb = target.with_name(target.stem + ".thumb.png")
        thumb_removed = ""
        try:
            target.unlink()
            if thumb.is_file() and thumb.parent == directory:
                thumb.unlink()
                thumb_removed = thumb.name
        except OSError as error:
            raise ApiError(f"无法删除 RefMod：{error}") from error
        return {
            "ok": True,
            "file": target.name,
            "name": target.stem,
            "thumb_removed": thumb_removed,
        }

    def update_refmod(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"])).resolve()
        requested = str(payload.get("file") or payload.get("name") or "").strip()
        if not requested:
            raise ApiError("缺少要修改的 RefMod 名称。")
        if requested.lower().endswith(".safetensors"):
            filename = Path(requested).name
        else:
            filename = _validate_refmod_name(requested) + ".safetensors"
        target = (directory / filename).resolve()
        if target.parent != directory or target.suffix.lower() != ".safetensors":
            raise ApiError("只能修改 refmods 目录内的 RefMod 文件。", 403)
        if not target.is_file():
            raise ApiError("RefMod 文件不存在。", 404)

        before = inspect_refmod(target, Path(settings["models_dir"]))
        if not before.get("valid"):
            raise ApiError("该 RefMod 文件无效或已损坏，无法修改元数据。", 409)

        updates: dict[str, Any] = {}
        if "label" in payload:
            label = str(payload.get("label") or "").strip()
            if len(label) > 160:
                raise ApiError("显示名称过长（最多 160 字）。")
            updates["name"] = label
        if "description" in payload:
            description = str(payload.get("description") or "").strip()
            if len(description) > 1000:
                raise ApiError("描述过长（最多 1000 字）。")
            updates["description"] = description
        if "concept" in payload:
            concept = str(payload.get("concept") or "").strip()
            if len(concept) > 40:
                raise ApiError("概念类型过长（最多 40 字）。")
            updates["concept_type"] = concept
        if "retention" in payload:
            updates["retention"] = _parse_retention(payload.get("retention"))
        if not updates:
            raise ApiError("没有需要修改的字段。")

        updated = rewrite_refmod_metadata(target, updates)
        return {"ok": True, "refmod": updated}

    def bootstrap(self, force_scan: bool = False) -> dict[str, Any]:
        inspection = self.inspector.get(force=force_scan)
        return {
            "version": 1,
            "settings": self.settings.snapshot(),
            "system": inspection["system"],
            "models": inspection["models"],
            "invalid_models": inspection.get("invalid_models", []),
            "model_readiness": inspection.get("model_readiness", {}),
            "checked_at": inspection["checked_at"],
            "presets": self.presets,
            "jobs": self.jobs.list_jobs(),
            "model_downloads": self.downloads.list(),
            "upload_url": "/api/upload",
            **self.refmods_info(),
        }


class WebUIHandler(BaseHTTPRequestHandler):
    server_version = "TelaWebUI/1.0"
    protocol_version = "HTTP/1.1"

    @property
    def app(self) -> App:
        return self.server.app

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        headers: dict[str, str] | None = None,
        head_only: bool = False,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if headers:
            for key, value in headers.items():
                self.send_header(key, value)
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def _send_json(self, status: int, value: Any) -> None:
        self._send_bytes(
            status,
            json_dumps(value),
            "application/json; charset=utf-8",
            {"Cache-Control": "no-store"},
        )

    def _read_json(self) -> dict[str, Any]:
        length = self._content_length()
        if length > MAX_JSON_BYTES:
            raise ApiError("请求体过大。", 413)
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as error:
            raise ApiError("JSON 格式无效。") from error
        if not isinstance(parsed, dict):
            raise ApiError("JSON 顶层必须是对象。")
        return parsed

    def _drain_body(self) -> None:
        """消费未读取的请求体，避免污染 HTTP/1.1 长连接。"""
        length = self._content_length()
        if length <= 0:
            return
        if length > MAX_JSON_BYTES:
            self.close_connection = True
            return
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(65536, remaining))
            if not chunk:
                break
            remaining -= len(chunk)

    def _content_length(self) -> int:
        try:
            return int(self.headers.get("Content-Length") or 0)
        except ValueError as error:
            raise ApiError("Content-Length 无效。") from error

    def _serve_path(
        self,
        path: Path,
        content_type: str | None = None,
        cache_control: str = "no-store",
        head_only: bool = False,
    ) -> None:
        if not path.is_file():
            raise ApiError("文件不存在。", 404)
        size = path.stat().st_size
        mime = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        start = 0
        end = size - 1
        status = 200
        range_header = self.headers.get("Range")
        if range_header and size > 0:
            match = re.match(r"bytes=(\d*)-(\d*)", range_header)
            if match:
                start_text, end_text = match.groups()
                if start_text:
                    start = int(start_text)
                    end = int(end_text) if end_text else size - 1
                elif end_text:
                    suffix = int(end_text)
                    start = max(0, size - suffix)
                if start < 0 or end < start or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, size - 1)
                status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head_only:
            return
        with path.open("rb") as handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def _serve_static(self, relative: str, head_only: bool = False) -> None:
        candidate = (STATIC_DIR / relative).resolve()
        if candidate != STATIC_DIR and STATIC_DIR not in candidate.parents:
            raise ApiError("禁止访问该路径。", 403)
        self._serve_path(candidate, cache_control="no-cache", head_only=head_only)

    def _handle_get(self, head_only: bool = False) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        query = urllib.parse.parse_qs(parsed.query)
        if path in {"", "/", "/index.html"}:
            self._serve_static("index.html", head_only)
            return
        if path.startswith("/static/"):
            self._serve_static(path[len("/static/") :], head_only)
            return
        if path == "/api/bootstrap":
            self._send_json(200, self.app.bootstrap(bool(query.get("refresh"))))
            return
        if path == "/api/doctor":
            self._send_json(200, self.app.bootstrap(True))
            return
        if path == "/api/jobs":
            self._send_json(
                200,
                self.app.jobs.list_jobs_page(
                    offset=_query_int(query, "offset", 0),
                    limit=_query_int(query, "limit", 200, minimum=1, maximum=200),
                    category=(query.get("category") or [""])[0].strip().lower(),
                    workflow=(query.get("workflow") or [""])[0].strip(),
                    checkpoint=(query.get("checkpoint") or [""])[0].strip(),
                    lora=(query.get("lora") or [""])[0].strip(),
                    status=(query.get("status") or [""])[0].strip().lower(),
                    origin=(query.get("origin") or [""])[0].strip().lower(),
                    q=(query.get("q") or [""])[0].strip()[:200],
                    sort=(query.get("sort") or ["newest"])[0].strip().lower(),
                ),
            )
            return
        if path == "/api/drama/projects":
            self._send_json(200, {"projects": self.app.drama.list()})
            return
        if path == "/api/drama/series":
            self._send_json(200, {"series": self.app.drama_series.list()})
            return
        series_match = re.fullmatch(r"/api/drama/series/([^/]+)", path)
        if series_match:
            series_id = urllib.parse.unquote(series_match.group(1))
            self._send_json(200, self.app.drama_series.get(series_id))
            return
        drama_match = re.fullmatch(r"/api/drama/projects/([^/]+)", path)
        if drama_match:
            project_id = urllib.parse.unquote(drama_match.group(1))
            self._send_json(200, self.app.drama.get(project_id))
            return
        if path == "/api/model-downloads":
            self._send_json(200, self.app.downloads.list())
            return
        if path == "/api/refmods":
            self._send_json(200, self.app.refmods_info())
            return
        thumb_match = re.fullmatch(r"/api/refmods/thumb/([^/]+)", path)
        if thumb_match:
            name = Path(urllib.parse.unquote(thumb_match.group(1))).name
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*\.thumb\.png", name):
                raise ApiError("无效的缩略图名称。", 400)
            settings = self.app.settings.snapshot()
            directory = refmods_directory(Path(settings["models_dir"])).resolve()
            target = (directory / name).resolve()
            if target.parent != directory or not target.is_file():
                raise ApiError("缩略图不存在。", 404)
            self._serve_path(target, cache_control="public, max-age=3600", head_only=head_only)
            return
        if path == "/api/engine/upgrade":
            self._send_json(200, self.app.engine_upgrade_info(bool(query.get("refresh"))))
            return
        if path == "/api/tela-pull":
            self._send_json(200, self.app.tela_pull_info())
            return
        if path == "/api/uploads/stats":
            self._send_json(200, self.app.uploads_stats())
            return
        job_match = re.fullmatch(r"/api/jobs/([^/]+)", path)
        if job_match:
            self._send_json(200, self.app.jobs.get_job(job_match.group(1)))
            return
        log_match = re.fullmatch(r"/api/jobs/([^/]+)/logs", path)
        if log_match:
            try:
                tail = int((query.get("tail") or ["320"])[0])
            except ValueError:
                tail = 320
            self._send_json(200, self.app.jobs.read_logs(log_match.group(1), tail))
            return
        output_match = re.fullmatch(r"/api/jobs/([^/]+)/output", path)
        if output_match:
            job_id = output_match.group(1)
            with self.app.jobs.lock:
                job = self.app.jobs.jobs.get(job_id)
                if not job:
                    raise ApiError("任务不存在。", 404)
                if job.get("status") != "completed":
                    raise ApiError("任务尚未完成。", 409)
                if not job.get("expose_output", True):
                    raise ApiError("该任务没有可下载的输出。", 404)
                output_path = Path(job["output_path"])
            download_name = f"tela-{job_id}{output_path.suffix}"
            self._serve_path(output_path, cache_control="private, max-age=3600", head_only=head_only)
            return
        if path.startswith("/api/uploads/"):
            name = Path(path[len("/api/uploads/") :]).name
            self._serve_path(UPLOADS_DIR / name, cache_control="private, max-age=3600", head_only=head_only)
            return
        if path == "/favicon.ico":
            self._send_bytes(204, b"", "image/x-icon", head_only=head_only)
            return
        raise ApiError("未找到该页面。", 404)

    def do_GET(self) -> None:
        try:
            self._handle_get(False)
        except ApiError as error:
            if urllib.parse.urlsplit(self.path).path.startswith("/api/"):
                self._send_json(error.status, {"error": error.message})
            else:
                self._send_bytes(error.status, error.message.encode("utf-8"), "text/plain; charset=utf-8")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self._send_json(500, {"error": f"服务器内部错误：{error}"})

    def do_HEAD(self) -> None:
        try:
            self._handle_get(True)
        except ApiError as error:
            self._send_bytes(error.status, b"", "text/plain; charset=utf-8", head_only=True)
        except Exception:
            self._send_bytes(500, b"", "text/plain; charset=utf-8", head_only=True)

    def _upload(self) -> dict[str, Any]:
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        original_name = (query.get("filename") or [""])[0]
        original_name = original_name.replace("\\", "/").split("/")[-1].strip()
        if not original_name:
            raise ApiError("缺少文件名。")
        extension = Path(original_name).suffix.lower()
        kind = ALLOWED_EXTENSIONS.get(extension)
        if not kind:
            raise ApiError("仅支持常见图片、视频与音频格式。")
        length = self._content_length()
        if length <= 0:
            raise ApiError("上传文件为空。")
        if length > MAX_UPLOAD_BYTES:
            raise ApiError("单个素材不能超过 2 GB。", 413)
        cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", original_name)
        cleaned = cleaned.strip(" .")[:100] or f"upload{extension}"
        if not cleaned.lower().endswith(extension):
            cleaned = Path(cleaned).stem[:80] + extension
        stored_name = datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(4) + "-" + cleaned
        destination = UPLOADS_DIR / stored_name
        remaining = length
        try:
            with destination.open("wb") as handle:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ApiError("上传中断，收到的数据不完整。")
                    handle.write(chunk)
                    remaining -= len(chunk)
        except Exception:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        return {
            "name": original_name,
            "stored_name": stored_name,
            "path": str(destination.resolve()),
            "url": "/api/uploads/" + urllib.parse.quote(stored_name),
            "kind": kind,
            "size": length,
        }

    def _handle_post(self) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/upload":
            self._send_json(201, self._upload())
            return
        if path == "/api/precheck":
            self._send_json(200, self.app.precheck_command(self._read_json()))
            return
        if path == "/api/preview":
            self._send_json(200, self.app.preview_command(self._read_json()))
            return
        if path == "/api/upscale/preview":
            payload = self._read_json()
            payload["kind"] = "upscale"
            self._send_json(200, self.app.preview_command(payload))
            return
        if path == "/api/upscale":
            payload = self._read_json()
            payload["kind"] = "upscale"
            job = self.app.jobs.create_job(payload, capabilities=self.app.capabilities())
            self._send_json(202, job)
            return
        if path == "/api/refmods/bake":
            payload = self._read_json()
            payload["kind"] = "refmod"
            self._send_json(202, self.app.jobs.create_job(payload))
            return
        if path == "/api/refmods/delete":
            self._send_json(200, self.app.delete_refmod(self._read_json()))
            return
        if path == "/api/refmods/update":
            self._send_json(200, self.app.update_refmod(self._read_json()))
            return
        if path == "/api/jobs":
            job = self.app.create_job(self._read_json())
            self._send_json(202, job)
            return
        adopt_match = re.fullmatch(r"/api/jobs/([^/]+)/adopt", path)
        if adopt_match:
            self._drain_body()
            job_id = urllib.parse.unquote(adopt_match.group(1))
            self._send_json(201, self.app.adopt_job_output(job_id))
            return
        frame_match = re.fullmatch(r"/api/jobs/([^/]+)/frame", path)
        if frame_match:
            self._drain_body()
            job_id = urllib.parse.unquote(frame_match.group(1))
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            position = (query.get("position") or ["first"])[0]
            self._send_json(201, self.app.adopt_job_frame(job_id, position))
            return
        if path == "/api/drama/projects":
            self._send_json(201, self.app.drama.create(self._read_json()))
            return
        if path == "/api/drama/series":
            self._send_json(201, self.app.drama_series.create(self._read_json()))
            return
        series_match = re.fullmatch(r"/api/drama/series/([^/]+)", path)
        if series_match:
            series_id = urllib.parse.unquote(series_match.group(1))
            self._send_json(200, self.app.drama_series.update(series_id, self._read_json()))
            return
        drama_match = re.fullmatch(r"/api/drama/projects/([^/]+)", path)
        if drama_match:
            project_id = urllib.parse.unquote(drama_match.group(1))
            self._send_json(200, self.app.drama.update(project_id, self._read_json()))
            return
        cancel_match = re.fullmatch(r"/api/jobs/([^/]+)/cancel", path)
        if cancel_match:
            self._drain_body()
            job_id = urllib.parse.unquote(cancel_match.group(1))
            self._send_json(200, self.app.jobs.cancel_job(job_id))
            return
        retry_match = re.fullmatch(r"/api/jobs/([^/]+)/retry", path)
        if retry_match:
            self._drain_body()
            job_id = urllib.parse.unquote(retry_match.group(1))
            self._send_json(202, self.app.retry_job(job_id))
            return
        download_cancel_match = re.fullmatch(r"/api/model-downloads/([^/]+)/cancel", path)
        if download_cancel_match:
            self._drain_body()
            download_id = urllib.parse.unquote(download_cancel_match.group(1))
            try:
                self._send_json(200, self.app.downloads.cancel(download_id))
            except ValueError as error:
                raise ApiError(str(error), 409) from error
            return
        if path == "/api/model-downloads":
            self._send_json(202, self.app.start_model_download(self._read_json()))
            return
        if path == "/api/engine/upgrade":
            self._send_json(202, self.app.start_engine_upgrade(self._read_json()))
            return
        if path == "/api/tela-pull/cancel":
            self._drain_body()
            self._send_json(200, self.app.cancel_tela_pull())
            return
        if path == "/api/tela-pull":
            self._send_json(202, self.app.start_tela_pull(self._read_json()))
            return
        if path == "/api/uploads/cleanup":
            self._send_json(200, self.app.cleanup_uploads(self._read_json()))
            return
        if path == "/api/ai/config":
            self._send_json(200, self.app.update_ai_config(self._read_json()))
            return
        if path == "/api/ai/test":
            self._send_json(200, self.app.test_ai_config(self._read_json()))
            return
        if path == "/api/ai/models":
            self._send_json(200, self.app.list_ai_models(self._read_json()))
            return
        if path == "/api/prompt/assistant":
            self._send_json(200, self.app.ai_prompt(self._read_json()))
            return
        if path == "/api/drama/ai-storyboard":
            self._send_json(200, self.app.ai_storyboard(self._read_json()))
            return
        delete_match = re.fullmatch(r"/api/jobs/([^/]+)/delete", path)
        if delete_match:
            self._drain_body()
            job_id = urllib.parse.unquote(delete_match.group(1))
            self._send_json(200, self.app.jobs.delete_job(job_id))
            return
        if path == "/api/settings":
            incoming = self._read_json()
            updated = self.app.settings.update(incoming)
            self.app.presets = parse_presets(updated)
            self.app.inspector.get(force=True)
            bootstrap = self.app.bootstrap()
            self._send_json(200, bootstrap)
            return
        preflight_match = re.fullmatch(r"/api/drama/projects/([^/]+)/preflight", path)
        if preflight_match:
            self._drain_body()
            project_id = urllib.parse.unquote(preflight_match.group(1))
            self._send_json(200, self.app.drama_preflight(project_id))
            return
        if path == "/api/browse-paths":
            incoming = self._read_json()
            listing = browse_paths(
                str(incoming.get("path") or ""),
                str(incoming.get("kind") or "directory"),
                incoming.get("extensions"),
            )
            self._send_json(200, listing)
            return
        if path == "/api/open-output":
            self._drain_body()
            directory = Path(self.app.settings.snapshot()["output_dir"])
            directory.mkdir(parents=True, exist_ok=True)
            try:
                if os.name == "nt":
                    os.startfile(str(directory))
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", str(directory)])
                else:
                    subprocess.Popen(["xdg-open", str(directory)])
            except OSError as error:
                raise ApiError(f"无法打开输出目录：{error}") from error
            self._send_json(200, {"ok": True, "path": str(directory)})
            return
        if path == "/api/open-spill":
            self._drain_body()
            snapshot = self.app.settings.snapshot()
            spill = snapshot.get("spill_dir") or str(
                Path(os.environ.get("TELA_CACHE") or Path.home() / ".cache" / "tela") / "spill"
            )
            directory = Path(spill)
            directory.mkdir(parents=True, exist_ok=True)
            try:
                if os.name == "nt":
                    os.startfile(str(directory))
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", str(directory)])
                else:
                    subprocess.Popen(["xdg-open", str(directory)])
            except OSError as error:
                raise ApiError(f"无法打开溢出目录：{error}") from error
            self._send_json(200, {"ok": True, "path": str(directory)})
            return
        raise ApiError("接口不存在。", 404)

    def do_POST(self) -> None:
        try:
            self._handle_post()
        except ApiError as error:
            self.close_connection = True
            self._send_json(error.status, {"error": error.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.close_connection = True
            self._send_json(500, {"error": f"服务器内部错误：{error}"})

    def do_DELETE(self) -> None:
        try:
            path = urllib.parse.urlsplit(self.path).path
            drama_match = re.fullmatch(r"/api/drama/projects/([^/]+)", path)
            if drama_match:
                self._drain_body()
                project_id = urllib.parse.unquote(drama_match.group(1))
                self._send_json(200, self.app.drama.delete(project_id))
                return
            series_match = re.fullmatch(r"/api/drama/series/([^/]+)", path)
            if series_match:
                self._drain_body()
                series_id = urllib.parse.unquote(series_match.group(1))
                self._send_json(200, self.app.drama_series.delete(series_id))
                return
            delete_match = re.fullmatch(r"/api/jobs/([^/]+)(?:/delete)?", path)
            if not delete_match:
                raise ApiError("接口不存在。", 404)
            self._drain_body()
            job_id = urllib.parse.unquote(delete_match.group(1))
            self._send_json(200, self.app.jobs.delete_job(job_id))
        except ApiError as error:
            self.close_connection = True
            self._send_json(error.status, {"error": error.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.close_connection = True
            self._send_json(500, {"error": f"服务器内部错误：{error}"})


class TelaHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], app: App) -> None:
        self.app = app
        super().__init__(address, WebUIHandler)

    def handle_error(self, request: Any, client_address: Any) -> None:
        error_type = sys.exc_info()[0]
        if error_type and issubclass(
            error_type,
            (ConnectionResetError, BrokenPipeError, ConnectionAbortedError),
        ):
            return
        super().handle_error(request, client_address)


def main() -> int:
    parser = argparse.ArgumentParser(description="Tela 本地 WebUI")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--open", action="store_true", help="启动后打开默认浏览器")
    args = parser.parse_args()
    if args.port < 1 or args.port > 65535:
        parser.error("端口必须在 1 到 65535 之间")

    app = App()
    server = TelaHTTPServer((args.host, args.port), app)
    shown_host = "127.0.0.1" if args.host in {"0.0.0.0", "::"} else args.host
    url = f"http://{shown_host}:{args.port}/"
    print(f"Tela WebUI 已启动：{url}")
    print("按 Ctrl+C 关闭服务。")
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        print("警告：当前监听地址可被其他设备访问，请仅在可信网络中使用。")
    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        print("\n正在关闭 Tela WebUI…")
    finally:
        server.shutdown()
        server.server_close()
        app.jobs.shutdown()
        app.downloads.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
