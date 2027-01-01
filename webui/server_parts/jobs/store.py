from __future__ import annotations

import re
import sys
import time
from pathlib import Path
from typing import Any

from webui.base.core import (
    JOB_ORIGIN_CANVAS,
    JOB_ORIGIN_DRAMA,
    JOB_ORIGIN_STUDIO,
    JOB_ORIGINS,
    JOB_WORKFLOW_LABELS,
    ApiError,
    strip_ansi,
    utc_now,
    write_json_atomic,
)
from webui.engine.render_flags import diagnose_job_error
from webui.server_parts.jobs.completion import completion_is_verified
from webui.workspaces.jobs_data import (
    _job_basename,
    _job_is_image,
    _job_lora_names,
    _job_origin,
    _job_workflow_id,
    public_job,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class JobStoreMixin:
    """任务持久化、分页查询、日志与进度更新。"""

    def _load(self) -> None:
        loaded = _server_module().read_json(self.jobs_file, [])
        if not isinstance(loaded, list):
            return
        changed = False
        for job in loaded:
            if not isinstance(job, dict) or not job.get("id"):
                continue
            if job.get("status") in {"queued", "running"}:
                completed = completion_is_verified(job)
                if (
                    job.get("status") == "running"
                    and _server_module()._pid_alive(job.get("pid"))
                    and not completed
                ):
                    # WebUI 重启时直接中断上次残留的渲染进程，避免孤儿进程继续占显存。
                    _server_module().terminate_tela_pid(job.get("pid"))
                if completed:
                    job["status"] = "completed"
                    job["progress"] = 100.0
                    job["error"] = ""
                    job["finished_at"] = job.get("finished_at") or utc_now()
                    if job.get("started_epoch"):
                        job["elapsed_s"] = round(
                            max(0.0, time.time() - float(job["started_epoch"])), 2
                        )
                    changed = True
                else:
                    job["status"] = "interrupted"
                    job["error"] = "WebUI 上次关闭时任务尚未完成。"
                    job["finished_at"] = utc_now()
                    changed = True
            self.jobs[str(job["id"])] = job
        if changed:
            self._persist()

    def _jobs_snapshot_locked(self) -> dict[str, Any]:
        """Build the same payload shape as ``/api/jobs`` (caller holds self.lock)."""
        ordered = sorted(
            (
                job
                for job in self.jobs.values()
                if job.get("kind") != "refmod"
            ),
            key=lambda job: job.get("created_at") or "",
            reverse=True,
        )
        jobs = [public_job(job) for job in ordered[:200]]
        return {"jobs": jobs, "total": len(ordered), "offset": 0, "limit": 200}

    def sync_canvas_display_titles(self, titles: dict[str, str]) -> None:
        """按当前画布卡片回填已有画布任务的作品库标题。"""
        changed = False
        with self.lock:
            for job_id, raw_title in titles.items():
                job = self.jobs.get(job_id)
                if not job or _job_origin(job) != JOB_ORIGIN_CANVAS:
                    continue
                title = str(raw_title or "").strip()[:120]
                if not title:
                    continue
                params = job.get("params")
                if not isinstance(params, dict):
                    params = {}
                    job["params"] = params
                if (
                    job.get("title") == title
                    and job.get("display_title") == title
                    and params.get("display_title") == title
                ):
                    continue
                job["title"] = title
                job["display_title"] = title
                params["display_title"] = title
                changed = True
            if changed:
                self._persist()

    def _persist(self) -> None:
        with self.lock:
            ordered = sorted(
                self.jobs.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            persisted = [
                {
                    key: value
                    for key, value in job.items()
                    if key not in {"hud_lines", "hud_status"}
                }
                for job in ordered
            ]
            write_json_atomic(self.jobs_file, persisted)
            if self.events.subscriber_count:
                self.events.publish("jobs", self._jobs_snapshot_locked())

    def _emit_progress(self, job: dict[str, Any], force: bool = False) -> None:
        """Throttled progress/HUD push for SSE clients."""
        if not self.events.subscriber_count:
            return
        now = time.monotonic()
        if not force and now - self._last_progress_emit < 0.35:
            return
        self._last_progress_emit = now
        self.events.publish(
            "progress",
            {
                "id": job["id"],
                "status": job.get("status"),
                "progress": float(job.get("progress") or 0),
                "hud_lines": list(job.get("hud_lines") or []),
                "hud_status": str(job.get("hud_status") or ""),
                "stage_label": str(job.get("stage_label") or ""),
                "peak_vram_mb": int(job.get("peak_vram_mb") or 0),
                "elapsed_s": round(
                    max(0.0, time.time() - float(job["started_epoch"])), 2
                ) if job.get("started_epoch") else 0.0,
            },
        )

    def list_jobs(self, include_internal: bool = False) -> list[dict[str, Any]]:
        return self.list_jobs_page(include_internal=include_internal)["jobs"]

    def list_jobs_page(
        self,
        include_internal: bool = False,
        offset: int = 0,
        limit: int = 200,
        category: str = "",
        workflow: str = "",
        checkpoint: str = "",
        lora: str = "",
        status: str = "",
        origin: str = "",
        q: str = "",
        sort: str = "newest",
    ) -> dict[str, Any]:
        """分页返回任务列表，并附带分类计数与筛选项。

        不带参数调用时等价于旧的 ``list_jobs()``（按创建时间倒序的前 200 条），
        作品库通过 offset/limit 与筛选参数逐页读取，不再受 200 条上限限制。

        计数与筛选项按「除自身维度外」的其他条件动态收敛：选中「短剧」后，
        视频/图片计数和工作流、主模型、LoRA 选项只反映短剧作品，避免出现
        顶部计数与筛选结果互相矛盾。
        """
        self._reconcile_orphans()
        with self.lock:
            jobs = sorted(
                (
                    job
                    for job in self.jobs.values()
                    if include_internal or job.get("kind") != "refmod"
                ),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )

        provider = self.drama_job_ids_provider
        drama_ids = set(provider() or ()) if callable(provider) else set()
        query_tokens = [token for token in str(q or "").strip().lower().split() if token]
        status_filter = str(status or "").strip().lower()

        # 每个任务只解析一次字段，计数与分面共用，避免多次遍历重复取参。
        records: list[dict[str, Any]] = []
        for job in jobs:
            params = job.get("params")
            params = params if isinstance(params, dict) else {}
            job_origin = _job_origin(job, drama_ids)
            records.append(
                {
                    "job": job,
                    "origin": job_origin,
                    # 作品库按「创作台/画布/短剧」三类展示，与落盘的来源目录一致。
                    "display_origin": job_origin,
                    "image": _job_is_image(job),
                    "workflow": JOB_WORKFLOW_LABELS.get(_job_workflow_id(params), ""),
                    "checkpoint": _job_basename(params.get("checkpoint")),
                    "loras": _job_lora_names(params),
                    "search": " ".join(
                        (
                            str(job.get("title") or ""),
                            str(job.get("id") or ""),
                            str(params.get("prompt") or ""),
                            str(params.get("negative_prompt") or ""),
                            str(params.get("name") or ""),
                        )
                    ).lower(),
                }
            )

        def match(record: dict[str, Any], skip: tuple[str, ...] = ()) -> bool:
            if "origin" not in skip and origin in JOB_ORIGINS:
                if record["display_origin"] != origin:
                    return False
            if "category" not in skip:
                if category == "image" and not record["image"]:
                    return False
                if category == "video" and record["image"]:
                    return False
            if "workflow" not in skip and workflow and record["workflow"] != workflow:
                return False
            if "checkpoint" not in skip and checkpoint and record["checkpoint"] != checkpoint:
                return False
            if "lora" not in skip and lora and lora not in record["loras"]:
                return False
            if "status" not in skip and status_filter:
                job_status = record["job"].get("status")
                if status_filter == "success" and job_status != "completed":
                    return False
                if status_filter == "failed" and job_status != "failed":
                    return False
                if status_filter == "active" and job_status not in {"queued", "running"}:
                    return False
                if status_filter == "canceled" and job_status not in {"canceled", "interrupted"}:
                    return False
            if "q" not in skip and query_tokens:
                if not all(token in record["search"] for token in query_tokens):
                    return False
            return True

        # 分类计数与筛选项基于全部任务，但会按其他已选条件收敛。
        counts = {"all": 0, "video": 0, "image": 0}
        origin_counts = {
            "all": 0,
            JOB_ORIGIN_STUDIO: 0,
            JOB_ORIGIN_CANVAS: 0,
            JOB_ORIGIN_DRAMA: 0,
        }
        workflows: set[str] = set()
        checkpoints: set[str] = set()
        loras: set[str] = set()
        for record in records:
            if match(record, skip=("category",)):
                counts["all"] += 1
                counts["image" if record["image"] else "video"] += 1
            if match(record, skip=("origin",)):
                origin_counts["all"] += 1
                origin_counts[record["display_origin"]] += 1
            if match(record, skip=("workflow",)):
                if record["workflow"]:
                    workflows.add(record["workflow"])
            if match(record, skip=("checkpoint",)):
                if record["checkpoint"]:
                    checkpoints.add(record["checkpoint"])
            if match(record, skip=("lora",)):
                loras.update(record["loras"])

        # 已选中的值即使暂时没有匹配项也保留在选项里，避免下拉框显示为空。
        if workflow:
            workflows.add(workflow)
        if checkpoint:
            checkpoints.add(checkpoint)
        if lora:
            loras.add(lora)

        filtered = [record for record in records if match(record)]
        sort_key = str(sort or "newest").strip().lower()
        if sort_key == "oldest":
            filtered = sorted(
                filtered,
                key=lambda record: record["job"].get("created_at") or "",
            )
        elif sort_key == "elapsed":
            def elapsed_value(record: dict[str, Any]) -> float:
                job = record["job"]
                if job.get("status") == "running" and job.get("started_epoch"):
                    return max(0.0, time.time() - float(job["started_epoch"]))
                return float(job.get("elapsed_s") or 0)

            filtered = sorted(
                filtered,
                key=lambda record: (
                    elapsed_value(record),
                    record["job"].get("created_at") or "",
                ),
                reverse=True,
            )
        total = len(filtered)
        offset = max(0, offset)
        limit = max(1, limit)
        page = filtered[offset : offset + limit]
        return {
            "jobs": [
                public_job(record["job"], origin=record["display_origin"])
                for record in page
            ],
            "total": total,
            "total_all": len(jobs),
            "offset": offset,
            "limit": limit,
            "has_more": offset + len(page) < total,
            "counts": counts,
            "origin_counts": origin_counts,
            "facets": {
                "workflows": sorted(workflows),
                "checkpoints": sorted(checkpoints),
                "loras": sorted(loras),
            },
        }

    def get_job(self, job_id: str) -> dict[str, Any]:
        self._reconcile_orphans()
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            return public_job(job)

    def history_stats(self, mode: str) -> dict[str, Any]:
        """Summarize recent jobs of the same mode for the pre-flight panel."""
        with self.lock:
            jobs = [
                job
                for job in self.jobs.values()
                if job.get("kind") != "refmod"
                and str((job.get("params") or {}).get("mode") or "") == mode
            ]
        jobs.sort(key=lambda job: job.get("created_at") or "", reverse=True)
        recent = jobs[:20]
        completed = [job for job in recent if job.get("status") == "completed"]
        failed = [
            job
            for job in recent
            if job.get("status") in {"failed", "interrupted"}
        ]
        durations = [
            float(job.get("elapsed_s") or 0)
            for job in completed
            if float(job.get("elapsed_s") or 0) > 0
        ]
        last_failure = failed[0] if failed else None
        return {
            "total": len(recent),
            "completed": len(completed),
            "failed": len(failed),
            "average_elapsed_s": round(sum(durations) / len(durations), 1)
            if durations
            else 0.0,
            "last_error": str((last_failure or {}).get("error") or ""),
        }

    def _recent_log_tail(self, job: dict[str, Any], limit: int = 30) -> str:
        try:
            lines = Path(job["log_path"]).read_text(
                encoding="utf-8", errors="replace"
            ).splitlines()
        except OSError:
            return ""
        return "\n".join(lines[-limit:])

    def _append_log(self, job: dict[str, Any], line: str) -> None:
        clean = line.rstrip("\n")
        log_path = Path(job["log_path"])
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8", errors="replace") as handle:
                handle.write(clean + "\n")
        except OSError:
            pass
        if self.events.subscriber_count:
            self.events.publish("log", {"id": job["id"], "line": clean})

    @staticmethod
    def _write_sidecar(job: dict[str, Any]) -> None:
        """在输出文件旁写入参数快照，便于脱离 jobs.json 复现。"""
        if not job.get("write_sidecar", True):
            return
        output_path = Path(job["output_path"])
        sidecar = output_path.with_suffix(".meta.json")
        payload = {
            "id": job["id"],
            "title": job["title"],
            "status": job["status"],
            "created_at": job.get("created_at", ""),
            "started_at": job.get("started_at", ""),
            "finished_at": job.get("finished_at", ""),
            "elapsed_s": job.get("elapsed_s", 0.0),
            "peak_vram_mb": job.get("peak_vram_mb", 0),
            "diagnosis": diagnose_job_error(job),
            "output": output_path.name,
            "params": job.get("params", {}),
            "command": job.get("command", []),
        }
        try:
            write_json_atomic(sidecar, payload)
        except OSError:
            pass

    def read_logs(self, job_id: str, tail: int = 300) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("任务不存在。", 404)
            log_path = Path(job["log_path"])
            status = job["status"]
            hud_lines = list(job.get("hud_lines") or [])
            hud_status = str(job.get("hud_status") or "")
        try:
            lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            lines = []
        tail = max(20, min(2000, tail))
        return {
            "id": job_id,
            "status": status,
            "text": "\n".join(lines[-tail:]),
            "line_count": len(lines),
            "hud_lines": hud_lines,
            "hud_status": hud_status,
        }

    def _update_progress(self, job: dict[str, Any], line: str) -> None:
        if self._track_shot_position(job, line):
            self._apply_progress(job, 0.0)
        new_progress: float | None = None
        percent_match = re.search(r"(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%", line)
        if percent_match:
            try:
                candidate = float(percent_match.group(1))
                if 0 <= candidate <= 100:
                    new_progress = candidate
            except ValueError:
                pass
        if new_progress is None:
            step_match = re.search(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", line, re.IGNORECASE)
            if step_match:
                current = int(step_match.group(1))
                total = max(1, int(step_match.group(2)))
                new_progress = min(96.0, current / total * 96.0)
        if new_progress is not None:
            self._apply_progress(job, new_progress)

    @staticmethod
    def _apply_progress(job: dict[str, Any], candidate: float) -> None:
        current_progress = float(job.get("progress") or 0)
        candidate = max(0.0, min(100.0, float(candidate)))
        shot_total = int(job.get("_shot_total") or 0)
        if shot_total > 1:
            shot_index = max(1, min(shot_total, int(job.get("_shot_index") or 1)))
            candidate = ((shot_index - 1) + candidate / 100.0) / shot_total * 100.0
            running_cap = 99.5
        else:
            running_cap = 96.0
        span = job.get("_stage_range")
        if isinstance(span, (list, tuple)) and len(span) == 2:
            start, end = float(span[0]), float(span[1])
            ratio = candidate / 100.0
            mapped = start + (end - start) * ratio
            ceiling = max(start, end - 0.05)
            job["progress"] = max(current_progress, min(ceiling, mapped))
            return
        job["progress"] = max(current_progress, min(running_cap, candidate))

    def _update_hud_progress(self, job: dict[str, Any], rows: list[str]) -> None:
        """Tela HUD reports `step N/M` plus a bar; it has no numeric percent.

        Spark percentages and VRAM numbers also appear in the same frame, so a
        generic `N%` scan would produce bogus values.  Only the stage label and
        step counter are trustworthy here.  Storyboard runs report
        `→ shot_i/N` markers, which spread progress across all shots instead of
        jumping to ~96% after the first shot finishes.
        """
        for row in rows:
            plain = strip_ansi(row).replace("▀", "")
            if self._track_shot_position(job, plain):
                self._apply_progress(job, 0.0)
                continue
            step_match = re.search(r"\bstep\s+(\d+)\s*/\s*(\d+)\b", plain, re.IGNORECASE)
            if step_match:
                current = int(step_match.group(1))
                total = max(1, int(step_match.group(2)))
                self._apply_progress(job, min(96.0, current / total * 96.0))
                continue
            if re.search(r"\bdone\s+\d+\s*/\s*\d+\b", plain, re.IGNORECASE):
                self._apply_progress(job, 96.0)
            elif re.search(r"\bdecode\b", plain, re.IGNORECASE):
                self._apply_progress(job, 92.0)
