"""Model directory scanning, doctor probe and capability inspection."""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from webui.base.settings import SettingsStore

from webui.base.core import (
    APP_ROOT,
    MODEL_DIRECTORIES,
    MODEL_FILE_EXTENSIONS,
    strip_ansi,
    utc_now,
)
from webui.engine.tela_caps import derive_capabilities, probe_tela_capabilities
from webui.models.model_files import compute_model_readiness, inspect_model_entry


def tela_environment(settings: dict[str, Any]) -> dict[str, str]:
    environment = os.environ.copy()
    environment["TELA_MODELS"] = settings["models_dir"]
    environment["TELA_OUTPUT_DIR"] = settings["output_dir"]
    if settings.get("hf_endpoint"):
        environment["HF_ENDPOINT"] = str(settings["hf_endpoint"])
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

def _resolve_doctor_model_path(
    raw_path: str,
    name: str,
    models_dir: Path | None,
    target: str,
) -> Path | None:
    """Resolve a doctor-reported model entry to an existing file on disk.

    `tela doctor --json` reports model entries with only a basename and no
    directory, so the raw name must never be used as a relative path.
    """
    candidates: list[Path] = []
    raw = raw_path.strip() if raw_path else ""
    if raw:
        raw_candidate = Path(raw)
        if raw_candidate.is_absolute():
            candidates.append(raw_candidate)
        elif models_dir is not None:
            candidates.append(models_dir / raw_candidate)
    if models_dir is not None:
        for directory_name in MODEL_DIRECTORIES.get(target, ()):
            candidates.append(models_dir / directory_name / name)
        if target == "checkpoints":
            for directory_name in ("upscale_models", "video_upscale_models", "upscalers"):
                candidates.append(models_dir / directory_name / name)
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return None


def merge_doctor_models(
    scanned: dict[str, list[dict[str, Any]]],
    doctor: dict[str, Any],
    models_dir: Path | None = None,
) -> dict[str, list[dict[str, Any]]]:
    models = doctor.get("models") if isinstance(doctor.get("models"), dict) else {}
    root = models_dir
    if root is None:
        raw_dir = models.get("dir")
        if isinstance(raw_dir, str) and raw_dir.strip():
            root = Path(raw_dir)
    # Doctor supplements what the local scan missed. Track names already seen
    # in every category so doctor entries are not duplicated or misfiled (for
    # example RelayVSR weights doctor lists under checkpoints but scan finds
    # under upscalers).
    known = {
        str(item.get("name") or "").lower()
        for items in scanned.values()
        if isinstance(items, list)
        for item in items
        if isinstance(item, dict)
    }
    mapping = {
        "checkpoints": "checkpoints",
        "loras": "loras",
        "text_encoders": "text_encoders",
        "vaes": "vaes",
    }
    for target, source in mapping.items():
        existing = scanned.setdefault(target, [])
        for raw in models.get(source, []) or []:
            if isinstance(raw, str):
                name = Path(raw).name
                path = raw
                size = 0
            elif isinstance(raw, dict):
                name = str(raw.get("name") or raw.get("file") or raw.get("id") or "")
                path = str(raw.get("path") or raw.get("file") or raw.get("name") or "")
                size = int(raw.get("size") or raw.get("bytes") or 0)
                name = Path(name).name
            else:
                continue
            if not name or name.lower() in known:
                continue
            resolved = _resolve_doctor_model_path(path, name, root, target)
            if resolved is None:
                continue
            try:
                relative = resolved.relative_to(root).as_posix() if root is not None else name
            except ValueError:
                relative = name
            existing.append(
                {
                    "name": name,
                    "path": str(resolved),
                    "relative": relative,
                    "size": size,
                }
            )
            known.add(name.lower())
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

            models_dir = Path(settings["models_dir"])
            models = scan_model_directory(models_dir)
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
                        models = merge_doctor_models(models, parsed, models_dir)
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
                models_dir,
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
                # 设备编号连续；探不到就停，避免单卡机器每次白跑 2/3 两次 doctor。
                break
            gpu = probe.get("gpu") if isinstance(probe.get("gpu"), dict) else {}
            if not gpu.get("ok"):
                break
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
