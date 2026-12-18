from __future__ import annotations

import argparse
import json
import mimetypes
import os
import queue
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any


WEBUI_DIR = Path(__file__).resolve().parent
APP_ROOT = WEBUI_DIR.parent
STATIC_DIR = WEBUI_DIR / "static"
DATA_DIR = WEBUI_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
SETTINGS_FILE = DATA_DIR / "settings.json"
JOBS_FILE = DATA_DIR / "jobs.json"

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8790
MAX_JSON_BYTES = 2 * 1024 * 1024
MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024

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
    "upscalers": ("upscale_models", "latent_upscale_models", "video_upscale_models", "upscalers"),
}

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


def _validate_budget(value: str) -> bool:
    if value == "auto":
        return True
    return bool(BUDGET_RE.match(value.strip()))


class SettingsStore:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.values = self._defaults()
        loaded = read_json(SETTINGS_FILE, {})
        if isinstance(loaded, dict):
            for key in self.values:
                if key in loaded and isinstance(loaded[key], type(self.values[key])):
                    self.values[key] = loaded[key]

    @staticmethod
    def _default_tela() -> str:
        bundled = APP_ROOT / "bin" / "tela.exe"
        if bundled.is_file():
            return str(bundled)
        found = shutil_which("tela")
        return found or str(bundled)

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
            "ram_budget": os.environ.get("TELA_RAM_BUDGET", ""),
            "spill_dir": "",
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
    def _resolve(value: str) -> Path | None:
        if not value:
            return None
        try:
            return Path(os.path.abspath(os.path.expanduser(value)))
        except (OSError, ValueError):
            return None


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
                candidates = list(directory.rglob("*.safetensors"))
            except OSError:
                continue
            for candidate in candidates:
                key = str(candidate).lower()
                if key in seen or not candidate.is_file():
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
            }
            tela = Path(settings["tela_path"])
            if not tela.is_file():
                system["error"] = "找不到 Tela 可执行文件。"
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

            self.cache_key = key
            self.cache_time = time.monotonic()
            self.cache_value = {
                "system": system,
                "models": models,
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
    }


def parse_presets() -> list[dict[str, Any]]:
    presets: list[dict[str, Any]] = []
    presets_dir = APP_ROOT / "presets"
    if not presets_dir.is_dir():
        return presets
    for path in sorted(presets_dir.glob("*.txt")):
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
    if text not in {"vid", "aud"}:
        raise ApiError("偏移校正仅支持 vid 或 aud。")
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
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到 ControlNet 模型：{text}")
    strength = 1.0
    parts = text.split(":")
    if len(parts) >= 2:
        try:
            strength = float(parts[1])
        except ValueError as error:
            raise ApiError("ControlNet 强度无效。") from error
        if strength < 0 or strength > 5:
            raise ApiError("ControlNet 强度应在 0 到 5 之间。")
    return f"{path.resolve()}:{strength:g}"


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


def _resolve_upscaler(name: str, models_dir: Path) -> str | None:
    if not name:
        return None
    candidate = Path(name)
    if candidate.is_file():
        return str(candidate.resolve())
    match = _find_in_models(candidate.name, models_dir, ("upscale_models", "latent_upscale_models", "video_upscale_models", "upscalers"))
    return match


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
    if tokens[0] == "on":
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


def _parse_quant(value: Any) -> list[str]:
    parts = _parse_repeatable(value, "量化设置")
    allowed = {
        "dit",
        "attn",
        "attn-dense",
        "attn-sparse",
        "vae-video-enc",
        "vae-video-dec",
        "text",
    }
    for spec in parts:
        key, eq, _type = spec.partition("=")
        if not eq or key not in allowed or not _type:
            raise ApiError(f"量化设置无效：{spec}")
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


