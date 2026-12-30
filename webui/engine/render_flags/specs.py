"""Path, model, mask, controlnet and refmod specs."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

from webui.base.core import ApiError
from webui.base.field_meta import MASK_PIXEL_MAX, MASK_PIXEL_MIN


def _parse_extend_clip(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到前续视频：{text}")
    if path.suffix.lower() not in {".mp4", ".mov", ".webm", ".mkv", ".safetensors"}:
        raise ApiError("视频续写仅支持 MP4、MOV、WEBM、MKV 或 .safetensors 潜变量。")
    return str(path.resolve())

def _parse_extend_side(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text or text == "auto":
        return ""
    if text not in {"head", "tail"}:
        raise ApiError("续写衔接端仅支持 head 或 tail。")
    return text

def _parse_nonnegative_int(value: Any, label: str) -> int:
    if value in (None, ""):
        return 0
    try:
        number = int(value)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须为整数。") from error
    if number < 0:
        raise ApiError(f"{label}不能为负数。")
    return number

def _payload_bool(value: Any, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() not in {"", "0", "false", "off", "no", "none"}

def build_extend_spec(
    path: str,
    *,
    frames: int = 0,
    at: int | None = None,
    side: str = "",
    no_audio: bool = False,
    soft: bool = False,
) -> str:
    if not path:
        return ""
    spec = path
    if frames > 0:
        spec += f":{frames}"
    if at is not None:
        spec += f":at={at}"
    if side in {"head", "tail"}:
        spec += f":{side}"
    if no_audio:
        spec += ":no-audio"
    if soft:
        spec += ":soft"
    return spec

def _normalize_choice(value: Any, allowed: set[str]) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text in {"auto", "off", "none"}:
        return text if text else ""
    if text not in allowed:
        raise ApiError(f"取值无效，仅支持：{'、'.join(sorted(allowed))}。")
    return text

def _parse_pins(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    tokens = [token.strip().lower() for token in text.split(",")]
    valid_tokens: list[str] = []
    for token in tokens:
        if not token:
            continue
        if token == "none":
            valid_tokens.append(token)
            continue
        if token.startswith("f") and token[1:].isdigit():
            valid_tokens.append(token)
            continue
        raise ApiError("关键帧固定仅支持 f0、f1 等帧号或 none。")
    return ",".join(valid_tokens)

def _parse_keyframe_until(value: Any) -> str:
    if value is None or value == "":
        return ""
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ApiError("关键帧延续比例无效。") from error
    if number < 0 or number > 1:
        raise ApiError("关键帧延续比例应在 0 到 1 之间。")
    return f"{number:g}"

def _parse_knots(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    tokens = [token.strip() for token in text.split(",") if token.strip()]
    for token in tokens:
        try:
            float(token)
        except ValueError as error:
            raise ApiError("关键帧间隔必须为逗号分隔的数值。") from error
    return ",".join(tokens)

def _parse_shift(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip().lower()
    if not text or text in {"none", "off"}:
        return ""
    # tela 的 --shift 严格要求 video/audio 两段数值（video/audio），
    # 单值 vid/aud 会在引擎里触发 "wanted video/audio" 失败，不能放行。
    if not re.fullmatch(r"\d+(?:\.\d+)?/\d+(?:\.\d+)?", text):
        raise ApiError("偏移校正需为 video/audio 两段数值比值（如 12/3、6/3）。")
    return text

def _parse_denoise(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ApiError("重绘强度无效。") from error
    if number < 0 or number > 1:
        raise ApiError("重绘强度应在 0 到 1 之间。")
    return number

def _split_mask_raw(value: Any) -> tuple[str, list[str]]:
    """Split ``mask[:invert][:grow=N][:feather=N]`` (also accepts ``|``)."""
    text = str(value or "").strip()
    if not text:
        return "", []
    start = 2 if len(text) >= 2 and text[1] == ":" and text[0].isalpha() else 0
    index = text.find(":", start)
    while index >= 0:
        candidate = text[index + 1 :].strip().lower()
        if candidate.startswith(("invert", "inv", "grow=", "feather=")):
            path_part = text[:index].strip()
            tokens = [token.strip() for token in re.split(r"[:|]", candidate) if token.strip()]
            return path_part, tokens
        index = text.find(":", index + 1)
    return text, []


def _validate_mask_number(text: str, label: str) -> int:
    try:
        number = float(text)
    except (TypeError, ValueError) as error:
        raise ApiError(f"{label}必须为数值。") from error
    if number < MASK_PIXEL_MIN or number > MASK_PIXEL_MAX:
        raise ApiError(f"{label}应在 {MASK_PIXEL_MIN} 到 {MASK_PIXEL_MAX} 之间。")
    if abs(number - round(number)) > 1e-9:
        raise ApiError(f"{label}必须为整数。")
    return int(round(number))


def _normalize_mask_tokens(tokens: list[str]) -> tuple[bool, int, int]:
    invert = False
    grow = 0
    feather = 0
    for raw_token in tokens:
        token = raw_token.strip().lower()
        if token in {"invert", "inv"}:
            invert = True
        elif token.startswith("grow="):
            grow = _validate_mask_number(token[5:], "扩展像素")
        elif token.startswith("feather="):
            feather = _validate_mask_number(token[8:], "羽化像素")
        else:
            raise ApiError(f"遮罩修饰符无效：{raw_token}")
    return invert, grow, feather


def _format_mask_spec(resolved: str, invert: bool, grow: int, feather: int) -> str:
    """Emit Tela's fixed-order colon modifiers: invert → grow → feather."""
    spec = resolved
    if invert:
        spec += ":invert"
    if grow > 0:
        spec += f":grow={grow}"
    if feather > 0:
        spec += f":feather={feather}"
    return spec


