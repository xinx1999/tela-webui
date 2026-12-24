"""RefMod inspection, scanning and command construction."""
from __future__ import annotations

import json
import math
import os
import re
import struct
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from webui.base.core import (
    ApiError,
    MODEL_DIRECTORIES,
    REFMOD_NAME_RE,
    REFMOD_RETENTION_PRESETS,
    UPSCALE_IMAGE_EXTENSIONS,
)
from webui.engine.render_flags import _resolve_file_payload

def refmods_directory(models_dir: Path) -> Path:
    return models_dir / "refmods"

def _read_safetensors_header(path: Path) -> dict[str, Any]:
    with path.open("rb") as handle:
        raw_length = handle.read(8)
        if len(raw_length) != 8:
            raise ValueError("文件头不完整。")
        (length,) = struct.unpack("<Q", raw_length)
        if length <= 0 or length > 32 * 1024 * 1024:
            raise ValueError("文件头长度无效。")
        raw_header = handle.read(length)
        if len(raw_header) != length:
            raise ValueError("文件头不完整。")
    parsed = json.loads(raw_header.decode("utf-8"))
    if not isinstance(parsed, dict):
        raise ValueError("文件头不是对象。")
    return parsed

def _refmod_metadata(header: dict[str, Any]) -> dict[str, Any]:
    metadata = header.get("__metadata__")
    if not isinstance(metadata, dict):
        metadata = {}
    value = metadata.get("refmod_meta")
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            value = None
    merged = dict(metadata) if isinstance(metadata, dict) else {}
    if isinstance(value, dict):
        merged.update(value)
    if not str(merged.get("retention") or "").strip():
        config = merged.get("refmod_config")
        if isinstance(config, str):
            try:
                config = json.loads(config)
            except ValueError:
                config = {}
        if isinstance(config, dict) and config.get("retention") is not None:
            merged["retention"] = config["retention"]
    return merged

def _refmod_sidecar_metadata(path: Path) -> dict[str, Any]:
    """Read ComfyUI-compatible RefMod sidecar JSON when present."""
    candidates = (
        path.with_name(f"{path.name}.json"),
        path.with_suffix(".json"),
    )
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            value = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError):
            continue
        if not isinstance(value, dict):
            continue
        if isinstance(value.get("__metadata__"), dict):
            value = value["__metadata__"]
        nested = value.get("refmod_meta")
        if isinstance(nested, str):
            try:
                nested = json.loads(nested)
            except ValueError:
                nested = None
        merged = dict(value)
        merged.pop("refmod_meta", None)
        if isinstance(nested, dict):
            merged.update(nested)
        return merged
    return {}

