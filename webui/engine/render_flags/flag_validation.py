"""Numeric/range validators and extra-arg flag auditing."""

from __future__ import annotations

import shlex
from pathlib import Path
from typing import Any

from webui.base.core import _EXTRA_ARG_FLAG_RE, EXTRA_ARGS_FORBIDDEN_FLAGS, ApiError, RenderFlagSpec
from webui.engine.tela_caps import supports_flag


def _parse_spectral(value: Any) -> str:
    """Validate ``--spectral`` per the tela 0.5.26 grammar.

    ``off``, ``on`` / ``speed`` with optional ``:<delta>[:<min_scale>]``
    (``delta`` in ``(0, 0.25]``, ``min_scale`` in ``{0} U (0, 1]``) or a fixed
    schedule ``:scale@step[,scale@step...]`` (e.g. ``on:0.65@0,1.0@8``).
    """
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    tokens = text.split(":")
    if tokens[0] not in {"on", "speed"}:
        raise ApiError("Spectral 取值无效（仅支持 off、on、speed；调度表请写成 on:0.65@0,1.0@8）。")
    if len(tokens) == 1:
        return text
    if len(tokens) > 3:
        raise ApiError("Spectral 参数格式为 on:<delta>[:<min_scale>] 或 on:<调度表>。")
    if len(tokens) == 2 and "@" in tokens[1]:
        _validate_spectral_schedule(tokens[1])
        return text
    for token in tokens[1:]:
        _validate_number(token, "Spectral 参数")
    delta = float(tokens[1])
    if not 0 < delta <= 0.25:
        raise ApiError("Spectral delta 需在 (0, 0.25] 之间（固定比例请用 on:0.65@0,1.0@8）。")
    if len(tokens) == 3:
        min_scale = float(tokens[2])
        if not (min_scale == 0 or 0 < min_scale <= 1):
            raise ApiError("Spectral min_scale 需为 0（自动）或 (0, 1] 之间。")
    return text


def _validate_spectral_schedule(spec: str) -> None:
    items = spec.split(",")
    if not items or any(not item for item in items):
        raise ApiError("Spectral 调度表格式如 0.65@0,1.0@8（逗号分隔的 比例@步号）。")
    steps: list[int] = []
    for item in items:
        if "@" not in item:
            raise ApiError(f"Spectral 调度项缺少 @步号：{item}。")
        size_part, _, step_part = item.partition("@")
        try:
            step = int(step_part)
        except ValueError as error:
            raise ApiError(f"Spectral 调度步号必须为整数：{step_part}。") from error
        if step < 0:
            raise ApiError("Spectral 调度步号不能为负数。")
        steps.append(step)
        if "x" in size_part:
            h_text, _, w_text = size_part.partition("x")
            try:
                h_val, w_val = int(h_text), int(w_text)
            except ValueError as error:
                raise ApiError(f"Spectral 尺寸格式无效：{size_part}。") from error
            if h_val <= 0 or w_val <= 0 or h_val % 2 or w_val % 2:
                raise ApiError("Spectral 尺寸必须为正偶数。")
        else:
            try:
                scale = float(size_part)
            except ValueError as error:
                raise ApiError(f"Spectral 调度比例无效：{size_part}。") from error
            if not 0 < scale <= 1:
                raise ApiError("Spectral 调度比例需在 (0, 1] 之间。")
    if len(set(steps)) != len(steps):
        raise ApiError("Spectral 调度表存在重复步号。")
    if min(steps) != 0:
        raise ApiError("Spectral 调度表必须从第 0 步开始。")

