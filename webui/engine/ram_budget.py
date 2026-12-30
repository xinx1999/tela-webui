"""Host RAM budget resolution shared by command builders and HTTP handlers."""
from __future__ import annotations

import os


def _physical_memory_gb() -> float:
    try:
        if os.name == "nt":
            import ctypes

            class _MemoryStatus(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = _MemoryStatus()
            status.dwLength = ctypes.sizeof(_MemoryStatus)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
            return status.ullTotalPhys / (1024 ** 3)
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        return float(pages * page_size) / (1024 ** 3)
    except (AttributeError, OSError, TypeError, ValueError):
        return 0.0


def resolve_ram_budget(value: str, need_bytes: int = 0) -> tuple[str, str]:
    """Resolve a RAM budget setting into ``(flag_value, source)``.

    ``auto``/blank never injects ``--ram-budget`` (matches Tela-H3-Studio:
    let the engine see real host RAM); only an explicit user value sets a cap.
    """
    cleaned = str(value or "").strip()
    if cleaned and cleaned.lower() != "auto":
        return cleaned, "explicit"
    return "", "auto"


def _effective_ram_budget(value: str, need_bytes: int = 0) -> str:
    """Translate an auto/blank RAM budget into the flag to pass to Tela.

    Auto never passes ``--ram-budget`` (aligned with Tela-H3-Studio's
    ``ram_budget_mode=auto``).  Passing a cap makes Tela clamp available
    memory to ``budget - own committed memory``; as the render process commits
    several GiB of host memory while loading weights, that clamp collapses
    decode-time headroom to ~0 GiB and fails the final VAE decode with
    "needs X GiB host RAM, but only Y GiB headroom".  Letting Tela see the
    real available/commit memory avoids this; pre-launch waiting and cleanup
    in ``server._wait_for_host_memory`` remain the memory guard.
    """
    cleaned = str(value or "").strip()
    if cleaned and cleaned.lower() != "auto":
        return cleaned
    return ""
