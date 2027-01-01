"""Single source of truth for model recipe facts shared with the React frontend.

The canonical data lives in ``webui/shared/model_recipes.json`` and is generated into
``webui/frontend/src/shared/modelRecipesData.js`` by ``scripts/sync-model-recipes.mjs``
so both Python and the browser bundle read identical values.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

RECIPES_PATH = Path(__file__).resolve().parents[1] / "shared" / "model_recipes.json"


@lru_cache(maxsize=1)
def load_model_recipes() -> dict[str, Any]:
    return json.loads(RECIPES_PATH.read_text(encoding="utf-8"))


def recipe(key: str) -> dict[str, Any]:
    return dict(load_model_recipes()["recipes"][key])


def recipe_defaults() -> dict[str, Any]:
    return dict(load_model_recipes()["defaults"])


def quant_for_precision(precision: str) -> str:
    table = load_model_recipes()["quant"]
    return str(table["int4"] if precision == "int4" else table["int8"])


def lora_modifier_for_precision(precision: str) -> str:
    table = load_model_recipes()["lora_modifier"]
    return str(table["int4"] if precision == "int4" else table["int8"])


def compile_patterns(patterns: list[str] | tuple[str, ...]) -> list[re.Pattern[str]]:
    return [re.compile(str(pattern), re.IGNORECASE) for pattern in patterns]
