"""Daily targets from body stats (HLTH-05). Mifflin-St Jeor with conservative limits."""

from __future__ import annotations

from typing import Any, Literal

ACTIVITY = {"sedentary": 1.2, "light": 1.375, "moderate": 1.55, "active": 1.725}
# Exercise energy in MET, from the Compendium of Physical Activities (rounded).
MET = {
    "walk": 3.5, "run": 9.0, "jog": 7.0, "cycl": 7.0, "gym": 5.0, "weight": 5.0, "strength": 5.0,
    "yoga": 2.8, "swim": 7.0, "badminton": 5.5, "cricket": 4.8, "football": 7.5, "basketball": 6.5,
    "danc": 5.5, "skip": 11.0, "hiit": 8.0, "plank": 3.8, "push": 5.0, "stair": 7.0, "tennis": 7.0,
}  # fmt: skip
DEFAULTS: dict[str, Any] = {
    "kcal": 2000, "protein_g": 75, "carbs_g": 275, "fat_g": 65, "fibre_g": 30,
    "water_ml": 2500, "exercise_min": 30, "sleep_min": 480, "goal": "maintain",
}  # fmt: skip


def daily_targets(
    *,
    sex: Literal["male", "female"],
    age: int,
    height_cm: float,
    weight_kg: float,
    activity: str = "light",
    goal: str = "maintain",
) -> dict[str, int]:
    """Never aims below resting needs, 1,500/1,200 kcal, or at losing when underweight."""
    resting = 10 * weight_kg + 6.25 * height_cm - 5 * age + (5 if sex == "male" else -161)
    burn = resting * ACTIVITY.get(activity, 1.375)
    bmi = weight_kg / (height_cm / 100) ** 2
    if goal == "lose" and (bmi < 20 or age < 18):
        goal = "maintain"
    target = burn - min(400, burn * 0.18) if goal == "lose" else burn
    if goal == "gain":
        target = burn + 300
    target = max(target, resting, 1500 if sex == "male" else 1200)
    kcal = int(round(target / 10) * 10)
    # Protein is based on at most a BMI-25 weight, so it stays sensible at higher weights.
    lean_ref = min(weight_kg, 25 * (height_cm / 100) ** 2)
    protein = round(lean_ref * (1.6 if goal in ("lose", "gain") else 1.2))
    fat = round(kcal * 0.27 / 9)
    carbs = round((kcal - protein * 4 - fat * 9) / 4)
    return {
        "kcal": kcal,
        "protein_g": protein,
        "carbs_g": carbs,
        "fat_g": fat,
        "fibre_g": max(25, round(kcal / 1000 * 14)),
        "water_ml": int(max(2000, min(4000, round(weight_kg * 35 / 100) * 100))),
        "exercise_min": 30,
        "sleep_min": 480,
    }


def exercise_kcal(activity: str, minutes: float, weight_kg: float | None) -> int:
    met = next((v for k, v in MET.items() if k in activity.lower()), 4.5)
    # Subtract resting burn so an hour of yoga is not double counted against the target.
    return round((met - 1) * 3.5 * (weight_kg or 65) / 200 * minutes)
