from __future__ import annotations

from pathlib import Path
from typing import Any

from webui.base.core import read_json, utc_now, write_json_atomic

COMPLETION_MARKER_VERSION = 1


def completion_marker_path(job_or_output: dict[str, Any] | str | Path) -> Path:
    if isinstance(job_or_output, dict):
        output_path = Path(str(job_or_output.get("output_path") or ""))
    else:
        output_path = Path(job_or_output)
    return output_path.with_name(f"{output_path.stem}.complete.json")


def write_completion_marker(job: dict[str, Any]) -> Path:
    """Atomically record that the runner finished the output and post-processing."""
    output_path = Path(str(job.get("output_path") or ""))
    stat = output_path.stat()
    if not output_path.is_file() or stat.st_size <= 0:
        raise OSError("输出文件不存在或为空，无法写入完成标记。")
    marker = completion_marker_path(job)
    write_json_atomic(
        marker,
        {
            "version": COMPLETION_MARKER_VERSION,
            "job_id": str(job.get("id") or ""),
            "output_name": output_path.name,
            "size": stat.st_size,
            "mtime_ns": stat.st_mtime_ns,
            "completed_at": utc_now(),
        },
    )
    return marker


def remove_completion_marker(job: dict[str, Any]) -> None:
    try:
        completion_marker_path(job).unlink(missing_ok=True)
    except (OSError, ValueError):
        pass


def completion_is_verified(job: dict[str, Any]) -> bool:
    """Return True only when the marker matches the current non-empty output file."""
    output_path = Path(str(job.get("output_path") or ""))
    try:
        stat = output_path.stat()
    except OSError:
        return False
    if not output_path.is_file() or stat.st_size <= 0:
        return False
    marker = read_json(completion_marker_path(job), None)
    if not isinstance(marker, dict):
        return False
    try:
        version = int(marker.get("version") or 0)
        recorded_size = int(marker.get("size") or 0)
        recorded_mtime_ns = int(marker.get("mtime_ns") or 0)
    except (TypeError, ValueError):
        return False
    return (
        version == COMPLETION_MARKER_VERSION
        and str(marker.get("job_id") or "") == str(job.get("id") or "")
        and str(marker.get("output_name") or "") == output_path.name
        and recorded_size == stat.st_size
        and recorded_mtime_ns == stat.st_mtime_ns
    )
