"""Release GPU memory held by local LLM runtimes (Ollama / LM Studio).

The AI prompt assistant often shares the same GPU with Tela.  A local Ollama
or LM Studio model can keep several GB of VRAM loaded long after the prompt
was written, which forces Tela to stream more layers or fail with OOM.  This
module probes the usual local endpoints and asks them to unload their models,
either on demand (``POST /api/llm/unload``) or automatically after each AI
call when the ``ai_auto_unload`` setting is enabled.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from webui.base.net import urlopen_direct_if_local

DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"
DEFAULT_LMSTUDIO_URL = "http://127.0.0.1:1234"

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}
# Probing runs in parallel; closed loopback ports simply wait out the timeout,
# so keep it short enough for modal open and post-AI auto-unload hooks.
_PROBE_TIMEOUT = 0.45
_UNLOAD_TIMEOUT = 12.0
_CLI_TIMEOUT = 20.0
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def normalize_service_base(url: str) -> str:
    """Strip OpenAI paths such as ``/v1/chat/completions`` from a base URL."""
    text = str(url or "").strip().rstrip("/")
    changed = True
    while changed and text:
        changed = False
        for suffix in (
            "/chat/completions",
            "/v1/models",
            "/v1",
            "/api/ps",
            "/api",
            "/models",
        ):
            if text.endswith(suffix):
                text = text[: -len(suffix)].rstrip("/")
                changed = True
                break
    return text


def is_local_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlsplit(str(url or ""))
    except ValueError:
        return False
    if parsed.scheme not in {"http", "https"}:
        return False
    return (parsed.hostname or "").lower() in _LOCAL_HOSTS


def _as_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _format_bytes(value: int) -> str:
    size = float(max(0, value))
    if size <= 0:
        return "0 GB"
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024 or unit == "TB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


def _error_text(error: Exception) -> str:
    if isinstance(error, urllib.error.HTTPError):
        return f"HTTP {error.code}"
    reason = getattr(error, "reason", None)
    if reason:
        return str(reason)
    return str(error) or error.__class__.__name__


def _http_json(
    method: str,
    url: str,
    payload: dict[str, Any] | None = None,
    *,
    timeout: float = _PROBE_TIMEOUT,
) -> Any:
    data = (
        json.dumps(payload, ensure_ascii=False).encode("utf-8")
        if payload is not None
        else None
    )
    headers = {"Accept": "application/json", "User-Agent": "Tela-WebUI/1.0"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urlopen_direct_if_local(request, timeout=timeout) as response:
        raw = response.read()
    if not raw:
        return {}
    text = raw.decode("utf-8", errors="replace").strip()
    if not text:
        return {}
    try:
        return json.loads(text)
    except ValueError:
        return {}


def parse_ollama_ps(payload: Any) -> list[dict[str, Any]]:
    """Extract loaded models from Ollama's ``GET /api/ps`` response."""
    raw = payload.get("models") if isinstance(payload, dict) else None
    if not isinstance(raw, list):
        return []
    models: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("model") or "").strip()
        if not name:
            continue
        models.append(
            {
                "name": name,
                "vram_bytes": _as_int(item.get("size_vram")),
                "size_bytes": _as_int(item.get("size")),
            }
        )
    return models


def _lmstudio_entries(payload: Any) -> list[Any]:
    if isinstance(payload, list):
        return payload
    if not isinstance(payload, dict):
        return []
    for key in ("models", "data", "items"):
        raw = payload.get(key)
        if isinstance(raw, list):
            return raw
    return []


def _has_model_list(payload: Any) -> bool:
    """True for LM Studio listings, including an empty ``models`` array."""
    if isinstance(payload, list):
        return True
    if not isinstance(payload, dict):
        return False
    return any(isinstance(payload.get(key), list) for key in ("models", "data", "items"))


