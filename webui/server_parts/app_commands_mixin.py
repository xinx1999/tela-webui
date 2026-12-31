"""Command precheck/preview and drama assembly."""
from __future__ import annotations

import re
import sys
import urllib.request
from pathlib import Path
from typing import Any

from webui.base.core import JOB_ORIGIN_DRAMA, JOB_ORIGIN_STUDIO, ApiError, origin_output_dir, settings_output_root
from webui.base.payload_schema import normalize_payload, payload_kind
from webui.engine.commands import (
    _upscale_output_extension,
    compile_render_plan,
    compile_upscale_plan,
    preview_render_command,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AppCommandsMixin:
    """Command precheck/preview and drama assembly."""

    def precheck_command(self, payload: dict[str, Any]) -> dict[str, Any]:
        kind = payload_kind(payload)
        settings = self.settings.snapshot()
        capabilities = self.capabilities()
        output_dir = origin_output_dir(settings_output_root(settings), JOB_ORIGIN_STUDIO)
        if kind == "upscale":
            clean, _ignored = normalize_payload("upscale", payload)
            source = str(clean.get("source") or clean.get("input") or "").strip()
            extension = _upscale_output_extension(Path(source)) if source else ".mp4"
            output_path = output_dir / f"tela-upscale-precheck{extension}"
            compiled = compile_upscale_plan(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                dry_run=True,
            )
        else:
            clean, _ignored = normalize_payload("render", payload)
            extension = ".png" if str(clean.get("mode") or "").lower() == "image" else ".mp4"
            output_path = output_dir / f"tela-precheck{extension}"
            compiled = compile_render_plan(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                dry_run=True,
            )
        return {
            "ok": compiled["ok"],
            "errors": compiled["errors"],
            "warnings": compiled["warnings"],
            "conflicts": compiled["conflicts"],
            "ignored_fields": compiled["ignored_fields"],
            "effective": compiled["effective"],
            "readiness": compiled["readiness"],
        }

    def preview_command(self, payload: dict[str, Any]) -> dict[str, Any]:
        result = preview_render_command(
            payload,
            self.settings.snapshot(),
            self.capabilities(),
        )
        mode = (
            "upscale"
            if str(payload.get("kind") or "").strip().lower() == "upscale"
            else str(payload.get("mode") or "t2va")
        )
        history = self.jobs.history_stats(mode)
        result["history"] = history
        estimate = result.get("estimate")
        if isinstance(estimate, dict):
            average = float(history.get("average_elapsed_s") or 0)
            if average > 0:
                estimate["estimated_seconds"] = max(1, int(round(average)))
                estimate["estimate_source"] = "history"
            else:
                estimate["estimate_source"] = "theoretical"
        return result

    def drama_preflight(
        self,
        project_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self.drama.preflight(project_id, payload)

    def assemble_drama_video(
        self,
        project_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """B 方案收尾：把所有已完成的单镜片段无损拼成整集成片。

        单镜片段由 /api/jobs/<id>/adopt 收进 uploads 目录，编码参数一致，
        因此可用 concat demuxer 直接 -c copy 拼接，不再二次编码损失画质。
        传入 skip_shot_ids 时，这些被用户主动跳过的镜头不参与拼接。
        """
        project = self.drama.get(project_id)
        if not project:
            raise ApiError("短剧项目不存在。", 404)
        shots = project.get("shots") or []
        if not shots:
            raise ApiError("项目没有可拼接的分镜。", 409)
        raw_skip = (payload or {}).get("skip_shot_ids")
        skip_set = {
            str(item) for item in (raw_skip if isinstance(raw_skip, list) else []) if str(item)
        }
        drama_root = origin_output_dir(settings_output_root(self.settings.snapshot()), JOB_ORIGIN_DRAMA)
        chunks: list[Path] = []
        missing: list[str] = []
        missing_ids: list[str] = []
        skipped = 0
        for index, shot in enumerate(shots, 1):
            shot_id = str(shot.get("id") or "")
            if shot_id in skip_set:
                skipped += 1
                continue
            raw = str(shot.get("output_path") or "").strip()
            path = Path(raw).resolve() if raw else None
            if not path or not path.is_file() or path.stat().st_size <= 0:
                missing.append(f"第 {index} 镜")
                missing_ids.append(shot_id)
                continue
            if drama_root.resolve() not in path.parents:
                raise ApiError(f"第 {index} 镜成片不在短剧输出目录内，无法拼接。", 409)
            if path.suffix.lower() not in {".mp4", ".mov", ".mkv", ".webm"}:
                raise ApiError(f"第 {index} 镜不是可拼接的视频文件。", 409)
            chunks.append(path)
        if missing:
            # 可恢复情况：返回缺失镜头 id，前端会自动把它们重新入队补跑。
            return {
                "status": "missing",
                "missing": [item for item in missing_ids if item],
                "detail": "以下镜头的单镜成片缺失，将自动补齐：" + "、".join(missing[:8]),
            }
        if not chunks:
            raise ApiError("没有可拼接的镜头成片（所有镜头都被跳过或缺失）。", 409)
        drama_root.mkdir(parents=True, exist_ok=True)
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "_", project_id)[:80] or "project"
        target = drama_root / f"asset-drama-{safe_id}-final.mp4"
        _server_module().concat_video_chunks(chunks, target, self.settings.snapshot(), label="短剧镜头")
        if not target.is_file() or target.stat().st_size <= 0:
            raise ApiError("短剧镜头拼接未生成输出文件。", 500)
        return {
            "status": "completed",
            "name": target.name,
            "path": str(target.resolve()),
            "url": f"/api/output/{drama_root.name}/" + urllib.parse.quote(target.name),
            "kind": "video",
            "size": target.stat().st_size,
            "shots": len(chunks),
            "skipped": skipped,
        }
