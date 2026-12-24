"""Checks on a finished reply: figures must come from the data, and a failed lookup is said so.

A language model fills gaps with something plausible. These run after it has written its answer and
before the user sees it.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

# Asking about what they ate or drank, as opposed to food in general.
_ENERGY = re.compile(r"\b(?:calories?|kcal|protein|breakdown|consumed|eaten|ate)\b", re.I)
_MINE = re.compile(
    r"\b(?:i|my|today|left|remaining|so far|this|breakfast|lunch|dinner)\b", re.I
)
_KCAL = re.compile(
    r"(\d[\d,]*(?:\.\d+)?)[\s\u202f\u00a0-]*(?:k?cal\b|kilo ?cal\w*|calories?\b)", re.I
)
_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")
_ASKS_FOR_DATA = re.compile(
    r"\b(?:how (?:many|much|did|is|does)|what|which|why|breakdown|break (?:it|this|that) down|"
    r"calculat\w+|show|tell me|estimate|summar\w+|recommend|suggest|can i (?:eat|have))\b",
    re.I,
)
_REPORTS = re.compile(
    r"\b(?:log|add|record|note|track|put|save|had|ate|drank|drunk|finished|slept|walked|ran|"
    r"did (?:\d|a |an |some |my )|worked out|weigh\w*)\b",
    re.I,
)
_ADMITS = re.compile(
    r"\b(?:can(?:'|’)?t|cannot|couldn(?:'|’)?t|could not|unable|didn(?:'|’)?t|not (?:able|working|"
    r"available)|isn(?:'|’)?t (?:working|available)|failed|unavailable|down)\b",
    re.I,
)

LOOKUPS = frozenset({"web_search", "get_news", "get_weather", "get_email_digest", "read_email"})
FAILED_NOTE = (
    "This lookup failed. Tell the user that in one sentence and stop. Do not offer any news, "
    "prices, results, or messages from memory."
)


def only_asking(text: str) -> bool:
    """True for "give me a breakdown of my lunch". Nothing new was eaten, so nothing is logged."""
    return bool(_ASKS_FOR_DATA.search(text)) and not _REPORTS.search(text)


def _numbers(text: str) -> set[float]:
    return {float(n.replace(",", "")) for n in _NUMBER.findall(text)}


def unknown_kcal(answer: str, said: str, sources: Iterable[str]) -> list[str]:
    """Calorie figures in a reply about the user's own food that appear nowhere in the data."""
    if not (_ENERGY.search(said) and _MINE.search(said)):
        return []
    known = _numbers(said)
    for text in sources:
        known |= _numbers(text)
    return [
        raw
        for raw in _KCAL.findall(answer)
        if not any(abs(float(raw.replace(",", "")) - k) <= max(5, 0.005 * k) for k in known)
    ]


def hides_failure(answer: str) -> bool:
    """A lookup failed, yet the reply doesn't say so, or says so and then carries on regardless."""
    return not _ADMITS.search(answer) or len(answer) > 260


def lookup_failed(tool: str, result: Any) -> bool:
    if tool not in LOOKUPS or not isinstance(result, dict):
        return False
    return bool(result.get("error")) or (tool == "web_search" and not result.get("sources"))
