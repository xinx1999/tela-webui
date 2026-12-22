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
_VERSION_CORE_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)")

# Semantic capability rules: capability name -> (min tela version, required flags).
# Versions come from sfumato-ai/tela release notes; capabilities whose version
# is not recorded use `None` and fall back to flag probing only.
SEMANTIC_CAPABILITY_RULES: dict[str, tuple[str | None, tuple[str, ...]]] = {
    "vram_budget": (None, ("--vram-budget",)),
    "ram_budget": (None, ("--ram-budget",)),
    "spill_dir": (None, ("--spill-dir",)),
    "metadata": ("0.5.21", ("--metadata",)),
    "guidance": ("0.5.21", ("--guidance",)),
    "slg": ("0.5.21", ("--slg",)),
    "refiner_residency": ("0.5.21", ("--refiner-residency",)),
    "dub": ("0.5.21", ("--dub",)),
    "extend": ("0.5.21", ("--extend",)),
    "vae_video_dec_fp16": ("0.5.22", ("--quant",)),
    "video_codec_nvenc": ("0.5.24", ("--video-codec",)),
    "video_preset": ("0.5.24", ("--video-preset",)),
    "video_vae": (None, ("--video-vae",)),
    "audio_vae": (None, ("--audio-vae",)),
    "vae": ("0.5.26", ("--vae",)),
    "snapback": ("0.5.26", ("--snapback",)),
    "remake": (None, ("--remake",)),
    "preview": (None, ("--preview",)),
    "spark_reblock_reuse": (None, ("--spark-reblock-reuse",)),
    "latent_upscaler": (None, ("--latent-upscaler",)),
    "shots": (None, ("--shots",)),
    "cuda_graph": (None, ("--cuda-graph",)),
    "step_cache": (None, ("--step-cache",)),
    "ref_tokens": (None, ("--ref-tokens",)),
    "swiglu_quant": (None, ("--swiglu-quant",)),
    "qkv_chunk": (None, ("--qkv-chunk",)),
    "preload_codecs": (None, ("--preload-codecs",)),
    "gpu_limit": (None, ("--gpu-limit",)),
    "diff_diffusion": (None, ("--diff-diffusion",)),
    "facefix": (None, ("--facefix",)),
    "ref_vlm_drop": (None, ("--ref-vlm-drop",)),
    "ref_cache": (None, ("--ref-cache",)),
    "pins": (None, ("--pins",)),
    "keyframe_until": (None, ("--keyframe-until",)),
    "window": (None, ("--window-frames",)),
    "controlnet": (None, ("--controlnet",)),
    "spectral": (None, ("--spectral",)),
    "dial": (None, ("--dial",)),
    "refmod": (None, ("--refmod",)),
    "spark": (None, ("--spark",)),
    "quant": (None, ("--quant",)),
    "lora": (None, ("--lora",)),
    "offline": (None, ("--offline",)),
}


def parse_version(text: Any) -> tuple[int, int, int] | None:
    """Extract a comparable (major, minor, patch) tuple from a version string."""
    raw = str(text or "")
    match = _VERSION_CORE_RE.search(raw)
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def version_at_least(
    current: str | tuple[int, int, int] | None,
    minimum: str | None,
) -> bool:
    """Return True when current >= minimum; unknown versions never gate."""
    if not minimum:
        return True
    current_tuple = current if isinstance(current, tuple) else parse_version(current)
    minimum_tuple = parse_version(minimum)
    if current_tuple is None or minimum_tuple is None:
        return True
    return current_tuple >= minimum_tuple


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


def derive_capabilities(
    probe: dict[str, Any] | None,
    doctor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Combine `--help` probing with `doctor --json` version into semantic caps.

    Resolution order per capability:
    1. Probe succeeded -> every required flag must be present (and the version
       must satisfy the rule when a version is known).
    2. Probe failed but a version is known -> gate by the rule's min version.
    3. Otherwise -> legacy fallback: capability enabled.
    """
    result = dict(probe or {})
    flags = {str(item).lower() for item in (result.get("flags") or [])}
    probed = bool(result.get("probed"))

    doctor_version = ""
    if isinstance(doctor, dict):
        doctor_version = str(
            doctor.get("tela_version") or doctor.get("version") or ""
        ).strip()
    version_text = doctor_version or str(result.get("version") or "").strip()
    version_tuple = parse_version(version_text)

    semantic: dict[str, bool] = {}
    for name, (min_version, required_flags) in SEMANTIC_CAPABILITY_RULES.items():
        version_ok = version_at_least(version_tuple, min_version)
        if probed:
            flag_ok = all(flag in flags for flag in required_flags)
            semantic[name] = bool(version_ok and flag_ok)
        elif version_tuple is not None and min_version:
            semantic[name] = bool(version_ok)
        else:
            semantic[name] = True

    result["semantic"] = semantic
    if version_text:
        result["version"] = version_text
    result["version_tuple"] = list(version_tuple) if version_tuple else []
    return result


def supports_flag(capabilities: dict[str, Any] | None, flag: str) -> bool:
    """Return True unless probing succeeded and explicitly omitted the flag.

    When probing failed but a version is known, flags tied to a version-gated
    capability are refused on engines older than that capability.
    """
    if not isinstance(capabilities, dict):
        return True
    lowered = flag.lower()
    probed = bool(capabilities.get("probed"))
    flags = {
        str(item).lower() for item in (capabilities.get("flags") or [])
    }
    if probed:
        return lowered in flags
    version = parse_version(capabilities.get("version") or "")
    if version is not None:
        for min_version, required_flags in SEMANTIC_CAPABILITY_RULES.values():
            if min_version and lowered in required_flags:
                if not version_at_least(version, min_version):
                    return False
    return True


def supports_capability(
    capabilities: dict[str, Any] | None,
    name: str,
) -> bool:
    """Check a semantic capability name (e.g. `video_codec_nvenc`)."""
    if not isinstance(capabilities, dict):
        return True
    semantic = capabilities.get("semantic")
    if isinstance(semantic, dict) and name in semantic:
        return bool(semantic[name])
    rule = SEMANTIC_CAPABILITY_RULES.get(name)
    if rule:
        return all(supports_flag(capabilities, flag) for flag in rule[1])
    return True
