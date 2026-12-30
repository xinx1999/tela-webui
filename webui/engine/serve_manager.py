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
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from webui.base.core import DATA_DIR, ApiError
from webui.engine.tela_caps import supports_offline_commands, supports_serve_v2_options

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


def _listening_pid(port: int) -> int | None:
    """Best-effort lookup of the PID listening on a TCP port."""
    if os.name == "nt":
        try:
            completed = subprocess.run(
                ["netstat", "-ano", "-p", "tcp"],
                capture_output=True,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        output = (completed.stdout or b"").decode("utf-8", "replace")
        for line in output.splitlines():
            parts = line.split()
            if len(parts) < 5 or parts[0].upper() != "TCP" or parts[3].upper() != "LISTENING":
                continue
            if parts[1].rsplit(":", 1)[-1] != str(port):
                continue
            try:
                return int(parts[4])
            except ValueError:
                continue
        return None
    try:
        completed = subprocess.run(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    for line in completed.stdout.splitlines():
        if line.strip().isdigit():
            return int(line.strip())
    return None


def _is_tela_process(pid: int) -> bool:
    """Only allow terminating a process that is actually tela."""
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            completed = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                capture_output=True,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.SubprocessError):
            return False
        output = (completed.stdout or b"").decode("utf-8", "replace").lower()
        return "tela.exe" in output
    try:
        completed = subprocess.run(
            ["ps", "-p", str(pid), "-o", "comm="],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return "tela" in completed.stdout.strip().lower()


def terminate_tela_pid(pid: Any) -> bool:
    """Terminate a leftover tela process only after confirming it is tela.

    Shared by startup cleanup for both `tela serve` and orphan `tela render`
    children so a recycled PID belonging to another program is never killed.
    """
    try:
        value = int(pid)
    except (TypeError, ValueError):
        return False
    if value <= 0 or not _is_tela_process(value):
        return False
    try:
        os.kill(value, signal.SIGTERM)
    except OSError:
        return False
    return True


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


def build_serve_command(
    settings: dict[str, Any],
    listen: str,
    capabilities: dict[str, Any] | None = None,
) -> list[str]:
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
    if settings.get("offline") and supports_offline_commands(capabilities):
        command.append("--offline")
    if supports_serve_v2_options(capabilities):
        work_dir = str(settings.get("serve_work_dir") or "").strip()
        if work_dir:
            command.extend(["--work-dir", work_dir])
        job_ttl = str(settings.get("serve_job_ttl_s") or "").strip()
        if job_ttl:
            command.extend(["--job-ttl-s", job_ttl])
        max_queue = str(settings.get("serve_max_queue") or "").strip()
        if max_queue:
            command.extend(["--max-queue", max_queue])
        log_format = str(settings.get("serve_log_format") or "").strip().lower()
        if log_format in {"text", "json"}:
            command.extend(["--log-format", log_format])
    return command


def serve_environment(settings: dict[str, Any]) -> dict[str, str]:
    """Build the child environment without exposing the API key in argv."""
    environment = dict(os.environ)
    api_key = str(settings.get("serve_api_key") or "").strip()
    if api_key:
        environment["TELA_API_KEY"] = api_key
    else:
        environment.pop("TELA_API_KEY", None)
    return environment


class ServeManager:
    """Own the `tela serve` child process and its HTTP status surface."""

    def __init__(
        self,
        settings: Any,
        log_path: Path = SERVE_LOG,
        capabilities_provider: Any = None,
    ) -> None:
        self.settings = settings
        self.log_path = Path(log_path)
        # 由 App 注入：返回当前探测到的引擎能力，用于按版本门控 serve 参数。
        self.capabilities_provider = capabilities_provider
        self._lock = threading.RLock()
        self._process: subprocess.Popen[str] | None = None
        self._listen = ""
        self._last_error = ""
        # WebUI 重启后旧进程句柄丢失但端口上仍是 tela serve 时，接管它而不是再起一个。
        self._adopted = False

    def _snapshot(self) -> dict[str, Any]:
        store = self.settings
        if hasattr(store, "snapshot"):
            return dict(store.snapshot())
        return dict(store or {})

    def _is_running(self) -> bool:
        process = self._process
        if process is not None:
            return process.poll() is None
        return self._adopted

    def _configured_listen(self) -> str:
        return str(self._snapshot().get("serve_listen") or "127.0.0.1:8765").strip()

    @staticmethod
    def _probe_tela_health(listen: str, api_key: str = "") -> dict[str, Any] | None:
        """Return /health payload when a tela serve answers on listen, else None."""
        try:
            host, port = parse_listen(listen)
        except ApiError:
            return None
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        base = f"http://{host}:{port}"
        try:
            request = urllib.request.Request(base + "/health", headers=headers, method="GET")
            with urllib.request.urlopen(request, timeout=2.0) as response:
                health = json.loads(response.read().decode("utf-8", "replace"))
        except (
            urllib.error.HTTPError,
            urllib.error.URLError,
            OSError,
            TimeoutError,
            ValueError,
            UnicodeDecodeError,
        ):
            return None
        if not isinstance(health, dict) or health.get("ok") is not True or "abi_version" not in health:
            return None
        return health

    def _base_url(self) -> str:
        host, port = parse_listen(self._listen)
        return f"http://{host}:{port}"

    def command(self) -> list[str]:
        snapshot = self._snapshot()
        listen = str(snapshot.get("serve_listen") or "127.0.0.1:8765").strip()
        host, _ = parse_listen(listen)
        if host not in _LOOPBACK_HOSTS and not str(snapshot.get("serve_api_key") or "").strip():
            raise ApiError("监听非本机地址时必须设置 API Key，避免未授权访问。")
        provider = self.capabilities_provider
        capabilities = provider() if callable(provider) else None
        return build_serve_command(snapshot, listen, capabilities)

    def start(self) -> dict[str, Any]:
        with self._lock:
            snapshot = self._snapshot()
            api_key = str(snapshot.get("serve_api_key") or "").strip()
            if self._is_running():
                if not self._adopted:
                    return self.status()
                # 接管中的进程可能已退出；探活失败就清掉接管状态重新启动。
                if self._probe_tela_health(self._listen, api_key) is not None:
                    return self.status()
                self._adopted = False
                self._listen = ""
            listen = self._configured_listen()
            if self._probe_tela_health(listen, api_key) is not None:
                # 端口上已有 tela serve（通常是上次 WebUI 会话启动的），接管避免重复进程抢端口。
                self._listen = listen
                self._adopted = True
                self._last_error = ""
                return self.status()
            command = self.command()
            self._listen = listen
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                handle = self.log_path.open("a", encoding="utf-8", errors="replace")
                self._process = subprocess.Popen(
                    command,
                    env=serve_environment(snapshot),
                    stdout=handle,
                    stderr=subprocess.STDOUT,
                    stdin=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
                handle.close()
            except (OSError, subprocess.SubprocessError) as error:
                self._last_error = f"启动 tela serve 失败：{error}"
                raise ApiError(self._last_error, 409) from error
            self._adopted = False
            self._last_error = ""
            return self.status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            process = self._process
            if process is None:
                if not self._adopted:
                    return self.status()
                # 接管进程没有 Popen 句柄：按端口找 PID，确认是 tela 后再结束。
                try:
                    _, port = parse_listen(self._listen)
                except ApiError as error:
                    raise ApiError("无法确定 tela serve 的监听端口。", 409) from error
                pid = _listening_pid(port)
                if pid is None or not _is_tela_process(pid):
                    raise ApiError(
                        "无法结束上次会话启动的 tela serve（未找到可确认的 tela 进程），请手动结束后重试。",
                        409,
                    )
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError as error:
                    raise ApiError(f"结束 tela serve 进程失败：{error}", 409) from error
                listen = self._listen
                api_key = str(self._snapshot().get("serve_api_key") or "").strip()
                deadline = time.monotonic() + 8.0
                while time.monotonic() < deadline:
                    if self._probe_tela_health(listen, api_key) is None:
                        break
                    time.sleep(0.1)
                self._adopted = False
                self._listen = ""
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

    def _upstream_request(
        self,
        path: str,
        method: str,
        body: bytes | None,
        content_type: str,
        *,
        accept: str = "",
    ) -> urllib.request.Request:
        """Build the upstream Request with auth/content headers (no I/O)."""
        if not self._listen:
            raise ApiError("tela serve 尚未启动。", 409)
        with self._lock:
            running = self._is_running()
        if not running:
            raise ApiError("tela serve 进程已退出，请重新启动。", 409)
        url = self._base_url() + path
        headers: dict[str, str] = {}
        if body is not None:
            headers["Content-Type"] = content_type or "application/json"
        if accept:
            headers["Accept"] = accept
        api_key = str(self._snapshot().get("serve_api_key") or "").strip()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        return urllib.request.Request(url, data=body, headers=headers, method=method)

    def _request(
        self,
        path: str,
        method: str = "GET",
        body: bytes | None = None,
        content_type: str = "",
        timeout: float = 8.0,
    ) -> tuple[int, bytes, str]:
        request = self._upstream_request(path, method, body, content_type)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, response.read(), response.headers.get("Content-Type", "")
        except urllib.error.HTTPError as error:
            return error.code, error.read(), error.headers.get("Content-Type", "")
        except (urllib.error.URLError, OSError, TimeoutError) as error:
            raise ApiError(f"请求 tela serve 失败：{error}", 502) from error

    def proxy_open(
        self,
        path: str,
        method: str,
        body: bytes | None,
        content_type: str,
        *,
        accept: str = "",
        timeout: float = 300.0,
    ) -> tuple[int, str, Any]:
        """Validate and open a proxied upstream request for incremental reads.

        Returns ``(status, content_type, response)``; the caller owns the
        response and must close it.  SSE bodies are read with ``read1`` so
        events reach the client as they arrive instead of being buffered.
        """
        if not any(path == prefix or path.startswith(prefix) for prefix in ALLOWED_PROXY_PREFIXES):
            raise ApiError("不支持转发该 tela serve 路径。", 403)
        if method not in {"GET", "POST", "PUT", "DELETE"}:
            raise ApiError("不支持转发该 HTTP 方法。", 405)
        request = self._upstream_request(path, method, body, content_type, accept=accept)
        try:
            response = urllib.request.urlopen(request, timeout=timeout)
        except urllib.error.HTTPError as error:
            response = error
        except (urllib.error.URLError, OSError, TimeoutError) as error:
            raise ApiError(f"请求 tela serve 失败：{error}", 502) from error
        status = getattr(response, "status", None) or response.code
        return status, response.headers.get("Content-Type", ""), response

    def status(self, probe: bool = True) -> dict[str, Any]:
        with self._lock:
            process = self._process
            adopted = self._adopted
            alive = self._is_running()
            listen = self._listen
            error = self._last_error
            pid = process.pid if process is not None else 0
        result: dict[str, Any] = {
            "running": alive,
            "pid": pid,
            "adopted": adopted,
            "listen": listen,
            "error": error,
            "log": str(self.log_path),
            "health": None,
            "metrics": "",
        }
        if alive and probe:
            try:
                status, body, _ = self._request("/health", timeout=2.0)
                result["health"] = json.loads(body.decode("utf-8", "replace")) if status == 200 else {"status": "error", "code": status}
            except (ApiError, ValueError, UnicodeDecodeError):
                if adopted:
                    # 接管进程已经不应答：清掉接管状态，下次启动会重新探测/拉起。
                    with self._lock:
                        if self._adopted and self._process is None:
                            self._adopted = False
                            self._listen = ""
                    result["running"] = False
                    result["adopted"] = False
                    result["listen"] = ""
                    return result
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
        if self._probe_tela_health(listen, api_key) is None:
            return None
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        base = f"http://{host}:{port}"
        try:
            request = urllib.request.Request(base + "/free", data=b"{}", headers=headers, method="POST")
            with urllib.request.urlopen(request, timeout=15.0) as response:
                return json.loads(response.read().decode("utf-8", "replace"))
        except (
            urllib.error.HTTPError,
            urllib.error.URLError,
            OSError,
            TimeoutError,
            ValueError,
            UnicodeDecodeError,
        ):
            return None

    def cleanup_orphan(self) -> dict[str, Any]:
        """Stop a leftover `tela serve` from a previous WebUI session on startup.

        WebUI normally stops its child in ``main()``'s finally block.  When the
        WebUI process is killed or crashes, the child can survive and keep the
        port and VRAM.  Stop it here so the new session owns a single clean
        serve process (and new settings take effect on the next start) instead
        of adopting a stale one.  Only terminates a process that answers like
        tela serve and is confirmed to be a tela executable.
        """
        snapshot = self._snapshot()
        listen = str(snapshot.get("serve_listen") or "127.0.0.1:8765").strip()
        try:
            _, port = parse_listen(listen)
        except ApiError:
            return {"stopped": False, "reason": "invalid_listen"}
        api_key = str(snapshot.get("serve_api_key") or "").strip()
        health = self._probe_tela_health(listen, api_key)
        if health is None and api_key:
            # A leftover serve may have been started before an API key was set.
            health = self._probe_tela_health(listen)
        if health is None:
            return {"stopped": False, "reason": "no_serve"}
        pid = _listening_pid(port)
        if pid is None or not _is_tela_process(pid):
            return {"stopped": False, "reason": "unverified_process"}
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError as error:
            return {"stopped": False, "reason": f"kill_failed: {error}"}
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            if self._probe_tela_health(listen, api_key) is None:
                break
            time.sleep(0.1)
        return {"stopped": True, "pid": pid}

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
