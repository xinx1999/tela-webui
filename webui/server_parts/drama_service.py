"""短剧/画布记录与任务的引用清理与级联删除。

从 ``server.py`` 的 ``App`` 中抽出的短剧删除链：删除任务或短剧项目/系列时，
清理系列、项目、画布里的引用，并删除不再被任何记录引用的任务与媒体文件。
依赖通过构造参数注入，测试可直接构造 ``DramaService``。
"""

from __future__ import annotations

import re
import urllib.parse
from pathlib import Path
from typing import Any

from webui.base.core import (
    JOB_ORIGIN_CANVAS,
    JOB_ORIGIN_DIRS,
    JOB_ORIGIN_STUDIO,
    UPLOADS_DIR,
    ApiError,
    all_origin_output_dirs,
    settings_output_root,
)
from webui.workspaces.jobs_data import collect_drama_job_ids

# 「清理素材缓存」只在素材类文件里挑选候选，绝不触碰任务输出本体、
# 日志、.meta.json 参数快照、storyboard.json 与 _stage1/_chunks 中间产物。
_MEDIA_NAME_RE = re.compile(
    r"[A-Za-z0-9._%\-]+\.(?:png|jpg|jpeg|webp|bmp|mp4|mov|webm|mkv|wav|mp3|flac|ogg|m4a)\b",
    re.IGNORECASE,
)


def _referenced_media_names(value: Any) -> set[str]:
    """Collect media filenames referenced anywhere in a JSON-like value.

    Handles ``/api/uploads/x``, ``/api/output/<category>/x`` (URL encoded),
    absolute Windows paths, plain filename fields and ``path:strength`` refs.
    Over-collecting is harmless: it only makes the cleanup more conservative.
    """
    names: set[str] = set()

    def visit(node: Any) -> None:
        if isinstance(node, str):
            normalized = node.replace("\\", "/")
            for match in _MEDIA_NAME_RE.finditer(normalized):
                name = urllib.parse.unquote(match.group(0))
                name = Path(name).name
                if name:
                    names.add(name)
        elif isinstance(node, dict):
            for item in node.values():
                visit(item)
        elif isinstance(node, (list, tuple, set)):
            for item in node:
                visit(item)

    visit(value)
    return names


