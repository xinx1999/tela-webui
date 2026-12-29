"""Host memory accounting for Tela's decode-time guard.

Tela refuses the VAE decode stage unless ``os::require_host_ram()`` sees
enough *host* memory for the whole decoded RGB clip:

    headroom = min(available, commit_available) - reserve(total)
    reserve  = min(total / 4, clamp(total / 8, 512 MiB, 4 GiB))

On Windows ``available`` is free physical RAM (plus reclaimable working
set) and ``commit_available`` is ``ullAvailPageFile`` (commit limit minus
committed).  Passing ``--ram-budget`` replaces ``total`` with the budget
value and clamps both figures to ``budget - own committed memory``.

This module mirrors that arithmetic so the WebUI can wait for memory
*before* launching a render instead of sampling for minutes and failing at
the very last step.  It imports only the standard library.
"""

from __future__ import annotations

import math
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

GIB = 1 << 30
MIB = 1 << 20

#: Extra headroom asked on top of the decoded frame requirement so other
#: programs (browser, local LLM) can grow a little during the render.
MIN_SAFETY_MARGIN_BYTES = 512 * MIB

#: When headroom is still this far above the safety line, the real-time guard
#: does nothing at all: cleaning with plenty of room only causes needless page
#: faults / cache eviction and buys no safety.
CLEAN_TRIGGER_MARGIN_BYTES = 1 * GIB

#: How long a render waits for memory to free up before starting anyway,
#: leaving the final say to Tela.  Override with TELA_WEBUI_RAM_WAIT_S.
DEFAULT_WAIT_SECONDS = 300.0

#: Resident commit below this level is considered tight on desktop systems.
#: Tela-H3-Studio recommends a 45-65 GB Windows page file for <= 32 GB RAM.
TIGHT_COMMIT_BYTES = 8 * GIB
TIGHT_HEADROOM_BYTES = 2 * GIB


@dataclass(frozen=True)
class HostMemory:
    physical_total_bytes: int
    physical_available_bytes: int
    commit_limit_bytes: int
    commit_available_bytes: int
    reserve_bytes: int
    headroom_bytes: int
    budget_bytes: int | None


def parse_budget_bytes(value: object) -> int | None:
    """Parse a Tela budget spec (``8gb`` / ``4600mb`` / ``auto``) into bytes.

    Mirrors ``parse_budget_env_str`` in ``os/mem.cpp``: ``gb``/``gib``/``g``
    are binary GiB, ``mb``/``mib``/``m`` are MiB, ``auto`` or blank means
    "unset" and returns ``None``.
    """
    text = str(value or "").strip().lower()
    if not text or text == "auto":
        return None
    multiplier = GIB
    number = ""
    for suffix in ("gib", "gb", "g"):
        if text.endswith(suffix):
            number = text[: -len(suffix)].strip()
            break
    if not number:
        for suffix in ("mib", "mb", "m"):
            if text.endswith(suffix):
                multiplier = MIB
                number = text[: -len(suffix)].strip()
                break
    if not number:
        return None
    try:
        amount = float(number)
    except ValueError:
        return None
    if not math.isfinite(amount) or amount <= 0:
        return None
    return int(amount * multiplier)


