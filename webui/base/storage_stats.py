"""Disk usage overview for the local WebUI data directory."""
from __future__ import annotations

from pathlib import Path
from typing import Any


def _usage(paths: list[Path]) -> tuple[int, int]:
    """Return (bytes, file count) for a list of files / directories."""
    total_bytes = 0
    files = 0
    for path in paths:
        if not path.exists():
            continue
        if path.is_file():
            try:
                total_bytes += path.stat().st_size
                files += 1
            except OSError:
                continue
            continue
        for item in path.rglob("*"):
            try:
                if item.is_file():
                    total_bytes += item.stat().st_size
                    files += 1
            except OSError:
                continue
    return total_bytes, files


def collect_storage_usage(settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Summarize byte usage of the runtime data directories by category."""
    from webui.base import core

    data_dir = Path(core.DATA_DIR)
    output_raw = str((settings or {}).get("output_dir") or "").strip()
    output_dir = Path(output_raw) if output_raw else data_dir / "output"
    groups: list[tuple[str, list[Path]]] = [
        ("output", [output_dir]),
        ("uploads", [data_dir / "uploads"]),
        ("thumb_cache", [data_dir / "thumb_cache"]),
        ("projects", [
            data_dir / "canvas_projects",
            data_dir / "drama_projects",
            data_dir / "drama_series",
        ]),
        ("jobs", [data_dir / "jobs.json"]),
        ("skills", [data_dir / "skills"]),
    ]
    items: list[dict[str, Any]] = []
    total_bytes = 0
    total_files = 0
    for key, paths in groups:
        size, count = _usage(paths)
        items.append({"key": key, "bytes": size, "files": count})
        total_bytes += size
        total_files += count
    return {
        "data_dir": str(data_dir),
        "total_bytes": total_bytes,
        "total_files": total_files,
        "items": items,
    }