def _asset_ref_views(item: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Return a shallow copy of a character's multi-view reference map."""
    raw = item.get("ref_views")
    if not isinstance(raw, dict):
        return {}
    return {key: dict(value) for key, value in raw.items() if isinstance(value, dict)}


def _ref_view_text(view: dict[str, Any]) -> str:
    return " ".join(str(view.get(key) or "") for key in ("path", "url", "job_id"))


def _clear_asset_reference(item: dict[str, Any]) -> None:
    """清空角色/场景参考图的引用字段并回到草稿态（删除任务与读取校验共用）。"""
    for key in ("ref_path", "ref_url", "generation_job_id", "source_job_id"):
        if key in item:
            item[key] = ""
    if isinstance(item.get("ref_views"), dict):
        item["ref_views"] = {}
    item["status"] = "draft"


def _look_matches_job(look: dict[str, Any], job_id: str, marker: str) -> bool:
    refs = " ".join(str(look.get(key) or "") for key in ("ref_path", "ref_url"))
    return (
        job_id == str(look.get("generation_job_id") or "")
        or job_id == str(look.get("source_job_id") or "")
        or marker in refs
    )


def _detach_looks_refs(item: dict[str, Any], job_id: str, marker: str) -> bool:
    """Clear matched extra-look references from a character (keeps look definition)."""
    looks = item.get("looks")
    if not isinstance(looks, list):
        return False
    changed = False
    cleaned_looks: list[Any] = []
    for raw in looks:
        if not isinstance(raw, dict):
            cleaned_looks.append(raw)
            continue
        look = dict(raw)
        if _look_matches_job(look, job_id, marker):
            changed = True
            for key in ("ref_path", "ref_url"):
                if key in look:
                    look[key] = ""
            if job_id == str(look.get("generation_job_id") or ""):
                look["generation_job_id"] = ""
            if job_id == str(look.get("source_job_id") or ""):
                look["source_job_id"] = ""
            look["status"] = "draft"
        cleaned_looks.append(look)
    if changed:
        item["looks"] = cleaned_looks
    return changed


class DramaService:
    """短剧/画布与任务之间的引用维护、级联删除。"""

    _DRAMA_MEDIA_PATH_KEYS = ("ref_path", "output_path", "keyframe_path", "source_path")
    _MEDIA_URL_RE = re.compile(r"/api/(?:uploads|output/[A-Za-z0-9_-]+)/[A-Za-z0-9._%\-]+")

    def __init__(
        self,
        *,
        drama: Any,
        drama_series: Any,
        canvas: Any,
        jobs: Any,
        settings: Any,
        uploads_dir: Path | None = None,
    ) -> None:
        self.drama = drama
        self.drama_series = drama_series
        self.canvas = canvas
        self.jobs = jobs
        self.settings = settings
        # 由 App 注入模块级常量，测试 patch ``webui.server.UPLOADS_DIR`` 才能生效。
        self.uploads_dir = uploads_dir if uploads_dir is not None else UPLOADS_DIR

    def origin_media_dirs(self) -> list[Path]:
        """All directories that may hold generated media (classified outputs + uploads)."""
        return [
            *all_origin_output_dirs(settings_output_root(self.settings.snapshot())),
            self.uploads_dir,
        ]

    def unlink_job_derived_files(self, job_id: str) -> list[str]:
        """Delete adopted clips/frames derived from a job (``asset-<job_id>*``)."""
        removed: list[str] = []
        marker = f"asset-{job_id}"
        for directory in self.origin_media_dirs():
            if not directory.is_dir():
                continue
            for path in directory.glob(f"{marker}*"):
                if not path.is_file():
                    continue
                try:
                    path.unlink()
                    removed.append(str(path))
                except OSError:
                    pass
        return removed

    @staticmethod
    def detach_asset_refs(assets: Any, job_id: str, marker: str) -> tuple[list[dict[str, Any]], bool]:
        """Clear generated reference images from character/scene assets derived from a job.

        Keeps the creative definition (name, description, style, appearance, voice,
        refmod) intact -- only the job-produced reference image and its status go away.
        """
        cleaned: list[dict[str, Any]] = []
        changed = False
        for raw in assets or []:
            item = dict(raw) if isinstance(raw, dict) else {}
            item_changed = False
            views = _asset_ref_views(item)
            kept_views: dict[str, dict[str, Any]] = {}
            removed_views: set[str] = set()
            for view_key, view in views.items():
                if job_id == str(view.get("job_id") or "") or marker in _ref_view_text(view):
                    removed_views.add(view_key)
                    item_changed = True
                else:
                    kept_views[view_key] = view
            if isinstance(item.get("ref_views"), dict) and removed_views:
                item["ref_views"] = kept_views
            main_refs = " ".join(
                str(item.get(key) or "")
                for key in ("ref_path", "ref_url")
            )
            main_matches = (
                job_id == str(item.get("generation_job_id") or "")
                or job_id == str(item.get("source_job_id") or "")
                or marker in main_refs
            )
            if main_matches or "front" in removed_views:
                item_changed = True
                for key in ("ref_path", "ref_url"):
                    if key in item:
                        item[key] = ""
                if job_id == str(item.get("generation_job_id") or ""):
                    item["generation_job_id"] = ""
                if job_id == str(item.get("source_job_id") or ""):
                    item["source_job_id"] = ""
            if _detach_looks_refs(item, job_id, marker):
                item_changed = True
            if item_changed:
                if not item.get("ref_path") and not (kept_views.get("front") or {}).get("path"):
                    item["status"] = "draft"
                changed = True
            cleaned.append(item)
        return cleaned, changed

    def detach_job_references(self, job_id: str) -> list[str]:
        """Clear drama/canvas project references to a deleted job and its final film."""
        removed: list[str] = []
        marker = f"asset-{job_id}"
        # 系列共享资产库：角色/场景的参考图由作品库任务生成，任务删除后必须一并失效，
        # 否则「角色库/场景/分镜」会继续显示已就绪的空图与 ready 状态。
        for series in self.drama_series.list():
            series_id = str(series.get("id") or "")
            if not series_id:
                continue
            patch: dict[str, Any] = {}
            for key in ("characters", "scenes"):
                cleaned, changed = self.detach_asset_refs(series.get(key), job_id, marker)
                if changed:
                    patch[key] = cleaned
            if patch:
                self.drama_series.update(series_id, patch)
        for project in self.drama.list():
            project_id = str(project.get("id") or "")
            if not project_id:
                continue
            render_affected = str(project.get("render_job_id") or "") == job_id
            patch: dict[str, Any] = {}
            for key in ("characters", "scenes"):
                cleaned, changed = self.detach_asset_refs(project.get(key), job_id, marker)
                if changed:
                    patch[key] = cleaned
            shots: list[dict[str, Any]] = []
            for shot in project.get("shots") or []:
                item = dict(shot)
                refs = " ".join(
                    str(item.get(key) or "")
                    for key in (
                        "job_id", "source_job_id", "keyframe_job_id",
                        "output_url", "output_path", "keyframe_url", "keyframe_path",
                    )
                )
                if job_id == str(item.get("job_id") or "") or marker in refs:
                    render_affected = True
                    for key in (
                        "output_url", "output_path", "output_name", "output_fingerprint",
                        "source_job_id", "keyframe_url", "keyframe_path",
                        "keyframe_job_id", "keyframe_status", "job_id",
                    ):
                        if key in item:
                            item[key] = ""
                    item["status"] = "draft"
                shots.append(item)
            if not render_affected and not patch:
                continue
            update: dict[str, Any] = {**patch}
            if render_affected:
                update.update({
                    "shots": shots,
                    "render_output_url": "",
                    "render_job_id": "",
                    "render_status": "",
                    "render_queue": [],
                })
                safe_id = re.sub(r"[^A-Za-z0-9_-]+", "_", project_id)[:80] or "project"
                for directory in self.origin_media_dirs():
                    final = directory / f"asset-drama-{safe_id}-final.mp4"
                    if final.is_file():
                        try:
                            final.unlink()
                            removed.append(str(final))
                        except OSError:
                            pass
            self.drama.update(project_id, update)
        for project in self.canvas.list():
            canvas_id = str(project.get("id") or "")
            if not canvas_id:
                continue
            changed = False
            nodes: list[dict[str, Any]] = []
            for node in project.get("nodes") or []:
                item = dict(node)
                asset = dict(item.get("asset") or {})
                refs = " ".join(
                    str(value or "")
                    for value in (
                        item.get("job_id"), asset.get("source_job_id"),
                        asset.get("url"), asset.get("path"), asset.get("name"),
                    )
                )
                if (
                    job_id == str(item.get("job_id") or "")
                    or job_id == str(asset.get("source_job_id") or "")
                    or marker in refs
                ):
                    changed = True
                    item["job_id"] = ""
                    item["job_status"] = ""
                    item["error"] = ""
                    if item.get("type") in {"image", "video"}:
                        item["asset"] = {}
                nodes.append(item)
            if changed:
                self.canvas.update(canvas_id, {"nodes": nodes})
        return removed

    def sanitize_drama_assets(self, payload: Any) -> Any:
        """Drop character/scene reference images whose source job or file is gone.

        Deleting a work from 作品库 already detaches its refs (``delete_job_with_links``),
        but a browser tab that still holds the pre-delete project state writes the old
        ``ref_path`` back on its next save/autosave (and re-syncs the shared series),
        which made 角色库/场景库 show 「已就绪」 for a deleted image. Re-validate refs on
        every drama save and read so stale clients cannot resurrect dead references.
        """
        if not isinstance(payload, dict):
            return payload
        with self.jobs.lock:
            known_jobs = set(self.jobs.jobs.keys())
        result = dict(payload)
        for key in ("characters", "scenes"):
            assets = payload.get(key)
            if not isinstance(assets, list):
                continue
            cleaned: list[Any] = []
            changed = False
            for raw in assets:
                if not isinstance(raw, dict):
                    cleaned.append(raw)
                    continue
                item = dict(raw)
                item_changed = False
                # 三视图各自对应独立任务：逐视图按任务是否存在、文件是否仍在校验，
                # 删掉作品库里的单张定妆图后不能把坏链接留在卡片里。
                if isinstance(item.get("ref_views"), dict):
                    kept_views: dict[str, dict[str, Any]] = {}
                    for view_key, view in _asset_ref_views(item).items():
                        view_job = str(view.get("job_id") or "").strip()
                        view_path = str(view.get("path") or "").strip()
                        view_dead = (
                            bool(view_job and view_job not in known_jobs)
                            or (bool(view_path) and not Path(view_path).is_file())
                        )
                        if view_dead or not (view_job or view_path):
                            item_changed = True
                            continue
                        kept_views[view_key] = view
                    if item_changed:
                        item["ref_views"] = kept_views
                job_refs = [
                    str(item.get(field) or "").strip()
                    for field in ("generation_job_id", "source_job_id")
                ]
                ref_path = str(item.get("ref_path") or "").strip()
                dead_job = any(job_id and job_id not in known_jobs for job_id in job_refs)
                dead_file = bool(ref_path) and not Path(ref_path).is_file()
                if dead_job or dead_file:
                    item_changed = True
                    for field in (
                        "ref_path",
                        "ref_url",
                        "generation_job_id",
                        "source_job_id",
                    ):
                        if field in item:
                            item[field] = ""
                    item["status"] = "draft"
                raw_looks = item.get("looks")
                if isinstance(raw_looks, list):
                    kept_looks: list[Any] = []
                    for raw_look in raw_looks:
                        if not isinstance(raw_look, dict):
                            kept_looks.append(raw_look)
                            continue
                        look = dict(raw_look)
                        look_job_ids = [
                            str(look.get(field) or "").strip()
                            for field in ("generation_job_id", "source_job_id")
                        ]
                        look_path = str(look.get("ref_path") or "").strip()
                        look_dead = (
                            any(job and job not in known_jobs for job in look_job_ids)
                            or (bool(look_path) and not Path(look_path).is_file())
                        )
                        if look_dead:
                            item_changed = True
                            for field in ("ref_path", "ref_url", "generation_job_id", "source_job_id"):
                                if field in look:
                                    look[field] = ""
                            look["status"] = "draft"
                        kept_looks.append(look)
                    if item_changed:
                        item["looks"] = kept_looks
                if item_changed:
                    views = item.get("ref_views") if isinstance(item.get("ref_views"), dict) else {}
                    has_view_image = any(
                        isinstance(view, dict) and str(view.get("path") or "").strip()
                        for view in views.values()
                    )
                    if not item.get("ref_path") and not has_view_image:
                        item["status"] = "draft"
                    changed = True
                cleaned.append(item)
            if changed:
                result[key] = cleaned
        return result

    def delete_job_with_links(self, job_id: str) -> dict[str, Any]:
        """Delete a library job together with every linked media file/reference."""
        with self.jobs.lock:
            job = dict(self.jobs.jobs.get(job_id) or {})
        if not job:
            raise ApiError("任务不存在。", 404)
        result = self.jobs.delete_job(job_id)
        base_count = len(result.get("removed") or [])
        removed = list(result.get("removed") or [])
        removed += self.unlink_job_derived_files(job_id)
        removed += self.detach_job_references(job_id)
        result["removed"] = removed
        result["linked_removed"] = len(removed) - base_count
        return result

    @staticmethod
    def drama_record_job_ids(record: Any) -> set[str]:
        """Jobs generated for a drama record; library picks via source_job_id are excluded."""
        ids: set[str] = set()
        if not isinstance(record, dict):
            return ids

        def add(value: Any) -> None:
            text = str(value or "").strip()
            if text:
                ids.add(text)

        add(record.get("render_job_id"))
        render_job_ids = record.get("render_job_ids")
        if isinstance(render_job_ids, dict):
            for value in render_job_ids.values():
                add(value)
        for key in ("characters", "scenes"):
            for asset in record.get(key) or []:
                if not isinstance(asset, dict):
                    continue
                add(asset.get("generation_job_id"))
                views = asset.get("ref_views")
                if isinstance(views, dict):
                    for view in views.values():
                        if isinstance(view, dict):
                            add(view.get("job_id"))
                for look in asset.get("looks") or []:
                    if isinstance(look, dict):
                        add(look.get("generation_job_id"))
        for shot in record.get("shots") or []:
            if isinstance(shot, dict):
                add(shot.get("job_id"))
                add(shot.get("source_job_id"))
                add(shot.get("keyframe_job_id"))
        for extension in record.get("extensions") or []:
            if isinstance(extension, dict):
                add(extension.get("job_id"))
        return ids

    @staticmethod
    def drama_referenced_job_ids(
        projects: Any,
        series_list: Any,
        canvas_projects: Any = None,
    ) -> set[str]:
        """Job ids still referenced by remaining drama/canvas records."""
        ids = set(collect_drama_job_ids(projects, series_list))

        def add(value: Any) -> None:
            text = str(value or "").strip()
            if text:
                ids.add(text)

        for record in list(projects or []) + list(series_list or []):
            if not isinstance(record, dict):
                continue
            render_job_ids = record.get("render_job_ids")
            if isinstance(render_job_ids, dict):
                for value in render_job_ids.values():
                    add(value)
            for key in ("characters", "scenes"):
                for asset in record.get(key) or []:
                    if not isinstance(asset, dict):
                        continue
                    add(asset.get("source_job_id"))
                    views = asset.get("ref_views")
                    if isinstance(views, dict):
                        for view in views.values():
                            if isinstance(view, dict):
                                add(view.get("job_id"))
                    for look in asset.get("looks") or []:
                        if isinstance(look, dict):
                            add(look.get("source_job_id"))
            for shot in record.get("shots") or []:
                if isinstance(shot, dict):
                    add(shot.get("source_job_id"))
        for canvas in canvas_projects or []:
            if not isinstance(canvas, dict):
                continue
            for node in canvas.get("nodes") or []:
                if not isinstance(node, dict):
                    continue
                add(node.get("job_id"))
                asset = node.get("asset")
                if isinstance(asset, dict):
                    add(asset.get("source_job_id"))
        return ids

    def media_path_from_url(self, url: Any) -> Path | None:
        parsed = urllib.parse.urlsplit(str(url or "").strip()).path
        if parsed.startswith("/api/uploads/"):
            name = urllib.parse.unquote(parsed[len("/api/uploads/"):])
            if name and "/" not in name and "\\" not in name:
                return self.uploads_dir / name
            return None
        match = re.fullmatch(r"/api/output/([A-Za-z0-9_-]+)/(.+)", parsed)
        if not match:
            return None
        category = match.group(1)
        name = urllib.parse.unquote(match.group(2))
        if category not in JOB_ORIGIN_DIRS.values() or not name or "/" in name or "\\" in name:
            return None
        return settings_output_root(self.settings.snapshot()) / category / name

    def drama_media_paths(self, record: Any) -> set[str]:
        """Media files a drama record points at, from path fields or /api/... URLs."""
        found: set[str] = set()

        def visit(node: Any) -> None:
            if isinstance(node, dict):
                for key, value in node.items():
                    if isinstance(value, str) and key in self._DRAMA_MEDIA_PATH_KEYS:
                        text = value.strip()
                        if text:
                            found.add(text)
                        continue
                    visit(value)
            elif isinstance(node, list):
                for item in node:
                    visit(item)
            elif isinstance(node, str):
                for match in self._MEDIA_URL_RE.finditer(node):
                    resolved = self.media_path_from_url(match.group(0))
                    if resolved is not None:
                        found.add(str(resolved))

        visit(record)
        return found

    def unlink_managed_media(self, raw: Any, keep_names: set[str]) -> str:
        """Unlink a media file only inside managed dirs and only if nothing references it."""
        text = str(raw or "").strip()
        if not text:
            return ""
        try:
            path = Path(text).resolve()
        except OSError:
            return ""
        if path.name in keep_names or not path.is_file():
            return ""
        if not any(directory.resolve() in path.parents for directory in self.origin_media_dirs()):
            return ""
        try:
            path.unlink()
        except OSError:
            return ""
        return str(path)

    def delete_drama_records(
        self,
        project_ids: set[str],
        series_ids: set[str],
    ) -> dict[str, Any]:
        """Delete drama records plus jobs/media that no remaining record references."""
        project_ids = {str(item).strip() for item in project_ids if str(item).strip()}
        series_ids = {str(item).strip() for item in series_ids if str(item).strip()}
        projects_before = self.drama.list()
        series_before = self.drama_series.list()
        target_projects = [
            item for item in projects_before if str(item.get("id") or "") in project_ids
        ]
        target_series = [
            item for item in series_before if str(item.get("id") or "") in series_ids
        ]
        if not target_projects and not target_series:
            raise ApiError("短剧项目不存在。", 404)

        remaining_projects = [
            item for item in projects_before if str(item.get("id") or "") not in project_ids
        ]
        remaining_series = [
            item for item in series_before if str(item.get("id") or "") not in series_ids
        ]
        canvas_projects = self.canvas.list()
        with self.jobs.lock:
            jobs_snapshot = {
                str(job_id): dict(job) for job_id, job in self.jobs.jobs.items()
            }

        owned_job_ids: set[str] = set()
        for record in list(target_projects) + list(target_series):
            owned_job_ids |= self.drama_record_job_ids(record)
        for job_id, job in jobs_snapshot.items():
            params = job.get("params") if isinstance(job.get("params"), dict) else {}
            if str(params.get("drama_project_id") or "").strip() in project_ids:
                owned_job_ids.add(job_id)

        protected_job_ids = self.drama_referenced_job_ids(
            remaining_projects, remaining_series, canvas_projects
        )
        candidate_job_ids: set[str] = set()
        for job_id in owned_job_ids:
            job = jobs_snapshot.get(job_id)
            if not job or job_id in protected_job_ids:
                continue
            origin = str(job.get("origin") or "").strip().lower()
            if not origin:
                params = job.get("params") if isinstance(job.get("params"), dict) else {}
                origin = str(params.get("origin") or "").strip().lower()
            if origin in {JOB_ORIGIN_STUDIO, JOB_ORIGIN_CANVAS}:
                continue
            candidate_job_ids.add(job_id)
        # 文件级保护：其余任务/项目/系列/画布还引用的素材，对应任务也保留。
        # 每轮剔除被其它保留任务引用的候选任务，直到集合稳定。
        delete_job_ids = set(candidate_job_ids)
        while delete_job_ids:
            other_jobs = [
                job for job_id, job in jobs_snapshot.items()
                if job_id not in delete_job_ids
            ]
            referenced_names = _referenced_media_names(
                [remaining_projects, remaining_series, canvas_projects, other_jobs]
            )
            keep_job_ids = set()
            for job_id in delete_job_ids:
                output_name = Path(str(jobs_snapshot[job_id].get("output_path") or "")).name
                if output_name and output_name in referenced_names:
                    keep_job_ids.add(job_id)
                elif any(
                    name.startswith(f"asset-{job_id}") for name in referenced_names
                ):
                    keep_job_ids.add(job_id)
            if not keep_job_ids:
                break
            delete_job_ids -= keep_job_ids

        active_jobs = [
            job_id for job_id in delete_job_ids
            if str(jobs_snapshot[job_id].get("status") or "") in {"queued", "running"}
        ]
        if active_jobs:
            raise ApiError(
                "要删除的内容还有任务在排队或运行中，请先等待完成或到任务日志停止后再删除。",
                409,
            )

        candidates: set[str] = set()
        for record in list(target_projects) + list(target_series):
            candidates |= self.drama_media_paths(record)
        for project in target_projects:
            safe_id = re.sub(r"[^A-Za-z0-9_-]+", "_", str(project.get("id") or ""))[:80] or "project"
            for directory in self.origin_media_dirs():
                candidates.add(str(directory / f"asset-drama-{safe_id}-final.mp4"))
        for job_id in delete_job_ids:
            job = jobs_snapshot[job_id]
            output_path = str(job.get("output_path") or "").strip()
            if output_path:
                candidates.add(output_path)
            params = job.get("params") if isinstance(job.get("params"), dict) else {}
            stage1 = str(params.get("stage1_saved") or "").strip()
            if stage1:
                candidates.add(stage1)
            for directory in self.origin_media_dirs():
                if directory.is_dir():
                    candidates.update(
                        str(path) for path in directory.glob(f"asset-{job_id}*") if path.is_file()
                    )

        removed: list[str] = []
        deleted_projects: list[str] = []
        for project in target_projects:
            project_id = str(project.get("id") or "")
            if not project_id:
                continue
            try:
                self.drama.delete(project_id)
            except ApiError:
                continue
            deleted_projects.append(project_id)
        deleted_series: list[str] = []
        for series in target_series:
            series_id = str(series.get("id") or "")
            if not series_id:
                continue
            try:
                self.drama_series.delete(series_id)
            except ApiError:
                continue
            deleted_series.append(series_id)

        deleted_jobs: list[str] = []
        for job_id in sorted(delete_job_ids):
            try:
                result = self.jobs.delete_job(job_id)
            except ApiError:
                continue
            deleted_jobs.append(job_id)
            removed.extend(str(path) for path in result.get("removed") or [])

        with self.jobs.lock:
            remaining_jobs = list(self.jobs.jobs.values())
        keep_names = _referenced_media_names([
            self.drama.list(),
            self.drama_series.list(),
            self.canvas.list(),
            remaining_jobs,
        ])
        for raw in sorted(candidates):
            path = self.unlink_managed_media(raw, keep_names)
            if path:
                removed.append(path)
        unique_removed = list(dict.fromkeys(removed))
        return {
            "deleted_projects": deleted_projects,
            "deleted_series": deleted_series,
            "deleted_jobs": deleted_jobs,
            "removed": unique_removed,
        }

    def delete_drama_project(self, project_id: str) -> dict[str, Any]:
        """Delete one episode and clean up files/jobs only referenced by it."""
        project = self.drama.get(project_id)
        series_id = str(project.get("series_id") or "").strip()
        series_ids: set[str] = set()
        if series_id:
            still_used = any(
                str(item.get("id") or "") != project_id
                and str(item.get("series_id") or "") == series_id
                for item in self.drama.list()
            )
            if not still_used:
                series_ids.add(series_id)
        result = self.delete_drama_records({project_id}, series_ids)
        return {"ok": True, "id": project_id, **result}

    def delete_drama_series(self, series_id: str) -> dict[str, Any]:
        """Delete a series record plus assets no remaining episode references."""
        known = any(
            str(item.get("id") or "") == series_id for item in self.drama_series.list()
        )
        if not known:
            # 前端「先删分集再删分组」时，最后一集的删除可能已经级联清理了分组。
            return {
                "ok": True,
                "id": series_id,
                "deleted_projects": [],
                "deleted_series": [],
                "deleted_jobs": [],
                "removed": [],
            }
        result = self.delete_drama_records(set(), {series_id})
        return {"ok": True, "id": series_id, **result}
