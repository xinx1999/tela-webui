from __future__ import annotations

from typing import Any

from webui.base.core import ApiError


def with_record_revision(record: dict[str, Any]) -> dict[str, Any]:
    """Return a copy carrying a positive per-record optimistic-lock revision."""
    value = dict(record)
    try:
        revision = int(value.get("rev") or 1)
    except (TypeError, ValueError):
        revision = 1
    value["rev"] = max(1, revision)
    return value


def next_record_revision(
    existing: dict[str, Any],
    payload: dict[str, Any],
) -> int:
    """Validate an optional client rev and return the revision to persist."""
    current = int(with_record_revision(existing)["rev"])
    supplied = payload.get("rev") if isinstance(payload, dict) else None
    if supplied in (None, ""):
        return current + 1
    try:
        expected = int(supplied)
    except (TypeError, ValueError) as error:
        raise ApiError("项目版本号无效，请刷新后重试。", 400) from error
    if expected != current:
        raise ApiError(
            "项目已在其他窗口更新，当前修改未覆盖新版本，请合并后重试。",
            409,
        )
    return current + 1
