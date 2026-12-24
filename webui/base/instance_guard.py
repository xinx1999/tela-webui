"""Single-instance helpers: stop the previous Tela WebUI before starting.

Windows allows two sockets to listen on the same TCP port when both set
``SO_REUSEADDR``; starting 启动Tela-WebUI.bat a second time therefore used to
leave the old console window and its server alive on port 8790 while the new
one started beside it.  Before binding, ``main()`` calls
:func:`stop_previous_webui` which:

* finds every process listening on the requested port (HTTP identity probe
  plus the OS socket table so older builds without ``/api/identity`` work),
* confirms the process is a Tela WebUI (identity endpoint or its command line
  containing ``webui/server.py`` run by Python) before touching it,
* terminates the old process tree and closes the launcher console window when
  it was started from ``启动Tela-WebUI.bat``,
* refuses to kill anything it cannot identify and reports a clear error, so a
  different program on that port still produces "port in use" instead of a
  silent second WebUI.
"""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from typing import Any

from webui.workspaces.jobs_data import _pid_alive

APP_ID = "tela-webui"
#: File name of the launcher batch script.  ASCII part only so the match works
#: regardless of how the console code page decodes 启动 (seen as "??").
_LAUNCHER_MARKER = "tela-webui.bat"


def webui_identity(port: int = 0) -> dict[str, Any]:
    """Small JSON payload served at ``GET /api/identity``."""
    return {"app": APP_ID, "pid": os.getpid(), "port": int(port or 0)}


def _no_proxy_opener() -> urllib.request.OpenerDirector:
    # 127.0.0.1 must never go through a system HTTP proxy.
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _http_identity(port: int, timeout: float = 1.5) -> dict[str, Any] | None:
    url = f"http://127.0.0.1:{int(port)}/api/identity"
    try:
        with _no_proxy_opener().open(url, timeout=timeout) as response:
            if response.status != 200:
                return None
            payload = json.loads(response.read().decode("utf-8", "replace"))
    except (OSError, ValueError, urllib.error.URLError):
        return None
    if not isinstance(payload, dict) or payload.get("app") != APP_ID:
        return None
    try:
        pid = int(payload.get("pid") or 0)
    except (TypeError, ValueError):
        return None
    if pid <= 0:
        return None
    return {"pid": pid, "port": int(payload.get("port") or port)}


