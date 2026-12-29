"""Shared helpers for the split unittest modules."""
from __future__ import annotations

import os
import shutil
from pathlib import Path

from webui.models.media import _find_watermark_font

FFMPEG = shutil.which("ffmpeg")
WATERMARK_FONT = _find_watermark_font()


class MemorySettings:
    def __init__(self, values: dict[str, object]) -> None:
        self.values = values

    def snapshot(self) -> dict[str, object]:
        return dict(self.values)


def argument_after(arguments: list[str], flag: str) -> str:
    return arguments[arguments.index(flag) + 1]


def arguments_after(arguments: list[str], flag: str) -> list[str]:
    result: list[str] = []
    for index, argument in enumerate(arguments):
        if argument == flag:
            result.append(arguments[index + 1])
    return result


def write_fake_tela(root: Path, name: str, *, cmd: str, sh: str) -> Path:
    """按平台写 fake tela 可执行脚本：Windows 用 .cmd，POSIX 写带可执行位的 .sh。"""
    if os.name == "nt":
        path = root / f"{name}.cmd"
        path.write_text(cmd, encoding="ascii")
        return path
    path = root / f"{name}.sh"
    path.write_text(sh, encoding="ascii")
    path.chmod(0o755)
    return path
