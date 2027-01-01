"""Run `tela pull <recipe>` model downloads as a background task.

`tela pull` reads `presets/recipes.json` next to the Tela binary, verifies every
downloaded file against the upstream SHA-256 and supports `--gpu auto` to pick
the architecture-specific quant pack.  This module only orchestrates the
subprocess and reports progress by watching the destination files.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from webui.engine.tela_pull_catalog import (  # noqa: F401 - re-exported for callers/tests
    COMPONENT_PURPOSE,
    EXTRA_FILE_REQUIREMENTS,
    PROJECT_FILE_REQUIREMENTS,
    PROJECT_MODELS,
)

try:
    from webui.models.model_files import read_safetensors_header
except ImportError:
    from models.model_files import read_safetensors_header

MAX_LOG_LINES = 200

# 老板要求：模型只要 INT8 / INT4 / 约 20g 的档位，不要 40g 的 BF16 大模型。
# 40g 档对应 dit 的 bf16（约 40 GB）；INT8 的 text 编码器约 27 GB 属于保留档位。
# 这里按「格式 + 字节数」双条件识别，任何一边命中都视为超大档过滤掉。
HEAVY_FORMAT = "bf16"
HEAVY_BYTES_THRESHOLD = 32 * 1024**3  # 32 GiB 以上视为 40g 档


_lock = threading.RLock()
_state: dict[str, Any] = {
    "status": "idle",
    "recipe": "",
    "gpu": "",
    "percent": 0.0,
    "downloaded": 0,
    "total": 0,
    "message": "",
    "error": "",
    "log": [],
}
_process: subprocess.Popen | None = None
_cancel = False


def status() -> dict[str, Any]:
    with _lock:
        value = dict(_state)
        value["log"] = list(_state.get("log") or [])
        return value


def recipes_path(tela_path: str) -> Path | None:
    candidates: list[Path] = []
    env = os.environ.get("TELA_RECIPES", "").strip()
    if env:
        candidates.append(Path(env))
    if tela_path:
        exe = Path(tela_path)
        candidates.append(exe.resolve().parent.parent / "presets" / "recipes.json")
        candidates.append(exe.resolve().parent / "presets" / "recipes.json")
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return None


def is_heavy_variant(variant: dict[str, Any]) -> bool:
    """40g 档判定：BF16 格式或体积超过阈值，按老板要求不展示、不下载。"""
    if str(variant.get("format") or "").strip().lower() == HEAVY_FORMAT:
        return True
    try:
        return int(variant.get("bytes") or 0) > HEAVY_BYTES_THRESHOLD
    except (TypeError, ValueError):
        return False


def is_model_file_intact(path: Path, expected_bytes: int = 0) -> bool:
    """确认文件不是半下载/截断的 .safetensors。"""
    try:
        size = path.stat().st_size
    except OSError:
        return False
    if size < 16:
        return False
    if expected_bytes > 0 and size != expected_bytes:
        return False
    return bool(read_safetensors_header(path).get("valid"))


def _variant_installed(models_dir: str, variant: dict[str, Any]) -> bool:
    dest = str(variant.get("dest") or "").strip()
    if not models_dir or not dest:
        return False
    try:
        target = (Path(models_dir) / dest).resolve()
        root = Path(models_dir).resolve()
    except OSError:
        return False
    if root != target and root not in target.parents:
        return False  # 配方 dest 越界时不认作已安装
    if not target.is_file():
        return False
    try:
        expected = int(variant.get("bytes") or 0)
    except (TypeError, ValueError):
        expected = 0
    return is_model_file_intact(target, expected)


def list_recipes(tela_path: str, models_dir: str = "") -> dict[str, Any]:
    path = recipes_path(tela_path)
    if not path:
        return {
            "ok": False,
            "error": "找不到 Tela 的 recipes.json（应在 tela.exe 旁的 presets/ 目录）。",
            "recipes": [],
        }
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        return {"ok": False, "error": f"读取 recipes.json 失败：{error}", "recipes": []}
    raw_recipes = doc.get("recipes") if isinstance(doc, dict) else None
    if not isinstance(raw_recipes, dict) or not raw_recipes:
        return {"ok": False, "error": "recipes.json 里没有可用配方。", "recipes": []}
    recipes: list[dict[str, Any]] = []
    for name, raw in raw_recipes.items():
        if not isinstance(raw, dict):
            continue
        components: list[dict[str, Any]] = []
        for comp in raw.get("components") or []:
            if not isinstance(comp, dict):
                continue
            variants: list[dict[str, Any]] = []
            hidden_formats: list[str] = []
            for variant in comp.get("variants") or []:
                if not isinstance(variant, dict):
                    continue
                if is_heavy_variant(variant):
                    hidden_formats.append(str(variant.get("format") or ""))
                    continue
                variants.append(
                    {
                        "format": str(variant.get("format") or ""),
                        "repo": str(variant.get("repo") or ""),
                        "path": str(variant.get("path") or ""),
                        "dest": str(variant.get("dest") or ""),
                        "bytes": int(variant.get("bytes") or 0),
                        "sha256": str(variant.get("sha256") or ""),
                        "installed": _variant_installed(models_dir, variant),
                    }
                )
            effective_auto = _effective_auto(comp)
            components.append(
                {
                    "name": str(comp.get("name") or ""),
                    "default": str(comp.get("default") or ""),
                    "auto": effective_auto,
                    "purpose": COMPONENT_PURPOSE.get(str(comp.get("name") or ""), ""),
                    "hidden_formats": hidden_formats,
                    "variants": variants,
                }
            )
        license_info = raw.get("license") if isinstance(raw.get("license"), dict) else {}
        recipes.append(
            {
                "name": str(name),
                "description": str(raw.get("description") or ""),
                "license": {
                    "name": str(license_info.get("name") or ""),
                    "url": str(license_info.get("url") or ""),
                },
                "components": components,
            }
        )
    return {
        "ok": True,
        "path": str(path),
        "recipes": recipes,
        "models_dir": models_dir,
        "status": status(),
    }


def scan_local_models(models_dir: str) -> list[dict[str, Any]]:
    """列出模型根目录里已下载的文件，供弹框展示「本地有哪些」。"""
    if not models_dir:
        return []
    root: Path
    try:
        root = Path(models_dir).resolve()
    except OSError:
        return []
    if not root.is_dir():
        return []
    local: list[dict[str, Any]] = []
    try:
        candidates = sorted(root.rglob("*"), key=lambda item: str(item).lower())
    except OSError:
        return []
    for candidate in candidates:
        try:
            if not candidate.is_file() or candidate.suffix.lower() != ".safetensors":
                continue
            relative = candidate.relative_to(root).as_posix()
            size = candidate.stat().st_size
        except (OSError, ValueError):
            continue
        if ".part" in candidate.name:
            continue
        header = read_safetensors_header(candidate)
        local.append(
            {
                "name": candidate.name,
                "relative": relative,
                "size": size,
                "role": _local_role(relative),
                "valid": bool(header.get("valid")),
                "reason": str(header.get("reason") or ""),
            }
        )
    return local


def _local_role(relative: str) -> str:
    lowered = relative.lower()
    if "text_encoders" in lowered or "qwen" in lowered:
        return "文本编码器"
    if "vae" in lowered and "audio" in lowered:
        return "音频 VAE"
    if "vae" in lowered:
        return "图像 / 视频 VAE"
    if "loras" in lowered:
        return "LoRA"
    if "upscale_models" in lowered or "video_upscale_models" in lowered:
        return "超分模型"
    if "diffusion_models" in lowered or lowered.startswith("dit/"):
        return "主模型"
    return "其他"


def _entry_matches(item: dict[str, Any], entry: dict[str, Any]) -> bool:
    relative = str(item.get("relative") or item.get("name") or "").replace("\\", "/")
    parts = relative.split("/")
    dirs = entry.get("dirs") or ()
    if dirs and not any(part in dirs for part in parts[:-1]):
        return False
    name = str(item.get("name") or "").lower()
    patterns = entry.get("match") or ()
    if not any(re.search(pattern, name, re.IGNORECASE) for pattern in patterns):
        return False
    excludes = entry.get("exclude") or ()
    if any(re.search(pattern, name, re.IGNORECASE) for pattern in excludes):
        return False
    return True


def project_model_status(local: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按目录 + 文件名正则 + 完整性标注项目依赖，避免主模型 / LoRA / 精度互相误判。"""
    result: list[dict[str, Any]] = []
    for entry in PROJECT_MODELS:
        valid_names: list[str] = []
        incomplete_names: list[str] = []
        for item in local:
            if not _entry_matches(item, entry):
                continue
            target = incomplete_names if item.get("valid") is False else valid_names
            target.append(str(item.get("name") or ""))
        companions = entry.get("companions") or ()
        missing_companions: list[str] = []
        if companions and valid_names:
            for companion in companions:
                requires = companion.get("requires") or ""
                if requires and not any(re.search(requires, name, re.IGNORECASE) for name in valid_names):
                    continue
                c_dirs = companion.get("dirs") or ()
                c_patterns = companion.get("match") or ()
                found = any(
                    any(part in c_dirs for part in str(it.get("relative") or "").replace("\\", "/").split("/")[:-1])
                    and any(re.search(p, str(it.get("name") or ""), re.IGNORECASE) for p in c_patterns)
                    and it.get("valid") is not False
                    for it in local
                )
                if not found:
                    missing_companions.append(str(companion.get("label") or ""))
        result.append(
            {
                "key": entry["key"],
                "group": entry.get("group", ""),
                "name": entry["name"],
                "purpose": entry["purpose"],
                "source": entry["source"],
                "installed": bool(valid_names),
                "incomplete": bool(incomplete_names),
                "local_names": valid_names[:3],
                "incomplete_names": incomplete_names[:3],
                "missing_companions": missing_companions,
            }
        )
    return result


