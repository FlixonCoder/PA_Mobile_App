"""14-day recurring RRULE reminder materializer (P6-5, CAL-04)."""

from __future__ import annotations

import calendar
import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

from app.db.client import SupabaseRestClient
from app.db.repos.scheduler import (
    get_user_profile,
    list_recurring_events,
    list_recurring_tasks,
    upsert_reminder,
)
from app.notifications.push import resolve_timezone

logger = logging.getLogger(__name__)

_WEEKDAY_MAP = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}


def _parse_iso_utc(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _add_months(dt: datetime, months: int) -> datetime:
    month_idx = dt.month - 1 + months
    year = dt.year + month_idx // 12
    month = month_idx % 12 + 1
    max_day = calendar.monthrange(year, month)[1]
    return dt.replace(year=year, month=month, day=min(dt.day, max_day))


def _parse_rrule_parts(rrule_str: str) -> dict[str, str]:
    clean = rrule_str.strip()
    if clean.upper().startswith("RRULE:"):
        clean = clean[6:]
    low = clean.lower()
    if low == "daily":
        return {"FREQ": "DAILY"}
    if low == "weekly":
        return {"FREQ": "WEEKLY"}
    if low == "monthly":
        return {"FREQ": "MONTHLY"}
    if low == "weekdays":
        return {"FREQ": "WEEKLY", "BYDAY": "MO,TU,WE,TH,FR"}

    parts: dict[str, str] = {}
    for token in clean.split(";"):
        if "=" not in token:
            continue
        k, v = token.split("=", 1)
        parts[k.strip().upper()] = v.strip().upper()
    return parts


def expand_rrule_occurrences(
    start_iso: str,
    rrule_str: str,
    *,
    window_start: datetime,
    window_end: datetime,
) -> list[datetime]:
    """Expand common RRULE patterns cleanly in UTC within [window_start, window_end]."""
    try:
        dtstart = _parse_iso_utc(start_iso)
    except ValueError:
        return []

    parts = _parse_rrule_parts(rrule_str)
    freq = parts.get("FREQ")
    if freq not in ("DAILY", "WEEKLY", "MONTHLY"):
        return []

    try:
        interval = max(1, int(parts.get("INTERVAL", "1")))
    except ValueError:
        interval = 1

    count_limit: int | None = None
    if "COUNT" in parts:
        try:
            count_limit = max(1, int(parts["COUNT"]))
        except ValueError:
            count_limit = None

    until_dt: datetime | None = None
    if "UNTIL" in parts:
        raw_u = parts["UNTIL"]
        try:
            if len(raw_u) == 8 and raw_u.isdigit():
                until_dt = datetime(
                    int(raw_u[:4]), int(raw_u[4:6]), int(raw_u[6:8]), 23, 59, 59, tzinfo=UTC
                )
            elif len(raw_u) == 16 and raw_u.endswith("Z"):
                until_dt = datetime.strptime(raw_u, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
            else:
                until_dt = _parse_iso_utc(raw_u)
        except ValueError:
            until_dt = None

    by_days: list[int] = []
    if "BYDAY" in parts:
        for d in parts["BYDAY"].split(","):
            code = d.strip()[-2:]
            if code in _WEEKDAY_MAP:
                by_days.append(_WEEKDAY_MAP[code])

    out: list[datetime] = []
    emitted = 0
    step = 0
    max_steps = 4000

    while step < max_steps:
        if freq == "DAILY":
            cand = dtstart + timedelta(days=step * interval)
            step += 1
            cands = [cand]
        elif freq == "WEEKLY":
            if by_days:
                # Generate candidate weekdays inside this week
                week_base = dtstart + timedelta(weeks=step * interval)
                monday = week_base - timedelta(days=week_base.weekday())
                cands = sorted(
                    monday + timedelta(days=wd) for wd in set(by_days)
                )
                cands = [c for c in cands if c >= dtstart]
            else:
                cands = [dtstart + timedelta(weeks=step * interval)]
            step += 1
        else:  # MONTHLY
            cand = _add_months(dtstart, step * interval)
            step += 1
            cands = [cand]

        for occ in cands:
            if until_dt is not None and occ > until_dt:
                return out
            emitted += 1
            if count_limit is not None and emitted > count_limit:
                return out
            if occ > window_end:
                return out
            if occ >= window_start:
                out.append(occ)

    return out


async def materialize_reminders_for_user(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    days_ahead: int = 14,
    now: datetime | None = None,
) -> int:
    """Materialize reminder rows for recurring events & tasks 14 days ahead (P6-5, CAL-04)."""
    if not db.is_configured:
        return 0

    ref = (now or datetime.now(UTC)).astimezone(UTC)
    window_start = ref - timedelta(minutes=5)
    window_end = ref + timedelta(days=days_ahead)
    created_or_kept = 0

    events = await list_recurring_events(user_id, db)
    for ev in events:
        ev_id = str(ev["id"])
        offsets = ev.get("remind_offsets") or [10]
        occs = expand_rrule_occurrences(
            str(ev["start_at"]),
            str(ev["recurrence"]),
            window_start=window_start,
            window_end=window_end + timedelta(days=1),
        )
        for occ in occs:
            for off in offsets:
                fire_at = occ - timedelta(minutes=int(off))
                if window_start <= fire_at <= window_end:
                    await upsert_reminder(
                        user_id,
                        db,
                        target_type="event",
                        target_id=ev_id,
                        fire_at=fire_at.isoformat(),
                    )
                    created_or_kept += 1

    tasks = await list_recurring_tasks(user_id, db)
    profile = await get_user_profile(user_id, db) if tasks else None
    zone = resolve_timezone(str((profile or {}).get("timezone") or "Asia/Kolkata"))
    for task in tasks:
        t_id = str(task["id"])
        offsets = task.get("remind_offsets") or [0]
        date_only = bool(task.get("due_is_date_only"))
        occs = expand_rrule_occurrences(
            str(task["due_at"]),
            str(task["recurrence"]),
            window_start=window_start,
            window_end=window_end + timedelta(days=1),
        )
        for occ in occs:
            if date_only:
                # Stored as 23:59 for "that day". Remind in the morning, as migration 0008 does.
                occ = occ.astimezone(zone).replace(hour=9, minute=0, second=0, microsecond=0)
            for off in offsets:
                fire_at = occ - timedelta(minutes=int(off))
                if window_start <= fire_at <= window_end:
                    await upsert_reminder(
                        user_id,
                        db,
                        target_type="task",
                        target_id=t_id,
                        fire_at=fire_at.isoformat(),
                    )
                    created_or_kept += 1

    return created_or_kept
