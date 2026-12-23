"""Canonical option metadata shared by backend parsers, API and frontend.

Backends import these tuples as the single source of truth for allowed values,
and ``payload_meta()`` publishes the same values (with UI labels and limits)
through ``/api/bootstrap`` / ``/api/capabilities`` so the React frontend no
longer hand-maintains duplicate enum lists.
"""
from __future__ import annotations

from typing import Any

BATCH_SEED_MODES = ("random", "increment", "same")
BATCH_COUNT_MIN = 1
BATCH_COUNT_MAX = 10

LORA_MODES = ("auto", "fold", "branch", "ref")
LORA_STRENGTH_MIN = 0.0
LORA_STRENGTH_MAX = 5.0

LATENT_UPSCALER_MODES = ("split", "refine", "upscale_only")
LATENT_UPSCALER_S1_RANGE = (0, 200)
LATENT_UPSCALER_S2_RANGE = (0, 200)
LATENT_UPSCALER_SCALE_RANGE = (1.0, 4.0)

DUAL_PASS_SPARK_MODES = ("on", "off")

COLOR_MATCH_MODES = ("reinhard",)

MASK_PIXEL_MIN = 0
MASK_PIXEL_MAX = 4096

SPARK_WARMUP_RANGE = (0.0, 1.0)
SPARK_TOPK_RANGE = (0.0, 1.0)  # open interval
SPARK_MIN_ROWS_RANGE = (0, 1_000_000)


def payload_meta() -> dict[str, Any]:
    """Option enums, UI labels and numeric limits consumed by the frontend."""
    from .core import SAMPLERS  # local import avoids a module cycle

    return {
        "version": 1,
        "enums": {
            "samplers": [{"value": name, "label": name} for name in SAMPLERS],
            "latent_upscaler_modes": [
                {"value": "split", "label": "split（换模型二采）"},
                {"value": "refine", "label": "refine（同模型精修）"},
                {"value": "upscale_only", "label": "upscale_only（纯潜空间放大）"},
            ],
            "lora_modes": [
                {"value": "fold", "label": "fold"},
                {"value": "branch", "label": "branch"},
                {"value": "ref", "label": "ref"},
            ],
            "batch_seed_modes": [
                {"value": "random", "label": "random（每张独立随机）"},
                {"value": "increment", "label": "increment（起始种子递增）"},
                {"value": "same", "label": "same（全部同种子）"},
            ],
            "dual_pass_spark_modes": [
                {"value": "on", "label": "on"},
                {"value": "off", "label": "off"},
            ],
            "color_match_modes": [
                {"value": "reinhard", "label": "reinhard（按参考图均色/方差还原）"},
            ],
        },
        "limits": {
            "batch_count": {"min": BATCH_COUNT_MIN, "max": BATCH_COUNT_MAX},
            "lora_strength": {"min": LORA_STRENGTH_MIN, "max": LORA_STRENGTH_MAX},
            "mask_pixels": {"min": MASK_PIXEL_MIN, "max": MASK_PIXEL_MAX},
            "spark_warmup": {"min": SPARK_WARMUP_RANGE[0], "max": SPARK_WARMUP_RANGE[1]},
            "spark_topk": {
                "min": SPARK_TOPK_RANGE[0],
                "max": SPARK_TOPK_RANGE[1],
                "exclusive": True,
            },
            "spark_min_rows": {
                "min": SPARK_MIN_ROWS_RANGE[0],
                "max": SPARK_MIN_ROWS_RANGE[1],
            },
            "latent_upscaler_scale": {
                "min": LATENT_UPSCALER_SCALE_RANGE[0],
                "max": LATENT_UPSCALER_SCALE_RANGE[1],
                "exclusive_min": True,
            },
            "latent_upscaler_s1": {
                "min": LATENT_UPSCALER_S1_RANGE[0],
                "max": LATENT_UPSCALER_S1_RANGE[1],
            },
            "latent_upscaler_s2": {
                "min": LATENT_UPSCALER_S2_RANGE[0],
                "max": LATENT_UPSCALER_S2_RANGE[1],
            },
        },
    }
