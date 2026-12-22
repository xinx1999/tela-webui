from __future__ import annotations

import json
import struct
from pathlib import Path
from typing import Any


MAX_HEADER_BYTES = 100 * 1024 * 1024

ROLE_LABELS = {
    "t2va": "文本生视频",
    "fl2va": "首尾帧",
    "ref2va": "参考驱动",
    "hybrid": "混合视频",
    "image": "H3-Image",
    "ideogram": "Ideogram 4.6",
    "text_encoder": "文本编码器",
    "vae_image": "图像 VAE",
    "vae_video": "视频 VAE",
    "vae_audio": "音频 VAE",
    "upscaler": "超分模型",
    "latent_upscaler": "潜空间超分",
    "controlnet": "ControlNet",
    "lora": "LoRA",
    "unknown": "未识别",
}


def _empty_header_result(path: Path, size: int = 0) -> dict[str, Any]:
    return {
        "valid": False,
        "complete": False,
        "reason": "",
        "size": size,
        "header_bytes": 0,
        "tensor_count": 0,
        "dtypes": [],
        "metadata": {},
        "header": None,
    }


def read_safetensors_header(path: Path) -> dict[str, Any]:
    """Read only the JSON header and reject truncated or malformed files."""
    try:
        size = path.stat().st_size
    except OSError as error:
        return {**_empty_header_result(path), "reason": f"无法读取文件：{error}"}

    result = _empty_header_result(path, size)
    if size < 16:
        result["reason"] = "文件过小，疑似损坏或未下载完整。"
        return result

    try:
        with path.open("rb") as handle:
            raw_length = handle.read(8)
            if len(raw_length) != 8:
                result["reason"] = "safetensors 文件头不完整。"
                return result
            header_length = struct.unpack("<Q", raw_length)[0]
            if header_length <= 0 or header_length > MAX_HEADER_BYTES:
                result["reason"] = "safetensors 文件头长度无效。"
                return result
            if 8 + header_length > size:
                result["reason"] = "safetensors 文件头超出文件大小。"
                return result
            raw_header = handle.read(header_length)
    except OSError as error:
        result["reason"] = f"读取 safetensors 文件头失败：{error}"
        return result

    try:
        header = json.loads(raw_header.decode("utf-8", errors="replace"))
    except ValueError:
        result["reason"] = "safetensors JSON 文件头无法解析。"
        return result
    if not isinstance(header, dict):
        result["reason"] = "safetensors 文件头不是 JSON 对象。"
        return result

    tensors = {
        key: value
        for key, value in header.items()
        if key != "__metadata__" and isinstance(value, dict)
    }
    if not tensors:
        result["reason"] = "safetensors 中没有可识别的权重张量。"
        return result

    max_data_end = 0
    dtypes: set[str] = set()
    for value in tensors.values():
        offsets = value.get("data_offsets")
        if isinstance(offsets, list) and len(offsets) == 2:
            end = offsets[1]
            if isinstance(end, int) and end > max_data_end:
                max_data_end = end
        dtype = str(value.get("dtype") or "").upper()
        if dtype:
            dtypes.add(dtype)

    complete = bool(
        max_data_end <= 0 or 8 + header_length + max_data_end <= size
    )
    result.update(
        {
            "valid": complete,
            "complete": complete,
            "reason": "" if complete else "权重数据被截断，文件未下载完整。",
            "header_bytes": header_length,
            "tensor_count": len(tensors),
            "dtypes": sorted(dtypes),
            "metadata": header.get("__metadata__")
            if isinstance(header.get("__metadata__"), dict)
            else {},
            "header": header,
        }
    )
    return result