def reserve_bytes(total_bytes: int) -> int:
    """Mirror ``os::host_reserve_bytes``."""
    if total_bytes <= 0:
        return 0
    eighth = max(512 * MIB, min(4 * GIB, total_bytes // 8))
    return min(total_bytes // 4, eighth)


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


def _linux_memory_info() -> tuple[int, int, int, int] | None:
    try:
        lines = Path("/proc/meminfo").read_text(encoding="ascii", errors="replace").splitlines()
    except OSError:
        return None
    values: dict[str, int] = {}
    for line in lines:
        name, _, rest = line.partition(":")
        token = rest.strip().split(" ")[0]
        if token.isdigit():
            values[name.strip()] = int(token) * 1024
    total = values.get("MemTotal", 0)
    available = values.get("MemAvailable", 0)
    if total <= 0 or available <= 0:
        return None
    # Tela on Linux reports commit_available = MemAvailable.
    commit_limit = values.get("CommitLimit", 0)
    return total, available, commit_limit, available


def required_headroom_bytes(need_bytes: int) -> int:
    """Minimum headroom the WebUI wants before launching a render.

    The decode buffer itself plus a margin (at least 512 MiB, or half the
    buffer for long clips) so other programs can keep growing a little.
    """
    need = max(0, int(need_bytes))
    return need + max(MIN_SAFETY_MARGIN_BYTES, need // 2)


def pagefile_settings() -> list[dict[str, Any]]:
    """Windows page-file configuration (initial / maximum MB) from the registry.

    Returns an empty list on other systems or when the registry value cannot
    be read.  ``max_mb <= 0`` means Windows manages the size automatically.
    """
    if os.name != "nt":
        return []
    try:
        import winreg

        key_path = (
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management"
        )
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key_path) as key:
            raw, _kind = winreg.QueryValueEx(key, "PagingFiles")
    except (ImportError, OSError, TypeError, ValueError):
        return []
    entries = raw if isinstance(raw, (list, tuple)) else str(raw or "").split("\x00")
    result: list[dict[str, Any]] = []
    for entry in entries:
        text = str(entry or "").strip()
        if not text:
            continue
        parts = text.split()
        initial = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
        maximum = int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else 0
        result.append(
            {"path": parts[0], "initial_mb": initial, "max_mb": maximum}
        )
    return result


def pagefile_capacity(pagefiles: list[dict[str, Any]]) -> tuple[int, bool]:
    """Return ``(largest_configured_max_mb, system_managed)`` for page files."""
    if not pagefiles:
        return 0, False
    if any(int(item.get("max_mb") or 0) <= 0 for item in pagefiles):
        return 0, True
    return max(int(item.get("max_mb") or 0) for item in pagefiles), False


def system_memory_info() -> tuple[int, int, int, int] | None:
    """Return ``(total_phys, avail_phys, commit_limit, commit_available)``."""
    if os.name == "nt":
        return _windows_memory_info()
    if sys.platform.startswith("linux"):
        return _linux_memory_info()
    return None


def host_memory_snapshot(
    ram_budget: object = "",
    *,
    process_commit_bytes: int = 0,
) -> HostMemory | None:
    """Compute the same headroom Tela would see right now.

    ``process_commit_bytes`` is only used for the ``--ram-budget`` clamp;
    for a render that has not started yet it is zero.
    """
    raw = system_memory_info()
    if raw is None:
        return None
    physical_total, physical_available, commit_limit, commit_available = raw
    total = physical_total
    available = physical_available
    commit = commit_available
    budget = parse_budget_bytes(ram_budget)
    if budget is not None:
        cap = max(0, budget - max(0, int(process_commit_bytes)))
        total = budget
        available = min(available, cap)
        commit = min(commit, cap)
    reserve = reserve_bytes(total)
    headroom = max(0, min(available, commit) - reserve)
    return HostMemory(
        physical_total_bytes=physical_total,
        physical_available_bytes=physical_available,
        commit_limit_bytes=commit_limit,
        commit_available_bytes=commit_available,
        reserve_bytes=reserve,
        headroom_bytes=headroom,
        budget_bytes=budget,
    )


# --- Decoded frame count (mirrors video_vae.cpp / geometry.cpp) -------------


def round_up_frames(frames: int) -> int:
    if frames < 0:
        raise ValueError("frames must be non-negative")
    remainder = (5 - (frames % 17) + 17) % 17
    return frames + remainder


def latent_frames(frames: int) -> int:
    if frames <= 0:
        return 0
    if frames == 1:
        return 1
    return 2 if frames <= 5 else (frames - 5) // 17 * 5 + 2


def _decode_temporal_chunks(z_len: int) -> tuple[int, int]:
    pseudo = z_len + 3  # k_token_drop
    pad = (5 - (pseudo % 5)) % 5  # k_tokens_chunk_size
    pseudo += pad
    chunks = pseudo // 5 - 1
    if chunks < 1:
        pad += 5
        chunks += 1
    return pad, chunks


def _chunk_frames(chunk: int, z_t: int) -> tuple[int, int]:
    t0 = chunk * 5
    t1 = min(t0 + 5 + 2, z_t)  # k_tokens_chunk_size + k_token_overlap
    clip_frames = max(0, t1 - t0) * 4  # k_vae_ratio_t

    def part(index: int) -> int:
        f0 = index * 20  # k_chunk_dec = 5 * 4
        f1 = min(f0 + 20, clip_frames)
        return max(0, f1 - f0 - 3)  # k_frame_pre_padding

    return part(0), part(1)


def _decode_temporal_pad_frames(z_len_padded: int, pad_tokens: int) -> int:
    if pad_tokens <= 0:
        return 0
    intra_tail = 17 % 4  # k_clip_length % k_vae_ratio_t
    z_before = z_len_padded - pad_tokens
    total = 0
    for k in range(pad_tokens):
        total += intra_tail if (z_before + k) % 5 == 0 else 4
    return total


def output_frames(latent_t: int) -> int:
    """Mirror ``vae::Decoder::output_frames``."""
    if latent_t <= 0:
        return 0
    if latent_t == 1:
        return 1
    pad, chunks = _decode_temporal_chunks(latent_t)
    z_len = latent_t + pad
    total = 0
    final_overlap = 0
    for chunk in range(chunks):
        part0, part1 = _chunk_frames(chunk, z_len)
        total += part0
        final_overlap = part1
    return total + final_overlap - _decode_temporal_pad_frames(z_len, pad)


def decoded_frame_count(frames: int) -> int:
    """Pixel frames produced for a requested frame count."""
    if frames <= 0:
        return 0
    return output_frames(latent_frames(round_up_frames(int(frames))))


def decode_need_bytes(frames: int, width: int, height: int) -> int:
    """Host bytes Tela requires before VAE decode: ``frames * H * W * 3``."""
    if frames <= 0 or width <= 0 or height <= 0:
        return 0
    return decoded_frame_count(frames) * int(width) * int(height) * 3


def decode_need_bytes_for_job(params: dict[str, Any]) -> int:
    """Decode frame buffer for a render job, or 0 when the guard does not apply."""
    try:
        if str(params.get("mode") or "") == "image":
            return 0
        kind = str(params.get("kind") or "render")
        if kind not in {"render", ""}:
            return 0
        frames = int(params.get("frames") or 0)
        width = int(params.get("width") or 0)
        height = int(params.get("height") or 0)
    except (TypeError, ValueError):
        return 0
    return decode_need_bytes(frames, width, height)


def auto_cleanup_enabled(setting: object = None) -> bool:
    """Whether low-memory cleanup should run.

    ``setting`` is the persisted ``ram_auto_clean`` WebUI setting; when
    omitted the historical default (enabled) is used.  The environment
    variable stays a hard kill switch for headless / debugging runs.
    """
    raw = str(os.environ.get("TELA_WEBUI_RAM_AUTO_CLEAN") or "").strip().lower()
    if raw in {"0", "off", "false", "no", "disabled"}:
        return False
    if setting is None:
        return True
    return bool(setting)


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


#: System-critical/shell processes whose working set must never be trimmed.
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


def headroom_bottleneck(snapshot: HostMemory) -> str:
    """Which OS limit is actually holding back ``headroom`` right now."""
    tolerance = 64 * MIB
    if snapshot.commit_available_bytes + tolerance < snapshot.physical_available_bytes:
        return "commit"
    if snapshot.physical_available_bytes + tolerance < snapshot.commit_available_bytes:
        return "physical"
    return "balanced"


# --- Kernel-level memory list commands (NtSetSystemInformation) -------------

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


# --- Optional whitelist process termination --------------------------------

#: Never terminate these even when a user lists them.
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


def describe_cleanup(notes: list[str]) -> str:
    if not notes:
        return (
            "[mem] 内存余量低于安全线；未找到可自动清理的项目"
            "（本地 LLM 未加载模型、无残留溢出目录），继续等待其它程序释放内存。"
        )
    return "[mem] 内存余量低于安全线，已自动清理：" + "；".join(notes) + "。"


def wait_timeout_seconds() -> float:
    raw = str(os.environ.get("TELA_WEBUI_RAM_WAIT_S") or "").strip()
    if raw:
        try:
            value = float(raw)
        except ValueError:
            value = 0.0
        if math.isfinite(value) and value >= 0:
            return value
    return DEFAULT_WAIT_SECONDS


# --- Default spill directory ------------------------------------------------


def resolve_spill_dir(settings: dict[str, Any], output_path: Path | str | None = None) -> str:
    """Return the configured spill dir or ``<output_dir>/spill`` by default.

    Keeping spillover next to the outputs avoids falling back to the system
    drive's user cache, and the engine creates missing directories itself.
    """
    configured = str(settings.get("spill_dir") or "").strip()
    if configured:
        return configured
    root = str(settings.get("output_dir") or "").strip()
    if not root and output_path is not None:
        root = str(Path(output_path).parent)
    if not root:
        cache = os.environ.get("TELA_CACHE")
        return str(Path(cache) / "spill" if cache else Path.home() / ".cache" / "tela" / "spill")
    return str(Path(root) / "spill")


# --- Human readable messages ------------------------------------------------


def gib_text(value: int) -> str:
    return f"{value / GIB:.2f} GiB"


def mib_text(value: int) -> str:
    if value >= GIB:
        return gib_text(value)
    return f"{value / MIB:.0f} MiB"


def budget_text(budget_bytes: int | None) -> str:
    if budget_bytes is None:
        return "自动"
    return f"{budget_bytes / GIB:.2f} GiB"


def _snapshot_facts(snapshot: HostMemory) -> str:
    return (
        f"可用物理 {gib_text(snapshot.physical_available_bytes)}，"
        f"提交余量 {gib_text(snapshot.commit_available_bytes)} "
        f"(上限 {gib_text(snapshot.commit_limit_bytes)})，"
        f"预留 {gib_text(snapshot.reserve_bytes)}，"
        f"内存预算 {budget_text(snapshot.budget_bytes)}"
    )


def describe_ready(snapshot: HostMemory, need_bytes: int) -> str:
    return (
        f"[mem] 解码预留 {mib_text(need_bytes)} 主机内存，当前余量 {gib_text(snapshot.headroom_bytes)}"
        f"（{_snapshot_facts(snapshot)}），直接启动 Tela。"
    )


def describe_waiting(snapshot: HostMemory, need_bytes: int, required_bytes: int, timeout_s: int) -> str:
    return (
        f"[mem] 等待主机内存：解码需要 {mib_text(need_bytes)}，安全线 {mib_text(required_bytes)}，"
        f"当前余量仅 {gib_text(snapshot.headroom_bytes)}（{_snapshot_facts(snapshot)}）；"
        f"先不启动 Tela，最多等待 {timeout_s} 秒，可随时取消任务。"
    )


def describe_recovered(snapshot: HostMemory, need_bytes: int) -> str:
    return (
        f"[mem] 内存余量已恢复：余量 {gib_text(snapshot.headroom_bytes)}，"
        f"解码预留 {mib_text(need_bytes)}，继续启动 Tela。"
    )


def describe_timeout(snapshot: HostMemory, need_bytes: int, required_bytes: int) -> str:
    return (
        f"[mem] 等待超时，内存余量仍不足（余量 {gib_text(snapshot.headroom_bytes)} < 安全线 "
        f"{mib_text(required_bytes)}，解码需要 {mib_text(need_bytes)}）。"
        "继续启动 Tela，但解码阶段可能失败；请关闭浏览器/本地 LLM 等占内存程序，"
        "或扩大 Windows 虚拟内存后再试。"
    )


def _memory_warning(
    snapshot: HostMemory, pagefiles: list[dict[str, Any]] | None = None
) -> str:
    pagefiles = pagefiles or []
    ceiling_mb, managed = pagefile_capacity(pagefiles)
    if snapshot.commit_available_bytes < TIGHT_COMMIT_BYTES:
        if os.name == "nt" and (
            managed or ceiling_mb >= 45000
        ) and snapshot.physical_total_bytes <= 32.5 * GIB:
            # The page file is already configured to grow (45-65 GB or system
            # managed); only warn when headroom is genuinely tiny.
            if snapshot.commit_available_bytes >= TIGHT_HEADROOM_BYTES:
                return ""
            return (
                f"提交内存余量很低（{gib_text(snapshot.commit_available_bytes)}）。"
                "页面文件已配置为可增长（系统管理或上限 ≥45 GB），"
                "Windows 会按需扩展；渲染前仍建议关闭浏览器、本地 LLM 等占内存程序。"
            )
        tip = (
            "建议把 Windows 虚拟内存（页面文件）调到 45–65 GB 并放到 SSD 上"
            if os.name == "nt"
            else "建议增大 swap 或在渲染前释放内存"
        )
        return (
            f"提交内存余量仅 {gib_text(snapshot.commit_available_bytes)}"
            f"（上限 {gib_text(snapshot.commit_limit_bytes)}）。{tip}；"
            "渲染解码需要一次性留出数百 MB 至 1 GB 以上的主机内存。"
        )
    if snapshot.physical_total_bytes <= 32.5 * GIB and pagefiles and os.name == "nt":
        if not managed and 0 < ceiling_mb < 45000:
            return (
                f"Windows 页面文件上限约 {ceiling_mb / 1024:.0f} GB 偏小；"
                "物理内存不超过 32 GB 的机器建议设为 45–65 GB 并放在 SSD 上"
                "（改完需重启）。"
            )
    if snapshot.headroom_bytes < TIGHT_HEADROOM_BYTES:
        return (
            f"可用内存余量偏紧（{gib_text(snapshot.headroom_bytes)}），"
            "渲染前建议关闭浏览器、本地 LLM 等占内存程序。"
        )
    return ""


LIGHT_LABELS = {"ok": "绿灯", "warn": "黄灯", "error": "红灯"}


def traffic_light(
    snapshot: HostMemory | None,
    need_bytes: int,
    *,
    pagefiles: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Pre-render commit / decode memory check as a red-yellow-green light.

    * green  - current headroom covers the decode safety line with spare room;
    * yellow - still above the line, but the margin is thin or the Windows
      page file configuration leaves little room for unexpected growth;
    * red    - headroom is below the decode safety line, so Tela would likely
      abort at the VAE decode step ("needs ... host RAM").
    """
    need = max(0, int(need_bytes))
    if pagefiles is None:
        pagefiles = pagefile_settings()
    if snapshot is None:
        return {
            "level": "warn",
            "label": "暂不可用",
            "applicable": False,
            "summary": "无法读取主机内存信息，暂不能完成提交内存体检。",
            "reasons": [],
            "need_gib": round(need / GIB, 3),
            "required_gib": None,
            "headroom_gib": None,
            "commit_available_gib": None,
            "commit_limit_gib": None,
            "commit_required_gib": None,
        }
    required = required_headroom_bytes(need)
    reserve = snapshot.reserve_bytes
    headroom = snapshot.headroom_bytes
    commit_available = snapshot.commit_available_bytes
    commit_limit = snapshot.commit_limit_bytes
    commit_required = reserve + required
    metrics = {
        "need_gib": round(need / GIB, 3),
        "required_gib": round(required / GIB, 3),
        "headroom_gib": round(headroom / GIB, 2),
        "commit_available_gib": round(commit_available / GIB, 2),
        "commit_limit_gib": round(commit_limit / GIB, 2),
        "commit_required_gib": round(commit_required / GIB, 2),
    }
    if need <= 0:
        return {
            "level": "ok",
            "label": "无需检查",
            "applicable": False,
            "summary": "当前任务不需要视频解码主机内存检查。",
            "reasons": [],
            **metrics,
        }

    facts = (
        f"提交余量 {gib_text(commit_available)} / 上限 {gib_text(commit_limit)}，"
        f"当前内存余量 {gib_text(headroom)}，安全线 {gib_text(required)}，"
        f"解码需要 {mib_text(need)}"
    )
    reasons: list[str] = []
    if headroom < required:
        level = "error"
        reasons.append("当前内存余量低于本次解码安全线")
        summary = (
            f"红灯：提交内存不足。{facts}。直接渲染很可能在 VAE 解码阶段失败；"
            "请先关闭浏览器、本地 LLM 等占内存程序，或把 Windows 虚拟内存调到 45–65 GB（SSD）。"
        )
    else:
        comfort = max(int(required * 1.25), TIGHT_HEADROOM_BYTES)
        thin = headroom < comfort
        config_warning = _memory_warning(snapshot, pagefiles)
        if thin:
            reasons.append("内存余量仅略高于解码安全线")
        if config_warning:
            reasons.append(str(config_warning).rstrip("。"))
        if thin or config_warning:
            level = "warn"
            detail = "；".join(reasons)
            summary = (
                f"黄灯：提交内存偏紧。{facts}。{detail}。"
                "仍可渲染：启动前若低于安全线会自动等待，并可按设置自动清理；"
                "建议先关闭浏览器、本地 LLM 等占内存程序。"
            )
        else:
            level = "ok"
            summary = f"绿灯：提交内存充足。{facts}；可以直接开始生成。"
    return {
        "level": level,
        "label": LIGHT_LABELS[level],
        "applicable": True,
        "summary": summary,
        "reasons": reasons,
        **metrics,
    }


def report(
    snapshot: HostMemory | None,
    budget_label: str = "",
    *,
    budget_source: str = "explicit",
) -> dict[str, Any]:
    """JSON-friendly summary for ``GET /api/system/memory``.

    ``budget_source`` describes why the effective budget flag is set:
    ``explicit`` (user setting) or ``auto`` (no cap; legacy ``auto_tight``
    is no longer injected).
    """
    pagefiles = pagefile_settings()
    if snapshot is None:
        return {
            "available": False,
            "budget": str(budget_label or ""),
            "budget_source": str(budget_source or ""),
            "pagefiles": pagefiles,
            "warning": "",
        }
    values = {
        "physical_total_gib": snapshot.physical_total_bytes / GIB,
        "physical_available_gib": snapshot.physical_available_bytes / GIB,
        "commit_limit_gib": snapshot.commit_limit_bytes / GIB,
        "commit_available_gib": snapshot.commit_available_bytes / GIB,
        "reserve_gib": snapshot.reserve_bytes / GIB,
        "headroom_gib": snapshot.headroom_bytes / GIB,
    }
    payload: dict[str, Any] = {
        "available": True,
        "budget": str(budget_label or ""),
        "budget_gib": (snapshot.budget_bytes / GIB) if snapshot.budget_bytes else None,
        "budget_source": str(budget_source or ""),
        "pagefiles": pagefiles,
        "warning": _memory_warning(snapshot, pagefiles),
    }
    payload.update({key: round(value, 2) for key, value in values.items()})
    return payload