ACTIVE_DOWNLOAD_STATES = {"queued", "downloading", "verifying"}


def _installed_by_size_and_header(path: Path, expected: int) -> bool:
    try:
        size = path.stat().st_size
    except OSError:
        return False
    if size != expected:
        return False
    return bool(read_safetensors_header(path).get("valid"))


def required_files_status(settings: dict[str, Any], downloads_mgr: Any = None) -> dict[str, Any]:
    """单页清单状态：必需清单 + 可选扩展清单 + 本地未收录文件，各自带已安装/下载状态。"""
    models_dir_raw = str(settings.get("models_dir") or "").strip()
    models_dir = Path(models_dir_raw) if models_dir_raw else None
    endpoint = str(settings.get("hf_endpoint") or "").strip().rstrip("/")
    base = endpoint or "https://huggingface.co"

    jobs_by_target: dict[str, list[dict[str, Any]]] = {}
    if downloads_mgr is not None:
        for job in downloads_mgr.list().get("downloads", []):
            key = str(job.get("target_path") or "").lower()
            jobs_by_target.setdefault(key, []).append(job)

    items = _catalog_status_items(PROJECT_FILE_REQUIREMENTS, models_dir, base, jobs_by_target)
    optional = _catalog_status_items(EXTRA_FILE_REQUIREMENTS, models_dir, base, jobs_by_target)
    installed_count = sum(1 for item in items if item["installed"])
    remaining_bytes = sum(item["size"] for item in items if not item["installed"])
    catalog_paths = _catalog_relative_paths()
    extra = list_extra_models(models_dir_raw, catalog_paths) if models_dir_raw else []
    optional_installed = sum(1 for item in optional if item["installed"])
    return {
        "ok": True,
        "models_dir": models_dir_raw,
        "hf_endpoint": endpoint,
        "items": items,
        "total": len(items),
        "installed": installed_count,
        "remaining_bytes": remaining_bytes,
        "optional": optional,
        "optional_total": len(optional),
        "optional_installed": optional_installed,
        "extra": extra,
        "extra_bytes": sum(int(item.get("size") or 0) for item in extra),
        "extra_deletable_count": sum(1 for item in extra if item.get("deletable")),
    }


