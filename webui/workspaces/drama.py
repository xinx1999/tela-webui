"""Drama project/series persistence stores and schema re-exports."""
from __future__ import annotations

import re
import threading
from pathlib import Path
from typing import Any

from webui.base.core import (
    DRAMA_PROJECTS_DIR,
    DRAMA_SERIES_DIR,
    ApiError,
    read_json,
    write_json_atomic,
)
from webui.workspaces.drama_schema import (  # noqa: F401 - re-exported for callers/tests
    DRAMA_ANCHOR_INTERVAL,
    DRAMA_HIGH_RISK_FLAGS,
    DRAMA_QC_REASONS,
    DRAMA_REF_VIEWS,
    _drama_asset,
    _drama_extension,
    _drama_id,
    _drama_look,
    _drama_ref_views,
    _drama_risk_flags,
    _drama_shot,
    _drama_text,
    _extract_ai_storyboard_missing_assets,
    _extract_json_array,
    _extract_json_object,
    _normalize_ai_drama_assets,
    _normalize_ai_drama_draft,
    _normalize_ai_drama_episodes,
    _normalize_ai_drama_plan,
    _normalize_ai_storyboard,
    _normalize_drama_chained_upscale,
    _normalize_drama_image_model,
    _normalize_drama_model,
    _normalize_drama_project,
    _normalize_drama_series,
    validate_drama_project,
)
from webui.workspaces.revision import next_record_revision, with_record_revision


class DramaProjectStore:
    def __init__(self, directory: Path | None = None) -> None:
        self.directory = directory or DRAMA_PROJECTS_DIR
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        # 每次写入递增，供调用方（如任务归类缓存）判断是否需要重新读取磁盘。
        self.revision = 0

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
                    projects.append(with_record_revision(value))
            projects.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
            return projects

    def get(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("短剧项目不存在。", 404)
        return with_record_revision(value)

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        project = _normalize_drama_project(payload)
        project = with_record_revision({**project, "rev": 1})
        with self.lock:
            write_json_atomic(self._path(project["id"]), project)
            self.revision += 1
        return project

    def update(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            existing = self.get(project_id)
            revision = next_record_revision(existing, payload)
            merged = {**existing, **payload, "id": project_id, "created_at": existing.get("created_at")}
            project = _normalize_drama_project(merged, project_id)
            project["rev"] = revision
            write_json_atomic(self._path(project_id), project)
            self.revision += 1
        return project

    def delete(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        if not path.is_file():
            raise ApiError("短剧项目不存在。", 404)
        with self.lock:
            path.unlink()
            self.revision += 1
        return {"ok": True, "id": project_id}

    def preflight(
        self,
        project_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        # 传入 payload 时校验调用方当前的版本，避免刚改完就检查却读到旧的已保存版本。
        project = (
            _normalize_drama_project(payload, project_id)
            if isinstance(payload, dict) and payload
            else self.get(project_id)
        )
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
        self.revision = 0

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
                    series.append(with_record_revision(value))
            series.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
            return series

    def get(self, series_id: str) -> dict[str, Any]:
        path = self._path(series_id)
        value = read_json(path, None)
        if not isinstance(value, dict):
            raise ApiError("短剧系列不存在。", 404)
        return with_record_revision(value)

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        series = _normalize_drama_series(payload)
        series = with_record_revision({**series, "rev": 1})
        with self.lock:
            write_json_atomic(self._path(series["id"]), series)
            self.revision += 1
        return series

    def update(self, series_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            existing = self.get(series_id)
            revision = next_record_revision(existing, payload)
            merged = {**existing, **payload, "id": series_id, "created_at": existing.get("created_at")}
            series = _normalize_drama_series(merged, series_id)
            series["rev"] = revision
            write_json_atomic(self._path(series_id), series)
            self.revision += 1
        return series

    def delete(self, series_id: str) -> dict[str, Any]:
        path = self._path(series_id)
        if not path.is_file():
            raise ApiError("短剧系列不存在。", 404)
        with self.lock:
            path.unlink()
            self.revision += 1
        return {"ok": True, "id": series_id}
