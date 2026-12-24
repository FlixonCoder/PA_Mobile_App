"""Local times in and out of the model, and a check that a date matches what the user said.

The model reads and writes the user's local time with no offset. Mixing UTC and local text is what
made "23:59" and "18:29" both appear for one task, and a bare "11:00" was stored as UTC.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import Any

DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_DAY = r"(mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?"
_ANY_DAY = re.compile(rf"\b{_DAY}(?:'?s)?\b", re.I)
# "Tuesday's meeting to Thursday": the day after to/on/for is the one wanted.
_TO_DAY = re.compile(
    rf"\b(?:to|on|for|by|until|till|it|this|next|coming)\s+(?:the\s+)?(?:next\s+|this\s+|coming\s+)?"
    rf"{_DAY}\b",
    re.I,
)
_HAS_DATE = re.compile(
    r"\b\d{1,2}(?:st|nd|rd|th)\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.]\d{1,2}\b|"
    r"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|"
    r"\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)",
    re.I,
)
_PAST = re.compile(r"\b(?:yesterday|last|ago|was|were|did|already|past|earlier)\b", re.I)
_REPEATS = re.compile(r"\b(?:every|each|daily|weekly|repeat\w*|weekdays?)\b", re.I)
_NEXT_WEEK = re.compile(r"\bnext week\b", re.I)
_INDEX = {"mo": 0, "tu": 1, "we": 2, "th": 3, "fr": 4, "sa": 5, "su": 6}

STAMPS = (
    "due_at", "start_at", "end_at", "scheduled_start", "scheduled_end", "logged_at",
    "completed_at", "created_at", "updated_at", "received_at", "last_activity_at", "last_sync_at",
)  # fmt: skip


def parse(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None


def to_local(value: Any, tz: tzinfo) -> datetime | None:
    moment = parse(value)
    if moment is None:
        return None
    return moment.replace(tzinfo=tz) if moment.tzinfo is None else moment.astimezone(tz)


def is_day_only(value: Any) -> bool:
    return bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(value).strip()))


def say_day(moment: datetime | date) -> str:
    return f"{moment:%a} {moment.day} {moment:%b}"


def show(value: Any, tz: tzinfo, *, day_only: bool = False) -> str:
    """2026-12-24 11:00 (Thu). The model can copy the first part straight into a tool call."""
    moment = to_local(value, tz)
    if moment is None:
        return str(value)
    return (
        f"{moment:%Y-%m-%d} ({moment:%a})" if day_only else f"{moment:%Y-%m-%d %H:%M} ({moment:%a})"
    )


def clean_input(value: str, tz: tzinfo, *, end_of_day: bool = False) -> str:
    """Accept the forms a model writes and return an exact moment with its offset."""
    text = re.sub(
        r"\s*\((?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\)\s*$", "", value.strip(), flags=re.I
    )
    if is_day_only(text):
        text += "T23:59:00" if end_of_day else "T00:00:00"
    moment = parse(text)
    if moment is None:
        raise ValueError(value)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=tz)
    return moment.isoformat()


def asked_days(text: str) -> set[int]:
    """Weekdays the date may fall on, or nothing when the user named none or gave a date."""
    if _REPEATS.search(text):
        return set()
    found = [m.group(1) for m in _TO_DAY.finditer(text)][-1:]
    if not found and not _HAS_DATE.search(text):
        found = [m.group(1) for m in _ANY_DAY.finditer(text)]
    return {_INDEX[d[:2].lower()] for d in found}


def date_problem(text: str, moment: datetime, now: datetime) -> str | None:
    """Why this date can't be what the user meant, worded for the model to fix it."""
    day, today = moment.date(), now.date()
    days = asked_days(text)
    next_monday = today + timedelta(days=7 - today.weekday())
    in_next_week = bool(_NEXT_WEEK.search(text)) and not _HAS_DATE.search(text)
    if days and day.weekday() not in days:
        want = min(days)
        start = next_monday if in_next_week else today
        right = start + timedelta(days=(want - start.weekday()) % 7)
        return (
            f"{day} is a {DAYS[day.weekday()].capitalize()}, but the user said "
            f"{DAYS[want].capitalize()}. The date is {right}. Call the tool again with it."
        )
    if in_next_week and not next_monday <= day < next_monday + timedelta(days=7):
        right = next_monday + timedelta(days=day.weekday())
        return (
            f"{day} isn't next week. Next week runs {next_monday} to "
            f"{next_monday + timedelta(days=6)}, so use {right}."
        )
    if day < today and not _PAST.search(text) and not _HAS_DATE.search(text):
        return f"{day} has already passed. Today is {today}. Use a date from today on."
    return None


def now_in(tz: tzinfo) -> datetime:
    return datetime.now(UTC).astimezone(tz)