def _catalog_status_items(
    catalog: list[dict[str, Any]],
    models_dir: Path | None,
    base: str,
    jobs_by_target: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for entry in catalog:
        target = (models_dir / entry["dest"]) if models_dir else Path(entry["dest"])
        target_key = str(target.resolve() if target.exists() else target).lower()
        installed = _installed_by_size_and_header(target, entry["size"]) if models_dir else False
        if not installed and models_dir:
            for alt in entry.get("alt_paths") or ():
                alt_target = models_dir / alt
                if _installed_by_size_and_header(alt_target, entry["size"]):
                    installed = True
                    break

        job_list = jobs_by_target.get(target_key, [])
        job = next((j for j in job_list if j.get("status") in ACTIVE_DOWNLOAD_STATES), None)
        if job is None and job_list:
            job = job_list[0]  # 已按 created_at 倒序

        if installed:
            state = "installed"
        elif job and job.get("status") in ACTIVE_DOWNLOAD_STATES:
            state = job["status"]
        elif job and job.get("status") == "failed":
            state = "failed"
        elif job and job.get("status") == "canceled":
            state = "canceled"
        else:
            state = "not_installed"

        public_job = None
        if job and state != "installed":
            public_job = {
                "id": job.get("id"),
                "status": job.get("status"),
                "progress": job.get("progress", 0),
                "bytes_received": job.get("bytes_received", 0),
                "total_bytes": job.get("total_bytes") or entry["size"],
                "speed_bps": job.get("speed_bps", 0),
                "eta_s": job.get("eta_s", 0),
                "error": job.get("error", ""),
            }

        items.append(
            {
                "key": entry["key"],
                "group": entry["group"],
                "name": entry["name"],
                "purpose": entry["purpose"],
                "category": entry["category"],
                "filename": Path(entry["dest"]).name,
                "relative": entry["dest"],
                "target_dir": str((models_dir / entry["dest"]).parent) if models_dir else "",
                "target_path": str(models_dir / entry["dest"]) if models_dir else "",
                "size": entry["size"],
                "sha256": str(entry.get("sha256") or ""),
                "url": f"{base}/{entry['repo']}/resolve/main/{entry['repo_path']}",
                "page_url": f"{base}/{entry['repo']}/blob/main/{entry['repo_path']}",
                "installed": installed,
                "state": state,
                "job": public_job,
            }
        )

    return items


def _required_relative_paths() -> set[str]:
    paths: set[str] = set()
    for entry in PROJECT_FILE_REQUIREMENTS:
        paths.add(str(entry["dest"]).replace("\\", "/").lower())
        for alt in entry.get("alt_paths") or ():
            paths.add(str(alt).replace("\\", "/").lower())
    return paths


def _catalog_relative_paths() -> set[str]:
    paths: set[str] = set(_required_relative_paths())
    for entry in EXTRA_FILE_REQUIREMENTS:
        paths.add(str(entry["dest"]).replace("\\", "/").lower())
        for alt in entry.get("alt_paths") or ():
            paths.add(str(alt).replace("\\", "/").lower())
    return paths


# Tela 与 WebUI 实际会扫描或按名称检索的标准模型子目录。
_STANDARD_MODEL_DIRS = {
    "loras", "diffusion_models", "checkpoints", "dit", "unet",
    "text_encoders", "text_encoder", "clip", "vae", "upscale_models",
    "video_upscale_models", "upscalers", "model_patches", "refmods",
    "plato_keys", "dials", "vae_approx", "latent_upscale_models",
}


def classify_extra_item(item: dict[str, Any]) -> dict[str, Any]:
    """标注一个清单外文件的用途与是否可安全删除（deletable）。

    默认保护所有位于标准模型目录的文件：它们可能被功能开关、LoRA 列表或引擎查找使用，
    只有损坏文件或明确不在任何标准模型目录中的孤立文件才允许删除。
    """
    rel = str(item.get("relative") or "").replace("\\", "/")
    low = rel.lower()
    name = Path(low).name
    parts = low.split("/")
    top_dir = parts[0] if len(parts) > 1 else ""
    deletable = False
    usage = ""
    note = "位于标准模型目录，可能被引擎或界面功能加载，默认保护。"

    if item.get("valid") is False and top_dir not in _STANDARD_MODEL_DIRS:
        deletable = True
        usage = "位于非标准目录的损坏/残缺文件，引擎无法正常加载。"
        note = "不在标准模型检索目录中，且文件头校验失败，未被项目使用，可移入回收站清理。"
    elif top_dir in {"refmods", "plato_keys", "dials", "model_patches", "latent_upscale_models"}:
        usage_map = {
            "refmods": "角色 RefMod 烘焙资产（视频换人 / 短剧按名引用）",
            "plato_keys": "Plato 投影密钥（非 32B 文本编码器经 --plato-key 调用）",
            "dials": "方向调节向量（高级参数 --dial 调用）",
            "model_patches": "ControlNet / 模型补丁（局部编辑高级参数可选）",
            "latent_upscale_models": "潜空间超分模型（高级参数 latent-upscaler 可选）",
        }
        usage = usage_map[top_dir]
    elif top_dir == "vae_approx" or "taeh3" in name:
        usage = "实时预览解码器（Tela 采样 HUD 预览使用）"
    elif top_dir == "loras":
        if "codecopsd" in name:
            usage = "CodecOPSD 参考编码专用 LoRA（refTokens=codec 时后端自动挂载）"
        elif "dwd_adapter" in name or "dwd-adapter" in name:
            usage = "pi-H3 DWD 适配器（高级参数「pi-H3 DWD 适配器」开关检索调用）"
        elif "pika" in name:
            usage = "Pika 系列 LoRA（6 步 Pika 预设 / 视频换人配方匹配）"
        elif "turbo" in name and ("step" in name or "anyflow" in name):
            usage = "Turbo 加速 LoRA（4/8 步快捷预设按文件名匹配）"
        elif "anyflow2" in name:
            usage = "AnyFlow2 加速 LoRA（4 步 AnyFlow2 预设匹配）"
        else:
            usage = "LoRA 权重（可在创作台「LoRA 挂载列表」勾选挂载）"
    elif top_dir == "vae":
        usage = "VAE 权重（引擎自动匹配或高级参数视频 / 图像 / 音频 VAE 下拉可选）"
    elif top_dir in {"text_encoders", "text_encoder", "clip"}:
        usage = "文本编码器（模型页「文本编码器」下拉或引擎自动匹配可选）"
    elif top_dir in {"upscale_models", "video_upscale_models", "upscalers"} or "relayvsr" in name or "seedvr2" in name:
        usage = "超分模型权重（独立超分或两阶段超分可选）"
    elif top_dir in {"diffusion_models", "checkpoints", "dit", "unet"}:
        usage = "DiT 主模型（模型页主模型下拉或引擎按精度 / 预设匹配可用，如官方 INT8 回退）"
    else:
        # 既不在标准模型目录，也不是已知权重家族：属于引擎与界面都不检索的孤立目录。
        if top_dir:
            deletable = True
            usage = f"位于非标准目录（{top_dir}/）的孤立文件。"
            note = "Tela 与 WebUI 的模型扫描均不检索该目录，未被项目引用，可移入回收站清理。"
        else:
            usage = "位于模型根目录的散置文件（根目录可能被引擎兜底检索，默认保护）。"
    if item.get("valid") is False and not deletable:
        note = "文件不完整或损坏，但所在目录属于模型标准目录，不在这里删除；建议用清单中对应行的下载功能覆盖修复，或手动处理。"

    enriched = dict(item)
    enriched.update({"deletable": deletable, "usage": usage, "note": note})
    return enriched


def list_extra_models(models_dir_raw: str, exclude_paths: set[str] | None = None) -> list[dict[str, Any]]:
    """不在必需与可选清单里的本地权重文件（附用途与可删性标注）。"""
    excluded = exclude_paths if exclude_paths is not None else _required_relative_paths()
    items = [
        classify_extra_item(item)
        for item in scan_local_models(models_dir_raw)
        if str(item.get("relative") or "").lower() not in excluded
    ]
    # 可删除项排在前面，方便清理；受保护项按用途分组顺序展示。
    items.sort(key=lambda item: (not item["deletable"], item["relative"].lower()))
    return items


def move_to_trash(path: Path) -> None:
    """Windows 下优先移入回收站（可恢复）；其他平台直接删除。"""
    if os.name != "nt":
        path.unlink()
        return
    import ctypes
    from ctypes import wintypes

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", wintypes.USHORT),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    p_from = str(path) + "\0\0"
    op = SHFILEOPSTRUCTW(
        None,
        0x0003,  # FO_DELETE
        p_from,
        None,
        0x0040 | 0x0010 | 0x0004 | 0x0400,  # ALLOWUNDO | NOCONFIRMATION | SILENT | NOERRORUI
        False,
        None,
        None,
    )
    result = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if result != 0 or op.fAnyOperationsAborted or path.exists():
        raise ValueError(f"移入回收站失败（错误码 {result}），文件未被删除。")


def delete_extra_model(models_dir_raw: str, relative: str) -> dict[str, Any]:
    """删除必需清单之外的一个模型文件；路径与类型均做白名单校验。"""
    root = Path(models_dir_raw).resolve()
    if not relative or ".." in Path(relative).parts:
        raise ValueError("无效的模型路径。")
    target = (root / relative).resolve()
    if target == root or root not in target.parents:
        raise ValueError("不允许访问模型目录以外的文件。")
    if not target.is_file():
        raise ValueError(f"文件不存在：{target.name}")
    if target.suffix.lower() not in {".safetensors", ".pth", ".pt", ".gguf"}:
        raise ValueError("只能删除模型权重文件。")
    rel_normalized = target.relative_to(root).as_posix().lower()
    if rel_normalized in _catalog_relative_paths():
        raise ValueError(f"「{target.name}」属于项目模型清单文件，不允许在此处删除。")
    if target.name.startswith(".") or target.name.endswith(".part"):
        raise ValueError("不能删除下载中的临时文件。")
    cls = classify_extra_item({"relative": rel_normalized, "valid": is_model_file_intact(target)})
    if not cls["deletable"]:
        raise ValueError(f"「{target.name}」受保护不可在此处删除：{cls['usage']}")
    size = target.stat().st_size
    move_to_trash(target)
    return {"deleted": target.name, "relative": rel_normalized, "size": size}


def arch_class(cc: int) -> str:
    """Map a compute capability (e.g. 89) to the recipe's arch class name."""
    value = int(cc or 0)
    if value in (120, 121):
        return "blackwell"
    if value == 89:
        return "ada"
    if value == 86:
        return "ampere"
    if value == 75:
        return "turing"
    return ""


def _effective_auto(comp: dict[str, Any]) -> dict[str, str]:
    """补齐 Blackwell 的自动档位（沿用 ada/ampere 的低显存量化包）。"""
    auto = comp.get("auto") if isinstance(comp.get("auto"), dict) else {}
    effective = {str(k): str(v) for k, v in auto.items()}
    if "blackwell" not in effective:
        for fallback in ("ada", "ampere"):
            if fallback in effective:
                effective["blackwell"] = effective[fallback]
                break
    return effective


def plan_pull(
    recipe: dict[str, Any],
    gpu_mode: str = "auto",
    cc: int = 0,
    quant: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    """Return the variants `tela pull` would fetch for this recipe/arch."""
    quant = quant or {}
    arch = arch_class(cc) if gpu_mode == "auto" else ""
    plan: list[dict[str, Any]] = []
    for comp in recipe.get("components") or []:
        # 40g 档不参与下载计划；即使配方 auto/default 指向它也要回落到最小可用档。
        variants = [item for item in (comp.get("variants") or []) if not is_heavy_variant(item)]
        by_format = {item["format"]: item for item in variants}
        fmt = quant.get(comp["name"]) or _effective_auto(comp).get(arch) or comp.get("default")
        if is_heavy_variant({"format": fmt}):
            fmt = ""
        variant = by_format.get(fmt) or (variants[0] if variants else None)
        if not variant:
            continue
        plan.append(
            {
                "component": comp["name"],
                "format": variant["format"],
                "dest": variant["dest"],
                "bytes": variant["bytes"],
            }
        )
    return plan


def _downloaded_bytes(models_dir: Path, plan: list[dict[str, Any]]) -> int:
    total = 0
    for item in plan:
        dest = models_dir / item["dest"]
        for candidate in (dest, dest.with_name(dest.name + ".part")):
            try:
                if candidate.is_file():
                    total += candidate.stat().st_size
                    break
            except OSError:
                continue
    return total


def _append_log(text: str) -> None:
    with _lock:
        log = _state.setdefault("log", [])
        log.append(text)
        del log[:-MAX_LOG_LINES]
        _state["message"] = text


def start_pull(
    payload: dict[str, Any],
    tela_path: str,
    models_dir: str,
    env: dict[str, str] | None = None,
    cc: int = 0,
) -> dict[str, Any]:
    """Start `tela pull <recipe>` in a background thread."""
    global _process, _cancel
    with _lock:
        if _state.get("status") == "running":
            raise RuntimeError("已有配方下载任务正在进行。")
    recipe_name = str(payload.get("recipe") or "").strip()
    gpu = str(payload.get("gpu") or "auto").strip().lower()
    if gpu not in {"auto", "off"} and not re.fullmatch(r"sm_\d+", gpu):
        raise RuntimeError("--gpu 只能是 auto、off 或 sm_<n>（例如 sm_89）。")
    listing = list_recipes(tela_path)
    if not listing.get("ok"):
        raise RuntimeError(listing.get("error") or "无法读取 recipes.json。")
    recipe = next((item for item in listing["recipes"] if item["name"] == recipe_name), None)
    if not recipe:
        raise RuntimeError(f"未知配方：{recipe_name}")
    raw_quant = payload.get("quant") if isinstance(payload.get("quant"), dict) else {}
    quant = {str(k): str(v) for k, v in raw_quant.items() if str(v).strip()}
    # 拒绝通过 quant 参数指定 40g 档，保持与弹框过滤一致。
    for component, fmt in quant.items():
        if str(fmt).strip().lower() == HEAVY_FORMAT:
            raise RuntimeError(f"组件 {component} 的 {HEAVY_FORMAT} 属于 40g 档，按配置不允许下载。")
    plan = plan_pull(recipe, gpu, cc, quant)
    total = sum(item["bytes"] for item in plan)
    if not tela_path or not Path(tela_path).is_file():
        raise RuntimeError("找不到 Tela 可执行文件，无法运行 tela pull。")
    if not models_dir:
        raise RuntimeError("请先在设置中配置模型根目录。")
    command = [str(tela_path), "pull", recipe_name, "--models", str(models_dir), "--yes"]
    if gpu:
        command.extend(["--gpu", gpu])
    for component, fmt in quant.items():
        command.extend(["--quant", f"{component}={fmt}"])
    with _lock:
        _cancel = False
        _process = None
        _state.update(
            status="running",
            recipe=recipe_name,
            gpu=gpu,
            percent=0.0,
            downloaded=0,
            total=total,
            message="正在启动 tela pull…",
            error="",
            log=[],
        )
    thread = threading.Thread(
        target=_run,
        args=(command, plan, total, Path(models_dir), dict(env or {})),
        name="tela-pull",
        daemon=True,
    )
    thread.start()
    return status()


def cancel() -> dict[str, Any]:
    global _cancel
    with _lock:
        if _state.get("status") != "running":
            raise RuntimeError("当前没有进行中的配方下载。")
        _cancel = True
        process = _process
    if process is not None and process.poll() is None:
        try:
            process.terminate()
        except OSError:
            pass
    return status()


def _run(
    command: list[str],
    plan: list[dict[str, Any]],
    total: int,
    models_dir: Path,
    env: dict[str, str],
) -> None:
    global _process, _cancel
    process: subprocess.Popen | None = None
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env or None,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        with _lock:
            _process = process

        def reader() -> None:
            try:
                assert process is not None and process.stdout is not None
                for line in process.stdout:
                    text = line.strip()
                    if text:
                        _append_log(text)
            except Exception:
                pass

        reader_thread = threading.Thread(target=reader, name="tela-pull-reader", daemon=True)
        reader_thread.start()
        while process.poll() is None:
            if _cancel:
                break
            got = _downloaded_bytes(models_dir, plan)
            percent = min(99.0, got / total * 100.0) if total else 0.0
            with _lock:
                _state.update(downloaded=got, percent=round(percent, 1))
            time.sleep(0.4)
        if _cancel and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass
        try:
            code = process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            code = process.wait(timeout=5)
        reader_thread.join(timeout=2)
        if _cancel:
            with _lock:
                _state.update(status="idle", message="已取消配方下载。", error="")
        elif code == 0:
            with _lock:
                _state.update(
                    status="done",
                    percent=100.0,
                    downloaded=total or _downloaded_bytes(models_dir, plan),
                    message="配方下载完成。",
                    error="",
                )
        else:
            with _lock:
                log = _state.get("log") or []
                tail = str(log[-1]) if log else ""
                message = f"tela pull 退出码 {code}。"
                if tail:
                    message += f" {tail}"
                _state.update(status="error", error=message)
    except Exception as error:  # noqa: BLE001 - surface the failure to the UI
        with _lock:
            _state.update(status="error", error=str(error))
    finally:
        with _lock:
            _process = None
            _cancel = False