def _parse_mask(value: Any, *, check_files: bool = True) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text, tokens = _split_mask_raw(text)
    path = Path(path_text.strip())
    if check_files and not path.is_file():
        raise ApiError(f"找不到遮罩图片：{path_text.strip()}")
    resolved = str(path.resolve()) if check_files else str(path)
    if not tokens:
        return resolved
    invert, grow, feather = _normalize_mask_tokens(tokens)
    return _format_mask_spec(resolved, invert, grow, feather)


def build_mask_spec(payload: dict[str, Any], *, check_files: bool = True) -> str:
    """Resolve ``--mask`` from the raw field plus structured modifier fields."""
    raw = str(payload.get("mask") or "").strip()
    if not raw or raw.lower() in {"none", "off"}:
        return ""
    grow_raw = str(payload.get("mask_grow") or "").strip()
    feather_raw = str(payload.get("mask_feather") or "").strip()
    invert = _payload_bool(payload.get("mask_invert"), default=False)
    structured = bool(invert) or grow_raw not in {"", "0"} or feather_raw not in {"", "0", "0.0"}
    if not structured:
        return _parse_mask(raw, check_files=check_files)
    path_text, existing_tokens = _split_mask_raw(raw)
    path = Path(path_text.strip())
    if check_files and not path.is_file():
        raise ApiError(f"找不到遮罩图片：{path_text.strip()}")
    # Validate any legacy suffix still present on the raw field.
    if existing_tokens:
        _normalize_mask_tokens(existing_tokens)
    grow = _validate_mask_number(grow_raw, "扩展像素") if grow_raw else 0
    feather = _validate_mask_number(feather_raw, "羽化像素") if feather_raw else 0
    resolved = str(path.resolve()) if check_files else str(path)
    return _format_mask_spec(resolved, invert, grow, feather)


def _parse_controlnet_modifiers(parts: list[str]) -> tuple[float, float, float]:
    strength = 1.0
    start = 0.0
    end = 1.0
    if len(parts) > 3:
        raise ApiError("ControlNet 修饰符最多为 强度:起始:结束。")
    if parts:
        try:
            strength = float(parts[0])
        except ValueError as error:
            raise ApiError("ControlNet 强度无效。") from error
        if strength < 0 or strength > 5:
            raise ApiError("ControlNet 强度应在 0 到 5 之间。")
    if len(parts) >= 2:
        try:
            start = float(parts[1])
        except ValueError as error:
            raise ApiError("ControlNet 起始比例无效。") from error
        if start < 0 or start > 1:
            raise ApiError("ControlNet 起始比例应在 0 到 1 之间。")
    if len(parts) >= 3:
        try:
            end = float(parts[2])
        except ValueError as error:
            raise ApiError("ControlNet 结束比例无效。") from error
        if end < 0 or end > 1:
            raise ApiError("ControlNet 结束比例应在 0 到 1 之间。")
    if start > end:
        raise ApiError("ControlNet 起始比例不能大于结束比例。")
    return strength, start, end


def _resolve_controlnet_path(
    text: str, models_dir: Path | None = None, *, check_files: bool = True
) -> str:
    candidate = Path(str(text).strip())
    if candidate.is_file():
        return str(candidate.resolve())
    if models_dir is not None:
        match = _find_in_models(candidate.name, models_dir, ("model_patches",))
        if match:
            return match
    if not check_files:
        return str(candidate)
    raise ApiError(f"找不到 ControlNet 模型：{text}")


def _parse_controlnet(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "off"}:
        return ""
    path_text, modifier_text = _split_model_spec(text)
    resolved = _resolve_controlnet_path(path_text)
    parts = [part for part in modifier_text.split(":") if part != ""]
    if not parts:
        return resolved
    strength, start, end = _parse_controlnet_modifiers(parts)
    return f"{resolved}:{strength:g}:{start:g}:{end:g}"