def _precision_from(name: str, dtypes: set[str], metadata: dict[str, Any]) -> str:
    haystack = " ".join(
        [name, *(str(value) for value in metadata.values() if value is not None)]
    ).lower()
    for token in ("nvfp4", "w4a4", "int4", "fp8", "int8", "bf16", "fp16", "f32"):
        if token in haystack:
            return token
    if "F8_E4M3" in dtypes or "F8_E5M2" in dtypes:
        return "fp8"
    if dtypes & {"I8", "U8"}:
        return "int8/quantized"
    if "BF16" in dtypes:
        return "bf16"
    if "F16" in dtypes:
        return "fp16"
    if "F32" in dtypes:
        return "f32"
    return "unknown"


def _checkpoint_role(name: str) -> str:
    low = name.lower()
    if "hybrid" in low:
        return "hybrid"
    if "ideogram" in low:
        return "ideogram"
    if re_match_any(
        low,
        (
            "upscaler",
            "relayvsr",
            "seedvr",
            "flashvsr",
            "real-esrgan",
            "real_esrgan",
            "esrgan",
            "swinir",
        ),
    ):
        return "upscaler"
    if ("h3" in low and "image" in low) or re_match_any(
        low, ("pdd-image", "pdd_image")
    ):
        return "image"
    if re_match_any(low, ("ref2va", "ref2v")):
        return "ref2va"
    if re_match_any(low, ("fl2va", "fl2v")):
        return "fl2va"
    if re_match_any(low, ("t2va", "t2v")):
        return "t2va"
    return "unknown"


def re_match_any(value: str, patterns: tuple[str, ...]) -> bool:
    return any(pattern in value for pattern in patterns)


def _vae_kind(name: str, tensor_names: list[str]) -> str:
    low = " ".join([name, *tensor_names[:200]]).lower()
    if "audio" in low or "bigvgan" in low:
        return "audio"
    if any(token in low for token in ("video_vae", "video-vae", "h3_vae", "causal")):
        return "video"
    # Ideogram 4.6 uses Flux.2 32-ch VAE, which decodes PNG like an image VAE.
    if any(token in low for token in ("flux2-vae", "flux_2-vae", "flux2_vae")):
        return "image"
    if any(token in low for token in ("image_vae", "image-vae", "ostris", "2d")):
        return "image"
    return "unknown"


def _compatible_modes(category: str, role: str, kind: str) -> list[str]:
    if role == "upscaler":
        return ["upscale"]
    if category == "checkpoints":
        if role == "image":
            return ["image"]
        if role == "ideogram":
            return ["image"]
        if role == "ref2va":
            return ["ref2va"]
        if role in {"fl2va", "t2va"}:
            return ["t2va", "fl2va"]
        if role == "hybrid":
            return ["t2va", "fl2va", "ref2va"]
        return ["t2va", "fl2va", "ref2va"]
    if category == "vaes":
        if kind == "image":
            return ["image"]
        if kind in {"video", "audio"}:
            return ["t2va", "fl2va", "ref2va"]
        return ["t2va", "fl2va", "ref2va", "image"]
    if category == "upscalers":
        return ["upscale"]
    if category == "latent_upscalers":
        return ["t2va", "fl2va", "ref2va"]
    return ["t2va", "fl2va", "ref2va", "image"]


