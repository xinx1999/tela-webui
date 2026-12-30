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

# Family-specific options validated by the engine's family option parser rather
# than listed in generic `tela render --help`. Their absence from `--help` is
# NOT evidence that the engine lacks them: on 0.5.26 the real engine accepts
# `--snapback on` and `--vae` for Ideogram 4.6 even though `render --help` does
# not enumerate them. Gate these by their semantic version rule instead.
FAMILY_OPTION_FLAGS: frozenset[str] = frozenset({"--snapback", "--vae"})

# Tela 0.5.26 H3 族选项在引擎参数表注册并可用，但未写入通用 `render --help` 文本
# （已用 tela 0.5.26 二进制逐个传非法值实测确认）。按最低版本放行，避免被 --help 漏判。
UNENUMERATED_OPTION_MIN_VERSION: dict[str, str] = {
    "--decode": "0.5.26",
    "--resume-step": "0.5.26",
    "--video-vae": "0.5.26",
    "--video-vae-decode": "0.5.26",
    "--audio-vae": "0.5.26",
    "--reuse": "0.5.26",
    "--reuse-blocks": "0.5.26",
    "--reuse-anchor": "0.5.26",
    "--reuse-schedule": "0.5.26",
    "--step-cache-thresh": "0.5.26",
    "--step-cache-alpha": "0.5.26",
    "--spark-tau": "0.5.26",
    "--spark-warmup": "0.5.26",
    "--spark-min-rows": "0.5.26",
    "--spark-topk": "0.5.26",
    "--guides": "0.5.26",
}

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
    "latent_chain": ("0.6.0", ("--overlap",)),
    "vae": ("0.5.26", ("--vae",)),
    "snapback": ("0.5.26", ("--snapback",)),
    "remake": (None, ("--remake",)),
    "preview": (None, ("--preview",)),
    "spark_reblock_reuse": (None, ("--spark-reblock-reuse",)),
    "spark_tau": (None, ("--spark-tau",)),
    "spark_warmup": (None, ("--spark-warmup",)),
    "spark_min_rows": (None, ("--spark-min-rows",)),
    "spark_topk": (None, ("--spark-topk",)),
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
    # Reproducibility / latent handoff / fine sampling.  None = flag-probe only;
    # no release-note version is recorded for these, so we never invent a gate.
    "from": (None, ("--from",)),
    "request": (None, ("--request",)),
    "save_request": (None, ("--save-request",)),
    "decode": (None, ("--decode",)),
    "stop_after_step": (None, ("--stop-after-step",)),
    "stop_preview": (None, ("--stop-preview",)),
    "resume_step": (None, ("--resume-step",)),
    "step_cache_thresh": (None, ("--step-cache-thresh",)),
    "step_cache_alpha": (None, ("--step-cache-alpha",)),
    "reuse": (None, ("--reuse",)),
    "reuse_blocks": (None, ("--reuse-blocks",)),
    "reuse_anchor": (None, ("--reuse-anchor",)),
    "reuse_schedule": (None, ("--reuse-schedule",)),
    "prefix_noise_aug": (None, ("--prefix-noise-aug",)),
    "strict_fastpath": (None, ("--strict-fastpath",)),
    "guides": (None, ("--guides",)),
    # Optional capabilities previously omitted from the matrix (probe-only).
    "canvas": (None, ("--canvas",)),
    "mask": (None, ("--mask",)),
    "denoise": (None, ("--denoise",)),
    "first_frame": (None, ("--first-frame",)),
    "last_frame": (None, ("--last-frame",)),
    "dwd_adapter": (None, ("--dwd-adapter",)),
    "plato_key": (None, ("--plato-key",)),
    "ref_mask": (None, ("--ref-mask",)),
    "window_blend": (None, ("--window-blend",)),
    "window_overlap": (None, ("--window-overlap",)),
    "window_rope": (None, ("--window-rope",)),
    "image_vae": (None, ("--image-vae",)),
    "video_vae_decode": (None, ("--video-vae-decode",)),
    "upscaler": (None, ("--upscaler",)),
    "control": (None, ("--control",)),
    "audio_mode": (None, ("--audio",)),
}

# Baseline flags that every Tela release supports; they are never gated by a
# semantic rule (and probing a --help that omits one is not proof of absence).
BASELINE_RENDER_FLAGS: frozenset[str] = frozenset(
    {
        "--models",
        "--checkpoint",
        "--prompt",
        "--prompt-neg",
        "--text-encoder",
        "--size",
        "--width",
        "--height",
        "--frames",
        "--seconds",
        "--steps",
        "--knots",
        "--shift",
        "--sampler",
        "--cfg",
        "--seed",
        "--preset",
        "--ref",
        "--name",
        "--crf",
        "--pix-fmt",
        "--device",
        "-o",
    }
)

# Flags that map directly to a semantic rule without a version gate; used by
# the matrix self-check to guarantee every declarative render flag is covered.
def matrix_flags() -> set[str]:
    """Return every CLI flag referenced by SEMANTIC_CAPABILITY_RULES."""
    return {
        flag.lower()
        for _, required_flags in SEMANTIC_CAPABILITY_RULES.values()
        for flag in required_flags
    }


