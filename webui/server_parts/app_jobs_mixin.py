"""Job creation, latent chains and VRAM release."""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from webui.base.core import DATA_DIR, JOB_ORIGIN_STUDIO, JOB_ORIGINS, ApiError, origin_output_dir, settings_output_root
from webui.engine import latent_chain


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")


class AppJobsMixin:
    """Job creation, latent chains and VRAM release."""

    def free_all_vram(self) -> dict[str, Any]:
        """Release all reclaimable VRAM: warm serve weights + local LLM runtimes.

        Works whether or not `tela serve` is running.  Always returns the serve
        status shape so any UI consuming it cannot misread a stopped engine.
        """
        serve_result: dict[str, Any] | None = None
        if self.serve.status().get("running"):
            try:
                serve_result = self.serve.free()
            except ApiError as error:
                serve_result = {"ok": False, "error": error.message}
        else:
            # WebUI 重启后可能丢失子进程句柄，但端口上仍有活着的 tela serve
            serve_result = self.serve.free_if_listening()
        llm_result = self.unload_llm_vram()
        status = self.serve.status()
        status["serve_free"] = serve_result
        status["llm_free"] = llm_result
        return status

    def create_latent_chain_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Queue a ``tela decode`` job over validated final AV latent files."""
        if not latent_chain.supports_latent_chain(self.capabilities()):
            raise ApiError(
                "当前 Tela 引擎不支持连续解码导出，需要 Tela v0.6.0 或更高版本。",
                409,
            )
        settings = self.settings.snapshot()
        raw_latents = payload.get("latents")
        if isinstance(raw_latents, str):
            raw_latents = [raw_latents]
        if not isinstance(raw_latents, list) or not raw_latents:
            raise ApiError("请选择至少一个最终视频潜变量文件。")
        if len(raw_latents) > latent_chain.MAX_CHAIN_SEGMENTS:
            raise ApiError(
                f"一次最多连续解码 {latent_chain.MAX_CHAIN_SEGMENTS} 段潜变量。"
            )
        # Keep decode inputs inside known data/output locations so an API caller
        # cannot point ``tela decode`` at arbitrary files on disk.
        allowed_roots = [
            Path(settings_output_root(settings)).resolve(),
            DATA_DIR.resolve(),
        ]
        tela_path_setting = str(settings.get("tela_path") or "").strip()
        if tela_path_setting:
            tela_bin_dir = Path(tela_path_setting).resolve().parent
            if tela_bin_dir.name.lower() == "bin":
                allowed_roots.append((tela_bin_dir.parent / "tmp").resolve())
        resolved: list[str] = []
        for raw in raw_latents:
            text = str(raw or "").strip()
            if not text:
                continue
            # Accept either a latent path or a job ID whose sidecar
            # latent we stored during render.
            if not Path(text).is_file() and "/" not in text and "\\" not in text:
                with self.jobs.lock:
                    source = self.jobs.jobs.get(text)
                if source:
                    text = str((source.get("params") or {}).get("latent_path") or "")
            if not text:
                raise ApiError("找不到对应的潜变量文件，请确认任务已开启「最终潜变量留存」。")
            path = Path(text)
            try:
                resolved_path = path.resolve()
            except OSError as error:
                raise ApiError(f"无法解析潜变量路径：{path.name}") from error
            if not any(resolved_path.is_relative_to(root) for root in allowed_roots):
                raise ApiError(
                    "潜变量路径不在允许的输出或数据目录内，请改用作品库任务或输出目录中的文件。"
                )
            if not resolved_path.is_file():
                raise ApiError(f"潜变量文件不存在：{path.name}")
            try:
                latent_chain.inspect_latent(resolved_path)
            except ValueError as error:
                raise ApiError(str(error)) from error
            resolved.append(str(resolved_path))
        if not resolved:
            raise ApiError("请选择至少一个最终视频潜变量文件。")
        overlap = payload.get("overlap") or "auto"
        try:
            latent_chain.normalize_overlap(overlap)
        except ValueError as error:
            raise ApiError(str(error)) from error
        origin = str(payload.get("origin") or JOB_ORIGIN_STUDIO)
        if origin not in JOB_ORIGINS:
            origin = JOB_ORIGIN_STUDIO
        output_dir = origin_output_dir(settings_output_root(settings), origin)
        output_dir.mkdir(parents=True, exist_ok=True)
        job_id = self.jobs._new_job_id()
        tag = latent_chain.safe_output_name(
            payload.get("name") or f"{job_id}-chain", default="latent-chain"
        )
        output_path = output_dir / f"{job_id}-{tag}.mp4"
        command = latent_chain.build_decode_command(
            settings["tela_path"],
            settings,
            resolved,
            output_path,
            overlap=overlap,
            capabilities=self.capabilities(),
        )
        normalized = {
            "kind": "latent_chain",
            "mode": "latent_chain",
            "origin": origin,
            "latents": resolved,
            "overlap": overlap,
            "warnings": [],
        }
        title = (
            f"连续解码导出 · {len(resolved)} 段潜变量"
            if len(resolved) > 1
            else f"潜变量解码 · {Path(resolved[0]).stem}"
        )
        return self.jobs._create_command_job(
            command,
            normalized,
            title=title,
            output_path=output_path,
            output_extension=".mp4",
            job_id=job_id,
        )
