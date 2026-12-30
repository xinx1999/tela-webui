"""H3 checkpoint and text-encoder quantization alignment."""

from __future__ import annotations

import re
from pathlib import Path


def _is_h3_ref2va_swap_checkpoint(path: str | Path) -> bool:
    name = Path(path).name
    lowered = name.lower()
    return (
        bool(re.search(r"ref2va|ref2v", lowered))
        and "image" not in lowered
        and "edit" not in lowered
    )


def _is_character_swap_checkpoint(path: str | Path) -> bool:
    return _is_h3_ref2va_swap_checkpoint(path)


def _is_int4_text_encoder(path: str | Path) -> bool:
    return bool(
        re.search(r"int4|w4a8|w4a4|nvfp4", Path(path).name, re.IGNORECASE)
    )


def _align_h3_dit_quant(
    quants: list[str],
    checkpoint: str,
) -> tuple[list[str], str]:
    """Keep ``--quant dit=`` compatible with pre-quantized INT4/NVFP4 checkpoints.

    Tela rejects ``dit=int8`` on a self-contained INT4/NVFP4 checkpoint and asks
    for ``dit=w4a8``/``dit=w4a4`` (or ``dit=nvfp4``/``dit=nvfp4a8``).  Saved
    project configs can still carry the old INT8 value after switching the main
    model; return the corrected list plus the replacement type ("" if unchanged).
    """
    name = Path(checkpoint).name.lower() if checkpoint else ""
    if "nvfp4" in name:
        required = "nvfp4"
        allowed = {"nvfp4", "nvfp4a8"}
    elif "int4" in name or "w4a4" in name:
        required = "w4a8"
        allowed = {"w4a8", "w4a4"}
    elif "int8" in name and "ideogram" not in name:
        # H3 INT8 主模型（含 Singularity / convrot）不能套用残留的 w4a8/w4a4/nvfp4 参数；
        # Ideogram 由 _ideogram_quant_filter 单独处理。
        required = "int8"
        allowed = {"int8", "bf16"}
    else:
        return quants, ""
    aligned: list[str] = []
    changed = False
    for spec in quants:
        key, _, value = spec.partition("=")
        if key == "dit" and value.strip().lower() not in allowed:
            aligned.append(f"dit={required}")
            changed = True
        else:
            aligned.append(spec)
    return (aligned, required) if changed else (quants, "")


def _align_h3_text_quant(
    quants: list[str],
    checkpoint: str,
    text_encoder: str,
) -> tuple[list[str], bool]:
    model_name = Path(checkpoint).name.lower() if checkpoint else ""
    if not text_encoder or not ("h3" in model_name or "minimax" in model_name):
        return quants, False
    if _is_int4_text_encoder(text_encoder):
        return quants, False
    aligned: list[str] = []
    changed = False
    for spec in quants:
        key, _, value = spec.partition("=")
        if key == "text" and value.strip().lower() in {
            "int4",
            "w4a8",
            "w4a4",
            "nvfp4",
        }:
            aligned.append("text=int8")
            changed = True
        else:
            aligned.append(spec)
    return aligned, changed
