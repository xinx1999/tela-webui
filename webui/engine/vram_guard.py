"""Hardware-scaled auto VRAM budget and low-VRAM flag policy.

When ``vram_budget`` is blank / ``auto``, this module derives a budget from the
selected GPU's total VRAM by reserving ~1 GB for the desktop and OS (8 GB ->
7gb, 16 GB -> 15gb), scaling down only when another compute workload holds a
large share of VRAM.  On low-VRAM cards (<=13.5 GB) it also recommends
disabling codec preloading and enabling QKV chunking so VAE codecs stay out
of the way.

All probing is cached for a few seconds and degrades to ``None`` when
``nvidia-smi`` is unavailable, in which case auto simply passes no cap.
"""
from __future__ import annotations

import math
import os
import subprocess
import threading
import time
from typing import Any

_QUERY = [
    "nvidia-smi",
    "--query-gpu=index,name,memory.total,memory.free",
    "--format=csv,noheader,nounits",
]
_CACHE_TTL_S = 5.0
_CACHE_LOCK = threading.Lock()
_CACHE: dict[str, Any] = {"time": 0.0, "gpus": None}

# Cards at or below this capacity benefit from --preload-codecs off and
# --qkv-chunk auto (matches Tela-H3-Studio's small-GPU policy).
LOW_VRAM_MAX_GB = 13.5


def clear_cache() -> None:
    with _CACHE_LOCK:
        _CACHE["time"] = 0.0
        _CACHE["gpus"] = None


def _to_gb(mb: Any) -> float:
    try:
        value = float(str(mb).strip())
    except (TypeError, ValueError):
        return 0.0
    if value <= 0:
        return 0.0
    return round(value / 1024.0, 2)


def _query_nvidia_smi() -> list[dict[str, Any]]:
    try:
        completed = subprocess.run(
            _QUERY,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=4,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError, ValueError):
        return []
    if completed.returncode != 0:
        return []
    gpus: list[dict[str, Any]] = []
    for line in (completed.stdout or "").splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) < 4:
            continue
        try:
            index = int(parts[0])
        except ValueError:
            continue
        total_gb = _to_gb(parts[-2])
        free_gb = _to_gb(parts[-1])
        if total_gb <= 0:
            continue
        gpus.append(
            {
                "index": index,
                "name": ",".join(parts[1:-2]).strip(),
                "total_gb": total_gb,
                "free_gb": free_gb,
            }
        )
    return sorted(gpus, key=lambda item: item["index"])


def _parse_device_index(device: Any) -> int | None:
    text = str(device or "").strip().lower()
    if not text or text == "auto":
        return None
    if text.startswith("cuda:"):
        text = text.split(":", 1)[1]
    try:
        return int(text)
    except ValueError:
        return None


def gpu_memory_snapshot(
    device: Any = "",
    *,
    force: bool = False,
) -> dict[str, Any] | None:
    """Return ``{index,name,total_gb,free_gb}`` for the selected GPU or None."""
    now = time.monotonic()
    with _CACHE_LOCK:
        gpus = _CACHE.get("gpus")
        if force or gpus is None or now - float(_CACHE.get("time") or 0.0) >= _CACHE_TTL_S:
            gpus = _query_nvidia_smi()
            _CACHE["gpus"] = gpus
            _CACHE["time"] = now
    if not gpus:
        return None
    index = _parse_device_index(device)
    if index is not None:
        for gpu in gpus:
            if gpu["index"] == index:
                return dict(gpu)
        return None
    # "auto" / empty: prefer the card with the most free memory, tie-break by index.
    return dict(max(gpus, key=lambda item: (item["free_gb"], -item["index"])))