def parse_lmstudio_models(payload: Any) -> list[dict[str, Any]]:
    """Extract models and their loaded state from LM Studio v0/v1 listings."""
    models: list[dict[str, Any]] = []
    for item in _lmstudio_entries(payload):
        if not isinstance(item, dict):
            continue
        model_id = str(
            item.get("id")
            or item.get("key")
            or item.get("model")
            or item.get("name")
            or ""
        ).strip()
        if not model_id:
            continue
        state = str(item.get("state") or item.get("status") or "").strip().lower()
        raw_instances = (
            item.get("loaded_instances")
            or item.get("loadedInstances")
            or item.get("instances")
            or []
        )
        instance_ids: list[str] = []
        if isinstance(raw_instances, list):
            for instance in raw_instances:
                if isinstance(instance, str) and instance.strip():
                    instance_ids.append(instance.strip())
                elif isinstance(instance, dict):
                    value = str(
                        instance.get("id") or instance.get("instance_id") or ""
                    ).strip()
                    if value:
                        instance_ids.append(value)
        loaded = (
            bool(item.get("loaded"))
            or state in {"loaded", "ready", "running"}
            or bool(instance_ids)
        )
        models.append(
            {
                "id": model_id,
                "loaded": loaded,
                "state": state,
                "instance_ids": instance_ids,
                "vram_bytes": _as_int(item.get("size_bytes") or item.get("size")),
            }
        )
    return models


def probe_ollama(base: str, *, timeout: float = _PROBE_TIMEOUT) -> dict[str, Any]:
    service: dict[str, Any] = {
        "id": "ollama",
        "label": "Ollama",
        "url": base,
        "reachable": False,
        "loaded": [],
        "error": "",
    }
    try:
        payload = _http_json("GET", f"{base}/api/ps", timeout=timeout)
    except Exception as error:  # noqa: BLE001 - probe must never raise
        service["error"] = _error_text(error)
        return service
    if not isinstance(payload, dict) or not isinstance(payload.get("models"), list):
        service["error"] = "响应格式不符合 Ollama /api/ps"
        return service
    service["reachable"] = True
    service["loaded"] = parse_ollama_ps(payload)
    return service


