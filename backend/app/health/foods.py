"""Deterministic nutrition for common Indian foods; the model only fills the gaps (HLTH-02).

Values are typical home-style servings, so they are estimates, not lab measurements.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

NUTRIENTS = ("kcal", "protein_g", "carbs_g", "fat_g", "fibre_g")
_FILLER = re.compile(r"\b(?:a|an|the|of|some|home ?made|plain|hot|fresh|with|small|large)\b")
_WEIGHT = re.compile(r"^(?:(k)(?:g|gs|ilo\w*)|g|gms?|grams?|ml|(l)(?:t|tr|it\w*)?)\b")
_HEAVIEST = 3000.0  # Grams of one food in one meal. More means the number was already in grams.
# Household measures in grams, used only when the food's own serving is a different measure.
_MEASURES = {
    "katori": 150.0, "bowl": 200.0, "cup": 200.0, "plate": 300.0, "glass": 250.0,
    "tbsp": 15.0, "tablespoon": 15.0, "tsp": 5.0, "teaspoon": 5.0,
}  # fmt: skip


def _norm(text: str) -> str:
    clean = re.sub(r"[^a-z0-9 ]+", " ", text.lower())
    return " ".join(clean.split())


def _singular(name: str) -> str:
    return name[:-1] if len(name) > 4 and name.endswith("s") and not name.endswith("ss") else name


@lru_cache(maxsize=1)
def _table() -> dict[str, dict[str, Any]]:
    rows = json.loads(Path(__file__).with_name("foods.json").read_text(encoding="utf-8"))
    out: dict[str, dict[str, Any]] = {}
    for row in rows:
        for name in (row["name"], *row["aliases"]):
            out.setdefault(_norm(name), row)
            out.setdefault(_singular(_norm(name)), row)
    return out


def find_food(name: str) -> dict[str, Any] | None:
    """Exact match on a known name. A near match would silently log the wrong food."""
    table = _table()
    key = _norm(name)
    bare = " ".join(_FILLER.sub(" ", key).split())
    for candidate in (key, _singular(key), bare, _singular(bare)):
        if candidate in table:
            return table[candidate]
    return None


def _grams(quantity: float, unit: str) -> float | None:
    """The weight when the unit is one, such as "g", "g cooked", "grams (1 cup)", or "kg"."""
    weight = _WEIGHT.match(unit)
    if not weight:
        return None
    grams = quantity * (1000 if weight.group(1) or weight.group(2) else 1)
    return max(1.0, min(_HEAVIEST, grams))


def resolve_food(item: dict[str, Any]) -> dict[str, Any]:
    """Return one loggable row. Known foods use the table; others keep the model's estimate."""
    name = str(item.get("name") or "Food").strip()[:120]
    raw = float(item.get("quantity") or 1)
    quantity = max(0.05, min(50.0, raw))
    unit = str(item.get("unit") or "").strip()[:40]
    unit_key = _singular((_norm(unit).split() or [""])[0])
    grams = _grams(raw, _norm(unit))
    known = find_food(name)
    if known is not None:
        serving = _norm(str(known["serving"]))
        each = float(known["grams"])
        if unit_key in _MEASURES and unit_key not in serving:
            each = _MEASURES[unit_key]
        if grams is None and raw * each > _HEAVIEST:
            grams = min(_HEAVIEST, raw)  # "200" of rice is 200 g, never 200 bowls.
        if grams is not None:
            factor = grams / float(known["grams"])
            label = f"{grams:g} g"
        elif unit_key in _MEASURES and unit_key not in serving:
            factor = quantity * each / float(known["grams"])
            label = f"{quantity:g} {unit}"
        else:
            factor = quantity
            label = f"{quantity:g} × {known['serving']}"
        row: dict[str, Any] = {k: round(float(known[k]) * factor, 1) for k in NUTRIENTS}
        return {"title": name, "quantity": label, "estimated": False, **row}
    row = {k: round(max(0.0, min(5000.0, float(item.get(k) or 0))), 1) for k in NUTRIENTS}
    if not row["kcal"]:
        row["kcal"] = round(4 * row["protein_g"] + 4 * row["carbs_g"] + 9 * row["fat_g"], 1)
    if grams is not None and row["kcal"] > 9 * grams:
        row["kcal"] = round(9 * grams, 1)  # Pure fat. Nothing holds more energy than that.
    return {"title": name, "quantity": f"{raw:g} {unit}".strip(), "estimated": True, **row}