def build_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
) -> tuple[list[str], dict[str, Any]]:
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    mode = str(payload.get("mode") or "").lower()
    if mode not in {"ref2va", "fl2va", "t2va", "image"}:
        raise ApiError("未知生成模式。")

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        raise ApiError("请填写正向提示词。")
    if len(prompt) > 20000:
        raise ApiError("提示词过长，请控制在 20000 字以内。")
    negative_prompt = str(payload.get("negative_prompt") or "").strip()
    if len(negative_prompt) > 10000:
        raise ApiError("负向提示词过长。")

    checkpoint = str(payload.get("checkpoint") or "").strip()
    preset = str(payload.get("preset") or "").strip()
    preset_names = {item["name"] for item in parse_presets()}
    if preset and preset not in preset_names:
        raise ApiError("未知预设。")
    if checkpoint:
        checkpoint_path = Path(checkpoint)
        if not checkpoint_path.is_file():
            raise ApiError(f"找不到模型文件：{checkpoint}")
        checkpoint = str(checkpoint_path.resolve())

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
        steps = int(payload.get("steps") or 1)
        cfg = float(payload.get("cfg") if payload.get("cfg") is not None else 1.0)
        seed = int(payload.get("seed") if payload.get("seed") is not None else -1)
    except (TypeError, ValueError) as error:
        raise ApiError("帧数、步数、CFG 或种子格式无效。") from error
    if mode == "image":
        frames = 1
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
    if mode == "ref2va" and not references:
        raise ApiError("Ref2VA 模式至少需要一张参考图、一个视频或一段音频。")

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
        loras.append(
            {
                "path": str(path.resolve()),
                "strength": strength,
                "modifier": modifier,
            }
        )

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

    pins = _parse_pins(payload.get("pins"))
    keyframe_until = _parse_keyframe_until(payload.get("keyframe_until"))
    knots = _parse_knots(payload.get("knots"))
    shift = _parse_shift(payload.get("shift"))

    upscaler = str(payload.get("upscaler") or "").strip()
    if upscaler and upscaler.lower() not in {"off", "none"}:
        upscaler_path = _resolve_upscaler(upscaler, Path(settings["models_dir"]))
        if upscaler_path is None:
            raise ApiError(f"找不到超分模型：{upscaler}")
        upscaler = upscaler_path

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
    refmods = _parse_repeatable(payload.get("refmods"), "参考修饰")
    quants = _parse_quant(payload.get("quant"))
    crf = _parse_crf(payload.get("crf"))
    pix_fmt = _parse_pix_fmt(payload.get("pix_fmt"))
    metadata = _parse_metadata(payload.get("metadata"))
    name_template = str(payload.get("name") or "").strip()
    ref_tokens = _parse_ref_tokens(payload.get("ref_tokens"))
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
    remake = _parse_onoff(payload.get("remake"))
    plato_key = _parse_required_path(payload.get("plato_key"), "Plato 密钥")
    dwd_adapter = _parse_required_path(payload.get("dwd_adapter"), "DWD 适配器")

    normalized: dict[str, Any] = {
        "mode": mode,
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
        "pins": pins,
        "keyframe_until": keyframe_until,
        "knots": knots,
        "shift": shift,
        "upscaler": upscaler,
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
        "remake": remake,
        "plato_key": plato_key,
        "dwd_adapter": dwd_adapter,
    }

    command = [
        str(tela),
        "render",
        "--models",
        settings["models_dir"],
        "--prompt",
        prompt,
        "--size",
        f"{width}x{height}",
        "--frames",
        str(frames),
        "--sampler",
        sampler,
        "--steps",
        str(steps),
        "--cfg",
        str(cfg),
        "--seed",
        str(seed),
        "--spark",
        "on" if spark else "off",
        "--preview",
        "off",
    ]
    device = str(settings.get("device", "0"))
    if device and device != "auto":
        command.extend(["--device", device])
    if preset:
        command.extend(["--preset", preset])
    if checkpoint:
        command.extend(["--checkpoint", checkpoint])
    if negative_prompt:
        command.extend(["--prompt-neg", negative_prompt])
    if text_encoder:
        command.extend(["--text-encoder", text_encoder])
    if mode == "image":
        command.extend(["--image-vae", image_vae or "auto"])
    if pins:
        command.extend(["--pins", pins])
    if keyframe_until:
        command.extend(["--keyframe-until", keyframe_until])
    if knots:
        command.extend(["--knots", knots])
    if shift:
        command.extend(["--shift", shift])
    if upscaler:
        command.extend(["--upscaler", upscaler])
    if canvas:
        command.extend(["--canvas", canvas])
    if mask:
        command.extend(["--mask", mask])
    if denoise is not None:
        command.extend(["--denoise", f"{denoise:g}"])
    if diff_diffusion:
        command.extend(["--diff-diffusion", diff_diffusion])
    if facefix:
        command.append("--facefix")
    if controlnet:
        command.extend(["--controlnet", controlnet])
    if control:
        command.extend(["--control", control])
    for reference in references:
        command.extend(["--ref", reference["path"]])
    if first_frame:
        command.extend(["--first-frame", first_frame])
    if last_frame:
        command.extend(["--last-frame", last_frame])
    if mode != "image":
        command.extend(["--audio", audio])
    if loras:
        for lora in loras:
            strength = format(lora["strength"], ".6g")
            suffix = f"{strength}:{lora['modifier']}" if lora["modifier"] else strength
            command.extend(["--lora", f"{lora['path']}:{suffix}"])
    else:
        command.extend(["--lora", "none"])
    for dial in dials:
        command.extend(["--dial", dial])
    for refmod in refmods:
        command.extend(["--refmod", refmod])
    for quant in quants:
        command.extend(["--quant", quant])
    if guidance:
        command.extend(["--guidance", guidance])
    if slg:
        command.extend(["--slg", slg])
    if spectral:
        command.extend(["--spectral", spectral])
    if ref_tokens:
        command.extend(["--ref-tokens", ref_tokens])
    if ref_mask:
        command.extend(["--ref-mask", ref_mask])
    if ref_vlm_drop:
        command.extend(["--ref-vlm-drop", ref_vlm_drop])
    if ref_cache:
        command.extend(["--ref-cache", ref_cache])
    if crf:
        command.extend(["--crf", crf])
    if pix_fmt:
        command.extend(["--pix-fmt", pix_fmt])
    if metadata:
        command.extend(["--metadata", metadata])
    if name_template:
        command.extend(["--name", name_template])
    if window_frames:
        command.extend(["--window-frames", window_frames])
    if window_overlap:
        command.extend(["--window-overlap", window_overlap])
    if window_rope:
        command.extend(["--window-rope", window_rope])
    if window_blend:
        command.extend(["--window-blend", window_blend])
    if cuda_graph:
        command.extend(["--cuda-graph", cuda_graph])
    if swiglu:
        command.extend(["--swiglu-quant", swiglu])
    if spark_reblock:
        command.extend(["--spark-reblock-reuse", spark_reblock])
    if gpu_limit:
        command.extend(["--gpu-limit", gpu_limit])
    if qkv_chunk:
        command.extend(["--qkv-chunk", qkv_chunk])
    if preload_codecs:
        command.extend(["--preload-codecs", preload_codecs])
    if refiner_residency:
        command.extend(["--refiner-residency", refiner_residency])
    if dub:
        command.extend(["--dub", dub])
    if remake:
        command.extend(["--remake", remake])
    if plato_key:
        command.extend(["--plato-key", plato_key])
    if dwd_adapter:
        command.extend(["--dwd-adapter", dwd_adapter])
    if settings.get("offline"):
        command.append("--offline")
    command.extend(["-o", str(output_path)])
    return command, normalized


