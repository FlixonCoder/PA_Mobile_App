"""Deterministic calendar conflict detection and free-slot calculation (CAL-05, CAL-06)."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta, timezone, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def _resolve_tz(name: str) -> tzinfo:
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        if name == "Asia/Kolkata":
            return timezone(timedelta(hours=5, minutes=30))
        return UTC


def _parse_iso(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


def detect_event_conflicts(
    start_at: str,
    end_at: str,
    existing_events: list[dict[str, Any]],
    *,
    ignore_event_id: str | None = None,
) -> list[dict[str, str]]:
    """Return any non-deleted existing events overlapping [start_at, end_at) (CAL-05)."""
    new_start = _parse_iso(start_at)
    new_end = _parse_iso(end_at)
    conflicts: list[dict[str, str]] = []

    for ev in existing_events:
        if ev.get("deleted_at") is not None:
            continue
        if ignore_event_id and str(ev.get("id")) == ignore_event_id:
            continue
        ev_start = _parse_iso(str(ev["start_at"]))
        ev_end = _parse_iso(str(ev["end_at"]))
        if new_start < ev_end and new_end > ev_start:
            conflicts.append(
                {
                    "id": str(ev["id"]),
                    "title": str(ev.get("title") or "Event"),
                    "start_at": str(ev["start_at"]),
                    "end_at": str(ev["end_at"]),
                }
            )
    return conflicts


def find_free_slots(
    date_str: str,
    *,
    timezone: str = "Asia/Kolkata",
    existing_events: list[dict[str, Any]],
    duration_minutes: int = 60,
    work_start_hour: int = 8,
    work_end_hour: int = 21,
) -> list[dict[str, str]]:
    """Compute available slots of >= duration_minutes on date_str in pure code (CAL-06)."""
    tz = _resolve_tz(timezone)
    day = datetime.strptime(date_str, "%Y-%m-%d").date()
    win_start = datetime.combine(day, time(hour=work_start_hour, minute=0), tzinfo=tz)
    win_end = datetime.combine(day, time(hour=work_end_hour, minute=0), tzinfo=tz)
    min_delta = timedelta(minutes=max(15, duration_minutes))

    busy: list[tuple[datetime, datetime]] = []
    for ev in existing_events:
        if ev.get("deleted_at") is not None:
            continue
        s = _parse_iso(str(ev["start_at"])).astimezone(tz)
        e = _parse_iso(str(ev["end_at"])).astimezone(tz)
        if e <= win_start or s >= win_end:
            continue
        busy.append((max(s, win_start), min(e, win_end)))

    busy.sort(key=lambda pair: pair[0])

    # Merge overlapping busy intervals
    merged: list[tuple[datetime, datetime]] = []
    for s, e in busy:
        if not merged or s > merged[-1][1]:
            merged.append((s, e))
        else:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))

    slots: list[dict[str, str]] = []
    cursor = win_start
    for b_start, b_end in merged:
        if b_start - cursor >= min_delta:
            slots.append(
                {
                    "start_local": cursor.strftime("%H:%M"),
                    "end_local": b_start.strftime("%H:%M"),
                    "start_utc": cursor.astimezone(UTC).isoformat(),
                    "end_utc": b_start.astimezone(UTC).isoformat(),
                }
            )
        cursor = max(cursor, b_end)

    if win_end - cursor >= min_delta:
        slots.append(
            {
                "start_local": cursor.strftime("%H:%M"),
                "end_local": win_end.strftime("%H:%M"),
                "start_utc": cursor.astimezone(UTC).isoformat(),
                "end_utc": win_end.astimezone(UTC).isoformat(),
            }
        )

    return slots[:10]
