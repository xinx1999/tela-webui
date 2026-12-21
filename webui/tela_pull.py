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


def list_recipes(tela_path: str) -> dict[str, Any]:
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
            for variant in comp.get("variants") or []:
                if not isinstance(variant, dict):
                    continue
                variants.append(
                    {
                        "format": str(variant.get("format") or ""),
                        "repo": str(variant.get("repo") or ""),
                        "path": str(variant.get("path") or ""),
                        "dest": str(variant.get("dest") or ""),
                        "bytes": int(variant.get("bytes") or 0),
                        "sha256": str(variant.get("sha256") or ""),
                    }
                )
            auto = comp.get("auto") if isinstance(comp.get("auto"), dict) else {}
            components.append(
                {
                    "name": str(comp.get("name") or ""),
                    "default": str(comp.get("default") or ""),
                    "auto": {str(k): str(v) for k, v in auto.items()},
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
    return {"ok": True, "path": str(path), "recipes": recipes, "status": status()}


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
        variants = comp.get("variants") or []
        by_format = {item["format"]: item for item in variants}
        fmt = quant.get(comp["name"]) or (comp.get("auto") or {}).get(arch) or comp.get("default")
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
