"""Idempotent morning, evening, and weekly briefings from pre-digested tables (BRF-01..06)."""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Any, Literal
from uuid import UUID

from app.agents.agenda import calendar_window, running_on
from app.agents.prompts import sanitize_assistant_output
from app.agents.when import say_day, to_local
from app.db.client import SupabaseRestClient
from app.db.repos.actions import create_pending_action
from app.db.repos.chat import create_assistant_message, update_assistant_message
from app.db.repos.gmail import list_email_digests
from app.db.repos.news import list_news_items
from app.db.repos.planner import list_projects, list_tasks
from app.db.repos.scheduler import get_briefing_for_slot, get_user_profile, insert_briefing
from app.llm.client import GroqClient
from app.notifications.push import PushService, resolve_timezone

logger = logging.getLogger(__name__)

BriefingKind = Literal["morning", "evening", "weekly"]

_DEFAULT_TIMES: dict[BriefingKind, str] = {
    "morning": "07:00",
    "evening": "21:30",
    "weekly": "18:00",
}


def is_briefing_enabled(settings: dict[str, Any] | None, kind: BriefingKind) -> bool:
    if not isinstance(settings, dict):
        return True
    brf = settings.get("briefings")
    if not isinstance(brf, dict):
        return True
    val = brf.get(f"{kind}_enabled")
    return True if val is None else bool(val)


def configured_briefing_time(settings: dict[str, Any] | None, kind: BriefingKind) -> time:
    raw = _DEFAULT_TIMES[kind]
    if isinstance(settings, dict):
        brf = settings.get("briefings")
        if isinstance(brf, dict) and isinstance(brf.get(f"{kind}_time"), str):
            raw = str(brf[f"{kind}_time"]).strip() or raw
    try:
        hh, mm = raw.split(":", 1)
        return time(hour=int(hh), minute=int(mm))
    except ValueError:
        d_hh, d_mm = _DEFAULT_TIMES[kind].split(":", 1)
        return time(hour=int(d_hh), minute=int(d_mm))


def _parse_dt(raw: Any) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


def _event_line(event: dict[str, Any], tz: tzinfo, *, with_day: bool) -> str:
    start = to_local(event.get("start_at"), tz)
    when = "All day" if event.get("all_day") or start is None else start.strftime("%H:%M")
    day = f"{say_day(start)}, " if with_day and start else ""
    place = f", {event['location']}" if event.get("location") else ""
    return f"- {day}{when} · {event.get('title')}{place}"


def _task_line(task: dict[str, Any], tz: tzinfo, today: date, now: datetime) -> str:
    due = to_local(task.get("due_at"), tz)
    if due is None:
        return f"- {task.get('title')}"
    if due.date() < today:
        when = f"overdue since {say_day(due)}"
    elif task.get("due_is_date_only"):
        when = "today, any time" if due.date() == today else say_day(due)
    else:
        when = ("overdue, was " if due < now else "") + (
            f"{due:%H:%M}" if due.date() == today else f"{say_day(due)} {due:%H:%M}"
        )
    return f"- {task.get('title')} ({when})"


def _render(
    kind: BriefingKind, day: date, found: dict[str, list[dict[str, Any]]], tz: tzinfo, now: datetime
) -> str:
    """Written straight from the data. A model used to phrase this, and it moved a meeting to the
    wrong hour and invented action items."""
    title = {"morning": "Morning Briefing", "evening": "Evening Wrap-Up", "weekly": "Weekly Review"}
    lines = [f"**{title[kind]}, {say_day(day)}**"]

    def section(name: str, rows: list[str], total: int | None = None) -> None:
        if rows:
            more = (total or len(rows)) - len(rows)
            lines.extend(["", f"**{name}**", *rows, *([f"- and {more} more"] if more > 0 else [])])

    when = {"morning": "Today", "evening": "Tomorrow", "weekly": "Next 7 days"}[kind]
    events = found["events"]
    section(
        when,
        [_event_line(e, tz, with_day=kind == "weekly") for e in events[:8]]
        + [f"- All day · {t.get('title')}" for t in found["running"][:3]],
        len(events) + len(found["running"][:3]),
    )
    due = found["due"]
    section(
        "Still open" if kind == "evening" else "Due",
        [_task_line(t, tz, day, now) for t in due[:6]],
        len(due),
    )
    section(
        "Finished today", [f"- {t.get('title')}" for t in found["done"][:6]], len(found["done"])
    )
    section(
        "People",
        [
            f"- {c.get('title')}" + (f" ({c['counterparty']})" if c.get("counterparty") else "")
            for c in found["commitments"][:4]
        ],
    )
    section(
        "Mail worth opening",
        [
            f"- **{m.get('from_name') or m.get('from_addr')}:** "
            + str(m.get("urgent_reason") or m.get("summary") or m.get("subject"))[:140]
            for m in found["mail"][:4]
        ],
        len(found["mail"]),
    )
    section("News", [f"- {n.get('title')}" for n in found["news"][:4]])
    section(
        "Projects",
        [
            f"- {p.get('title')} ({str(p.get('status')).replace('_', ' ')}"
            + (", quiet for two weeks)" if p.get("stale") else ")")
            for p in found["projects"][:6]
        ],
    )
    if not events and not due and not found["running"]:
        clear = {"morning": "Nothing is planned or due today.", "evening": "Tomorrow is clear."}
        lines.insert(1, clear.get(kind, "Nothing is planned or due in the next 7 days."))
    return "\n".join(lines)