def inspect_model_entry(
    path: Path,
    category: str,
    *,
    relative: str = "",
) -> dict[str, Any]:
    """Return a UI-friendly model record. Invalid records are excluded by the scanner."""
    try:
        size = path.stat().st_size if path.is_file() else 0
    except OSError:
        size = 0

    item: dict[str, Any] = {
        "name": path.name,
        "path": str(path),
        "relative": relative or path.name,
        "size": size,
        "category": category,
        "valid": False,
        "verified": True,
        "reason": "",
        "role": "unknown",
        "role_label": ROLE_LABELS["unknown"],
        "precision": "unknown",
        "is_prequantized": False,
        "kind": "",
        "compatible_modes": [],
    }

    if path.is_dir():
        if category != "text_encoders":
            item["reason"] = "该模型类别需要 .safetensors 文件。"
            return item
        weight_files = sorted(path.glob("*.safetensors"))
        if not any((path / name).is_file() for name in ("config.json", "model.safetensors")) and not weight_files:
            item["reason"] = "目录中缺少 config.json 或 safetensors 权重。"
            return item
        inspected = read_safetensors_header(weight_files[0]) if weight_files else None
        if inspected and not inspected["valid"]:
            item["reason"] = str(inspected["reason"])
            return item
        item.update(
            {
                "valid": True,
                "role": "text_encoder",
                "role_label": ROLE_LABELS["text_encoder"],
                "precision": _precision_from(path.name, set(inspected["dtypes"] if inspected else []), {}),
                "compatible_modes": ["t2va", "fl2va", "ref2va", "image"],
            }
        )
        return item

    if path.suffix.lower() != ".safetensors":
        if path.suffix.lower() not in {".pth", ".pt", ".gguf"}:
            item["reason"] = "不支持的模型格式。"
            return item
        if size <= 0:
            item["reason"] = "模型文件为空或无法读取。"
            return item
        item["valid"] = True
        item["verified"] = False
        item["precision"] = _precision_from(path.name, set(), {})
        if category == "upscalers":
            role = "upscaler"
            compatible_modes = ["upscale"]
        elif category == "latent_upscalers":
            role = "latent_upscaler"
            compatible_modes = ["t2va", "fl2va", "ref2va"]
        elif category == "controlnet":
            role = "controlnet"
            compatible_modes = ["t2va", "fl2va", "ref2va"]
        elif category == "checkpoints":
            role = _checkpoint_role(path.name)
            compatible_modes = _compatible_modes(category, role, "")
        elif category == "text_encoders":
            role = "text_encoder"
            compatible_modes = ["t2va", "fl2va", "ref2va", "image"]
        else:
            role = "unknown"
            compatible_modes = []
        item.update(
            {
                "role": role,
                "role_label": ROLE_LABELS.get(role, ROLE_LABELS["unknown"]),
                "compatible_modes": compatible_modes,
            }
        )
        return item

    inspected = read_safetensors_header(path)
    item["precision"] = _precision_from(
        path.name,
        set(inspected["dtypes"]),
        inspected["metadata"],
    )
    if not inspected["valid"]:
        item["reason"] = str(inspected["reason"])
        return item

    header = inspected.get("header") or {}
    tensor_names = [key for key in header if key != "__metadata__"]
    item["valid"] = True
    item["tensor_count"] = inspected["tensor_count"]
    item["dtypes"] = inspected["dtypes"]

    if category == "checkpoints":
        role = _checkpoint_role(path.name)
        item.update(
            {
                "role": role,
                "role_label": ROLE_LABELS.get(role, ROLE_LABELS["unknown"]),
                "is_prequantized": item["precision"] in {"nvfp4", "w4a4", "int4"},
                "compatible_modes": _compatible_modes(category, role, ""),
            }
        )
    elif category == "loras":
        role = _checkpoint_role(path.name)
        item.update(
            {
                "role": "lora",
                "role_label": ROLE_LABELS["lora"],
                "lora_role": role,
                "compatible_modes": _compatible_modes("checkpoints", role, ""),
            }
        )
    elif category == "text_encoders":
        item.update(
            {
                "role": "text_encoder",
                "role_label": ROLE_LABELS["text_encoder"],
                "compatible_modes": ["t2va", "fl2va", "ref2va", "image"],
            }
        )
    elif category == "vaes":
        kind = _vae_kind(path.name, tensor_names)
        item.update(
            {
                "role": f"vae_{kind}" if kind != "unknown" else "unknown",
                "role_label": ROLE_LABELS.get(f"vae_{kind}", ROLE_LABELS["unknown"]),
                "kind": kind,
                "compatible_modes": _compatible_modes(category, "", kind),
            }
        )
    elif category == "upscalers":
        item.update(
            {
                "role": "upscaler",
                "role_label": ROLE_LABELS["upscaler"],
                "compatible_modes": ["upscale"],
            }
        )
    elif category == "latent_upscalers":
        item.update(
            {
                "role": "latent_upscaler",
                "role_label": ROLE_LABELS["latent_upscaler"],
                "compatible_modes": ["t2va", "fl2va", "ref2va"],
            }
        )
    elif category == "controlnet":
        item.update(
            {
                "role": "controlnet",
                "role_label": ROLE_LABELS["controlnet"],
                "compatible_modes": ["t2va", "fl2va", "ref2va"],
            }
        )
    return item


