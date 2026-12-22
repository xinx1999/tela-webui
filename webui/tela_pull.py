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

MAX_LOG_LINES = 200

# 老板要求：模型只要 INT8 / INT4 / 约 20g 的档位，不要 40g 的 BF16 大模型。
# 40g 档对应 dit 的 bf16（约 40 GB）；INT8 的 text 编码器约 27 GB 属于保留档位。
# 这里按「格式 + 字节数」双条件识别，任何一边命中都视为超大档过滤掉。
HEAVY_FORMAT = "bf16"
HEAVY_BYTES_THRESHOLD = 32 * 1024**3  # 32 GiB 以上视为 40g 档

# 每个配方组件的用途说明，供「要下哪些模型」弹框展示。
COMPONENT_PURPOSE = {
    "dit": "主模型（DiT）：真正生成画面/视频的扩散主干，决定画质与运动。INT8 约 20 GB，INT4 约 11 GB，BF16 约 40 GB（已隐藏）。",
    "text": "文本编码器（Qwen3-VL 32B）：把提示词转成模型能理解的条件；视频配方必需的组件。",
    "vae-video": "视频 VAE：把潜空间结果解码成视频帧；画面色彩与细节由它决定。",
    "vae-audio": "音频 VAE（BigVGAN）：把潜空间结果解码成同步音频；视频配方必需。",
}

# WebUI 创作向导实际用到、但不在官方配方里的模型（用途 + 识别关键词 + 获取提示）。
# 用于在弹框中展示「项目要用哪些」，而不是凭空罗列。
PROJECT_MODELS = [
    {
        "key": "h3-image-int8",
        "name": "H3-Image 主模型（INT8）",
        "purpose": "图片创作主模型，固定 INT8；内置 6 步 PDD Euler 调度，不挂 LoRA、不切 INT4。",
        "match": ["h3_image", "h3-image"],
        "source": "Comfy-Org/MiniMax-H3-Image",
    },
    {
        "key": "h3-fl2va-int8",
        "name": "H3-FL2VA 主模型（INT8）",
        "purpose": "文生视频 / 首尾帧的 INT8 主模型；4 步 AnyFlow2 与 8 步 Turbo 配方都用。",
        "match": ["fl2va", "fl2v"],
        "source": "Comfy-Org/MiniMax-H3",
    },
    {
        "key": "h3-fl2va-int4",
        "name": "H3-FL2VA 主模型（INT4）",
        "purpose": "低显存档主模型；用 :branch 修饰 LoRA，不能挂 :fold。",
        "match": ["fl2va-int4", "fl2va_int4"],
        "source": "sfumato-ai/MiniMax-H3-INT4",
    },
    {
        "key": "h3-ref2va",
        "name": "H3-Ref2VA 主模型（INT8）",
        "purpose": "参考视频 / 视频换人主模型；配合 Pika Ref2VA 6 步 LoRA 使用。",
        "match": ["ref2va", "singularity"],
        "source": "Comfy-Org/MiniMax-H3",
    },
    {
        "key": "ideogram-int8",
        "name": "Ideogram 4.6 主模型（INT8）",
        "purpose": "CFG-free 12 步 Euler 生图 / 零掩码编辑；需 Flux.2 VAE 与 Qwen3-VL-8B。",
        "match": ["ideogram"],
        "source": "ideogram-ai/Ideogram-4.6-dev-Comfy",
    },
    {
        "key": "anyflow2-lora",
        "name": "AnyFlow2 4 步 LoRA",
        "purpose": "官方 4 步视频加速 LoRA；INT8 配 :fold，画质优先。",
        "match": ["anyflow2"],
        "source": "sfumato-ai / HuggingFace",
    },
    {
        "key": "pika-lora",
        "name": "Pika 6 步 LoRA",
        "purpose": "官方 Ref2VA 换人配方；视频换人锁定 6 步。",
        "match": ["pika"],
        "source": "Comfy-Org/MiniMax-H3",
    },
    {
        "key": "turbo-lora",
        "name": "Turbo 8 步 LoRA",
        "purpose": "8 步视频加速 LoRA；文生视频 / 首尾帧通用。",
        "match": ["turbo", "lightx2v"],
        "source": "Comfy-Org/MiniMax-H3",
    },
    {
        "key": "upscaler",
        "name": "超分模型（RelayVSR / SeedVR2）",
        "purpose": "独立超分工作台使用，不加载主模型；放大已有图片或视频。",
        "match": ["relayvsr", "seedvr2"],
        "source": "HuggingFace / ModelScope",
    },
]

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
    return target.is_file()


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
            auto = comp.get("auto") if isinstance(comp.get("auto"), dict) else {}
            components.append(
                {
                    "name": str(comp.get("name") or ""),
                    "default": str(comp.get("default") or ""),
                    "auto": {str(k): str(v) for k, v in auto.items()},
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
        local.append(
            {
                "name": candidate.name,
                "relative": relative,
                "size": size,
                "role": _local_role(relative),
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
        return "视频 VAE"
    if "loras" in lowered:
        return "LoRA"
    if "diffusion_models" in lowered or lowered.startswith("dit/"):
        return "主模型"
    return "其他"


def project_model_status(local: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """标注项目用到的模型在本地是否已出现（按文件名关键词判断）。"""
    names = [str(item.get("name") or "").lower() for item in local]
    result: list[dict[str, Any]] = []
    for entry in PROJECT_MODELS:
        matched = [
            name for name in names
            if any(str(keyword).lower() in name for keyword in entry["match"])
        ]
        result.append(
            {
                "key": entry["key"],
                "name": entry["name"],
                "purpose": entry["purpose"],
                "source": entry["source"],
                "installed": bool(matched),
                "local_names": matched[:3],
            }
        )
    return result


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
        fmt = quant.get(comp["name"]) or (comp.get("auto") or {}).get(arch) or comp.get("default")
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
