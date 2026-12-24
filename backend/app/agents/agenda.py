"""Live, read-only answers for common daily questions (CHAT-10, CAL-05/06)."""

import asyncio
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import Any
from uuid import UUID

from app.agents.calendar_math import find_free_slots
from app.db.client import SupabaseRestClient
from app.db.repos.planner import list_calendar_window, list_open_deadlines, list_tasks
from app.db.repos.scheduler import get_user_profile
from app.errors import APIError
from app.notifications.push import resolve_timezone
from app.scheduler.reminders import expand_rrule_occurrences


async def calendar_window(
    user_id: UUID, db: SupabaseRestClient, start: datetime, end: datetime
) -> list[dict[str, Any]]:
    if start.tzinfo is None:
        start = start.replace(tzinfo=UTC)
    if end.tzinfo is None:
        end = end.replace(tzinfo=UTC)
    if end <= start:
        raise APIError(422, "INVALID_TIME", "The event must end after it starts.")
    rows = await list_calendar_window(user_id, db, start, end)
    if len(rows) > 100:
        raise APIError(422, "CALENDAR_BUSY", "Too many events to check. Open Calendar.")
    events = []
    for row in rows:
        if row.get("deleted_at"):
            continue
        first = datetime.fromisoformat(row["start_at"]).astimezone(UTC)
        duration = datetime.fromisoformat(row["end_at"]).astimezone(UTC) - first
        starts = [first]
        if row.get("recurrence"):
            starts = expand_rrule_occurrences(
                row["start_at"],
                row["recurrence"],
                window_start=start.astimezone(UTC) - duration,
                window_end=end.astimezone(UTC),
            )
        for when in starts:
            if when < end and when + duration > start:
                events.append(
                    {**row, "start_at": when.isoformat(), "end_at": (when + duration).isoformat()}
                )
    return sorted(events, key=lambda event: event["start_at"])


def running_on(tasks: list[dict[str, Any]], day: date, tz: tzinfo) -> list[dict[str, Any]]:
    """Tasks planned across this day, such as a three-day summit."""
    out = []
    for task in tasks:
        if not task.get("scheduled_start") or task.get("status") in ("done", "dropped"):
            continue
        start = datetime.fromisoformat(task["scheduled_start"]).astimezone(tz).date()
        end = task.get("scheduled_end") or task["scheduled_start"]
        if start <= day <= datetime.fromisoformat(end).astimezone(tz).date():
            out.append(task)
    return out


async def daily_answer(
    user_id: UUID, db: SupabaseRestClient, *, free: bool = False, now: datetime | None = None
) -> str:
    profile = await get_user_profile(user_id, db)
    name = str((profile or {}).get("timezone") or "Asia/Kolkata")
    try:
        tz = resolve_timezone(name)
    except ValueError:
        raise APIError(422, "INVALID_TIMEZONE", "Check your timezone in Settings.") from None
    local = (now or datetime.now(UTC)).astimezone(tz)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    tomorrow = midnight + timedelta(days=1)
    if free:
        events = await calendar_window(user_id, db, tomorrow, tomorrow + timedelta(days=1))
        slots = find_free_slots(
            tomorrow.date().isoformat(),
            timezone=name,
            existing_events=events,
        )
        if not slots:
            return "No full hour is open on your calendar tomorrow between 08:00 and 21:00."
        lines = [f"**Tomorrow, {tomorrow:%a %d %b}** · Calendar openings of an hour or more"]
        for slot in slots[:5]:
            lines.append(f"- {slot['start_local']} to {slot['end_local']}")
        return "\n".join(lines)

    events, tasks, everything = await asyncio.gather(
        calendar_window(user_id, db, local, tomorrow),
        list_open_deadlines(user_id, db, tomorrow),
        list_tasks(user_id, db, limit=50),
    )
    planned = running_on(everything, local.date(), tz)
    lines = [f"**Today, {local:%A %d %b}**"]
    if events:
        lines.append("\n**On your calendar**")
        for event in events[:5]:
            start = datetime.fromisoformat(event["start_at"]).astimezone(tz)
            label = (
                "All day"
                if event.get("all_day")
                else ("Now" if start <= local else start.strftime("%H:%M"))
            )
            lines.append(f"- {label} · {event['title']}")
        if len(events) > 5:
            lines.append(f"Plus {len(events) - 5} more in Calendar.")
    if planned:
        lines.append("\n**Planned today**")
        lines += [f"- {task['title']}" for task in planned[:5]]
    if not events and not planned:
        lines.append("No more events today.")
    if tasks:
        lines.append("\n**Due or overdue**")
        for task in tasks[:5]:
            due = datetime.fromisoformat(task["due_at"]).astimezone(tz)
            date_only = task.get("due_is_date_only")
            overdue = due < (midnight if date_only else local)
            deadline = "Overdue" if overdue else ("Today" if date_only else due.strftime("%H:%M"))
            lines.append(f"- {deadline} · {task['title']}")
        if len(tasks) > 5:
            lines.append("See Tasks for the remaining deadlines.")
    else:
        lines.append("No open tasks due by tonight.")
    return "\n".join(lines)
