"""Model downloads, pull recipes and engine upgrades."""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from webui.base.core import ApiError
from webui.engine import tela_pull
from webui.engine.engine_upgrade import check_latest, compare, start_upgrade
from webui.engine.engine_upgrade import status as upgrade_status
from webui.models.models import tela_environment


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AppModelsMixin:
    """Model downloads, pull recipes and engine upgrades."""

    def start_model_download(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            return self.downloads.start(payload)
        except ValueError as error:
            raise ApiError(str(error)) from error

    def model_requirements_info(self) -> dict[str, Any]:
        return tela_pull.required_files_status(self.settings.snapshot(), self.downloads)

    def start_required_models(self, keys: list[str] | None = None) -> dict[str, Any]:
        wanted = set(keys) if keys is not None else None
        status = self.model_requirements_info()
        # 「一键下载全部缺失」只针对必需清单；可选扩展模型按需单行点下载（显式给 key 也支持）。
        candidates = list(status["items"])
        if wanted is not None:
            candidates += list(status.get("optional") or [])
        known_keys = {item["key"] for item in status["items"]} | {
            item["key"] for item in status.get("optional") or []
        }
        if wanted is not None and not (wanted <= known_keys):
            raise ApiError("存在未知的模型标识 key。")
        started: list[dict[str, Any]] = []
        errors: list[str] = []
        for item in candidates:
            if wanted is not None and item["key"] not in wanted:
                continue
            if item["installed"] or item["state"] in tela_pull.ACTIVE_DOWNLOAD_STATES:
                continue
            payload = {
                "category": item["category"],
                "url": item["url"],
                "filename": item["filename"],
                "expected_bytes": item["size"],
                "sha256": item.get("sha256") or "",
                "resume_existing": True,
            }
            try:
                started.append(self.downloads.start(payload))
            except ValueError as error:
                errors.append(f"{item['name']}：{error}")
        if not started and not errors and wanted is not None:
            raise ApiError("所选模型均已安装或已在下载队列中。")
        return {"started": started, "errors": errors, "count": len(started)}

    def delete_extra_model(self, relative: str) -> dict[str, Any]:
        settings = self.settings.snapshot()
        root = Path(str(settings.get("models_dir") or "")).resolve()
        target = (root / str(relative or "")).resolve()
        if root in target.parents:
            for job in self.downloads.list().get("downloads", []):
                if (
                    job.get("status") in tela_pull.ACTIVE_DOWNLOAD_STATES
                    and Path(str(job.get("target_path") or "")).resolve() == target
                ):
                    raise ApiError("该文件正在下载中，请先取消下载再删除。", 409)
        try:
            return tela_pull.delete_extra_model(str(root), relative)
        except ValueError as error:
            raise ApiError(str(error)) from error

    def engine_upgrade_info(self, force: bool = False) -> dict[str, Any]:
        # 根据显卡驱动版本选 cu134 / cu128 安装包（CUDA 13.0+ 才可用 cu134）。
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            driver_version = int(gpu.get("driver_version") or 0)
        except (TypeError, ValueError):
            driver_version = 0
        info = check_latest(force, driver_version)
        current = str(self.capabilities().get("version") or "").lstrip("v")
        info.update(
            {
                "current_version": current,
                "tela_path": self.settings.snapshot()["tela_path"],
                "update_available": bool(info.get("ok") and compare(current, str(info.get("version") or ""))),
                "busy": bool(self.jobs.current_process and self.jobs.current_process.poll() is None),
                "progress": upgrade_status(),
            }
        )
        return info

    def start_engine_upgrade(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.jobs.lock:
            active = any(job.get("status") in {"queued", "running"} for job in self.jobs.jobs.values())
            process_running = bool(self.jobs.current_process and self.jobs.current_process.poll() is None)
        if active or process_running:
            raise ApiError("请先停止正在生成或排队中的任务，再升级引擎。", 409)

        # 常驻的 tela serve 会一直占用旧 exe；升级前先停掉，结束后再拉起。
        # 即使停不掉（例如外部手动启动的进程），升级器也会先改名旧 exe 再换新。
        serve = getattr(self, "serve", None)
        restart_serve = False
        if serve is not None:
            try:
                if serve.status(probe=False).get("running"):
                    serve.stop()
                    restart_serve = True
            except Exception as error:  # noqa: BLE001 - 停不掉也继续升级
                print(f"[serve] 升级前停止 tela serve 失败（继续升级）：{error}")

        def restart_after_upgrade(_result: dict[str, Any]) -> None:
            try:
                serve.start()
            except Exception as error:  # noqa: BLE001
                print(f"[serve] 升级后重启 tela serve 失败：{error}")

        try:
            return start_upgrade(
                payload,
                str(self.settings.snapshot()["tela_path"]),
                on_finish=restart_after_upgrade if restart_serve else None,
            )
        except RuntimeError as error:
            if restart_serve:
                restart_after_upgrade({})
            raise ApiError(str(error), 409) from error
        except Exception:
            if restart_serve:
                restart_after_upgrade({})
            raise

    def tela_pull_info(self) -> dict[str, Any]:
        settings = self.settings.snapshot()
        models_dir = str(settings.get("models_dir") or "")
        info = tela_pull.list_recipes(str(settings["tela_path"]), models_dir=models_dir)
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            cc = int(gpu.get("cc") or 0)
        except (TypeError, ValueError):
            cc = 0
        info["arch"] = tela_pull.arch_class(cc)
        info["status"] = tela_pull.status()
        local = tela_pull.scan_local_models(models_dir)
        info["local_models"] = local
        info["project_models"] = tela_pull.project_model_status(local)
        info["serve_use_local_models"] = bool(settings.get("serve_use_local_models", True))
        info["hf_endpoint"] = str(settings.get("hf_endpoint") or "")
        return info

    def start_tela_pull(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings.snapshot()
        system = self.inspector.get().get("system", {})
        gpu = system.get("gpu") if isinstance(system.get("gpu"), dict) else {}
        try:
            cc = int(gpu.get("cc") or 0)
        except (TypeError, ValueError):
            cc = 0
        try:
            environment = tela_environment(settings)
            # 配方下载本身就是显式联网操作，不受离线模式限制。
            environment.pop("TELA_OFFLINE", None)
            return tela_pull.start_pull(
                payload,
                str(settings["tela_path"]),
                str(settings["models_dir"]),
                env=environment,
                cc=cc,
            )
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error

    def cancel_tela_pull(self) -> dict[str, Any]:
        try:
            return tela_pull.cancel()
        except RuntimeError as error:
            raise ApiError(str(error), 409) from error