def public_job(job: dict[str, Any]) -> dict[str, Any]:
    value = {
        key: item
        for key, item in job.items()
        if key not in {"output_path", "log_path"}
    }
    output_path = Path(job.get("output_path") or "")
    value["output_available"] = output_path.is_file()
    if value["output_available"] and job.get("status") == "completed":
        value["output_url"] = f"/api/jobs/{job['id']}/output"
    else:
        value["output_url"] = ""
    return value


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
                job["status"] = "interrupted"
                job["error"] = "WebUI 上次关闭时任务尚未完成。"
                job["finished_at"] = utc_now()
                changed = True
            self.jobs[str(job["id"])] = job
        if changed:
            self._persist()

    def _persist(self) -> None:
        with self.lock:
            ordered = sorted(
                self.jobs.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            write_json_atomic(self.jobs_file, ordered)

    def list_jobs(self) -> list[dict[str, Any]]:
        with self.lock:
            ordered = sorted(
                self.jobs.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            return [public_job(job) for job in ordered[:200]]

    def get_job(self, job_id: str) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            return public_job(job)

    def create_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        job_id = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)
        extension = ".png" if payload.get("mode") == "image" else ".mp4"
        output_dir = Path(settings["output_dir"])
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"{job_id}{extension}"
        log_path = output_dir / f"{job_id}.log"
        command, normalized = build_render_command(payload, settings, output_path)
        title = normalized["prompt"].replace("\n", " ").strip()
        if len(title) > 72:
            title = title[:71] + "…"
        job: dict[str, Any] = {
            "id": job_id,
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
        }
        log_path.write_text(
            f"[queued] {datetime.now().strftime('%H:%M:%S')} 任务已加入队列\n"
            f"[command] {job['command_display']}\n\n",
            encoding="utf-8",
        )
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

    def read_logs(self, job_id: str, tail: int = 300) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            log_path = Path(job["log_path"])
            status = job["status"]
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
            current_progress = float(job.get("progress") or 0)
            job["progress"] = max(current_progress, min(96.0, new_progress))
            if job.get("started_at") and not job.get("started_epoch"):
                pass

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
                settings = self.settings_store.snapshot()
                command = [settings["tela_path"], *job["command"]]
                self._append_log(job, f"[start] {datetime.now().strftime('%H:%M:%S')} Tela 已启动")
                self._persist()
            process: subprocess.Popen[str] | None = None
            try:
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
                if process.stdout is not None:
                    for raw_line in iter(process.stdout.readline, ""):
                        line = strip_ansi(raw_line).strip()
                        if not line:
                            continue
                        with self.lock:
                            self._append_log(job, line)
                            self._update_progress(job, line)
                return_code = process.wait()
                with self.lock:
                    canceled = bool(job.get("cancel_requested"))
                    output_exists = Path(job["output_path"]).is_file()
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
                    elif return_code == 0:
                        job["status"] = "failed"
                        job["error"] = "Tela 已结束，但未找到输出文件。"
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[error] {job['error']}")
                    else:
                        job["status"] = "failed"
                        job["error"] = f"Tela 退出码：{return_code}"
                        job["finished_at"] = utc_now()
                        self._append_log(job, f"[error] {job['error']}")
                    if job["status"] != "completed":
                        job["finished_at"] = job.get("finished_at") or utc_now()
                    self._persist()
            except OSError as error:
                with self.lock:
                    job["status"] = "failed"
                    job["error"] = f"无法启动 Tela：{error}"
                    job["finished_at"] = utc_now()
                    self._append_log(job, f"[error] {job['error']}")
                    self._persist()
            finally:
                if process is not None:
                    try:
                        if process.stdout is not None:
                            process.stdout.close()
                    except OSError:
                        pass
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
        self.presets = parse_presets()

    def bootstrap(self, force_scan: bool = False) -> dict[str, Any]:
        inspection = self.inspector.get(force=force_scan)
        return {
            "version": 1,
            "settings": self.settings.snapshot(),
            "system": inspection["system"],
            "models": inspection["models"],
            "checked_at": inspection["checked_at"],
            "presets": self.presets,
            "jobs": self.jobs.list_jobs(),
            "upload_url": "/api/upload",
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
            self._send_json(200, {"jobs": self.app.jobs.list_jobs()})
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
        if path == "/api/jobs":
            job = self.app.jobs.create_job(self._read_json())
            self._send_json(202, job)
            return
        cancel_match = re.fullmatch(r"/api/jobs/([^/]+)/cancel", path)
        if cancel_match:
            self._send_json(200, self.app.jobs.cancel_job(cancel_match.group(1)))
            return
        if path == "/api/settings":
            incoming = self._read_json()
            updated = self.app.settings.update(incoming)
            self.app.inspector.get(force=True)
            bootstrap = self.app.bootstrap()
            self._send_json(200, bootstrap)
            return
        if path == "/api/open-output":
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
            self._send_json(error.status, {"error": error.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
