"""Manage an optional persistent `tela serve` process.

The WebUI keeps using `tela render` for its full-featured wizard.  This module
adds a *separate* long-lived Tela HTTP server that external OpenAI-compatible
clients can reuse (warm DiT weights, codecs and KV prefix cache).  The WebUI
exposes start/stop/health/metrics/free controls and a narrowly scoped API
reverse proxy so clients only ever talk to the local WebUI origin.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .core import ApiError, DATA_DIR, shutil_which

SERVE_LOG = DATA_DIR / "serve.log"
LISTEN_RE = re.compile(r"^(\[[^\]]+\]|[^:]+):(\d{1,5})$")
ALLOWED_PROXY_PREFIXES = (
    "/v1/",
    "/health",
    "/livez",
    "/readyz",
    "/metrics",
    "/free",
)
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}


def parse_listen(value: str) -> tuple[str, int]:
    """Validate a ``host:port`` listen spec and return (host, port)."""
    match = LISTEN_RE.match(str(value or "").strip())
    if not match:
        raise ApiError("监听地址格式应为 127.0.0.1:8765。")
    host = match.group(1).strip()
    port = int(match.group(2))
    if not host or port < 1 or port > 65535:
        raise ApiError("监听端口应在 1 到 65535 之间。")
    return host, port


def build_serve_command(settings: dict[str, Any], listen: str) -> list[str]:
    """Build the `tela serve` argv from WebUI settings (no shell involved)."""
    tela = str(settings.get("tela_path") or "")
    if not tela or not Path(tela).is_file():
        raise ApiError("找不到 Tela 可执行文件，请先在“模型路径”中配置。", 409)
    command = [tela, "serve"]
    # 「本地模型用于常驻」开关：开启时显式把本地模型目录交给 serve；
    # 关闭时不传 --models，让引擎使用自己的默认位置。
    if settings.get("serve_use_local_models", True):
        command.extend(["--models", str(settings.get("models_dir") or "")])
    command.extend(["--listen", listen])
    if settings.get("serve_start_free"):
        command.append("--start-free")
    try:
        idle = int(settings.get("serve_idle_unload_seconds") or 0)
    except (TypeError, ValueError) as error:
        raise ApiError("空闲卸载秒数必须是整数。") from error
    if idle < 0 or idle > 31536000:
        raise ApiError("空闲卸载秒数应在 0 到 31536000 之间。")
    if idle:
        command.extend(["--idle-unload-seconds", str(idle)])
    if settings.get("serve_allow_local_paths"):
        command.append("--allow-local-paths")
    api_key = str(settings.get("serve_api_key") or "").strip()
    if api_key:
        command.extend(["--api-key", api_key])
    cors = str(settings.get("serve_cors_origin") or "").strip()
    if cors:
        command.extend(["--cors-origin", cors])
    device = str(settings.get("device") or "").strip()
    if device and device != "auto":
        command.extend(["--device", device])
    for flag, key in (("--vram-budget", "vram_budget"), ("--ram-budget", "ram_budget")):
        value = str(settings.get(key) or "").strip()
        if value and value.lower() != "auto":
            command.extend([flag, value])
    return command


class ServeManager:
    """Own the `tela serve` child process and its HTTP status surface."""

    def __init__(self, settings: Any, log_path: Path = SERVE_LOG) -> None:
        self.settings = settings
        self.log_path = Path(log_path)
        self._lock = threading.RLock()
        self._process: subprocess.Popen[str] | None = None
        self._listen = ""
        self._last_error = ""

    def _snapshot(self) -> dict[str, Any]:
        store = self.settings
        if hasattr(store, "snapshot"):
            return dict(store.snapshot())
        return dict(store or {})

    def _base_url(self) -> str:
        host, port = parse_listen(self._listen)
        return f"http://{host}:{port}"

    def command(self) -> list[str]:
        snapshot = self._snapshot()
        listen = str(snapshot.get("serve_listen") or "127.0.0.1:8765").strip()
        host, _ = parse_listen(listen)
        if host not in _LOOPBACK_HOSTS and not str(snapshot.get("serve_api_key") or "").strip():
            raise ApiError("监听非本机地址时必须设置 API Key，避免未授权访问。")
        return build_serve_command(snapshot, listen)

    def start(self) -> dict[str, Any]:
        with self._lock:
            if self._process is not None and self._process.poll() is None:
                return self.status()
            command = self.command()
            self._listen = str(self._snapshot().get("serve_listen") or "127.0.0.1:8765").strip()
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                handle = self.log_path.open("a", encoding="utf-8", errors="replace")
                self._process = subprocess.Popen(
                    command,
                    stdout=handle,
                    stderr=subprocess.STDOUT,
                    stdin=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
                handle.close()
            except (OSError, subprocess.SubprocessError) as error:
                self._last_error = f"启动 tela serve 失败：{error}"
                raise ApiError(self._last_error, 409) from error
            self._last_error = ""
            return self.status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            process = self._process
            if process is None:
                return self.status()
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=8)
            self._process = None
            self._listen = ""
            return self.status()

    def _request(
        self,
        path: str,
        method: str = "GET",
        body: bytes | None = None,
        content_type: str = "",
        timeout: float = 8.0,
    ) -> tuple[int, bytes, str]:
        if not self._listen:
            raise ApiError("tela serve 尚未启动。", 409)
        with self._lock:
            process = self._process
        if process is None or process.poll() is not None:
            raise ApiError("tela serve 进程已退出，请重新启动。", 409)
        url = self._base_url() + path
        headers: dict[str, str] = {}
        if body is not None:
            headers["Content-Type"] = content_type or "application/json"
        api_key = str(self._snapshot().get("serve_api_key") or "").strip()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        request = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, response.read(), response.headers.get("Content-Type", "")
        except urllib.error.HTTPError as error:
            return error.code, error.read(), error.headers.get("Content-Type", "")
        except (urllib.error.URLError, OSError, TimeoutError) as error:
            raise ApiError(f"请求 tela serve 失败：{error}", 502) from error

    def status(self) -> dict[str, Any]:
        with self._lock:
            process = self._process
            alive = process is not None and process.poll() is None
            listen = self._listen
            error = self._last_error
            pid = process.pid if process is not None else 0
        result: dict[str, Any] = {
            "running": alive,
            "pid": pid,
            "listen": listen,
            "error": error,
            "log": str(self.log_path),
            "health": None,
            "metrics": "",
        }
        if alive:
            try:
                status, body, _ = self._request("/health", timeout=2.0)
                result["health"] = json.loads(body.decode("utf-8", "replace")) if status == 200 else {"status": "error", "code": status}
            except (ApiError, ValueError, UnicodeDecodeError):
                result["health"] = {"status": "starting"}
            try:
                status, body, _ = self._request("/metrics", timeout=2.0)
                if status == 200:
                    result["metrics"] = body.decode("utf-8", "replace")[:20000]
            except ApiError:
                pass
        return result

    def free(self) -> dict[str, Any]:
        status, body, _ = self._request("/free", method="POST", body=b"{}", timeout=15.0)
        try:
            payload = json.loads(body.decode("utf-8", "replace"))
        except (ValueError, UnicodeDecodeError):
            payload = {"raw": body.decode("utf-8", "replace")[:2000]}
        if status >= 400:
            raise ApiError(f"释放显存失败（HTTP {status}）：{payload}")
        return payload

    def free_if_listening(self) -> dict[str, Any] | None:
        """Free VRAM from a live tela serve on the configured listen address.

        After a WebUI restart the child handle is lost while the previous serve
        process may still own the port.  Probe /health first so we never POST
        /free to an unrelated service.  Returns None when no tela serve answers.
        """
        snapshot = self._snapshot()
        listen = str(snapshot.get("serve_listen") or "127.0.0.1:8765").strip()
        host, port = parse_listen(listen)
        if host not in _LOOPBACK_HOSTS:
            return None
        api_key = str(snapshot.get("serve_api_key") or "").strip()
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        base = f"http://{host}:{port}"
        try:
            req = urllib.request.Request(base + "/health", headers=headers, method="GET")
            with urllib.request.urlopen(req, timeout=2.0) as response:
                health = json.loads(response.read().decode("utf-8", "replace"))
            if not isinstance(health, dict) or health.get("ok") is not True or "abi_version" not in health:
                return None
            req = urllib.request.Request(base + "/free", data=b"{}", headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=15.0) as response:
                return json.loads(response.read().decode("utf-8", "replace"))
        except (urllib.error.HTTPError, urllib.error.URLError, OSError, TimeoutError, ValueError, UnicodeDecodeError):
            return None

    def proxy(
        self,
        path: str,
        method: str,
        body: bytes | None,
        content_type: str,
    ) -> tuple[int, bytes, str]:
        if not any(path == prefix or path.startswith(prefix) for prefix in ALLOWED_PROXY_PREFIXES):
            raise ApiError("不支持转发该 tela serve 路径。", 403)
        if method not in {"GET", "POST", "PUT", "DELETE"}:
            raise ApiError("不支持转发该 HTTP 方法。", 405)
        return self._request(path, method=method, body=body, content_type=content_type, timeout=300.0)
