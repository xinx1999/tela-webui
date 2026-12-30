"""Engine preset directories and parsing."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from webui.base.core import APP_ROOT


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