def listening_pids(port: int) -> list[int]:
    """Return every PID that has a listening TCP socket on ``port``."""
    port_text = str(int(port))
    pids: set[int] = set()
    if os.name == "nt":
        try:
            completed = subprocess.run(
                ["netstat", "-ano", "-p", "tcp"],
                capture_output=True,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.SubprocessError):
            return []
        output = (completed.stdout or b"").decode("utf-8", "replace")
        for line in output.splitlines():
            parts = line.split()
            if len(parts) < 5 or parts[0].upper() != "TCP":
                continue
            if parts[3].upper() != "LISTENING":
                continue
            if parts[1].rsplit(":", 1)[-1] != port_text:
                continue
            try:
                pids.add(int(parts[4]))
            except ValueError:
                continue
        return sorted(pids)

    # POSIX: lsof is the most portable; fall back to ss.
    try:
        completed = subprocess.run(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        for line in completed.stdout.splitlines():
            if line.strip().isdigit():
                pids.add(int(line.strip()))
        if pids:
            return sorted(pids)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        completed = subprocess.run(
            ["ss", "-ltnpH", f"sport = :{port}"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        for match in re.finditer(r"pid=(\d+)", completed.stdout or ""):
            pids.add(int(match.group(1)))
    except (OSError, subprocess.SubprocessError):
        pass
    return sorted(pids)


def _windows_process_chain(pid: int) -> dict[str, Any] | None:
    """Query one process and its parent via CIM (ASCII fields survive any code page)."""
    script = (
        "$t = Get-CimInstance Win32_Process -Filter \"ProcessId=" + str(int(pid)) + "\"; "
        "if ($t) { "
        "Write-Output ('T|' + $t.ProcessId + '|' + $t.Name + '|' + $t.CommandLine); "
        "$parentId = $t.ParentProcessId; "
        "$p = Get-CimInstance Win32_Process -Filter \"ProcessId=$parentId\"; "
        "if ($p) { Write-Output ('P|' + $p.ProcessId + '|' + $p.Name + '|' + $p.CommandLine) } "
        "}"
    )
    try:
        completed = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + script,
            ],
            capture_output=True,
            timeout=8,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    text = (completed.stdout or b"").decode("utf-8", "replace")
    parsed: dict[str, Any] = {}
    for line in text.splitlines():
        parts = line.strip().split("|", 3)
        if len(parts) < 4 or parts[0] not in {"T", "P"}:
            continue
        key = "target" if parts[0] == "T" else "parent"
        try:
            info_pid = int(parts[1])
        except ValueError:
            continue
        parsed[key] = {"pid": info_pid, "name": parts[2], "cmdline": parts[3]}
    return parsed if "target" in parsed else None


def _posix_process_chain(pid: int) -> dict[str, Any] | None:
    proc = f"/proc/{int(pid)}"
    try:
        with open(f"{proc}/cmdline", "rb") as handle:
            cmdline = handle.read().replace(b"\x00", b" ").decode("utf-8", "replace").strip()
        with open(f"{proc}/comm", "r", encoding="utf-8", errors="replace") as handle:
            name = handle.read().strip()
        with open(f"{proc}/stat", "r", encoding="utf-8", errors="replace") as handle:
            stat = handle.read()
        ppid = int(stat.rsplit(")", 1)[1].split()[1])
    except (OSError, ValueError, IndexError):
        return None
    parsed: dict[str, Any] = {
        "target": {"pid": int(pid), "name": name, "cmdline": cmdline}
    }
    try:
        with open(f"/proc/{ppid}/cmdline", "rb") as handle:
            parent_cmdline = handle.read().replace(b"\x00", b" ").decode("utf-8", "replace").strip()
        with open(f"/proc/{ppid}/comm", "r", encoding="utf-8", errors="replace") as handle:
            parent_name = handle.read().strip()
        parsed["parent"] = {"pid": ppid, "name": parent_name, "cmdline": parent_cmdline}
    except OSError:
        pass
    return parsed


def process_chain(pid: int) -> dict[str, Any] | None:
    """Return ``{"target": {...}, "parent": {...}}`` for ``pid`` when available."""
    if pid <= 0:
        return None
    if os.name == "nt":
        return _windows_process_chain(pid)
    if sys.platform.startswith("linux"):
        return _posix_process_chain(pid)
    return None


def _looks_like_webui_process(name: str, cmdline: str) -> bool:
    """Conservative check that a process is ``python webui/server.py``.

    A recycled PID or an unrelated Python script must never be terminated.
    """
    executable = (name or "").replace("\\", "/").rsplit("/", 1)[-1].lower()
    if not executable.startswith("python") and executable not in {"py", "py.exe"}:
        return False
    command = (cmdline or "").replace("\\", "/").lower()
    if not command:
        return False
    if "webui/server.py" in command:
        return True
    # `python -m webui.server`
    return re.search(r"(?:^|\s)-m\s+webui\.server(?:\s|$)", command) is not None


def _is_launcher_console(parent: dict[str, Any] | None) -> bool:
    if not parent:
        return False
    name = str(parent.get("name") or "").replace("\\", "/").rsplit("/", 1)[-1].lower()
    if name != "cmd.exe":
        return False
    return _LAUNCHER_MARKER in str(parent.get("cmdline") or "").lower()


def _kill_tree(pid: int, timeout: float = 4.0) -> bool:
    """Force-terminate ``pid`` and its children; True when it is gone."""
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                capture_output=True,
                timeout=10,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.SubprocessError):
            return False
    else:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and _pid_alive(pid):
            time.sleep(0.1)
        if _pid_alive(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not _pid_alive(pid):
            return True
        time.sleep(0.1)
    return not _pid_alive(pid)


def _wait_port_free(port: int, timeout: float = 6.0) -> bool:
    deadline = time.monotonic() + timeout
    while True:
        if not listening_pids(port):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.15)


def stop_previous_webui(
    port: int,
    *,
    current_pid: int | None = None,
    timeout: float = 6.0,
) -> dict[str, Any]:
    """Stop all previous Tela WebUI instances listening on ``port``.

    Returns ``{"stopped": [pids], "messages": [...], "blocked": bool,
    "error": str}``.  ``blocked`` means the port could not be freed safely
    (another program or a process we could not end) and the caller should exit
    instead of starting a duplicate server.
    """
    result: dict[str, Any] = {"stopped": [], "messages": [], "blocked": False, "error": ""}
    own_pid = os.getpid() if current_pid is None else int(current_pid)
    listener_pids = [pid for pid in listening_pids(port) if pid != own_pid]
    identity = _http_identity(port)
    confirmed_via_identity: set[int] = set()
    if identity is not None and identity["pid"] != own_pid:
        confirmed_via_identity.add(int(identity["pid"]))
    if not listener_pids and not confirmed_via_identity:
        return result

    candidates = sorted(set(listener_pids) | confirmed_via_identity)
    plans: list[dict[str, Any]] = []
    for pid in candidates:
        chain = process_chain(pid)
        if pid in confirmed_via_identity:
            is_webui = True
        elif chain is not None:
            target = chain.get("target") or {}
            is_webui = _looks_like_webui_process(
                str(target.get("name") or ""), str(target.get("cmdline") or "")
            )
        else:
            is_webui = False
        if not is_webui:
            name = ""
            if chain is not None:
                name = str((chain.get("target") or {}).get("name") or "")
            detail = f"（PID {pid}{('，' + name) if name else ''}）"
            result["blocked"] = True
            result["error"] = (
                f"端口 {port} 已被其他程序占用{detail}，无法确认它是 Tela WebUI，"
                "不会结束它。请关闭占用该端口的程序，或换一个端口启动："
                f"启动Tela-WebUI.bat {port + 1}"
            )
            return result
        launcher_pid = None
        parent = (chain or {}).get("parent")
        if _is_launcher_console(parent):
            try:
                launcher_pid = int(parent.get("pid") or 0)
            except (TypeError, ValueError):
                launcher_pid = None
        plans.append({"pid": pid, "launcher_pid": launcher_pid})

    # Close launcher console windows first?  Kill the old Python tree first so
    # the server stops accepting connections, then close its cmd window (which
    # would otherwise sit at "pause" after its child exited with an error).
    for plan in plans:
        pid = int(plan["pid"])
        if not _kill_tree(pid):
            result["blocked"] = True
            result["error"] = (
                f"无法结束旧 WebUI 实例（PID {pid}）。可能是权限不足："
                "请以管理员身份运行 启动Tela-WebUI.bat，或手动关闭旧的 Tela WebUI 黑色控制台窗口后重试。"
            )
            return result
        result["stopped"].append(pid)
        result["messages"].append(f"已关闭旧 WebUI 实例（PID {pid}）")
        launcher_pid = plan.get("launcher_pid")
        if launcher_pid and launcher_pid != own_pid:
            if _kill_tree(launcher_pid):
                result["messages"].append(f"已关闭旧启动窗口（PID {launcher_pid}）")

    if not _wait_port_free(port, timeout=timeout):
        remaining = int(listening_pids(port)[0]) if listening_pids(port) else 0
        result["blocked"] = True
        result["error"] = (
            f"旧 WebUI 实例已结束，但端口 {port} 仍被占用"
            + (f"（PID {remaining}）" if remaining else "")
            + "。请稍后重试；若反复出现，请关闭占用该端口的程序或换端口启动。"
        )
    return result