def _refmod_tensor_tokens(tensor: dict[str, Any]) -> int:
    shape = tensor.get("shape")
    if not isinstance(shape, list) or len(shape) < 4:
        return 0
    try:
        if len(shape) >= 5:
            _, _, frames, height, width = shape[-5:]
            return max(0, int(frames)) * max(0, (int(height) + 1) // 2) * max(
                0, (int(width) + 1) // 2
            )
        height, width = shape[-2:]
        return max(0, (int(height) + 1) // 2) * max(0, (int(width) + 1) // 2)
    except (TypeError, ValueError):
        return 0

def inspect_refmod(path: Path, models_dir: Path) -> dict[str, Any]:
    result: dict[str, Any] = {
        "name": path.stem,
        "file": path.name,
        "relative": f"refmods/{path.name}",
        "size": 0,
        "modified": "",
        "valid": False,
        "error": "",
        "kind": "single",
        "source_kind": "",
        "format_version": 0,
        "concept": "",
        "description": "",
        "label": "",
        "retention": "",
        "dtype": "",
        "members": 0,
        "tokens": 0,
        "metadata_source": "none",
        "thumb": "",
    }
    thumb_path = path.with_name(path.stem + ".thumb.png")
    if thumb_path.is_file():
        result["thumb"] = f"/api/refmods/thumb/{urllib.parse.quote(thumb_path.name)}"
    try:
        stat = path.stat()
        result["size"] = stat.st_size
        result["modified"] = datetime.fromtimestamp(
            stat.st_mtime, tz=timezone.utc
        ).isoformat(timespec="seconds")
        header = _read_safetensors_header(path)
    except (OSError, ValueError, json.JSONDecodeError) as error:
        result["error"] = f"无法读取 RefMod：{error}"
        return result

    tensors = {
        key: value
        for key, value in header.items()
        if key != "__metadata__" and isinstance(value, dict)
    }
    if not tensors:
        result["error"] = "文件中没有 RefMod 张量。"
        return result

    embedded_meta = _refmod_metadata(header)
    sidecar_meta = _refmod_sidecar_metadata(path)
    meta = {**sidecar_meta, **embedded_meta}
    if embedded_meta and sidecar_meta:
        result["metadata_source"] = "embedded+sidecar"
    elif embedded_meta:
        result["metadata_source"] = "embedded"
    elif sidecar_meta:
        result["metadata_source"] = "sidecar"
    label = meta.get("name") or meta.get("label") or meta.get("title")
    if isinstance(label, str) and label.strip():
        result["label"] = label.strip()[:160]
    for key in ("concept", "concept_type", "description", "retention", "dtype"):
        raw = meta.get(key)
        if raw is not None and str(raw).strip():
            target = "concept" if key == "concept_type" else key
            result[target] = str(raw).strip()[:500]
    format_version = meta.get("_format_version") or meta.get("format_version")
    try:
        result["format_version"] = int(format_version or 0)
    except (TypeError, ValueError):
        result["format_version"] = 0
    members = meta.get("members")
    if isinstance(members, list):
        result["members"] = len(members)
    elif isinstance(members, dict):
        result["members"] = len(members)
    kind = str(meta.get("kind") or "").strip().lower()
    if kind in {"image", "video", "audio"}:
        result["source_kind"] = kind
    if kind == "bundle" or len(tensors) > 1 or result["members"] > 1:
        result["kind"] = "bundle"
        if not result["members"]:
            result["members"] = len(tensors)
    result["members"] = int(result["members"] or (1 if result["kind"] == "single" else 0))

    primary = tensors.get("latent")
    if not isinstance(primary, dict):
        primary = next(iter(tensors.values()))
    if isinstance(primary, dict):
        dtype = str(primary.get("dtype") or "").upper()
        if dtype:
            result["dtype"] = dtype.lower() if not result["dtype"] else result["dtype"]
        result["tokens"] = _refmod_tensor_tokens(primary)
    result["valid"] = True
    return result

def rewrite_refmod_metadata(path: Path, updates: dict[str, Any]) -> dict[str, Any]:
    """原地改写 RefMod 的 metadata，保留张量数据区与所有 tensor 定义。

    safetensors 布局：8 字节小端 header 长度 + JSON header + 张量数据区。
    tensor.data_offsets 相对数据区起点，因此 header 变长不影响数据。
    写临时文件后原子替换，失败时原文件不受影响。
    """
    header = _read_safetensors_header(path)
    metadata = header.get("__metadata__")
    if not isinstance(metadata, dict):
        metadata = {}
    raw_meta = metadata.get("refmod_meta")
    if isinstance(raw_meta, str):
        try:
            meta = json.loads(raw_meta)
        except ValueError:
            meta = {}
    else:
        meta = dict(raw_meta) if isinstance(raw_meta, dict) else {}

    for key in ("name", "label", "description", "concept", "concept_type"):
        if key in updates:
            meta[key] = updates[key]
    if "retention" in updates:
        retention = updates["retention"]
        config_raw = meta.get("refmod_config")
        if isinstance(config_raw, str):
            try:
                config = json.loads(config_raw)
            except ValueError:
                config = {}
        else:
            config = dict(config_raw) if isinstance(config_raw, dict) else {}
        if retention == "":
            config.pop("retention", None)
        else:
            try:
                config["retention"] = float(retention)
            except (TypeError, ValueError):
                config["retention"] = retention
        meta["refmod_config"] = json.dumps(config, ensure_ascii=False)
        meta["retention"] = retention

    metadata["refmod_meta"] = json.dumps(meta, ensure_ascii=False)
    header["__metadata__"] = metadata
    encoded = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > 32 * 1024 * 1024:
        raise ApiError("改写后的 RefMod 文件头过大。")
    raw_length = struct.pack("<Q", len(encoded))

    with path.open("rb") as handle:
        old_length = struct.unpack("<Q", handle.read(8))[0]
        handle.seek(8 + old_length)
        tensor_data = handle.read()

    temporary = path.with_name(path.name + ".tmp-meta")
    try:
        with temporary.open("wb") as handle:
            handle.write(raw_length)
            handle.write(encoded)
            handle.write(tensor_data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except OSError as error:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        raise ApiError(f"无法写入 RefMod：{error}") from error
    return inspect_refmod(path, path.parent.parent)

def make_refmod_thumbnail(job: dict[str, Any]) -> None:
    """烘焙成功后，用第一张图片参考生成一张列表缩略图。

    缩略图与 safetensors 同名、后缀 .thumb.png，位于 refmods 目录。
    依赖 Pillow，未安装时静默跳过，不影响烘焙主流程。
    """
    if job.get("kind") != "refmod":
        return
    output = Path(job.get("output_path") or "")
    if not output.is_file():
        return
    thumb = output.with_name(output.stem + ".thumb.png")
    references = job.get("params", {}).get("refs") or []
    source: Path | None = None
    for raw in references:
        spec = str(raw).strip()
        head, sep, tail = spec.rpartition(":")
        if sep and re.fullmatch(r"(?:\d+(?:\.\d+)?mp|\d{2,5}x\d{2,5}|match|max)", tail, re.IGNORECASE):
            spec = head
        candidate = Path(spec)
        if candidate.is_file() and candidate.suffix.lower() in UPSCALE_IMAGE_EXTENSIONS:
            source = candidate
            break
    if source is None:
        return
    try:
        from PIL import Image, ImageOps
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((256, 256), Image.LANCZOS)
            image.save(thumb, "PNG", optimize=True)
    except Exception:
        pass

def scan_refmods(models_dir: Path) -> dict[str, Any]:
    directory = refmods_directory(models_dir)
    result = {
        "directory": str(directory),
        "exists": directory.is_dir(),
        "refmods": [],
    }
    if not directory.is_dir():
        return result
    try:
        candidates = sorted(directory.glob("*.safetensors"), key=lambda item: item.name.lower())
    except OSError:
        candidates = []
    result["refmods"] = [inspect_refmod(path, models_dir) for path in candidates if path.is_file()]
    return result

def _refmod_ref_spec(raw: Any, index: int) -> tuple[str, str, str]:
    if isinstance(raw, dict):
        path_value = str(raw.get("path") or "").strip()
        size_value = str(raw.get("size") or raw.get("sizeMode") or "").strip()
    else:
        path_value = str(raw or "").strip()
        size_value = ""
    if not path_value:
        raise ApiError(f"第 {index} 个 RefMod 参考素材缺少路径。")
    path = Path(path_value)
    if not path.is_file():
        raise ApiError(f"找不到 RefMod 参考素材：{path_value}")
    suffix = path.suffix.lower()
    size = size_value.lower()
    if size in {"match", "max"}:
        if suffix not in UPSCALE_IMAGE_EXTENSIONS:
            raise ApiError(f"第 {index} 个参考素材不是图片，不能使用 :{size}。")
    elif size:
        if re.fullmatch(r"\d+(?:\.\d+)?mp", size):
            pass
        elif re.fullmatch(r"\d{2,5}x\d{2,5}", size):
            width, height = (int(part) for part in size.split("x", 1))
            if width < 64 or height < 64 or width > 16384 or height > 16384:
                raise ApiError(f"第 {index} 个参考素材尺寸超出范围。")
            size = f"{width}x{height}"
        else:
            raise ApiError(f"第 {index} 个参考素材尺寸格式无效。")
        if suffix in {".wav", ".mp3", ".flac", ".ogg", ".m4a"}:
            raise ApiError(f"第 {index} 个参考素材是音频，不能带尺寸修饰。")
    resolved = str(path.resolve())
    spec = resolved
    if size:
        spec += f":{size}"
    return spec, resolved, suffix

def _validate_refmod_name(name: str) -> str:
    cleaned = str(name or "").strip()
    if not REFMOD_NAME_RE.fullmatch(cleaned):
        raise ApiError("RefMod 名称只能包含字母、数字、点、下划线和短横线，且不能以符号开头。")
    return cleaned

def _parse_retention(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text:
        return ""
    if text in REFMOD_RETENTION_PRESETS:
        return text
    try:
        number = float(text)
    except ValueError as error:
        raise ApiError("RefMod 保留度必须是 0 到 1，或预设名称。") from error
    if not math.isfinite(number) or number < 0 or number > 1:
        raise ApiError("RefMod 保留度应在 0 到 1 之间。")
    return f"{number:g}"

def build_refmod_command(
    payload: dict[str, Any],
    settings: dict[str, Any],
    output_path: Path,
) -> tuple[list[str], dict[str, Any]]:
    tela = Path(settings["tela_path"])
    if not tela.is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)

    raw_refs = payload.get("refs")
    if not isinstance(raw_refs, list) or not raw_refs:
        raise ApiError("烘焙 RefMod 至少需要一个参考图片、视频或音频。")
    if len(raw_refs) > 256:
        raise ApiError("一个 RefMod 最多支持 256 个参考素材。")
    refs: list[dict[str, Any]] = []
    for index, raw in enumerate(raw_refs, 1):
        spec, resolved, suffix = _refmod_ref_spec(raw, index)
        refs.append(
            {
                "path": resolved,
                "spec": spec,
                "suffix": suffix,
            }
        )

    name = _validate_refmod_name(str(payload.get("name") or ""))
    models_dir = Path(settings["models_dir"])
    directory = refmods_directory(models_dir)
    output_path = output_path.resolve()
    if output_path.parent != directory.resolve() or output_path.suffix.lower() != ".safetensors":
        raise ApiError("RefMod 输出必须位于模型目录的 refmods 文件夹内。")
    if output_path.exists() and not bool(payload.get("overwrite")):
        raise ApiError(
            f"RefMod「{name}」已存在。请开启“覆盖同名 RefMod”、删除旧文件或换一个名称。",
            409,
        )

    label = str(payload.get("label") or "").strip()
    concept = str(payload.get("concept") or "").strip()
    description = str(payload.get("description") or "").strip()
    if len(label) > 160 or len(concept) > 40 or len(description) > 1000:
        raise ApiError("RefMod 标签、概念或描述过长。")
    retention = _parse_retention(payload.get("retention"))
    dtype = str(payload.get("dtype") or "f32").strip().lower()
    if dtype not in {"f32", "f16", "bf16"}:
        raise ApiError("RefMod dtype 仅支持 f32、f16 或 bf16。")
    mask = _resolve_file_payload(payload.get("mask"), "RefMod 遮罩")
    max_seconds = payload.get("max_seconds")
    frames = payload.get("frames")
    size = str(payload.get("size") or "").strip()

    command = [
        str(tela),
        "refmod",
        "--models",
        settings["models_dir"],
    ]
    for item in refs:
        command.extend(["--ref", item["spec"]])
    if label:
        command.extend(["--name", label])
    if concept:
        command.extend(["--concept", concept])
    if description:
        command.extend(["--description", description])
    if retention:
        command.extend(["--retention", retention])
    if mask:
        command.extend(["--mask", mask])
    if dtype != "f32":
        command.extend(["--dtype", dtype])
    if max_seconds not in (None, ""):
        try:
            max_seconds_value = float(max_seconds)
        except (TypeError, ValueError) as error:
            raise ApiError("RefMod 音频最长秒数无效。") from error
        if not math.isfinite(max_seconds_value) or max_seconds_value <= 0 or max_seconds_value > 600:
            raise ApiError("RefMod 音频最长秒数应在 0 到 600 之间。")
        command.extend(["--max-seconds", f"{max_seconds_value:g}"])
    if frames not in (None, ""):
        try:
            frames_value = int(frames)
        except (TypeError, ValueError) as error:
            raise ApiError("RefMod 视频帧数上限无效。") from error
        if frames_value < 1 or frames_value > 10000:
            raise ApiError("RefMod 视频帧数上限应在 1 到 10000 之间。")
        command.extend(["--frames", str(frames_value)])
    if size:
        if not re.fullmatch(r"\d+(?:\.\d+)?mp|\d{2,5}x\d{2,5}", size.lower()):
            raise ApiError("RefMod 烘焙尺寸格式无效，请使用 1.0mp 或 1024x1024。")
        command.extend(["--size", size.lower()])
    device = str(settings.get("device", "0"))
    if device and device != "auto":
        command.extend(["--device", device])
    command.extend(["-o", str(output_path)])

    normalized: dict[str, Any] = {
        "kind": "refmod",
        "mode": "refmod",
        "name": name,
        "label": label,
        "concept": concept,
        "description": description,
        "retention": retention,
        "dtype": dtype,
        "mask": mask,
        "refs": [item["spec"] for item in refs],
        "max_seconds": max_seconds,
        "frames": frames,
        "size": size,
        "output_file": output_path.name,
        "warnings": [],
        "prompt": "",
        "checkpoint": "",
    }
    return command, normalized
