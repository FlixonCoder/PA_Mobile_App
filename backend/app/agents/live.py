"""What is in the app right now, given to the model with every unlocked request.

Without this the model only knew what it had looked up itself, so it asked for things the user
could see on screen and guessed about its own changes.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable
from datetime import datetime, timedelta, tzinfo
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.agents.agenda import calendar_window
from app.agents.refs import short
from app.agents.when import STAMPS, say_day, show, to_local
from app.db.client import SupabaseRestClient
from app.db.repos.actions import list_recent_actions
from app.db.repos.gmail import get_gmail_account
from app.db.repos.notes import list_notes
from app.db.repos.planner import list_projects, list_tasks
from app.health.service import food_lines, health_summary

logger = logging.getLogger(__name__)


class AppState(BaseModel):
    """What only the device knows. Sent with each chat message."""

    device: Literal["phone", "computer", "web"] = "phone"
    version: str | None = Field(default=None, max_length=20)
    microphone: bool | None = None
    notifications: bool | None = None
    listening: bool | None = None
    usage_access: bool | None = None
    focus_guard: bool | None = None
    focus: str | None = Field(default=None, max_length=80)
    screen_min: int | None = Field(default=None, ge=0, le=1440)


async def _safe(work: Awaitable[Any], fallback: Any) -> Any:
    """One missing table or slow query must not cost the user their answer."""
    try:
        return await asyncio.wait_for(work, 6)
    except Exception:
        logger.warning("Live state: one part was unavailable", exc_info=True)
        return fallback


def _when(row: dict[str, Any], tz: tzinfo, now: datetime) -> str:
    if row.get("due_at"):
        due = to_local(row["due_at"], tz)
        text = "due " + show(row["due_at"], tz, day_only=bool(row.get("due_is_date_only")))
        late = due is not None and (
            due.date() < now.date() if row.get("due_is_date_only") else due < now
        )
        return text + (" OVERDUE" if late else "")
    if row.get("scheduled_start"):
        text = "from " + show(row["scheduled_start"], tz)
        return text + (" to " + show(row["scheduled_end"], tz) if row.get("scheduled_end") else "")
    return "no date"


def _clip(text: Any, size: int = 70) -> str:
    clean = " ".join(str(text or "").split())
    return clean if len(clean) <= size else clean[: size - 1] + "…"


async def live_state(
    user_id: UUID,
    db: SupabaseRestClient,
    tz: tzinfo,
    now: datetime,
    *,
    app: AppState | None = None,
    full: bool = True,
) -> str:
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    events, tasks, projects, actions, health, notes, gmail = await asyncio.gather(
        _safe(calendar_window(user_id, db, midnight, midnight + timedelta(days=8)), []),
        _safe(list_tasks(user_id, db, limit=50), []),
        _safe(list_projects(user_id, db, limit=50), []),
        _safe(list_recent_actions(user_id, db, limit=8), []),
        _safe(health_summary(user_id, db), {}),
        _safe(list_notes(user_id, db, limit=4), []),
        _safe(get_gmail_account(user_id, db), None),
    )
    size = 12 if full else 7
    lines = ["LIVE STATE, read from the app just now. It is right where older messages differ."]

    upcoming = [e for e in events if (to_local(e.get("end_at"), tz) or now) >= now]
    lines.append(
        f"Calendar, next 7 days ({len(upcoming)}):" if upcoming else "Calendar, next 7 days: empty"
    )
    for e in upcoming[:size]:
        start, end = to_local(e["start_at"], tz), to_local(e["end_at"], tz)
        when = (
            f"{show(e['start_at'], tz, day_only=True)} all day"
            if e.get("all_day") or start is None or end is None
            else f"{show(e['start_at'], tz)} to {end:%H:%M}"
        )
        repeats = " repeats" if e.get("recurrence") else ""
        lines.append(f"- [{short(e['id'])}] {_clip(e.get('title'))}, {when}{repeats}")

    live = [t for t in tasks if t.get("status") in (None, "todo", "in_progress")]
    live.sort(key=lambda t: str(t.get("due_at") or t.get("scheduled_start") or "9"))
    lines.append(f"Open tasks ({len(live)}):" if live else "Open tasks: none")
    named = {str(p["id"]): p.get("title") for p in projects}
    for t in live[:size]:
        extra = (
            f", project {_clip(named[str(t['project_id'])], 30)}"
            if str(t.get("project_id")) in named
            else ""
        )
        lines.append(f"- [{short(t['id'])}] {_clip(t.get('title'))}, {_when(t, tz, now)}{extra}")

    lines.append(f"Projects ({len(projects)}):" if projects else "Projects: none")
    for p in projects[: size - 2]:
        lines.append(f"- [{short(p['id'])}] {_clip(p.get('title'))}, {p.get('status') or 'active'}")

    waiting = [a for a in actions if a.get("status") == "proposed" and a.get("source") == "chat"]
    if waiting:
        lines.append(
            "Waiting for the user to confirm: "
            + "; ".join(_clip(a["summary"]) for a in waiting[:4])
        )
    done = [
        a
        for a in actions
        if a.get("source") == "chat"
        and a.get("status") in ("applied", "undone", "rejected", "failed")
    ]
    if done:
        word = {
            "applied": "done",
            "undone": "undone",
            "rejected": "user said no",
            "failed": "FAILED",
        }
        lines.append(
            "Your latest changes: "
            + "; ".join(
                f"{_clip(a['summary'], 80)} ({word[str(a['status'])]}, "
                f"{show(a.get('created_at'), tz)[5:16]})"
                for a in done[:5]
            )
        )

    today, goals = health.get("today") or {}, health.get("targets") or {}
    if any(today.get(k) for k in ("kcal", "water_ml", "exercise_min", "sleep_min", "steps")):
        lines.append(
            f"Health today: {today['kcal']} of {goals.get('kcal')} kcal, "
            f"{today['protein_g']} of {goals.get('protein_g')} g protein, "
            f"{today['water_ml']} of {goals.get('water_ml')} ml water, "
            f"{today['exercise_min']} min exercise"
        )
        left = health.get("left_today") or {}
        lines.append(f"Left today: {left.get('kcal')} kcal, {left.get('protein_g')} g protein")
        lines += [f"- {line}" for line in food_lines(health, ids=True)]
    else:
        lines.append("Health today: nothing logged")
    if notes:
        lines.append("Latest notes: " + "; ".join(_clip(n.get("title"), 50) for n in notes))
    status = str((gmail or {}).get("status") or "not connected")
    synced = (gmail or {}).get("last_sync_at")
    lines.append(f"Gmail: {status}" + (f", last checked {show(synced, tz)}" if synced else ""))
    if app is not None:
        lines.append(_device_line(app))
    return "\n".join(lines)


def _device_line(app: AppState) -> str:
    known = {
        "microphone permission": app.microphone,
        "notifications": app.notifications,
        "“Hey Jarvis” listening": app.listening,
        "usage access": app.usage_access,
        "focus guard": app.focus_guard,
    }
    parts = [f"{k} {'on' if v else 'OFF'}" for k, v in known.items() if v is not None]
    if app.screen_min is not None:
        parts.append(f"{app.screen_min} min screen time today")
    parts.append(f"focus session: {app.focus}" if app.focus else "no focus session")
    return f"This {app.device} (app {app.version or 'version unknown'}): " + ", ".join(parts)


def tidy(data: Any, tz: tzinfo, *, inside: str = "") -> Any:
    """Smaller, local-time tool results: no empty fields, short IDs, no UTC."""
    if isinstance(data, list):
        return [tidy(item, tz, inside=inside) for item in data]
    if not isinstance(data, dict):
        return data
    out: dict[str, Any] = {}
    day_only = bool(data.get("due_is_date_only") or data.get("all_day"))
    for key, value in data.items():
        if (
            value is None
            or value == ""
            or value == []
            or value == {}
            or key in ("user_id", "due_is_date_only")
        ):
            continue
        if value is False and key in ("all_day", "archived", "injection_suspected", "urgent"):
            continue
        if key in STAMPS and isinstance(value, str):
            out[key] = show(
                value, tz, day_only=day_only and key in ("due_at", "start_at", "end_at")
            )
        elif key in ("task_id", "event_id", "project_id") or (
            key == "id" and inside in ("tasks", "events", "projects", "task", "event", "project")
        ):
            out[key] = short(value)
        else:
            out[key] = tidy(value, tz, inside=key if isinstance(value, dict | list) else inside)
    return out


def today_line(now: datetime) -> str:
    """Dates by week, so "Thursday next week" is a lookup and not arithmetic."""
    monday = now.date() - timedelta(days=now.weekday())
    names = ("This week", "Next week", "Week after")
    rows = [f"Now: {say_day(now)} {now.year}, {now:%H:%M} local time"]
    for week, name in enumerate(names):
        days = [monday + timedelta(days=7 * week + i) for i in range(7)]
        rows.append(
            f"{name}: "
            + ", ".join(
                f"{d:%a} {d.isoformat()}" + (" (today)" if d == now.date() else "")
                for d in days
                if d >= now.date()
            )
        )
    return "\n".join(rows)
