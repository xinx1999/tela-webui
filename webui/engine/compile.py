"""Unified render/upscale plan compilation for precheck, preview and jobs."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from webui.base.core import ApiError
from webui.base.payload_schema import normalize_payload
from webui.engine.render_features import _precheck_conflict
from webui.engine.render_flags import command_display
from webui.engine.upscale_command import build_upscale_command


def _effective_summary(normalized: dict[str, Any] | None) -> dict[str, Any]:
    """Compact view of what the engine will actually receive."""
    if not isinstance(normalized, dict):
        return {}
    if normalized.get("kind") == "upscale" or normalized.get("mode") == "upscale":
        chunking = normalized.get("chunking") if isinstance(normalized.get("chunking"), dict) else {}
        return {
            "mode": "upscale",
            "source_name": normalized.get("source_name") or "",
            "source_kind": normalized.get("source_kind") or "",
            "upscaler": normalized.get("upscaler") or "",
            "output_extension": normalized.get("output_extension") or "",
            "chunk_enabled": bool(chunking.get("enabled", True)),
            "chunk_seconds": chunking.get("seconds"),
            "chunk_threshold": chunking.get("threshold"),
        }
    loras = []
    for item in normalized.get("loras") or []:
        if not isinstance(item, dict):
            continue
        loras.append(
            {
                "name": Path(str(item.get("path") or "")).name,
                "strength": item.get("strength", 1.0),
                "modifier": item.get("modifier") or "",
                "sigma": item.get("sigma") or "",
                "blocks": item.get("blocks") or "",
            }
        )
    checkpoint = str(normalized.get("checkpoint") or "")
    chained = normalized.get("chained_upscale") if isinstance(normalized.get("chained_upscale"), dict) else None
    dual = normalized.get("dual_pass") if isinstance(normalized.get("dual_pass"), dict) else None
    return {
        "mode": normalized.get("mode") or "",
        "workflow": normalized.get("workflow") or "",
        "checkpoint": Path(checkpoint).name if checkpoint else "",
        "preset": normalized.get("preset") or "",
        "width": normalized.get("width"),
        "height": normalized.get("height"),
        "frames": normalized.get("frames"),
        "steps": normalized.get("steps"),
        "cfg": normalized.get("cfg"),
        "seed": normalized.get("seed"),
        "sampler": normalized.get("sampler") or "",
        "spark": normalized.get("spark"),
        "audio": normalized.get("audio") or "",
        "audio_mode": normalized.get("audio_mode") or "",
        "audio_file": normalized.get("audio_file") or "",
        "keep_raw_prompt": bool(normalized.get("keep_raw_prompt", True)),
        "color_match": normalized.get("color_match") or "",
        "spark_tau": normalized.get("spark_tau") or "",
        "spark_warmup": normalized.get("spark_warmup") or "",
        "spark_min_rows": normalized.get("spark_min_rows") or "",
        "spark_topk": normalized.get("spark_topk") or "",
        "quant": list(normalized.get("quant") or []),
        "loras": loras,
        "upscaler": normalized.get("upscaler") or "",
        "latent_upscaler": normalized.get("latent_upscaler") or "",
        "latent_upscaler_meta": normalized.get("latent_upscaler_meta") or {},
        "dual_pass": (
            {
                "enabled": bool(dual.get("enabled")),
                "active": bool(dual.get("active")),
                "split_step": dual.get("split_step") or 0,
                "total_steps": dual.get("total_steps") or 0,
                "split_sigma": dual.get("split_sigma"),
                "sampler": dual.get("sampler") or "",
                "spark_mode": dual.get("spark_mode") or "",
                "lora": dual.get("lora") or "",
                "lora_strength": dual.get("lora_strength", 1.0),
            }
            if dual
            else None
        ),
        "window_frames": normalized.get("window_frames") or 0,
        "window_overlap": normalized.get("window_overlap") or 0,
        "window_count": normalized.get("window_count"),
        "auto_schedule": bool(normalized.get("auto_schedule")),
        "chained_upscale": (
            {
                "upscaler": chained.get("upscaler_base") or chained.get("upscaler") or "",
                "scale": chained.get("scale") or "",
            }
            if chained
            else None
        ),
    }


def _plan_readiness(
    settings: dict[str, Any],
    normalized: dict[str, Any] | None,
    errors: list[dict[str, Any]],
) -> dict[str, Any]:
    reasons: list[str] = [str(item.get("message") or "") for item in errors if item.get("message")]
    tela_path = Path(str(settings.get("tela_path") or ""))
    if not tela_path.is_file():
        reasons.append("未找到 Tela 可执行文件，请先在“模型路径”中配置。")
    if isinstance(normalized, dict):
        checkpoint = str(normalized.get("checkpoint") or "")
        if checkpoint and not Path(checkpoint).is_file():
            reasons.append(f"找不到主模型文件：{Path(checkpoint).name}")
        source = str(normalized.get("source") or "")
        if normalized.get("kind") == "upscale" and source and not Path(source).is_file():
            reasons.append(f"找不到超分源文件：{Path(source).name}")
    return {"ready": not reasons, "reasons": list(dict.fromkeys(reasons))}


def compile_render_plan(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Single render compiler shared by precheck, preview and job submission.

    Always runs the conflict precheck first, then builds the command. Any
    failure raised while building is folded back into ``errors`` so callers
    see one consistent conflict list regardless of entry point.
    """
    clean, ignored = normalize_payload("render", payload)
    from webui.engine.precheck import precheck_render_payload

    precheck = precheck_render_payload(clean, settings, capabilities)
    errors: list[dict[str, Any]] = list(precheck["errors"])
    warnings: list[dict[str, Any]] = list(precheck["warnings"])
    command: list[str] | None = None
    normalized: dict[str, Any] | None = None

    tela_available = Path(str(settings.get("tela_path") or "")).is_file()
    if not errors and (tela_available or not dry_run):
        try:
            from webui.engine.commands import build_render_command

            command, normalized = build_render_command(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                write_storyboard=not dry_run,
            )
        except ApiError as error:
            errors.append(_precheck_conflict("build_error", "error", error.message))

    effective = _effective_summary(normalized)
    readiness = _plan_readiness(settings, normalized, errors)
    warning_messages = (
        list(normalized.get("warnings") or [])
        if isinstance(normalized, dict)
        else [item["message"] for item in warnings]
    )
    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "warning_messages": warning_messages,
        "conflicts": [*errors, *warnings],
        "ignored_fields": ignored,
        "command": command,
        "normalized": normalized,
        "effective": effective,
        "readiness": readiness,
    }


