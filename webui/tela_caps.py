from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path
from typing import Any


FLAG_RE = re.compile(r"(?<![\w-])(--[a-z0-9][a-z0-9-]*)", re.IGNORECASE)
VERSION_RE = re.compile(
    r"(?:sfumato\s+tela|tela)\s+v?(\d+\.\d+\.\d+(?:[-+][0-9a-z.-]+)?)",
    re.IGNORECASE,
)


def parse_render_help(text: str) -> dict[str, Any]:
    """Extract render flags from Tela's help output without assuming a version."""
    flags = sorted({match.group(1).lower() for match in FLAG_RE.finditer(text)})
    version_match = VERSION_RE.search(text)
    return {
        "flags": flags,
        "version": version_match.group(1) if version_match else "",
    }


def probe_tela_capabilities(
    tela_path: str | Path,
    *,
    cwd: str | Path | None = None,
    env: dict[str, str] | None = None,
    timeout: float = 12.0,
) -> dict[str, Any]:
    """Probe `tela render --help`; failure keeps all legacy flags enabled."""
    executable = Path(tela_path)
    result: dict[str, Any] = {
        "probed": False,
        "flags": [],
        "version": "",
        "error": "",
        "checked_at": "",
    }
    if not executable.is_file():
        result["error"] = "找不到 Tela 可执行文件，无法探测命令参数。"
        return result

    command = [str(executable), "render", "--help"]
    try:
        completed = subprocess.run(
            command,
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError) as error:
        result["error"] = f"探测 Tela 参数失败：{error}"
        return result

    output = f"{completed.stdout or ''}\n{completed.stderr or ''}"
    parsed = parse_render_help(output)
    if parsed["flags"]:
        result.update(
            {
                "probed": True,
                "flags": parsed["flags"],
                "version": parsed["version"],
            }
        )
    else:
        result["error"] = "Tela render --help 未返回可识别的参数列表。"
        if completed.returncode:
            result["error"] += f" 退出码：{completed.returncode}"
    return result


def supports_flag(capabilities: dict[str, Any] | None, flag: str) -> bool:
    """Return True unless probing succeeded and explicitly omitted the flag."""
    if not isinstance(capabilities, dict) or not capabilities.get("probed"):
        return True
    return flag.lower() in {
        str(item).lower() for item in capabilities.get("flags", []) or []
    }


def unsupported_flags(
    capabilities: dict[str, Any] | None,
    flags: list[str] | tuple[str, ...],
) -> list[str]:
    return [flag for flag in flags if not supports_flag(capabilities, flag)]