class BriefingGenerator:
    """Builds morning, evening, and weekly briefings from digested data once per slot."""

    def __init__(
        self,
        db: SupabaseRestClient,
        groq: GroqClient,
        push_service: PushService | None = None,
    ) -> None:
        self._db = db
        self._groq = groq
        self._push = push_service

    async def generate(
        self,
        user_id: UUID,
        kind: BriefingKind,
        *,
        slot_date: str | None = None,
        send_push: bool = True,
        force: bool = False,
        persist_message: bool = True,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        if not self._db.is_configured:
            return {"status": "skipped", "reason": "db_unconfigured"}

        profile = await get_user_profile(user_id, self._db)
        settings = dict(profile.get("settings") or {}) if profile else {}
        tz_name = str(profile.get("timezone") or "Asia/Kolkata") if profile else "Asia/Kolkata"
        tz = resolve_timezone(tz_name)

        ref_utc = (now or datetime.now(UTC)).astimezone(UTC)
        ref_local = ref_utc.astimezone(tz)
        date_str = slot_date or ref_local.date().isoformat()

        if not force:
            existing = await get_briefing_for_slot(user_id, self._db, kind=kind, slot_date=date_str)
            if existing is not None:
                return {"status": "already_exists", "briefing": existing}

        today_start_local = datetime.combine(ref_local.date(), time(0, 0), tzinfo=tz)
        today_end_local = today_start_local + timedelta(days=1)
        tomorrow_end_local = today_start_local + timedelta(days=2)
        week_end_local = today_start_local + timedelta(days=7)

        range_start = today_start_local.astimezone(UTC)
        range_end = (week_end_local if kind == "weekly" else tomorrow_end_local).astimezone(UTC)

        # Includes repeating events, which a plain list of rows missed after their first week.
        events = await calendar_window(user_id, self._db, range_start, range_end)
        open_tasks = await list_tasks(user_id, self._db, status="todo", limit=50)
        in_prog_tasks = await list_tasks(user_id, self._db, status="in_progress", limit=50)
        done_tasks = (
            await list_tasks(user_id, self._db, status="done", limit=10)
            if kind == "evening"
            else []
        )
        all_open = open_tasks + in_prog_tasks

        due_or_overdue: list[dict[str, Any]] = []
        slipped: list[dict[str, Any]] = []
        commitments: list[dict[str, Any]] = []

        for t in all_open:
            if t.get("kind") == "commitment":
                commitments.append(t)
            due_dt = _parse_dt(t.get("due_at"))
            if due_dt is not None:
                due_local = due_dt.astimezone(tz)
                if kind == "morning" and due_local < today_end_local:
                    due_or_overdue.append(t)
                elif kind == "evening" and due_local < today_end_local:
                    slipped.append(t)
                    due_or_overdue.append(t)
                elif kind == "weekly" and due_local < week_end_local:
                    due_or_overdue.append(t)

        completed_today = [
            t
            for t in done_tasks
            if (dt := _parse_dt(t.get("completed_at"))) is not None
            and today_start_local <= dt.astimezone(tz) < today_end_local
        ]

        top_mail: list[dict[str, Any]] = []
        top_news: list[dict[str, Any]] = []
        projects_out: list[dict[str, Any]] = []

        if kind == "morning":
            fresh = ref_utc - timedelta(hours=36)  # The same old mail came back every morning.
            top_mail = [
                m
                for m in await list_email_digests(user_id, self._db, limit=20)
                if (got := _parse_dt(m.get("received_at"))) is not None
                and got >= fresh
                and not m.get("injection_suspected")
                and m.get("sender_type") != "newsletter"
                and (m.get("urgent") or m.get("importance") == "high" or m.get("action_items"))
            ]
            top_mail.sort(key=lambda m: not m.get("urgent"))
            top_news = await list_news_items(user_id, self._db, limit=5)
        elif kind == "weekly":
            raw_projects = await list_projects(user_id, self._db, limit=10)
            stale_cutoff = ref_utc - timedelta(days=14)
            for proj in raw_projects:
                act_dt = _parse_dt(proj.get("last_activity_at"))
                projects_out.append(
                    {
                        "id": proj.get("id"),
                        "title": proj.get("title"),
                        "status": proj.get("status"),
                        "stale": bool(act_dt is not None and act_dt < stale_cutoff),
                    }
                )

        # Filtered events window
        relevant_events: list[dict[str, Any]] = []
        for ev in events:
            ev_dt = _parse_dt(ev.get("start_at"))
            if ev_dt is None:
                continue
            ev_local = ev_dt.astimezone(tz)
            if kind == "morning" and today_start_local <= ev_local < today_end_local:
                relevant_events.append(ev)
            elif kind == "evening" and today_end_local <= ev_local < tomorrow_end_local:
                relevant_events.append(ev)
            elif kind == "weekly":
                relevant_events.append(ev)

        shown_day = ref_local.date() if kind != "evening" else ref_local.date() + timedelta(days=1)
        content_md = sanitize_assistant_output(
            _render(
                kind,
                ref_local.date(),
                {
                    "events": relevant_events,
                    "running": [] if kind == "weekly" else running_on(all_open, shown_day, tz),
                    "due": sorted(due_or_overdue, key=lambda t: str(t.get("due_at"))),
                    "done": completed_today,
                    "commitments": commitments,
                    "mail": top_mail,
                    "news": top_news,
                    "projects": projects_out,
                },
                tz,
                ref_local,
            )
        )

        # Briefing summary card + evening reschedule proposals (always require Confirm, HARD-04)
        cards: list[dict[str, Any]] = [
            {
                "type": "briefing",
                "kind": kind,
                "slot_date": date_str,
                "stats": {
                    "events": len(relevant_events),
                    "due": len(due_or_overdue),
                    "completed": len(completed_today),
                    "mail": len(top_mail),
                    "news": len(top_news),
                },
            }
        ]

        message_id: str | None = None
        if persist_message:
            assistant_row = await create_assistant_message(
                user_id,
                self._db,
                persona="assistant",
                tier="mid",
                model="briefing-generator",
            )
            message_id = str(assistant_row["id"])

        if kind == "evening" and slipped:
            tomorrow_morning_utc = (
                (today_end_local + timedelta(hours=9)).astimezone(UTC).isoformat()
            )
            for task in slipped[:3]:
                t_id = str(task["id"])
                t_title = str(task.get("title") or "Task")
                summary = f"Reschedule slipped task to tomorrow: {t_title[:60]}"
                args = {"task_id": t_id, "due_at": tomorrow_morning_utc}
                pending = await create_pending_action(
                    user_id,
                    self._db,
                    message_id=message_id,
                    tool="update_task",
                    args=args,
                    summary=summary,
                    risk="high",
                    tainted=False,
                    source="briefing",
                    status="proposed",
                )
                cards.append(
                    {
                        "type": "action",
                        "action_id": str(pending["id"]),
                        "tool": "update_task",
                        "summary": summary,
                        "args": args,
                        "risk": "high",
                        "tainted": False,
                        "status": "proposed",
                    }
                )

        if message_id is not None:
            await update_assistant_message(
                user_id,
                self._db,
                message_id,
                content=content_md,
                status="complete",
                cards=cards,
            )

        briefing_row = await insert_briefing(
            user_id,
            self._db,
            kind=kind,
            slot_date=date_str,
            content_md=content_md,
            cards=cards,
            message_id=message_id,
        )

        if send_push and self._push is not None:
            push_titles = {
                "morning": "Morning Briefing Ready",
                "evening": "Evening Wrap-Up Ready",
                "weekly": "Weekly Review Ready",
            }
            first_line = next(
                (ln.strip("-# *") for ln in content_md.splitlines() if ln.strip()),
                push_titles[kind],
            )
            await self._push.send_to_user(
                user_id,
                title=push_titles[kind],
                body=first_line[:160],
                channel="briefings",
                data={"route": "/(tabs)/chat", "briefing_id": str(briefing_row["id"])},
                critical=False,
                settings=settings,
                timezone_name=tz_name,
                now=ref_utc,
            )

        return {"status": "created", "briefing": briefing_row, "message_id": message_id}