def compile_upscale_plan(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
    capabilities: dict[str, Any] | None = None,
    *,
    dry_run: bool = False,
    _prechecked: dict[str, Any] | None = None,
    _ignored: list[str] | None = None,
) -> dict[str, Any]:
    clean, ignored = normalize_payload("upscale", payload)
    from webui.engine.precheck import precheck_upscale_payload

    precheck = _prechecked or precheck_upscale_payload(clean, settings, capabilities)
    if _ignored is not None:
        ignored = _ignored
    errors: list[dict[str, Any]] = list(precheck["errors"])
    warnings: list[dict[str, Any]] = list(precheck["warnings"])
    command: list[str] | None = None
    normalized: dict[str, Any] | None = None
    tela_available = Path(str(settings.get("tela_path") or "")).is_file()
    if not errors and (tela_available or not dry_run):
        try:
            command, normalized = build_upscale_command(
                clean,
                settings,
                output_path,
                capabilities=capabilities,
                allow_missing_source=dry_run,
            )
        except ApiError as error:
            errors.append(_precheck_conflict("build_error", "error", error.message))
    effective = _effective_summary(normalized)
    readiness = _plan_readiness(settings, normalized, errors)
    preview = {
        "command": command_display(command) if command else "",
        "arguments": command[1:] if command else [],
        "warnings": (
            list(normalized.get("warnings") or [])
            if isinstance(normalized, dict)
            else [item["message"] for item in warnings]
        ),
        "warning_messages": (
            list(normalized.get("warnings") or [])
            if isinstance(normalized, dict)
            else [item["message"] for item in warnings]
        ),
        "output_path": str(output_path),
        "estimate": {},
        "effective": effective,
        "readiness": readiness,
        "conflicts": [*errors, *warnings],
        "ignored_fields": ignored,
    }
    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "warning_messages": preview["warning_messages"],
        "conflicts": [*errors, *warnings],
        "ignored_fields": ignored,
        "command": command,
        "normalized": normalized,
        "effective": effective,
        "readiness": readiness,
        "preview": preview,
    }
