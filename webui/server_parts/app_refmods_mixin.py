"""RefMod info, adoption and mutations."""
from __future__ import annotations

import os
import secrets
import shutil
import sys
import urllib.request
from pathlib import Path
from typing import Any

from webui.base.core import ALLOWED_EXTENSIONS, ApiError, origin_output_dir, settings_output_root
from webui.models.refmods import (
    _parse_retention,
    _validate_refmod_name,
    inspect_refmod,
    refmods_directory,
    rewrite_refmod_metadata,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AppRefmodsMixin:
    """RefMod info, adoption and mutations."""

    def refmods_info(self) -> dict[str, Any]:
        settings = self.settings.snapshot()
        directory = refmods_directory(Path(settings["models_dir"]))
        try:
            listing: Any = tuple(
                sorted(
                    (entry.name, entry.stat().st_size, entry.stat().st_mtime_ns)
                    for entry in directory.iterdir()
                )
            ) if directory.is_dir() else ()
        except OSError:
            listing = None
        key = (str(directory), listing)
        cached = getattr(self, "_refmods_cache", None)
        if listing is not None and cached is not None and cached[0] == key:
            return {**cached[1], "refmods": list(cached[1].get("refmods") or [])}
        value = _server_module().scan_refmods(Path(settings["models_dir"]))
        if listing is not None:
            self._refmods_cache = (key, value)
        return value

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
        job, source, extension, kind = self._adoptable_job_output(job_id)
        output_dir = origin_output_dir(
            settings_output_root(self.settings.snapshot()),
            self._job_origin_for_output(job),
        )
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"asset-{job_id}{extension}"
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
                temporary = _server_module().UPLOADS_DIR / (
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
            "url": f"/api/output/{output_dir.name}/" + urllib.parse.quote(target.name),
            "kind": kind,
            "size": target.stat().st_size,
            "source_job_id": job_id,
        }

    def adopt_job_frame(self, job_id: str, position: str) -> dict[str, Any]:
        normalized = str(position or "first").strip().lower()
        if normalized not in {"first", "last"}:
            raise ApiError("帧位置必须是 first 或 last。")
        job, source, _extension, kind = self._adoptable_job_output(job_id)
        if kind == "image":
            value = self.adopt_job_output(job_id)
            value["source_kind"] = "image"
            value["frame_position"] = normalized
            return value
        if kind != "video":
            raise ApiError("只有图片或视频作品可以作为首尾帧。", 409)
        output_dir = origin_output_dir(
            settings_output_root(self.settings.snapshot()),
            self._job_origin_for_output(job),
        )
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"asset-{job_id}-{normalized}.png"
        if not target.is_file() or target.stat().st_size <= 0:
            if target.is_file():
                try:
                    target.unlink()
                except OSError:
                    pass
            _server_module().extract_video_frame(source, target, normalized, self.settings.snapshot())
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("无法从视频作品保存首尾帧。", 500)
        return {
            "name": target.name,
            "path": str(target.resolve()),
            "url": f"/api/output/{output_dir.name}/" + urllib.parse.quote(target.name),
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
