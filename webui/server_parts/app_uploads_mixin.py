"""Upload cache accounting and cleanup."""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from webui.base.core import JOB_ORIGIN_DIRS, ApiError, origin_output_dir, settings_output_root
from webui.server_parts.drama_service import _referenced_media_names


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AppUploadsMixin:
    """Upload cache accounting and cleanup."""

    def _media_cache_dirs(self) -> list[tuple[str, Path]]:
        """All directories holding adoptable material: uploads + per-origin output."""
        dirs: list[tuple[str, Path]] = [("uploads", _server_module().UPLOADS_DIR)]
        settings = getattr(self, "settings", None)
        if settings is None:
            return dirs
        root = settings_output_root(settings.snapshot())
        dirs.extend(
            (category, origin_output_dir(root, category)) for category in JOB_ORIGIN_DIRS.values()
        )
        return dirs

    def _referenced_uploads(self) -> set[str]:
        names: set[str] = set()
        with self.jobs.lock:
            jobs = list(self.jobs.jobs.values())
        for source in (jobs, self.drama.list(), self.drama_series.list(), self.canvas.list()):
            names.update(_referenced_media_names(source))
        return names

    def _upload_cache_candidates(self) -> list[dict[str, Any]]:
        used = self._referenced_uploads()
        files: list[dict[str, Any]] = []
        for category, directory in self._media_cache_dirs():
            if not directory.is_dir():
                continue
            for path in sorted(directory.glob("*")):
                if not path.is_file() or not _server_module()._is_material_file(category, path.name):
                    continue
                files.append(
                    {
                        "name": path.name,
                        "category": category,
                        "size": path.stat().st_size,
                        "used": path.name in used,
                    }
                )
        return files

    def uploads_stats(self) -> dict[str, Any]:
        files = self._upload_cache_candidates()
        unused = [item for item in files if not item["used"]]
        categories: dict[str, dict[str, int]] = {}
        for item in unused:
            bucket = categories.setdefault(item["category"], {"count": 0, "bytes": 0})
            bucket["count"] += 1
            bucket["bytes"] += item["size"]
        return {
            "count": len(files),
            "bytes": sum(item["size"] for item in files),
            "used_count": len(files) - len(unused),
            "unused_count": len(unused),
            "unused_bytes": sum(item["size"] for item in unused),
            "unused": unused[:200],
            "categories": categories,
        }

    def cleanup_uploads(self, payload: dict[str, Any]) -> dict[str, Any]:
        candidates = self._upload_cache_candidates()
        # 删除前重新算一次引用：确认弹窗打开期间新产生的引用不能被误删。
        used = self._referenced_uploads()
        allowed = {item["name"] for item in candidates if not item["used"]}
        requested = payload.get("names")
        if requested is None:
            targets = allowed
        elif isinstance(requested, list):
            targets = allowed.intersection({str(name) for name in requested})
        else:
            raise ApiError("文件列表格式无效。")
        dirs = dict(self._media_cache_dirs())
        removed: list[str] = []
        freed = 0
        for item in candidates:
            name = item["name"]
            if name not in targets or name in used:
                continue
            directory = dirs.get(item["category"])
            if directory is None or not _server_module()._is_material_file(item["category"], name):
                continue
            path = (directory / name).resolve()
            # 双重确认目录白名单，拒绝任何越界路径。
            if directory.resolve() not in path.parents or not path.is_file():
                continue
            size = path.stat().st_size
            try:
                path.unlink()
            except OSError:
                continue
            removed.append(name)
            freed += size
        return {"removed": removed, "bytes": freed}
