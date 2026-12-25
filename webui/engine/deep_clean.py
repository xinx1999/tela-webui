"""Kernel-level deep memory tidy used by the real-time memory guard.

When WebUI runs elevated (the Windows launcher self-elevates via UAC), the
real-time guard can issue kernel memory-list commands directly in-process:

* ``SeDebugPrivilege`` + per-process ``EmptyWorkingSet`` for accessible
  processes (excluding ``tela.exe``, WebUI, foreground app, active render PID);
* ``NtSetSystemInformation(SystemMemoryListInformation, ...)`` -- low-priority
  standby purge in normal passes, and in emergency passes the kernel-wide
  ``MemoryEmptyWorkingSets`` plus full standby-list purge (the same weight as
  clicking a PC manager's cleanup button).

When WebUI is not elevated every call simply reports unavailable and the
guard falls back to ordinary user-level cleanup -- no UAC prompt, no helper
process.  No process is terminated and no file is deleted here.
"""

from __future__ import annotations

import ctypes
import os
import threading
from typing import Any


def is_windows() -> bool:
    return os.name == "nt"


def is_elevated() -> bool:
    """Whether the current process already runs with an administrator token."""
    if not is_windows():
        return False
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except (AttributeError, OSError, ValueError):
        return False


def purge_low_priority_standby() -> tuple[bool, int]:
    """Drop low-priority standby pages via NtSetSystemInformation (needs admin)."""
    from webui.engine import memory_guard

    return memory_guard.nt_memory_list_command(
        memory_guard.MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST
    )


def execute_deep_clean(
    exclude_pids: set[int] | None = None,
    *,
    emergency: bool = False,
) -> dict[str, Any]:
    """Run one deep tidy pass in-process (requires an elevated token).

    Regular pass trims processes per-handle and purges the low-priority standby
    list.  ``emergency`` adds the kernel-wide ``MemoryEmptyWorkingSets`` call
    and a full standby-list purge.
    """
    from webui.engine import memory_guard

    excluded = set(exclude_pids or ())
    excluded.add(os.getpid())
    before = memory_guard.host_memory_snapshot()
    report = memory_guard.trim_other_processes_working_set_report(excluded)
    purged, ntstatus = memory_guard.nt_memory_list_command(
        memory_guard.MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST
    )
    empty_ok = False
    empty_status = 0
    full_purged = False
    full_status = 0
    if emergency:
        empty_ok, empty_status = memory_guard.nt_memory_list_command(
            memory_guard.MEMORY_EMPTY_WORKING_SETS
        )
        full_purged, full_status = memory_guard.nt_memory_list_command(
            memory_guard.MEMORY_PURGE_STANDBY_LIST
        )
    after = memory_guard.host_memory_snapshot()
    return {
        "ok": True,
        "emergency": bool(emergency),
        "privileged": report.privileged,
        "trimmed": report.trimmed,
        "freed_bytes": report.freed_bytes,
        "denied": report.denied,
        "skipped_foreground": report.skipped_foreground,
        "standby_purged": purged,
        "ntstatus": ntstatus,
        "kernel_empty_working_sets": empty_ok,
        "kernel_empty_status": empty_status,
        "standby_full_purged": full_purged,
        "standby_full_status": full_status,
        "before_physical": report.before_available_bytes,
        "after_physical": report.after_available_bytes,
        "before_commit": before.commit_available_bytes if before else 0,
        "after_commit": after.commit_available_bytes if after else 0,
    }


class DeepCleanClient:
    """Thread-safe wrapper; silent no-op when WebUI is not elevated."""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.last_result: dict[str, Any] | None = None
        self.last_error = ""

    def is_windows(self) -> bool:
        return is_windows()

    def is_elevated(self) -> bool:
        return is_elevated()

    def available(self) -> bool:
        return is_elevated()

    def clean(
        self,
        exclude_pids: set[int] | None = None,
        *,
        emergency: bool = False,
    ) -> dict[str, Any]:
        """Run one elevated pass; never raises and never asks for UAC."""
        if not is_elevated():
            return {"ok": False, "available": False, "error": "未以管理员运行"}
        excluded = {int(pid) for pid in (exclude_pids or ()) if int(pid) > 0}
        with self.lock:
            try:
                result = execute_deep_clean(excluded, emergency=emergency)
            except Exception as error:  # noqa: BLE001 - cleanup must never fail a render
                self.last_error = f"管理员深度整理失败：{error}"
                return {"ok": False, "available": False, "error": self.last_error}
            self.last_result = result
            self.last_error = ""
            return result


deep_clean = DeepCleanClient()
