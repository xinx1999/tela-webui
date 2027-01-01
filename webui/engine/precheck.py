"""Submission-time prechecks for render and upscale payloads."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from webui.base.core import (
    ApiError,
    _upscaler_family,
)
from webui.engine.commands import (
    _upscale_output_extension,
    _upscale_source_kind,
)
from webui.engine.precheck_checks import (  # noqa: F401 - re-exported for callers/tests
    _UPSCALER_MODEL_DIRS,
    _check_capability_gating,
    _check_chained_stage2_upscale,
    _check_dual_pass_handoff,
    _check_extend_dub,
    _check_fixable_warnings,
    _check_format_checks,
    _check_guidance_slg_constraints,
    _check_ideogram_image_model,
    _check_latent_upscaler,
    _check_local_edit_facefix,
    _check_long_video_windowing,
    _check_mode_media_dependencies,
    _check_numeric_ranges,
    _check_p1_options_batch_output,
    _check_prequantized_preset_lora,
    _check_reproducibility_sampling,
    _check_vae_lora_guards,
    _find_local_upscaler_files,
    _local_relay_x2_available,
    _local_upscaler_vae_exists,
    _precheck_clean,
    _precheck_float,
    _PrecheckState,
    _upscaler_issues,
)
from webui.engine.render_features import (
    _precheck_conflict,
)
from webui.engine.render_flags import (
    _normalize_upscaler_spec,
    _structured_upscaler_modifiers,
)
from webui.engine.render_plan import (
    _parse_chunk_options,
)
from webui.engine.tela_caps import supports_flag


def precheck_render_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Collect render conflicts without building the command.

    Returns `{ok, errors, warnings, conflicts}`; each conflict may carry a
    `fix_label` + `fix_patch` (payload-shaped fields) for one-click repair.
    """
    state = _PrecheckState(payload, settings, capabilities)
    if state.mode not in {"ref2va", "fl2va", "t2va", "image"}:
        state.add("error", "mode_invalid", "未知生成模式。")
        return state.result()
    _check_mode_media_dependencies(state)
    _check_ideogram_image_model(state)
    _check_numeric_ranges(state)
    _check_long_video_windowing(state)
    _check_guidance_slg_constraints(state)
    _check_local_edit_facefix(state)
    _check_extend_dub(state)
    _check_format_checks(state)
    _check_p1_options_batch_output(state)
    _check_reproducibility_sampling(state)
    _check_latent_upscaler(state)
    _check_dual_pass_handoff(state)
    _check_prequantized_preset_lora(state)
    _check_chained_stage2_upscale(state)
    _check_vae_lora_guards(state)
    _check_fixable_warnings(state)
    _check_capability_gating(state)
    return state.result()



def precheck_upscale_payload(
    payload: dict[str, Any],
    settings: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate standalone upscale options before submission."""
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []

    def add(
        severity: str,
        code: str,
        message: str,
        fix_label: str = "",
        fix_patch: dict[str, Any] | None = None,
    ) -> None:
        item = _precheck_conflict(code, severity, message, fix_label, fix_patch)
        (errors if severity == "error" else warnings).append(item)

    raw_source = str(payload.get("source") or payload.get("input") or "").strip()
    if not raw_source:
        add("error", "upscale_source_missing", "请先上传或从作品库选择要放大的图片或视频。")
    else:
        try:
            _upscale_source_kind(Path(raw_source))
        except ApiError as error:
            add("error", "upscale_source_invalid", error.message)
    upscaler_raw = str(payload.get("upscaler") or "").strip()
    if not upscaler_raw:
        add("error", "upscale_model_missing", "请选择超分模型或别名。")
    else:
        try:
            _normalize_upscaler_spec(
                upscaler_raw,
                Path(settings["models_dir"]),
                extra_modifiers=_structured_upscaler_modifiers(
                    payload,
                    _upscaler_family(upscaler_raw),
                ),
            )
        except ApiError as error:
            add("error", "upscale_model_invalid", error.message)
        for code, message, fix_patch, fix_label in _upscaler_issues(
            upscaler_raw, payload.get("scale"), Path(settings["models_dir"])
        ):
            add("error", code, message, fix_label, fix_patch)
        if isinstance(capabilities, dict) and capabilities.get("probed") and not supports_flag(capabilities, "--upscaler"):
            add("error", "upscale_unsupported",
                "当前 Tela 不支持 --upscaler，无法执行独立超分；请升级 Tela。")
    try:
        chunking = _parse_chunk_options(payload)
    except ApiError as error:
        add("error", "upscale_chunk_invalid", error.message,
            "恢复默认分块参数", {"chunk_seconds": "", "chunk_threshold": ""})
        chunking = None
    if (
        chunking
        and raw_source
        and _upscale_output_extension(Path(raw_source)) == ".mp4"
        and "relayvsr" in upscaler_raw.lower()
    ):
        if chunking["enabled"]:
            add("warning", "upscale_long_video_chunked",
                f"RelayVSR 长视频（超过 {chunking['threshold']:g} 秒）会自动按 {chunking['seconds']:g} 秒无损分块超分后拼接，并保留原音轨。")
        else:
            add("warning", "upscale_long_video_no_chunk",
                "已关闭长视频自动分块；超过约 45 秒的视频在 8 GB 显存上可能显存不足。",
                "开启自动分块", {"chunk_enabled": True})
    conflicts = [*errors, *warnings]
    return {"ok": not errors, "errors": errors, "warnings": warnings, "conflicts": conflicts}