def _parse_window_blend(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    tokens = text.split(":")
    if tokens[0] not in {"average", "pin", "warmup"}:
        raise ApiError("窗口混合仅支持 average、pin 或 warmup。")
    for token in tokens[1:]:
        _validate_number(token, "窗口混合参数")
    return text

def _parse_window_rope(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"local", "global"}:
        raise ApiError("窗口 RoPE 仅支持 local 或 global。")
    return text

def _parse_window_number(value: Any, label: str) -> str:
    if value is None or value == "":
        return ""
    try:
        number = int(value)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须为整数。") from error
    if number < 0:
        raise ApiError(f"{label}不能为负数。")
    return str(number)

def _parse_ref_tokens(value: Any) -> str:
    """Validate ``--ref-tokens`` against the engine grammar.

    Accepted: ``full``, ``codec[:drop|threshold]``, ``pcrg[:drop[:sigma]]``.
    ``drop`` is a literal ratio in ``(0, 1)`` (default ``0.70``), not the
    word "drop"; ``sigma`` is in ``[0, 1]`` (default ``0.40``).
    """
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    tokens = text.split(":")
    mode = tokens[0]
    if mode not in {"full", "codec", "pcrg"}:
        raise ApiError("参考编码仅支持 full、codec 或 pcrg。")
    if mode == "full":
        if len(tokens) > 1:
            raise ApiError("full 模式不接受参数。")
        return text
    if len(tokens) > (2 if mode == "codec" else 3):
        raise ApiError(f"{mode} 模式参数过多。")
    if mode == "codec" and len(tokens) == 2 and tokens[1] == "threshold":
        return text
    for index, token in enumerate(tokens[1:]):
        if not token:
            continue
        try:
            number = float(token)
        except ValueError as error:
            raise ApiError("参考编码参数必须为数值（drop 为 0~1 小数，或 codec:threshold）。") from error
        if mode == "codec" or index == 0:
            if not 0 < number < 1:
                raise ApiError("参考编码 drop 需大于 0 且小于 1。")
        elif not 0 <= number <= 1:
            raise ApiError("参考编码 sigma 需在 0 到 1 之间。")
    return text

def _parse_ref_cache(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text in {"off", "dna"}:
        return text
    if text.startswith("dna:"):
        _validate_number(text[4:], "参考缓存步数")
        return text
    raise ApiError("参考缓存仅支持 off、auto、dna 或 dna:<步数>。")

def _parse_gpu_limit(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    suffix = ""
    if text.endswith("%"):
        suffix = "%"
        text = text[:-1]
    try:
        number = int(text)
    except ValueError as error:
        raise ApiError("显存占用上限必须为数值。") from error
    if number < 10 or number > 100:
        raise ApiError("显存占用上限应在 10 到 100 之间。")
    return f"{number}{suffix}"

def _parse_qkv_chunk(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text == "auto":
        return ""
    if text == "off":
        return text
    try:
        number = int(text)
    except ValueError as error:
        raise ApiError("QKV 分块必须为 auto、off 或整数。") from error
    if number < 1:
        raise ApiError("QKV 分块必须为正整数。")
    return text

def _parse_repeatable(value: Any, label: str) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        raw = [value]
    elif isinstance(value, list):
        raw = value
    else:
        raise ApiError(f"{label}格式无效。")
    result: list[str] = []
    for item in raw:
        text = str(item).strip()
        if not text or text.lower() == "none":
            continue
        result.append(text)
    return result

def _parse_quant(value: Any) -> list[str]:
    parts = _parse_repeatable(value, "量化设置")
    allowed = {
        "dit": {"bf16", "int8", "w4a4", "w4a8", "nvfp4", "nvfp4a8"},
        "attn": {"fp4", "fp8", "int8"},
        "attn-dense": {"f16", "fp4", "fp8", "int8"},
        "attn-sparse": {"fp4", "fp8", "int8"},
        "vae-video-enc": {"int8", "fp16"},
        "vae-video-dec": {"int8", "int8:bf16", "int4", "fp16"},
        "text": {"auto", "int8", "int4", "w4a8", "w4a16", "nvfp4", "nvfp4a8", "bf16"},
    }
    for spec in parts:
        key, eq, quant_type = spec.partition("=")
        if not eq or key not in allowed or not quant_type:
            raise ApiError(f"量化设置无效：{spec}")
        if quant_type.strip().lower() not in allowed[key]:
            raise ApiError(
                f"量化类型无效：{spec}；{key} 支持 "
                + "、".join(sorted(allowed[key]))
            )
    return parts

def _parse_ref_mask(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    lowered = text.lower()
    if lowered in {"off", "none"}:
        return lowered
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到参考遮罩：{text}")
    return str(path.resolve())

def _parse_required_path(value: Any, label: str) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    path = Path(text)
    if not path.exists():
        raise ApiError(f"找不到{label}：{text}")
    return str(path.resolve())

def _validate_number(text: str, label: str) -> None:
    try:
        float(text)
    except ValueError as error:
        raise ApiError(f"{label}必须为数值。") from error

def _validate_range(text: str, label: str) -> None:
    if ".." not in text:
        raise ApiError(f"{label}需要 a..b 格式。")
    start, _, end = text.partition("..")
    _validate_number(start, label)
    _validate_number(end, label)

def _append_supported_flag(
    command: list[str],
    flag: str,
    values: tuple[str, ...],
    capabilities: dict[str, Any] | None,
    warnings: list[str],
    *,
    critical: bool = False,
) -> bool:
    if supports_flag(capabilities, flag):
        command.extend([flag, *values])
        return True
    if critical:
        raise ApiError(
            f"当前 Tela 不支持 {flag}，无法应用所选功能；请升级 Tela 或关闭该选项。",
            409,
        )
    warnings.append(f"当前 Tela 不支持 {flag}，该参数已忽略。")
    return False

def _apply_flag_specs(
    command: list[str],
    specs: tuple[RenderFlagSpec, ...],
    normalized: dict[str, Any],
    capabilities: dict[str, Any] | None,
    warnings: list[str],
) -> None:
    """Append every flag declared in `specs`, honouring capability gating."""
    for spec in specs:
        if spec.condition is not None and not spec.condition(normalized):
            continue
        value = normalized.get(spec.key)
        if spec.emit_when_true:
            if value:
                _append_supported_flag(
                    command,
                    spec.flag,
                    (),
                    capabilities,
                    warnings,
                    critical=spec.critical,
                )
            continue
        if spec.repeat:
            for item in value or []:
                text = str(item).strip()
                if text:
                    _append_supported_flag(
                        command,
                        spec.flag,
                        (text,),
                        capabilities,
                        warnings,
                        critical=spec.critical,
                    )
            continue
        if spec.allow_zero:
            if value is None or value == "":
                continue
        elif spec.formatter is not None:
            if value is None:
                continue
        elif not value:
            continue
        text = spec.formatter(value) if spec.formatter else str(value)
        if not str(text).strip():
            continue
        _append_supported_flag(
            command,
            spec.flag,
            (text,),
            capabilities,
            warnings,
            critical=spec.critical,
        )

def _parse_extra_args(value: Any) -> list[str]:
    """Parse the user-supplied extra CLI args text into tokens."""
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        tokens = [str(item).strip() for item in value]
    else:
        text = str(value).strip()
        if not text:
            return []
        try:
            tokens = shlex.split(text, posix=True)
        except ValueError as error:
            raise ApiError(f"额外参数格式无效（引号未闭合？）：{error}") from error
    cleaned = [token for token in tokens if token]
    if len(cleaned) > 64:
        raise ApiError("额外参数过长，请控制在 64 个参数以内。")
    return cleaned

def _extra_arg_flag_names(tokens: list[str]) -> list[str]:
    names: list[str] = []
    for token in tokens:
        if not token.startswith("-"):
            continue
        name = token.split("=", 1)[0].lower()
        if _EXTRA_ARG_FLAG_RE.match(name):
            names.append(name)
    return names

def _audit_extra_args(
    tokens: list[str],
    existing_flags: list[str],
    capabilities: dict[str, Any] | None = None,
) -> tuple[list[str], list[str]]:
    """Validate extra CLI tokens against the command the WebUI already built."""
    warnings: list[str] = []
    existing = {str(item).lower() for item in existing_flags}
    provided_set = set(_extra_arg_flag_names(tokens))

    forbidden = sorted(flag for flag in provided_set if flag in EXTRA_ARGS_FORBIDDEN_FLAGS)
    if forbidden:
        raise ApiError(
            "额外参数不能包含 "
            + "、".join(forbidden)
            + "；这些参数由界面统一管理，请在对应设置中修改。"
        )

    combined = existing | provided_set
    if ("--steps" in provided_set and "--knots" in combined) or (
        "--knots" in provided_set and "--steps" in combined
    ):
        raise ApiError("额外参数与采样设置冲突：Tela 规定 --steps 与 --knots 互斥。")
    if "--lora" in provided_set and "--lora" in existing:
        warnings.append("额外参数中的 --lora 会追加在界面 LoRA 之后，Tela 以靠后的值为准。")

    for flag in sorted(provided_set):
        if flag in existing:
            warnings.append(f"额外参数 {flag} 与界面设置重复，Tela 以靠后的值为准。")

    if isinstance(capabilities, dict) and capabilities.get("probed"):
        known = {str(item).lower() for item in (capabilities.get("flags") or [])}
        unknown = sorted(flag for flag in provided_set if flag not in known)
        if unknown:
            warnings.append(
                "额外参数中的 "
                + "、".join(unknown)
                + " 不在当前 Tela 参数表中，请确认拼写或引擎版本。"
            )

    return list(tokens), warnings