def probe_lmstudio(
    base: str,
    *,
    timeout: float = _PROBE_TIMEOUT,
    paths: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    service: dict[str, Any] = {
        "id": "lmstudio",
        "label": "LM Studio",
        "url": base,
        "reachable": False,
        "loaded": [],
        "error": "",
        "api": "",
        "cli_available": bool(shutil.which("lms")),
    }
    last_error: Exception | None = None
    for path in paths or ("/api/v1/models", "/api/v0/models"):
        try:
            payload = _http_json("GET", f"{base}{path}", timeout=timeout)
        except Exception as error:  # noqa: BLE001 - probe must never raise
            last_error = error
            continue
        if not _has_model_list(payload):
            last_error = ValueError("响应中没有模型列表")
            continue
        models = parse_lmstudio_models(payload)
        service["reachable"] = True
        service["loaded"] = [model for model in models if model.get("loaded")]
        service["api"] = path
        return service
    service["error"] = _error_text(last_error) if last_error else "未响应"
    return service


def _probe_base(base: str, *, timeout: float = _PROBE_TIMEOUT) -> dict[str, Any] | None:
    """Identify which local runtime answers on ``base`` (all probes in parallel)."""
    with ThreadPoolExecutor(max_workers=3) as pool:
        ollama_future = pool.submit(probe_ollama, base, timeout=timeout)
        lmstudio_v1 = pool.submit(
            probe_lmstudio, base, timeout=timeout, paths=("/api/v1/models",)
        )
        lmstudio_v0 = pool.submit(
            probe_lmstudio, base, timeout=timeout, paths=("/api/v0/models",)
        )
        ollama = ollama_future.result()
        if ollama["reachable"]:
            return ollama
        for future in (lmstudio_v1, lmstudio_v0):
            candidate = future.result()
            if candidate["reachable"]:
                return candidate
    return None


def discover_services(
    settings: dict[str, Any] | None = None,
    *,
    timeout: float = _PROBE_TIMEOUT,
) -> list[dict[str, Any]]:
    """Probe the configured local AI endpoint plus Ollama/LM Studio defaults."""
    bases: list[str] = []

    def add(raw: str) -> None:
        cleaned = normalize_service_base(raw)
        if cleaned and is_local_url(cleaned) and cleaned not in bases:
            bases.append(cleaned)

    add(str((settings or {}).get("ai_base_url") or ""))
    add(DEFAULT_OLLAMA_URL)
    add(DEFAULT_LMSTUDIO_URL)

    services: list[dict[str, Any]] = []
    if bases:
        with ThreadPoolExecutor(max_workers=min(4, len(bases))) as pool:
            probed = list(
                pool.map(lambda base: _probe_base(base, timeout=timeout), bases)
            )
    else:
        probed = []
    for base, service in zip(bases, probed):
        if service is not None:
            services.append(service)
            continue
        # Keep the two well-known runtimes visible even when they are stopped,
        # so the UI can show "未运行" instead of silently hiding them.
        if base == DEFAULT_OLLAMA_URL:
            services.append(
                {
                    "id": "ollama",
                    "label": "Ollama",
                    "url": base,
                    "reachable": False,
                    "loaded": [],
                    "error": "未运行",
                }
            )
        elif base == DEFAULT_LMSTUDIO_URL:
            services.append(
                {
                    "id": "lmstudio",
                    "label": "LM Studio",
                    "url": base,
                    "reachable": False,
                    "loaded": [],
                    "error": "未运行",
                }
            )
    return services


def _unload_ollama(service: dict[str, Any], *, timeout: float) -> dict[str, Any]:
    base = str(service.get("url") or "").rstrip("/")
    result: dict[str, Any] = {
        "service": "ollama",
        "label": "Ollama",
        "url": base,
        "unloaded": [],
        "freed_bytes": 0,
        "failures": [],
        "method": "api",
    }
    for model in service.get("loaded") or []:
        name = str(model.get("name") or "").strip()
        if not name:
            continue
        try:
            _http_json(
                "POST",
                f"{base}/api/generate",
                {"model": name, "keep_alive": 0},
                timeout=timeout,
            )
        except Exception as error:  # noqa: BLE001 - report per-model failure
            result["failures"].append(f"{name}: {_error_text(error)}")
            continue
        result["unloaded"].append(name)
        result["freed_bytes"] += _as_int(model.get("vram_bytes"))
    return result


def _lmstudio_unload_requests(
    service: dict[str, Any],
    model: dict[str, Any],
) -> list[tuple[str, dict[str, Any]]]:
    base = str(service.get("url") or "").rstrip("/")
    model_id = str(model.get("id") or "").strip()
    requests: list[tuple[str, dict[str, Any]]] = []
    # LM Studio 0.4+ exposes /api/v1/models/unload (instance based); older
    # builds use the v0 namespace with a model key.  Try the documented shapes
    # in order and stop at the first one the running server accepts.
    for instance_id in model.get("instance_ids") or []:
        requests.append((f"{base}/api/v1/models/unload", {"instance_id": instance_id}))
    if model_id:
        requests.append((f"{base}/api/v1/models/unload", {"model": model_id}))
        requests.append((f"{base}/api/v0/models/unload", {"model": model_id}))
    for instance_id in model.get("instance_ids") or []:
        requests.append((f"{base}/api/v0/models/unload", {"instance_id": instance_id}))
    return requests


def _run_lms_unload_all(*, timeout: float = _CLI_TIMEOUT) -> tuple[bool, str]:
    executable = shutil.which("lms")
    if not executable:
        return False, "未找到 lms 命令"
    try:
        completed = subprocess.run(
            [executable, "unload", "--all"],
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=_NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError) as error:
        return False, str(error)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip()
        return False, detail[:300] or f"退出码 {completed.returncode}"
    return True, ""


def _remaining_lmstudio(service: dict[str, Any], *, timeout: float) -> list[str]:
    refreshed = probe_lmstudio(str(service.get("url") or ""), timeout=timeout)
    if not refreshed.get("reachable"):
        # Server stopped answering: it no longer holds any VRAM either.
        return []
    return [
        str(model.get("id"))
        for model in refreshed.get("loaded") or []
        if model.get("id")
    ]


def _unload_lmstudio(service: dict[str, Any], *, timeout: float) -> dict[str, Any]:
    initial = [model for model in service.get("loaded") or [] if model.get("id")]
    result: dict[str, Any] = {
        "service": "lmstudio",
        "label": "LM Studio",
        "url": str(service.get("url") or ""),
        "unloaded": [],
        "freed_bytes": 0,
        "failures": [],
        "method": "",
    }
    if not initial:
        return result
    methods: list[str] = []
    errors: dict[str, str] = {}
    for model in initial:
        model_id = str(model.get("id"))
        succeeded = False
        last_error = ""
        for url, payload in _lmstudio_unload_requests(service, model):
            try:
                _http_json("POST", url, payload, timeout=timeout)
            except Exception as error:  # noqa: BLE001 - try next body variant
                last_error = _error_text(error)
                continue
            succeeded = True
            break
        if succeeded:
            if "api" not in methods:
                methods.append("api")
        else:
            errors[model_id] = last_error or "接口不支持卸载"

    probe_timeout = min(timeout, _PROBE_TIMEOUT * 2)
    remaining = _remaining_lmstudio(service, timeout=probe_timeout)
    cli_error = ""
    if remaining and shutil.which("lms"):
        cli_ok, cli_error = _run_lms_unload_all(timeout=min(timeout, _CLI_TIMEOUT))
        if cli_ok:
            methods.append("cli")
        remaining = _remaining_lmstudio(service, timeout=probe_timeout)

    initial_ids = [str(model.get("id")) for model in initial]
    result["unloaded"] = [mid for mid in initial_ids if mid not in remaining]
    result["method"] = "+".join(methods)
    for model_id in remaining:
        reason = errors.get(model_id) or cli_error or "模型仍处于加载状态"
        result["failures"].append(f"{model_id}: {reason}")
    return result


def status_local_llms(
    settings: dict[str, Any] | None = None,
    *,
    timeout: float = _PROBE_TIMEOUT,
) -> dict[str, Any]:
    """Probe local LLM runtimes and report which models currently hold VRAM."""
    services = discover_services(settings, timeout=timeout)
    loaded_count = 0
    vram_bytes = 0
    public_services: list[dict[str, Any]] = []
    for service in services:
        loaded = []
        for model in service.get("loaded") or []:
            name = str(model.get("name") or model.get("id") or "").strip()
            if not name:
                continue
            vram = _as_int(model.get("vram_bytes"))
            loaded_count += 1
            vram_bytes += vram
            loaded.append({"name": name, "vram_bytes": vram})
        public_services.append(
            {
                "id": str(service.get("id") or ""),
                "label": str(service.get("label") or ""),
                "url": str(service.get("url") or ""),
                "reachable": bool(service.get("reachable")),
                "loaded": loaded,
                "error": str(service.get("error") or ""),
                "cli_available": bool(service.get("cli_available")),
            }
        )
    return {
        "ok": True,
        "reachable": any(item["reachable"] for item in public_services),
        "loaded_count": loaded_count,
        "vram_bytes": vram_bytes,
        "services": public_services,
    }


def unload_local_llms(
    settings: dict[str, Any] | None = None,
    *,
    timeout: float = _UNLOAD_TIMEOUT,
) -> dict[str, Any]:
    """Ask every reachable local runtime to unload its loaded models."""
    services = discover_services(settings)
    results: list[dict[str, Any]] = []
    for service in services:
        if not service.get("reachable") or not service.get("loaded"):
            continue
        if service.get("id") == "ollama":
            results.append(_unload_ollama(service, timeout=timeout))
        elif service.get("id") == "lmstudio":
            results.append(_unload_lmstudio(service, timeout=timeout))

    unloaded_count = sum(len(item["unloaded"]) for item in results)
    freed_bytes = sum(_as_int(item.get("freed_bytes")) for item in results)
    failures = [
        f"{item.get('label', '')} · {failure}"
        for item in results
        for failure in item.get("failures") or []
    ]

    if not results:
        ok = True
        message = "未检测到已加载模型的本地 LLM（Ollama / LM Studio）。"
    elif unloaded_count and not failures:
        ok = True
        detail = f"，约 {_format_bytes(freed_bytes)}" if freed_bytes else ""
        message = f"已释放 {unloaded_count} 个本地 LLM 模型{detail}。"
    elif unloaded_count:
        ok = False
        message = f"已释放 {unloaded_count} 个本地 LLM 模型，仍有 {len(failures)} 个未能卸载。"
    else:
        ok = False
        message = "未能卸载本地 LLM 模型：" + "；".join(failures[:3])

    return {
        "ok": ok,
        "unloaded_count": unloaded_count,
        "freed_bytes": freed_bytes,
        "message": message,
        "failures": failures,
        "results": results,
    }


def auto_unload_local_llms(
    settings: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Post-call hook: unload local LLMs when ``ai_auto_unload`` is enabled."""
    if not settings or not settings.get("ai_auto_unload"):
        return None
    try:
        return unload_local_llms(settings)
    except Exception:  # noqa: BLE001 - auto unload must never break an AI call
        return None
