"""Windows native memory helpers split from webui.engine.memory_guard.

Working-set trimming, privilege escalation, kernel memory-list commands and the
optional whitelist process-termination helpers live here.  ``memory_guard``
re-exports every public name so existing callers and monkeypatches keep working.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

GIB = 1 << 30
MIB = 1 << 20

def _windows_memory_info() -> tuple[int, int, int, int] | None:
    if os.name != "nt":
        return None
    try:
        import ctypes
        from ctypes import wintypes
    except ImportError:
        return None

    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [
            ("dwLength", wintypes.DWORD),
            ("dwMemoryLoad", wintypes.DWORD),
            ("ullTotalPhys", ctypes.c_uint64),
            ("ullAvailPhys", ctypes.c_uint64),
            ("ullTotalPageFile", ctypes.c_uint64),
            ("ullAvailPageFile", ctypes.c_uint64),
            ("ullTotalVirtual", ctypes.c_uint64),
            ("ullAvailVirtual", ctypes.c_uint64),
            ("ullAvailExtendedVirtual", ctypes.c_uint64),
        ]

    status = MEMORYSTATUSEX()
    status.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    try:
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            return None
    except (AttributeError, OSError):
        return None
    return (
        int(status.ullTotalPhys),
        int(status.ullAvailPhys),
        int(status.ullTotalPageFile),
        int(status.ullAvailPageFile),
    )


def trim_process_working_set() -> bool:
    """Best-effort trim of this process's own working set (Windows only).

    Frees physical pages held by the WebUI itself so ``available`` rises.
    It cannot create commit headroom, so callers still re-read memory.
    """
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes
    except ImportError:
        return False
    try:
        kernel32 = ctypes.windll.kernel32
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.SetProcessWorkingSetSize.argtypes = [
            wintypes.HANDLE,
            ctypes.c_size_t,
            ctypes.c_size_t,
        ]
        kernel32.SetProcessWorkingSetSize.restype = wintypes.BOOL
        handle = kernel32.GetCurrentProcess()
        return bool(
            kernel32.SetProcessWorkingSetSize(
                handle, ctypes.c_size_t(-1), ctypes.c_size_t(-1)
            )
        )
    except (AttributeError, OSError, ValueError):
        return False


MEMORY_TRIM_SKIP_NAMES = frozenset({
    "system", "idle", "registry", "memory compression", "secure system",
    "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe", "services.exe",
    "lsass.exe", "lsaiso.exe", "svchost.exe", "dwm.exe", "fontdrvhost.exe",
    "audiodg.exe", "sihost.exe", "taskhostw.exe", "ctfmon.exe",
    "explorer.exe", "shellexperiencehost.exe", "startmenuexperiencehost.exe",
    "searchhost.exe", "textinputhost.exe", "shellhost.exe",
    "applicationframehost.exe", "msmpeng.exe", "tela.exe",
})


def should_trim_process(
    name: str,
    pid: int,
    *,
    own_pid: int = 0,
    exclude_pids: set[int] | None = None,
) -> bool:
    """Whether a process is a safe target for PC-manager style working-set trim."""
    if pid <= 0 or (own_pid and pid == own_pid):
        return False
    if exclude_pids and pid in exclude_pids:
        return False
    lowered = str(name or "").strip().lower()
    if not lowered:
        return False
    if lowered in MEMORY_TRIM_SKIP_NAMES:
        return False
    if lowered.startswith("tela") and lowered.endswith(".exe"):
        return False
    return True


@dataclass(frozen=True)
class TrimReport:
    """Outcome of one PC-manager style working-set tidy pass."""

    trimmed: int = 0
    freed_bytes: int = 0
    denied: int = 0
    privileged: bool = False
    skipped_foreground: int = 0
    before_available_bytes: int = 0
    after_available_bytes: int = 0


def _windows_physical_available() -> int:
    raw = _windows_memory_info()
    return int(raw[1]) if raw else 0


def foreground_process_id() -> int:
    """PID owning the foreground window (Windows only), or 0 when unknown."""
    if os.name != "nt":
        return 0
    try:
        import ctypes
        from ctypes import wintypes
    except ImportError:
        return 0
    try:
        user32 = ctypes.windll.user32
        user32.GetForegroundWindow.restype = wintypes.HWND
        user32.GetWindowThreadProcessId.argtypes = [
            wintypes.HWND, ctypes.POINTER(wintypes.DWORD)
        ]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return 0
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return int(pid.value)
    except (AttributeError, OSError, ValueError):
        return 0


def _debug_privilege(ctypes_mod: Any, wintypes: Any):
    """Best-effort SeDebugPrivilege context manager (no UAC prompt).

    PC-manager class tools enable this token privilege so ``OpenProcess`` can
    reach elevated processes.  When WebUI is not running elevated, Windows
    denies the adjustment and we simply fall back to same-integrity processes.
    """
    from contextlib import nullcontext

    SE_DEBUG_NAME = "SeDebugPrivilege"
    TOKEN_ADJUST_PRIVILEGES = 0x0020
    TOKEN_QUERY = 0x0008
    SE_PRIVILEGE_ENABLED = 0x00000002

    class LUID(ctypes_mod.Structure):
        _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]

    class LUID_AND_ATTRIBUTES(ctypes_mod.Structure):
        _fields_ = [("Luid", LUID), ("Attributes", wintypes.DWORD)]

    class TOKEN_PRIVILEGES(ctypes_mod.Structure):
        _fields_ = [
            ("PrivilegeCount", wintypes.DWORD),
            ("Privileges", LUID_AND_ATTRIBUTES * 1),
        ]

    kernel32 = ctypes_mod.windll.kernel32
    advapi32 = ctypes_mod.windll.advapi32
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.OpenProcessToken.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, ctypes_mod.POINTER(wintypes.HANDLE)
    ]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    advapi32.LookupPrivilegeValueW.argtypes = [
        wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes_mod.POINTER(LUID)
    ]
    advapi32.AdjustTokenPrivileges.argtypes = [
        wintypes.HANDLE,
        wintypes.BOOL,
        ctypes_mod.POINTER(TOKEN_PRIVILEGES),
        wintypes.DWORD,
        ctypes_mod.POINTER(TOKEN_PRIVILEGES),
        ctypes_mod.POINTER(wintypes.DWORD),
    ]

    token = wintypes.HANDLE()
    if not kernel32.OpenProcessToken(
        kernel32.GetCurrentProcess(),
        TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
        ctypes_mod.byref(token),
    ):
        return nullcontext(False)
    luid = LUID()
    if not advapi32.LookupPrivilegeValueW(None, SE_DEBUG_NAME, ctypes_mod.byref(luid)):
        kernel32.CloseHandle(token)
        return nullcontext(False)

    desired = TOKEN_PRIVILEGES()
    desired.PrivilegeCount = 1
    desired.Privileges[0].Luid = luid
    desired.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED
    previous = TOKEN_PRIVILEGES()
    returned = wintypes.DWORD()
    ok = bool(
        advapi32.AdjustTokenPrivileges(
            token,
            False,
            ctypes_mod.byref(desired),
            ctypes_mod.sizeof(previous),
            ctypes_mod.byref(previous),
            ctypes_mod.byref(returned),
        )
        and ctypes_mod.windll.kernel32.GetLastError() != 1300  # ERROR_NOT_ALL_ASSIGNED
    )

    class _PrivilegeGuard:
        def __enter__(self) -> bool:
            return ok

        def __exit__(self, *_exc: Any) -> None:
            if ok and previous.PrivilegeCount:
                restore = TOKEN_PRIVILEGES()
                restore.PrivilegeCount = previous.PrivilegeCount
                restore.Privileges[0] = previous.Privileges[0]
                advapi32.AdjustTokenPrivileges(
                    token, False, ctypes_mod.byref(restore), 0, None, None
                )
            kernel32.CloseHandle(token)

    return _PrivilegeGuard()


def trim_other_processes_working_set_report(
    exclude_pids: set[int] | None = None,
    *,
    min_working_set_bytes: int = 30 * MIB,
) -> TrimReport:
    """PC-manager style tidy: trim idle working sets of other user processes.

    Improvements over a naive EmptyWorkingSet sweep:
    * best-effort ``SeDebugPrivilege`` so elevated processes are reachable when
      WebUI itself runs elevated (never triggers a UAC prompt);
    * ``QueryFullProcessImageNameW`` with ``PROCESS_QUERY_LIMITED_INFORMATION``
      so process names are available without ``PROCESS_VM_READ``;
    * skips the foreground window's process and sorts candidates by working-set
      size descending, avoiding thrashing what the user is actively using;
    * reports access-denied count and the real before/after physical available
      memory so logs explain why a pass did or did not help.

    Never kills processes and never frees commit memory directly; it only
    returns resident working-set pages to the OS standby/modified lists.
    """
    if os.name != "nt":
        return TrimReport()
    try:
        import ctypes
        from ctypes import wintypes
    except ImportError:
        return TrimReport()

    class PROCESS_MEMORY_COUNTERS_EX(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("PageFaultCount", wintypes.DWORD),
            ("PeakWorkingSetSize", ctypes.c_size_t),
            ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
            ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t),
            ("PeakPagefileUsage", ctypes.c_size_t),
            ("PrivateUsage", ctypes.c_size_t),
        ]

    PROCESS_QUERY_INFORMATION = 0x0400
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    PROCESS_SET_QUOTA = 0x0100
    PROCESS_VM_READ = 0x0010
    name_access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA
    counter_access = (
        PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA | PROCESS_VM_READ
    )
    kernel32 = ctypes.windll.kernel32
    psapi = ctypes.windll.psapi
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    psapi.EnumProcesses.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    psapi.EnumProcesses.restype = wintypes.BOOL
    psapi.GetModuleBaseNameW.argtypes = [wintypes.HANDLE, wintypes.HMODULE, wintypes.LPWSTR, wintypes.DWORD]
    psapi.GetModuleBaseNameW.restype = wintypes.DWORD
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
    psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
    psapi.EmptyWorkingSet.argtypes = [wintypes.HANDLE]
    psapi.EmptyWorkingSet.restype = wintypes.BOOL

    own_pid = os.getpid()
    excluded = set(exclude_pids or ())
    foreground_pid = foreground_process_id()
    before_available = _windows_physical_available()
    denied = 0
    skipped_foreground = 0

    with _debug_privilege(ctypes, wintypes) as privileged:
        size = 2048
        pid_list: list[int] = []
        while True:
            buffer = (wintypes.DWORD * size)()
            needed = wintypes.DWORD()
            if not psapi.EnumProcesses(ctypes.byref(buffer), ctypes.sizeof(buffer), ctypes.byref(needed)):
                return TrimReport(
                    denied=denied,
                    privileged=privileged,
                    skipped_foreground=skipped_foreground,
                    before_available_bytes=before_available,
                    after_available_bytes=before_available,
                )
            count = int(needed.value) // ctypes.sizeof(wintypes.DWORD)
            if count < size:
                pid_list = [int(buffer[i]) for i in range(count)]
                break
            size = count + 256

        candidates: list[tuple[int, str, int, Any]] = []
        for pid in pid_list:
            if pid <= 0 or pid == own_pid or pid in excluded:
                continue
            if foreground_pid and pid == foreground_pid:
                skipped_foreground += 1
                continue
            handle = kernel32.OpenProcess(name_access, False, pid)
            if not handle:
                denied += 1
                continue
            try:
                name_buf = ctypes.create_unicode_buffer(260)
                length = wintypes.DWORD(260)
                if not kernel32.QueryFullProcessImageNameW(
                    handle, 0, name_buf, ctypes.byref(length)
                ):
                    psapi.GetModuleBaseNameW(handle, None, name_buf, 260)
                name = name_buf.value
                if not should_trim_process(name, pid, own_pid=own_pid, exclude_pids=excluded):
                    continue
                counters = PROCESS_MEMORY_COUNTERS_EX()
                counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS_EX)
                if not psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                    # Some Windows builds require PROCESS_VM_READ for counters.
                    full = kernel32.OpenProcess(counter_access, False, pid)
                    if full:
                        kernel32.CloseHandle(handle)
                        handle = full
                        if not psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                            continue
                    else:
                        continue
                before = int(counters.WorkingSetSize)
                if before < min_working_set_bytes:
                    continue
                candidates.append((pid, name, before, handle))
                handle = None  # ownership transferred to candidates
            except (AttributeError, OSError, ValueError):
                continue
            finally:
                if handle:
                    kernel32.CloseHandle(handle)

        # Largest idle working sets first: PC-manager style targeted tidy.
        candidates.sort(key=lambda item: item[2], reverse=True)
        trimmed = 0
        freed_total = 0
        for pid, _name, before, handle in candidates:
            try:
                if not psapi.EmptyWorkingSet(handle):
                    continue
                after = before
                after_counters = PROCESS_MEMORY_COUNTERS_EX()
                after_counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS_EX)
                if psapi.GetProcessMemoryInfo(handle, ctypes.byref(after_counters), after_counters.cb):
                    after = int(after_counters.WorkingSetSize)
                trimmed += 1
                freed_total += max(0, before - after)
            except (AttributeError, OSError, ValueError):
                continue
            finally:
                kernel32.CloseHandle(handle)

    after_available = _windows_physical_available()
    return TrimReport(
        trimmed=trimmed,
        freed_bytes=freed_total,
        denied=denied,
        privileged=privileged,
        skipped_foreground=skipped_foreground,
        before_available_bytes=before_available,
        after_available_bytes=after_available,
    )


def trim_other_processes_working_set(
    exclude_pids: set[int] | None = None,
    *,
    min_working_set_bytes: int = 30 * MIB,
) -> tuple[int, int]:
    """Compatibility wrapper returning ``(trimmed_count, freed_bytes_estimate)``."""
    report = trim_other_processes_working_set_report(
        exclude_pids, min_working_set_bytes=min_working_set_bytes
    )
    return report.trimmed, report.freed_bytes


SYSTEM_MEMORY_LIST_INFORMATION = 0x50


MEMORY_EMPTY_WORKING_SETS = 2


MEMORY_PURGE_STANDBY_LIST = 4


MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST = 5


MEMORY_PURGE_MODIFIED_PAGE_LIST = 6


def enable_token_privilege(name: str) -> bool:
    """Enable one privilege on the current process token (best effort).

    ``NtSetSystemInformation(SystemMemoryListInformation, ...)`` requires
    ``SeProfileSingleProcessPrivilege`` (plus ``SeDebugPrivilege`` for some
    commands); both are held-but-disabled on an elevated admin token until
    explicitly enabled via ``AdjustTokenPrivileges``.
    """
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        class LUID(ctypes.Structure):
            _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]

        class LUID_AND_ATTRIBUTES(ctypes.Structure):
            _fields_ = [("Luid", LUID), ("Attributes", wintypes.DWORD)]

        class TOKEN_PRIVILEGES(ctypes.Structure):
            _fields_ = [
                ("PrivilegeCount", wintypes.DWORD),
                ("Privileges", LUID_AND_ATTRIBUTES * 1),
            ]

        kernel32 = ctypes.windll.kernel32
        advapi32 = ctypes.windll.advapi32
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.OpenProcessToken.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)
        ]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        advapi32.LookupPrivilegeValueW.argtypes = [
            wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.POINTER(LUID)
        ]
        advapi32.AdjustTokenPrivileges.argtypes = [
            wintypes.HANDLE, wintypes.BOOL, ctypes.POINTER(TOKEN_PRIVILEGES),
            wintypes.DWORD, ctypes.c_void_p, ctypes.c_void_p,
        ]
        token = wintypes.HANDLE()
        if not kernel32.OpenProcessToken(
            kernel32.GetCurrentProcess(), 0x0020 | 0x0008, ctypes.byref(token)
        ):
            return False
        try:
            luid = LUID()
            if not advapi32.LookupPrivilegeValueW(None, name, ctypes.byref(luid)):
                return False
            privileges = TOKEN_PRIVILEGES()
            privileges.PrivilegeCount = 1
            privileges.Privileges[0].Luid = luid
            privileges.Privileges[0].Attributes = 0x00000002  # SE_PRIVILEGE_ENABLED
            ok = bool(
                advapi32.AdjustTokenPrivileges(
                    token, False, ctypes.byref(privileges), 0, None, None
                )
            )
            return ok and kernel32.GetLastError() != 1300  # ERROR_NOT_ALL_ASSIGNED
        finally:
            kernel32.CloseHandle(token)
    except (AttributeError, OSError, ValueError):
        return False


def nt_memory_list_command(command: int) -> tuple[bool, int]:
    """Issue one kernel memory-list command (needs admin privileges).

    ``MEMORY_EMPTY_WORKING_SETS`` trims every process working set in one call
    (PC-manager style); ``MEMORY_PURGE_STANDBY_LIST`` drops the standby file
    cache; ``MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST`` drops only low-priority
    cache.  Enables ``SeProfileSingleProcessPrivilege`` / ``SeDebugPrivilege``
    first because the kernel command needs them.  Returns ``(ok, ntstatus)``.
    """
    if os.name != "nt":
        return False, 0
    try:
        enable_token_privilege("SeProfileSingleProcessPrivilege")
        enable_token_privilege("SeDebugPrivilege")
        import ctypes

        ntdll = ctypes.windll.ntdll
        ntdll.NtSetSystemInformation.argtypes = [
            ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong
        ]
        ntdll.NtSetSystemInformation.restype = ctypes.c_long
        value = ctypes.c_int(int(command))
        status = ntdll.NtSetSystemInformation(
            SYSTEM_MEMORY_LIST_INFORMATION,
            ctypes.byref(value),
            ctypes.sizeof(value),
        )
        return status == 0, int(status) & 0xFFFFFFFF
    except (AttributeError, OSError, ValueError):
        return False, -1


KILL_LIST_BLOCKED_NAMES = frozenset({
    "system", "registry", "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe",
    "services.exe", "lsass.exe", "lsaiso.exe", "svchost.exe", "dwm.exe",
    "explorer.exe", "msmpeng.exe", "python.exe", "pythonw.exe", "cmd.exe",
    "powershell.exe", "pwsh.exe", "conhost.exe",
})


def parse_kill_list(value: object) -> list[str]:
    """Parse the user whitelist of background exe names (max 20, safe only)."""
    if isinstance(value, (list, tuple)):
        raw_items = [str(item) for item in value]
    else:
        raw_items = re.split(r"[,;，；\s]+", str(value or ""))
    result: list[str] = []
    for item in raw_items:
        raw = str(item).strip().strip('"')
        name = re.split(r"[\\/]", raw)[-1].strip().lower()
        if not name or not name.endswith(".exe"):
            continue
        if name in KILL_LIST_BLOCKED_NAMES or name.startswith("tela"):
            continue
        if name not in result:
            result.append(name)
        if len(result) >= 20:
            break
    return result


def normalize_kill_list(value: object) -> str:
    return ", ".join(parse_kill_list(value))


def terminate_whitelisted_processes(
    names: list[str],
    *,
    exclude_pids: set[int] | None = None,
) -> list[str]:
    """Terminate background processes whose exe name is on the whitelist.

    Only exact basename matches; never touches this process, excluded PIDs
    (active render), foreground window process, or blocked/``tela*`` names.
    Returns labels like ``"chrome.exe(1234)"`` for terminated processes.
    """
    if os.name != "nt":
        return []
    targets = {name for name in parse_kill_list(names)}
    if not targets:
        return []
    try:
        import ctypes
        from ctypes import wintypes
    except ImportError:
        return []

    PROCESS_TERMINATE = 0x0001
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    access = PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION
    kernel32 = ctypes.windll.kernel32
    psapi = ctypes.windll.psapi
    psapi.EnumProcesses.argtypes = [
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)
    ]
    psapi.EnumProcesses.restype = wintypes.BOOL
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
    ]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel32.TerminateProcess.restype = wintypes.BOOL

    own_pid = os.getpid()
    excluded = set(exclude_pids or ())
    foreground_pid = foreground_process_id()
    size = 2048
    pids: list[int] = []
    while True:
        buffer = (wintypes.DWORD * size)()
        needed = wintypes.DWORD()
        if not psapi.EnumProcesses(
            ctypes.byref(buffer), ctypes.sizeof(buffer), ctypes.byref(needed)
        ):
            return []
        count = int(needed.value) // ctypes.sizeof(wintypes.DWORD)
        if count < size:
            pids = [int(buffer[i]) for i in range(count)]
            break
        size = count + 256

    terminated: list[str] = []
    for pid in pids:
        if pid <= 4 or pid == own_pid or pid in excluded or pid == foreground_pid:
            continue
        handle = kernel32.OpenProcess(access, False, pid)
        if not handle:
            continue
        try:
            name_buf = ctypes.create_unicode_buffer(260)
            length = wintypes.DWORD(260)
            if not kernel32.QueryFullProcessImageNameW(
                handle, 0, name_buf, ctypes.byref(length)
            ):
                continue
            base = Path(name_buf.value).name.lower()
            if base not in targets:
                continue
            if kernel32.TerminateProcess(handle, 1):
                terminated.append(f"{base}({pid})")
        except (AttributeError, OSError, ValueError):
            continue
        finally:
            kernel32.CloseHandle(handle)
    return terminated