def build_controlnet_spec(
    payload: dict[str, Any],
    models_dir: Path | None = None,
    *,
    check_files: bool = True,
) -> str:
    """Resolve ``--controlnet`` from the raw field or structured fields.

    ``controlnet_strength`` / ``controlnet_start`` / ``controlnet_end`` are
    feature-level overrides; when all three are empty the legacy
    ``model[:strength[:start[:end]]]`` string is preserved untouched.
    """
    raw = str(payload.get("controlnet") or "").strip()
    if not raw or raw.lower() in {"none", "off"}:
        return ""
    base_text, suffix = _split_model_spec(raw)
    raw_parts = [part for part in suffix.split(":") if part.strip()]
    structured_fields = (
        payload.get("controlnet_strength"),
        payload.get("controlnet_start"),
        payload.get("controlnet_end"),
    )
    structured = any(
        value is not None and not (isinstance(value, str) and not value.strip())
        for value in structured_fields
    )
    resolved = _resolve_controlnet_path(base_text, models_dir, check_files=check_files)
    if not structured:
        if not raw_parts:
            return resolved
        strength, start, end = _parse_controlnet_modifiers(raw_parts)
        return f"{resolved}:{strength:g}:{start:g}:{end:g}"

    def parse_field(value: Any, label: str, default: float, low: float, high: float) -> float:
        if value is None or (isinstance(value, str) and not value.strip()):
            return default
        try:
            number = float(str(value).strip())
        except (TypeError, ValueError) as error:
            raise ApiError(f"ControlNet {label}无效。") from error
        if number < low or number > high:
            raise ApiError(f"ControlNet {label}应在 {low:g} 到 {high:g} 之间。")
        return number

    strength = parse_field(payload.get("controlnet_strength"), "强度", 1.0, 0.0, 5.0)
    start = parse_field(payload.get("controlnet_start"), "起始比例", 0.0, 0.0, 1.0)
    end = parse_field(payload.get("controlnet_end"), "结束比例", 1.0, 0.0, 1.0)
    if start > end:
        raise ApiError("ControlNet 起始比例不能大于结束比例。")
    return f"{resolved}:{strength:g}:{start:g}:{end:g}"

def _resolve_file_payload(value: Any, label: str) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    path = Path(text)
    if not path.is_file():
        raise ApiError(f"找不到{label}：{text}")
    return str(path.resolve())

def _split_model_spec(value: str) -> tuple[str, str]:
    """Split a model path from Tela's colon-separated modifiers.

    The first colon of a Windows drive path is not a modifier separator.
    """
    text = str(value or "").strip()
    start = 2 if len(text) >= 2 and text[1] == ":" and text[0].isalpha() else 0
    index = text.find(":", start)
    if index < 0:
        return text, ""
    return text[:index], text[index + 1 :]

def _find_in_models(name: str, models_dir: Path, directory_names: tuple[str, ...]) -> str | None:
    lowered = name.lower()
    for directory_name in directory_names:
        directory = models_dir / directory_name
        if not directory.is_dir():
            continue
        try:
            for candidate in directory.rglob("*.safetensors"):
                if candidate.name.lower() == lowered and candidate.is_file():
                    return str(candidate.resolve())
        except OSError:
            continue
    return None

def _normalize_refmod_specs(value: Any, label: str = "RefMod") -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        raw_items = value.split()
    elif isinstance(value, list):
        raw_items = []
        for item in value:
            if isinstance(item, str):
                raw_items.extend(item.split())
            else:
                raw_items.append(str(item).strip())
    else:
        raise ApiError(f"{label}格式无效。")

    result: list[str] = []
    for raw in raw_items:
        text = str(raw or "").strip()
        if not text or text.lower() in {"none", "off"}:
            continue
        if len(text) > 1000:
            raise ApiError(f"{label}参数过长。")
        base, suffix = _split_model_spec(text)
        base = base.strip()
        if not base:
            raise ApiError(f"{label}名称不能为空。")
        if not suffix:
            result.append(base)
            continue

        parts = suffix.split(":")
        if len(parts) > 2:
            raise ApiError(f"{label}格式应为 name[:strength[:copies]]。")
        strength_text = parts[0].strip() if parts else ""
        copies_text = parts[1].strip() if len(parts) > 1 else ""
        if not strength_text and copies_text:
            raise ApiError(f"{label}设置 copies 前必须填写 strength。")

        normalized = base
        if strength_text:
            try:
                strength = float(strength_text)
            except ValueError as error:
                raise ApiError(f"{label} strength 必须是 0 到 1 的数值。") from error
            if not math.isfinite(strength) or strength < 0 or strength > 1:
                raise ApiError(f"{label} strength 应在 0 到 1 之间。")
            normalized += f":{strength:g}"
        if copies_text:
            try:
                copies = int(copies_text)
            except ValueError as error:
                raise ApiError(f"{label} copies 必须是 1 到 10 的整数。") from error
            if copies < 1 or copies > 10:
                raise ApiError(f"{label} copies 应在 1 到 10 之间。")
            normalized += f":{copies}"
        result.append(normalized)
    return result