def compute_safe_vram_gb(total_gb: float, free_gb: float = 0.0) -> float:
    """Auto VRAM budget scaled to the card: total VRAM minus 1 GB reserve.

    Simple hardware-scaled rule (shared verbatim with SettingsModal's
    ``computeSafeVramGb`` so recommendation and injected flag always agree):
    8 GB -> 7gb, 12 GB -> 11gb, 16 GB -> 15gb, 24 GB -> 23gb.  Tela treats
    ``--vram-budget`` as an activation planning budget and offloads weights
    itself, so reserving ~1 GB for the desktop/compositor gives Tela enough
    single-pass headroom while avoiding WDDM contention.

    Ordinary desktop/browser VRAM churn (already excluded from ``free``) must
    not push the budget down a second time; only pull down when free VRAM drops
    well below the 1 GB-reserved target because another compute workload (such
    as a local LLM) is actively holding memory.
    """
    try:
        total = float(total_gb or 0.0)
        free = float(free_gb or 0.0)
    except (TypeError, ValueError):
        return 0.0
    if total <= 0:
        return 0.0
    idle_avail = max(3.5, total - 1.0)
    jitter_band = max(0.8, idle_avail * 0.2)
    if free > 0 and free >= total * 0.45 and free < idle_avail - jitter_band:
        return round(max(3.5, free - 0.4), 1)
    return round(idle_avail, 1)


def format_vram_budget_gb(safe_gb: float, total_gb: float) -> str:
    """Turn a safety line into a Tela ``--vram-budget`` value."""
    try:
        safe = float(safe_gb or 0.0)
        total = float(total_gb or 0.0)
    except (TypeError, ValueError):
        return ""
    if safe <= 0:
        return ""
    if 0 < total <= 7.0:
        # Tela-H3-Studio uses 4600mb on the <=7 GB tier when it fits.
        if safe >= 4.5:
            return "4600mb"
        return f"{max(4, int(math.floor(safe + 1e-6)))}gb"
    # Round to the nearest whole GB rather than flooring: flooring turns 5.9
    # into "5gb" and throws away nearly a whole GiB of planning budget.
    cap_gb = max(4, int(math.floor(safe + 0.5)))
    if total > 0:
        cap_gb = min(cap_gb, max(4, int(math.floor(total - 0.5))))
    return f"{cap_gb}gb"


_UNSET = object()


def resolve_vram_plan(
    value: Any,
    device: Any = "",
    *,
    snapshot: dict[str, Any] | None | object = _UNSET,
) -> dict[str, Any]:
    """Resolve the ``vram_budget`` setting into the effective CLI plan.

    Returns ``budget`` (empty means pass no flag), ``source``
    (``explicit`` / ``auto_safe`` / ``auto``), GPU info, ``safe_gb`` and
    ``low_vram`` (<=13.5 GB card, auto codec preload off).
    """
    cleaned = str(value or "").strip()
    explicit = cleaned if cleaned and cleaned.lower() != "auto" else ""
    if snapshot is _UNSET:
        snapshot = gpu_memory_snapshot(device)
    if not isinstance(snapshot, dict):
        snapshot = None
    total_gb = float(snapshot.get("total_gb") or 0.0) if snapshot else 0.0
    free_gb = float(snapshot.get("free_gb") or 0.0) if snapshot else 0.0
    safe_gb = compute_safe_vram_gb(total_gb, free_gb) if total_gb > 0 else 0.0
    low_vram = bool(total_gb > 0 and total_gb <= LOW_VRAM_MAX_GB + 1e-6)
    if explicit:
        budget, source = explicit, "explicit"
    elif snapshot is not None and safe_gb > 0:
        budget = format_vram_budget_gb(safe_gb, total_gb)
        source = "auto_safe" if budget else "auto"
    else:
        budget, source = "", "auto"
    return {
        "budget": budget,
        "source": source,
        "device": snapshot.get("index") if snapshot else None,
        "name": str(snapshot.get("name") or "") if snapshot else "",
        "total_gb": round(total_gb, 2),
        "free_gb": round(free_gb, 2),
        "safe_gb": round(safe_gb, 1),
        "low_vram": low_vram,
    }