def checkpoint_mode_check(path: Path, mode: str) -> tuple[bool, str, dict[str, Any]]:
    """Validate a selected checkpoint against a generation mode."""
    item = inspect_model_entry(path, "checkpoints")
    if not item["valid"]:
        return False, str(item["reason"]), item
    role = str(item.get("role") or "unknown")
    compatible = set(item.get("compatible_modes") or [])
    if mode in compatible:
        warning = (
            f"模型「{path.name}」未识别出明确角色，已按通用视频模型处理。"
            if role == "unknown" and mode != "image"
            else ""
        )
        return True, warning, item
    return (
        False,
        f"模型「{path.name}」的角色是 {ROLE_LABELS.get(role, role)}，不适用于当前 {mode} 模式。",
        item,
    )


def compute_model_readiness(models: dict[str, Any]) -> dict[str, Any]:
    checkpoints = [
        item
        for item in models.get("checkpoints", [])
        if item.get("valid", True)
    ]
    text_encoders = [
        item
        for item in models.get("text_encoders", [])
        if item.get("valid", True)
    ]
    vaes = [item for item in models.get("vaes", []) if item.get("valid", True)]
    upscalers = [
        item
        for item in models.get("upscalers", [])
        if item.get("valid", True)
    ]
    has_image_vae = any(item.get("kind") == "image" for item in vaes)
    has_video_vae = any(item.get("kind") in {"video", "unknown"} for item in vaes)
    has_audio_vae = any(item.get("kind") == "audio" for item in vaes)

    readiness: dict[str, Any] = {}
    for mode in ("t2va", "fl2va", "ref2va", "image"):
        candidates = [
            item
            for item in checkpoints
            if mode in (item.get("compatible_modes") or [])
        ]
        encoders = [
            item
            for item in text_encoders
            if mode in (item.get("compatible_modes") or [])
        ]
        reasons: list[str] = []
        warnings: list[str] = []
        if not candidates:
            reasons.append(
                f"未发现适用于 {mode} 模式的有效主模型。"
                if checkpoints
                else "模型目录中没有有效的主模型文件。"
            )
        if not encoders:
            reasons.append(
                f"未发现适用于 {mode} 模式的有效文本编码器。"
                if text_encoders
                else "模型目录中没有有效的文本编码器。"
            )
        if mode == "image" and not has_image_vae:
            reasons.append("未发现图像 VAE；H3-Image 无法解码 PNG。")
        if mode != "image" and not has_video_vae:
            reasons.append("未发现视频 VAE；视频生成无法解码。")
        if mode != "image" and not has_audio_vae:
            warnings.append("未发现音频 VAE；静音模式可运行，自动音频/沿用原声会失败。")
        readiness[mode] = {
            "ready": not reasons,
            "reasons": reasons,
            "warnings": warnings,
            "checkpoint_count": len(candidates),
            "recommended_checkpoint": candidates[0]["path"] if candidates else "",
        }

    up_reasons = [] if upscalers else ["未发现可用的超分模型。"]
    readiness["upscale"] = {
        "ready": not up_reasons,
        "reasons": up_reasons,
        "warnings": [],
        "checkpoint_count": len(upscalers),
        "recommended_checkpoint": upscalers[0]["path"] if upscalers else "",
    }
    return readiness
