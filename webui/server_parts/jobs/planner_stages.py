from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from webui.base.core import (
    UPSCALE_VIDEO_EXTENSIONS,
)
from webui.engine import latent_chain
from webui.engine.commands import (
    _upscale_payload_from_params,
    build_upscale_command,
)
from webui.engine.render_flags import (
    _payload_bool,
)


def _server_module():
    """延迟获取 server 模块，避免子模块先于 webui.server 加载时循环导入。"""
    return sys.modules.get("webui.server") or sys.modules.get("__main__")




class JobPlannerStagesMixin:
    def _upscale_chunk_segments(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        config: dict[str, Any],
        source: Path,
        chunk_opts: dict[str, Any] | None,
    ) -> tuple[list[Path] | None, Path | None]:
        """Split a long RelayVSR video into lossless segments when needed."""
        if not source.is_file():
            return None, None
        if source.suffix.lower() not in UPSCALE_VIDEO_EXTENSIONS:
            return None, None
        options = chunk_opts or {}
        if not _payload_bool(options.get("enabled"), default=True):
            return None, None
        if "relayvsr" not in str(config.get("upscaler") or "").lower():
            return None, None
        threshold = float(options.get("threshold") or 45.0)
        seconds = float(options.get("seconds") or 30.0)
        duration = _server_module().probe_media_duration(source, settings)
        if duration is None or duration <= threshold:
            return None, None
        chunk_dir = Path(job["output_path"]).with_name(f"{job['id']}_chunks")
        chunking = config.get("chunking") if isinstance(config.get("chunking"), dict) else None
        with self.lock:
            self._append_log(
                job,
                f"[chunk] 视频约 {duration:.1f} 秒 > {threshold:g} 秒，RelayVSR 将按 "
                f"{seconds:g} 秒自动无损分块",
            )
            if chunking is not None:
                chunking["applied"] = True
                chunking["source_duration_s"] = round(duration, 2)
            self._emit_progress(job, force=True)
        chunks = _server_module().split_video_chunks(
            source,
            chunk_dir,
            seconds,
            settings,
            should_cancel=lambda: bool(job.get("cancel_requested")),
        )
        durations = [_server_module().probe_media_duration(chunk, settings) for chunk in chunks]
        with self.lock:
            if chunking is not None:
                chunking["segments"] = len(chunks)
                chunking["segment_durations_s"] = [
                    round(value, 2) if value is not None else None for value in durations
                ]
            self._append_log(
                job,
                f"[chunk] 已拆分为 {len(chunks)} 段"
                f"（{', '.join(f'{value:.1f}s' if value is not None else '?' for value in durations)}），"
                "逐段超分后无损拼接",
            )
        return chunks, chunk_dir


    def _plan_upscale_stages(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
        config: dict[str, Any],
        final_output: Path,
        source: Path,
        *,
        use_job_command: bool = False,
        label_prefix: str = "",
    ) -> list[dict[str, Any]]:
        tela = str(settings.get("tela_path") or "")
        chunk_opts = config.get("chunking") or {}
        chunks, chunk_dir = self._upscale_chunk_segments(
            job, settings, config, source, chunk_opts
        )
        base_command: list[str] | None = None
        if use_job_command:
            base_command = [tela, *job["command"]]
        if not chunks:
            if base_command is None:
                base_command, _normalized = build_upscale_command(
                    _upscale_payload_from_params(config, source),
                    settings,
                    final_output,
                    None,
                )
            label = "独立超分" if use_job_command else "超分"
            return [
                {
                    "kind": "tela",
                    "role": "upscale",
                    "label": f"{label_prefix}{label}",
                    "command": base_command,
                    "output": final_output,
                    "weight": 1.0,
                }
            ]
        if base_command is None:
            base_command, _normalized = build_upscale_command(
                _upscale_payload_from_params(config, source),
                settings,
                final_output,
                None,
            )
        stages: list[dict[str, Any]] = []
        outputs: list[Path] = []
        for index, chunk in enumerate(chunks, 1):
            out = chunk_dir / f"chunk_{index:04d}_upscaled{final_output.suffix}"
            outputs.append(out)
            stages.append(
                {
                    "kind": "tela",
                    "role": "upscale",
                    "label": f"{label_prefix}长视频分块超分 {index}/{len(chunks)}",
                    "command": self._command_with_io(base_command, chunk, out),
                    "output": out,
                    "weight": 1.0,
                }
            )
        stages.append(
            {
                "kind": "concat",
                "label": f"{label_prefix}无损拼接超分分段",
                "chunks": outputs,
                "output": final_output,
                "original": source,
                "chunk_dir": chunk_dir,
                "weight": 0.2,
            }
        )
        return stages


    def _plan_initial_stages(
        self,
        job: dict[str, Any],
        settings: dict[str, Any],
    ) -> list[dict[str, Any]]:
        params = job.get("params") or {}
        tela = str(settings.get("tela_path") or "")
        final_output = Path(job["output_path"])
        kind = str(params.get("kind") or "render")
        if kind == "upscale" or params.get("mode") == "upscale":
            source = Path(str(params.get("source") or ""))
            return self._plan_upscale_stages(
                job, settings, params, final_output, source, use_job_command=True
            )
        dual = params.get("dual_pass")
        dual_command = params.get("dual_pass_command")
        if (
            isinstance(dual, dict)
            and dual.get("active")
            and (dual.get("preview") or (isinstance(dual_command, list) and dual_command))
        ):
            latent_path = Path(
                str(params.get("dual_pass_latent_path") or "")
                or str(
                    final_output.with_name(f"{final_output.stem}_p1_latent.safetensors")
                )
            )
            chained = params.get("chained_upscale")
            chained_enabled = isinstance(chained, dict) and bool(
                _payload_bool(chained.get("enabled"), default=False)
            )
            generation_output = (
                Path(str(params.get("stage1_output")))
                if chained_enabled and params.get("stage1_output")
                else final_output
            )
            split_step = dual.get("split_step")
            total_steps = dual.get("total_steps")
            p1_stage = {
                "kind": "tela",
                "role": "dual_pass_p1",
                "label": (
                    f"一采预览（0→{split_step}/{total_steps} 步）"
                    if dual.get("preview") else
                    f"双采阶段 1/2 · 一采（0→{split_step}/{total_steps} 步）"
                ),
                "command": [tela, *job["command"]],
                "output": latent_path,
                "weight": 1.0,
                "dual_pass_p1": True,
                "missing_message": f"一采未生成潜空间文件：{latent_path.name}",
            }
            if dual.get("preview"):
                return [p1_stage]
            p2_stage: dict[str, Any] = {
                "kind": "tela",
                "role": "generate",
                "label": f"双采阶段 2/2 · 二采（{split_step}→{total_steps} 步）",
                "command": list(dual_command),
                "output": generation_output,
                "weight": 1.0,
            }
            if chained_enabled:
                p2_stage["stage1"] = True
            return [p1_stage, p2_stage]
        chained = params.get("chained_upscale")
        if isinstance(chained, dict) and chained.get("enabled"):
            raw_stage1 = str(params.get("stage1_output") or "")
            stage1_output = (
                Path(raw_stage1)
                if raw_stage1
                else final_output.with_name(f"{final_output.stem}_stage1{final_output.suffix}")
            )
            return [
                {
                    "kind": "tela",
                    "role": "generate",
                    "label": "阶段 1/2 · 生成",
                    "command": [tela, *job["command"]],
                    "output": stage1_output,
                    "weight": 1.0,
                    "stage1": True,
                },
                {"kind": "pending", "label": "阶段 2/2 · 超分", "weight": 1.0},
            ]
        latent_path_raw = (
            str(params.get("latent_path") or "")
            if params.get("latent_chain_export")
            else ""
        )
        if latent_path_raw:
            latent_path = Path(latent_path_raw)
            encode_flags = latent_chain.encoding_flags_from_command(job["command"])
            provider = getattr(self, "capabilities_provider", None)
            capabilities = provider() if callable(provider) else None
            return [
                {
                    "kind": "tela",
                    "role": "generate_latent",
                    "label": "阶段 1/2 · 生成最终视频潜变量",
                    "command": [tela, *job["command"]],
                    "output": latent_path,
                    "weight": 1.0,
                    "missing_message": f"未生成最终视频潜变量：{latent_path.name}",
                },
                {
                    "kind": "tela",
                    "role": "decode",
                    "label": "阶段 2/2 · 连续解码导出 MP4",
                    "command": latent_chain.build_decode_command(
                        tela,
                        settings,
                        [latent_path],
                        final_output,
                        encode_flags=encode_flags,
                        capabilities=capabilities,
                    ),
                    "output": final_output,
                    "weight": 0.12,
                    "missing_message": f"连续解码结束，但未找到输出文件：{final_output.name}",
                },
            ]
        return [
            {
                "kind": "tela",
                "role": "generate",
                "label": "生成",
                "command": [tela, *job["command"]],
                "output": final_output,
                "weight": 1.0,
            }
        ]


    @staticmethod
    def _assign_stage_spans(stages: list[dict[str, Any]], start_index: int, cursor: float) -> None:
        remaining = stages[start_index:]
        total = sum(max(0.05, float(stage.get("weight") or 1.0)) for stage in remaining) or 1.0
        current = cursor
        for stage in remaining:
            span = (99.0 - cursor) * max(0.05, float(stage.get("weight") or 1.0)) / total
            stage["span"] = (current, current + span)
            current += span