def audit_render_flag_coverage(render_flags: Any) -> dict[str, Any]:
    """Check that every declarative render flag is gated or explicitly baseline."""
    covered = matrix_flags()
    baseline = {str(item).lower() for item in BASELINE_RENDER_FLAGS}
    missing = sorted(
        {str(flag).lower() for flag in render_flags} - covered - baseline
    )
    # Only "dedicated" rules (one required flag) claim ownership of a flag.
    # Shared probe flags such as `--quant` in `vae_video_dec_fp16` are value-
    # based rules and are not duplicate owners.
    owners: dict[str, int] = {}
    for _, required_flags in SEMANTIC_CAPABILITY_RULES.items():
        lowered = tuple(str(item).lower() for item in required_flags)
        if len(lowered) == 1:
            owners[lowered[0]] = owners.get(lowered[0], 0) + 1
    duplicates = sorted(flag for flag, count in owners.items() if count > 1)
    return {"missing": missing, "duplicates": duplicates, "ok": not missing and not duplicates}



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


def capability_manifest(capabilities: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """Serialize semantic capabilities into a frontend-friendly feature manifest.

    The frontend uses this manifest instead of re-implementing version rules
    or hard-coding flag lists, keeping capability gating in one place.
    """
    caps = capabilities if isinstance(capabilities, dict) else {}
    semantic = caps.get("semantic") if isinstance(caps.get("semantic"), dict) else {}
    evidence = caps.get("evidence") if isinstance(caps.get("evidence"), dict) else {}
    manifest: dict[str, dict[str, Any]] = {}
    for name, (min_version, required_flags) in SEMANTIC_CAPABILITY_RULES.items():
        if name in semantic:
            supported = bool(semantic[name])
        else:
            supported = all(supports_flag(caps, flag) for flag in required_flags)
        manifest[name] = {
            "supported": supported,
            "evidence": str(evidence.get(name) or ("cli" if caps.get("probed") else "none")),
            "min_version": str(min_version or ""),
            "flags": [str(flag).lower() for flag in required_flags],
        }
    return manifest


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

    def _flag_present(flag: str) -> bool:
        fl = str(flag).lower()
        if fl in flags or fl in FAMILY_OPTION_FLAGS:
            return True
        if fl in UNENUMERATED_OPTION_MIN_VERSION:
            return version_tuple is not None and version_at_least(
                version_tuple, UNENUMERATED_OPTION_MIN_VERSION[fl]
            )
        return False

    semantic: dict[str, bool] = {}
    evidence: dict[str, str] = {}
    for name, (min_version, required_flags) in SEMANTIC_CAPABILITY_RULES.items():
        version_ok = version_at_least(version_tuple, min_version)
        flag_ok = all(_flag_present(flag) for flag in required_flags)
        if probed and min_version:
            semantic[name] = bool(version_ok and flag_ok)
            evidence[name] = "version+cli"
        elif probed:
            semantic[name] = bool(flag_ok)
            evidence[name] = "cli"
        elif version_tuple is not None and min_version:
            semantic[name] = bool(version_ok)
            evidence[name] = "version"
        else:
            semantic[name] = True
            evidence[name] = "none"

    result["semantic"] = semantic
    result["evidence"] = evidence
    result["family_option_flags"] = sorted(FAMILY_OPTION_FLAGS)
    if version_text:
        result["version"] = version_text
    result["version_tuple"] = list(version_tuple) if version_tuple else []
    result["features"] = capability_manifest(result)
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
    version = parse_version(capabilities.get("version") or "")
    if probed:
        if lowered in flags:
            return True
        # Family-specific options are not enumerated in generic `render --help`,
        # so their absence is not evidence of unsupported capability. Defer to
        # the semantic version rule (and allow when no version is known).
        if lowered in FAMILY_OPTION_FLAGS:
            if version is None:
                return True
            for min_version, required_flags in SEMANTIC_CAPABILITY_RULES.values():
                if min_version and lowered in required_flags:
                    return version_at_least(version, min_version)
            return True
        if lowered in UNENUMERATED_OPTION_MIN_VERSION:
            return version is not None and version_at_least(
                version, UNENUMERATED_OPTION_MIN_VERSION[lowered]
            )
        return False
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


# `tela render` 从 0.5.x 起就接受裸 `--offline`，但 `serve` / `decode` 子命令
# 直到 0.6.3 才支持 `--offline [on|off]`（0.5.26 实测会报未知参数）。因此这里
# 不沿用 supports_flag 的「未知即放行」，只在版本明确 >= 0.6.3 时才追加。
OFFLINE_COMMANDS_MIN_VERSION = "0.6.3"


def version_supports(
    capabilities: dict[str, Any] | None,
    minimum: str,
) -> bool:
    """Conservative gate: True only when the probed version is known and >= minimum.

    Unlike ``supports_flag`` (which treats unknown engines as capable), this is
    used for options that only exist on newer subcommands: passing an unknown
    flag to an old ``tela serve`` / ``tela decode`` makes it exit immediately.
    """
    if not isinstance(capabilities, dict):
        return False
    version = parse_version(capabilities.get("version") or "")
    if version is None:
        return False
    return version_at_least(version, minimum)


def supports_offline_commands(capabilities: dict[str, Any] | None) -> bool:
    """Whether `tela serve` / `tela decode` accept `--offline [on|off]`."""
    return version_supports(capabilities, OFFLINE_COMMANDS_MIN_VERSION)


# 0.6.3 给 `tela serve` 增加了 --work-dir / --job-ttl-s / --max-queue / --log-format。
SERVE_V2_MIN_VERSION = "0.6.3"


def supports_serve_v2_options(capabilities: dict[str, Any] | None) -> bool:
    """Whether `tela serve` accepts the 0.6.3 storage/queue/logging options."""
    return version_supports(capabilities, SERVE_V2_MIN_VERSION)
