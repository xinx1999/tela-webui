"""Dry-run style previews for render and upscale plans."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from webui.base.core import (
    JOB_ORIGIN_STUDIO,
    ApiError,
    origin_output_dir,
    settings_output_root,
)
from webui.base.payload_schema import normalize_payload
from webui.engine.compile import compile_render_plan, compile_upscale_plan
from webui.engine.render_flags import command_display
from webui.engine.upscale_command import (
    _chained_upscale_payload,
    _upscale_output_extension,
    build_upscale_command,
)
from webui.models.model_files import checkpoint_mode_check


def preview_upscale_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    clean, ignored = normalize_payload("upscale", payload)
    from webui.engine.precheck import precheck_upscale_payload

    precheck = precheck_upscale_payload(clean, settings, capabilities)
    source = str(clean.get("source") or clean.get("input") or "").strip()
    if not source:
        raise ApiError(precheck["errors"][0]["message"] if precheck["errors"] else "请先选择要放大的图片或视频。")
    extension = _upscale_output_extension(Path(source))
    output_path = origin_output_dir(settings_output_root(settings), JOB_ORIGIN_STUDIO) / f"tela-upscale-preview{extension}"
    compiled = compile_upscale_plan(
        clean,
        settings,
        output_path,
        capabilities=capabilities,
        _prechecked=precheck,
        _ignored=ignored,
    )
    if not compiled["ok"]:
        raise ApiError(compiled["errors"][0]["message"])
    return compiled["preview"]


def preview_render_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if str(payload.get("kind") or "").strip().lower() == "upscale":
        return preview_upscale_command(payload, settings, capabilities)
    extension = ".png" if str(payload.get("mode") or "").lower() == "image" else ".mp4"
    output_path = origin_output_dir(settings_output_root(settings), JOB_ORIGIN_STUDIO) / f"tela-preview{extension}"
    compiled = compile_render_plan(
        payload,
        settings,
        output_path,
        capabilities=capabilities,
        dry_run=False,
    )
    if not compiled["ok"]:
        raise ApiError(compiled["errors"][0]["message"])
    command = compiled["command"]
    normalized = compiled["normalized"]
    assert command is not None and normalized is not None
    if normalized["checkpoint"]:
        valid, message, _ = checkpoint_mode_check(
            Path(normalized["checkpoint"]),
            normalized["mode"],
        )
        if not valid:
            raise ApiError(message)
        if message:
            normalized["warnings"].append(message)
    chained_stage = None
    chained = normalized.get("chained_upscale")
    if chained:
        stage1_output = output_path.with_name(f"{output_path.stem}_stage1{output_path.suffix}")
        stage2_output = output_path.with_name(f"{output_path.stem}_upscaled{output_path.suffix}")
        try:
            stage2_command, stage2_normalized = build_upscale_command(
                _chained_upscale_payload(chained, stage1_output),
                settings,
                stage2_output,
                capabilities,
                allow_missing_source=True,
            )
            chained_stage = {
                "command": command_display(stage2_command),
                "arguments": stage2_command[1:],
                "warnings": stage2_normalized.get("warnings", []),
                "output_path": str(stage2_output),
            }
        except ApiError as error:
            chained_stage = {"error": error.message}
    warnings = list(normalized.get("warnings") or [])
    dual_info = normalized.get("dual_pass") if isinstance(normalized.get("dual_pass"), dict) else {}
    dual_command = (
        normalized.get("dual_pass_command")
        if isinstance(normalized.get("dual_pass_command"), list)
        else []
    )
    return {
        "command": dual_info.get("command_display") or command_display(command),
        "arguments": command[1:],
        "warnings": warnings,
        "output_path": str(output_path),
        "estimate": normalized.get("estimate") or {},
        "chained_stage": chained_stage,
        "dual_pass": (
            {
                "command": command_display(dual_command),
                "arguments": dual_command[1:],
                "latent_path": str(dual_info.get("latent_path") or ""),
                "split_step": dual_info.get("split_step"),
                "total_steps": dual_info.get("total_steps"),
            }
            if dual_command
            else None
        ),
        "effective": compiled["effective"],
        "readiness": compiled["readiness"],
        "conflicts": compiled["conflicts"],
        "ignored_fields": compiled["ignored_fields"],
    }
