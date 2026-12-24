"""Gated tool-execution loop, taint tracking, confirm/reject/undo & audit log (HARD-03/04/09/14)."""

from __future__ import annotations

import json
import logging
import re
import secrets
from datetime import UTC, datetime, timedelta, tzinfo
from typing import TYPE_CHECKING, Any
from uuid import UUID

from pydantic import ValidationError

from app.agents.agenda import calendar_window
from app.agents.calendar_math import detect_event_conflicts, find_free_slots
from app.agents.live import tidy
from app.agents.refs import KIND_OF, match, resolve, rows_of, short
from app.agents.tools import (
    DEVICE_TOOLS,
    SINGLE_DELETE_TOOLS,
    TOOL_ARG_MODELS,
    TOOL_GROUPS,
    allowed_tool_names,
    classify_write_risk,
    compact_tool_result,
    get_openai_tools,
    is_write_tool,
    select_tool_names,
)
from app.agents.truth import (
    FAILED_NOTE,
    LOOKUPS,
    hides_failure,
    lookup_failed,
    only_asking,
    unknown_kcal,
)
from app.agents.when import clean_input, date_problem, is_day_only, now_in, say_day, to_local
from app.db.client import SupabaseRestClient
from app.db.repos.actions import (
    create_pending_action,
    get_audit_log_for_action,
    get_pending_action,
    insert_audit_log,
    list_recent_actions,
    list_recent_applied,
    restore_row,
    update_pending_action,
)
from app.db.repos.chat import get_message_cards, set_message_cards
from app.db.repos.gmail import get_gmail_account, list_email_digests
from app.db.repos.health import (
    delete_health_log,
    get_health_log,
    insert_health_log,
    list_usage_days,
    update_health_log,
)
from app.db.repos.memory import delete_fact, list_active_facts, update_fact
from app.db.repos.news import (
    create_news_source,
    delete_news_source,
    list_news_items,
    list_news_sources,
    update_news_source,
)
from app.db.repos.notes import get_note, list_notes, update_note
from app.db.repos.planner import (
    append_project_block,
    create_event,
    create_project,
    create_task,
    delete_project_block,
    get_event,
    get_project,
    get_project_block,
    get_project_blocks,
    get_task,
    list_events,
    list_projects,
    list_tasks,
    update_event,
    update_project,
    update_project_block,
    update_task,
)
from app.db.repos.scheduler import get_user_profile, update_user_profile
from app.errors import APIError
from app.health.foods import find_food, resolve_food
from app.health.service import (
    MEALS,
    day_logs,
    food_lines,
    health_summary,
    log_food_items,
    log_metric,
    meal_for_hour,
)
from app.llm.budget import TokenEstimator
from app.llm.client import GroqClient, MissingToolError
from app.llm.registry import TierName
from app.llm.router import ToolsetName
from app.memory.embed import LocalEmbedder
from app.memory.facts import find_matching_facts, remember_fact_direct
from app.memory.retrieval import retrieve_memory
from app.notes.service import save_note
from app.notifications.push import resolve_timezone
from app.scheduler.reminders import expand_rrule_occurrences
from app.weather import get_weather

if TYPE_CHECKING:
    from app.gmail.sync import GmailSyncService
    from app.news.service import NewsService
    from app.search.service import WebSearchService

logger = logging.getLogger(__name__)

MAX_TOOL_ROUNDS = 6
MAX_LLM_CALLS = 8
_ESTIMATE = TokenEstimator()
TURN_TOKENS = 7600  # The provider allows 8,000 a minute for each key, counting the reply.

# A reply that says something was changed. Checked against what really happened in the turn.
_CLAIM = re.compile(
    r"\b(?:i(?:['’]ve| have)?(?: just| now| also)?|has been|have been|is now|are now|was|were|"
    r"successfully)\s+(?:been\s+|successfully\s+)?(?:created|added|updated|moved|resched\w+|"
    r"deleted|removed|cancell?ed|completed|marked|linked|attached|archived|set up|saved|logged|"
    r"renamed|changed|cleared|scheduled)\b|^(?:done|all set|all done)\b",
    re.I,
)
# Asking about an earlier change is not asking for a new one.
_ASKS = re.compile(
    r"^(?:did|do|does|is|are|was|were|have|has|what|which|when|where|who|why|how|show|list|tell|"
    r"summar\w+)\b",
    re.I,
)
_DATED = {
    "create_task": ("scheduled_start", "due_at"), "update_task": ("scheduled_start", "due_at"),
    "create_event": ("start_at",), "update_event": ("start_at",),
}  # fmt: skip
_FIELD_WORDS = {
    "due_at": "date", "start_at": "time", "end_at": "end", "scheduled_start": "start",
    "scheduled_end": "end", "project_id": "project", "append_notes": "notes",
    "description": "notes", "remind_offsets": "reminders", "all_day": "all day",
}  # fmt: skip


YES = re.compile(
    r"^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|confirm(?:ed)?|do it|go ahead|please do|correct)\b", re.I
)
NO = re.compile(r"^(?:no|nope|don'?t|do not|cancel|leave (?:it|them)|keep (?:it|them))\b", re.I)


_NO_ENERGY = re.compile(r"\b(?:water|salt|ice|black (?:tea|coffee)|green tea|diet|zero)\b", re.I)
MAIL_WORDS = re.compile(r"\b(?:e-?mails?|mails?|inbox|gmail)\b", re.I)
NEWS_WORDS = re.compile(r"\b(?:news|headlines?|articles?)\b", re.I)


def _food_key(name: Any) -> str:
    """The same food under another name, such as "rice" and "steamed rice", has one key."""
    known = find_food(str(name or ""))
    return str(known["name"]) if known else " ".join(str(name or "").casefold().split())


def _name_log(row: dict[str, Any]) -> str:
    if row.get("kind") == "food":
        return f"{row.get('title')}, {round(float(row.get('kcal') or 0))} kcal"
    unit = {"water": "ml", "exercise": "min", "weight": "kg", "sleep": "min", "steps": "steps"}
    amount = f"{float(row.get('amount') or 0):g} {unit.get(str(row.get('kind')), '')}".strip()
    return f"{row.get('title') or row.get('kind')}, {amount}"


def _new_amount(before: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """Nutrition for a corrected amount: the table for known foods, otherwise the new estimate."""
    if new["kcal"] is not None and new["quantity"] is None:
        return {"kcal": new["kcal"], "estimated": True}
    if new["quantity"] is None:
        return {}
    title = str(before.get("title"))
    if not find_food(title) and not new["kcal"]:
        raise APIError(422, "NO_KCAL", f"Give the new kcal for {title} too.")
    row = resolve_food(
        {"name": title, "quantity": new["quantity"], "unit": new["unit"], "kcal": new["kcal"]}
    )
    if row["estimated"]:
        return {"quantity": row["quantity"], "kcal": row["kcal"]}
    return {k: v for k, v in row.items() if k != "title"}


def _food_answer(day: dict[str, Any]) -> str:
    lines = food_lines(day)
    if not lines:
        return "You haven't logged any food today."
    total, left = day["today"]["kcal"], day["left_today"]["kcal"]
    return f"You've logged {total} kcal today, with {left} left. " + ". ".join(lines) + "."


def _as_text(message: dict[str, Any]) -> str:
    return str(message.get("content") or "")


def _did_something(cards: list[dict[str, Any]]) -> bool:
    return any(c.get("type") not in ("sources", "news") for c in cards)


def _tool_problem(tool: str, exc: Exception, *, writing: bool = False) -> str:
    """Why a tool failed, in words the model can pass on. One broken tool never ends a reply."""
    if isinstance(exc, APIError):
        return exc.message
    logger.error("Tool %s failed: %s", tool, type(exc).__name__, exc_info=exc)
    if writing:
        return "That hit an unexpected problem and may not have saved. Tell the user to check it."
    return "That part isn't working right now. Tell the user, and answer without it if you can."


def _plain_outcome(cards: list[dict[str, Any]], *, nothing: str = "") -> str:
    """What really happened, for when the model gives no usable words. Never blank."""
    applied = [str(c["summary"]) for c in cards if c.get("status") == "applied"]
    asked = [str(c["summary"]) for c in cards if c.get("status") == "proposed"]
    parts = []
    if applied:
        parts.append("Done. " + "; ".join(applied) + ".")
    if asked:
        parts.append("Please confirm: " + "; ".join(asked) + ".")
    if any(c.get("type") == "undo" for c in cards):
        parts.append("I've undone that.")
    if any(c.get("type") == "device" for c in cards):
        parts.append("Done on this device.")
    return " ".join(parts) or (
        nothing + "I couldn't work out what to do there. Tell me the item and the change you want."
    )


def _spoken_time(args: dict[str, Any], tz: tzinfo) -> str | None:
    """The weekday beside the date, so a reply can't pair the right date with the wrong day."""
    key = next((k for k in ("start_at", "due_at", "scheduled_start") if args.get(k)), None)
    moment = to_local(args[key], tz) if key else None
    if moment is None:
        return None
    if args.get("due_is_date_only") or args.get("all_day"):
        return f"{say_day(moment)}, no set time"
    return f"{say_day(moment)}, {moment:%H:%M}"


def _fit(
    messages: list[dict[str, Any]], tools: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], int]:
    """Keep the call inside the provider's per-minute limit, and say how long the reply may be.

    Older chat goes first, then the middle of long tool results. The instructions, the live state,
    and the user's own message always stay.
    """

    def size() -> int:
        text = json.dumps([m.get("tool_calls") for m in out if m.get("tool_calls")])
        return (
            _ESTIMATE.estimate_messages(out)
            + _ESTIMATE.estimate_text(json.dumps(tools) if tools else "")
            + _ESTIMATE.estimate_text(text)
        )

    out = list(messages)
    last_user = max((i for i, m in enumerate(out) if m.get("role") == "user"), default=0)
    while size() > TURN_TOKENS - 900:
        old = next((i for i, m in enumerate(out[:last_user]) if m.get("role") != "system"), None)
        if old is not None:
            del out[old]
            last_user -= 1
            continue
        long = [
            i for i, m in enumerate(out) if m.get("role") == "tool" and len(str(m["content"])) > 700
        ]
        if not long:
            break
        index = max(long, key=lambda i: len(str(out[i]["content"])))
        text = str(out[index]["content"])
        end = "\n</untrusted>" if text.endswith("</untrusted>") else ""
        out[index] = {
            **out[index],
            "content": text[: max(600, len(text) // 2)] + "… [shortened]" + end,
        }
    return out, max(400, TURN_TOKENS - size())


def _next_due(recurrence: str, due_at: str) -> str | None:
    """Next occurrence after both the old due time and now, so a late task isn't reborn late."""
    try:
        due = datetime.fromisoformat(due_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    if due.tzinfo is None:
        due = due.replace(tzinfo=UTC)
    after = max(due, datetime.now(UTC))
    upcoming = expand_rrule_occurrences(
        due_at,
        recurrence,
        window_start=after + timedelta(seconds=1),
        window_end=after + timedelta(days=400),
    )
    return upcoming[0].isoformat() if upcoming else None


def _next_block_position(existing_blocks: list[dict[str, Any]]) -> str:
    if not existing_blocks:
        return "V"
    last_pos = str(existing_blocks[-1].get("position") or "V")
    return f"{last_pos}V"


def _changed_fields_label(args: dict[str, Any], exclude: set[str]) -> str:
    keys = [
        _FIELD_WORDS.get(k, k.replace("_", " "))
        for k, v in args.items()
        if k not in (exclude | {"due_is_date_only", "clear_fields"}) and v is not None
    ]
    keys += [
        "no " + _FIELD_WORDS.get(k, k.replace("_", " ")) for k in args.get("clear_fields") or []
    ]
    return f" ({', '.join(dict.fromkeys(keys[:5]))})" if keys else ""


def _summarize_write(tool: str, args: dict[str, Any]) -> str:
    if tool == "create_task":
        return f"Create {args.get('kind', 'task')}: {args.get('title')}"
    if tool == "update_task":
        suffix = _changed_fields_label(args, {"task_id"})
        return f"Update task {str(args.get('task_id'))[:8]}{suffix}"
    if tool == "complete_task":
        return f"Complete task {str(args.get('task_id'))[:8]}"
    if tool == "delete_task":
        return f"Delete task {str(args.get('task_id'))[:8]}"
    if tool == "restore_task":
        return f"Restore task {str(args.get('task_id'))[:8]}"
    if tool == "create_event":
        return f"Create event: {args.get('title')}"
    if tool == "update_event":
        suffix = _changed_fields_label(args, {"event_id"})
        return f"Update event {str(args.get('event_id'))[:8]}{suffix}"
    if tool == "delete_event":
        return f"Delete event {str(args.get('event_id'))[:8]}"
    if tool == "create_project":
        return f"Create project: {args.get('title')}"
    if tool == "update_project":
        suffix = _changed_fields_label(args, {"project_id"})
        return f"Update project {str(args.get('project_id'))[:8]}{suffix}"
    if tool == "delete_project":
        return f"Archive project {str(args.get('project_id'))[:8]}"
    if tool == "append_to_project":
        return f"Append note to project {str(args.get('project_id'))[:8]}"
    if tool == "update_project_block":
        return f"Edit project block {str(args.get('block_id'))[:8]}"
    if tool == "delete_project_block":
        return f"Delete project block {str(args.get('block_id'))[:8]}"
    if tool == "remember":
        return f"Remember: {str(args.get('statement'))[:60]}"
    if tool == "update_memory_fact":
        return f"Update memory fact {str(args.get('fact_id'))[:8]}"
    if tool == "forget":
        return f"Forget facts matching: {str(args.get('query'))[:40]}"
    if tool == "add_news_source":
        return f"Add news source: {args.get('name')}"
    if tool == "toggle_news_source":
        return f"Toggle news source {str(args.get('source_id'))[:8]}"
    if tool == "delete_news_source":
        return f"Delete news source {str(args.get('source_id'))[:8]}"
    if tool == "update_profile_settings":
        return "Update profile settings"
    if tool == "delete_many":
        ids = args.get("ids") or []
        return f"Delete {len(ids)} {args.get('kind')}{'' if len(ids) == 1 else 's'}"
    if tool == "log_food":
        names = [str(i.get("name")) for i in args.get("items") or []]
        return "Log food: " + ", ".join(names[:4]) + ("…" if len(names) > 4 else "")
    if tool == "log_health":
        unit = {"water": "ml", "exercise": "min", "weight": "kg", "sleep": "min"}
        amount = f"{float(args.get('amount') or 0):g} {unit.get(str(args.get('kind')), '')}"
        return f"Log {args.get('title') or args.get('kind')}: {amount}".strip()
    if tool == "delete_health_log":
        what = args.get("meal") or "health entry"
        return f"Delete today's {what}" if args.get("meal") else f"Delete a {what}"
    if tool == "update_health_log":
        return "Correct a health entry"
    if tool == "save_note":
        return f"Save note: {str(args.get('text'))[:60]}"
    if tool in ("update_note", "delete_note"):
        return ("Update" if tool == "update_note" else "Delete") + " a note"
    return tool


class ToolExecutor:
    """Executes bounded tool loops with risk-gated writes and audit-backed undo."""

    def __init__(
        self,
        db: SupabaseRestClient,
        embedder: LocalEmbedder,
        *,
        gmail_sync: GmailSyncService | None = None,
        news_service: NewsService | None = None,
        search_service: WebSearchService | None = None,
        groq: GroqClient | None = None,
    ) -> None:
        self._db = db
        self._groq = groq
        self._embedder = embedder
        self._gmail_sync = gmail_sync
        self._news_service = news_service
        self._search_service = search_service

    async def _describe_write(self, user_id: UUID, tool: str, args: dict[str, Any]) -> str:
        """Name the item instead of showing an ID, so a card or spoken reply makes sense."""
        summary = _summarize_write(tool, args)
        try:
            if tool == "delete_many":
                fetch = {"task": get_task, "event": get_event, "project": get_project}[args["kind"]]
                rows = [await fetch(user_id, self._db, str(i)) for i in args["ids"][:6]]
                titles = [str(r["title"]) for r in rows if r]
                more = len(args["ids"]) - len(titles)
                return f"{summary}: {', '.join(titles)}" + (f" and {more} more" if more else "")
            if tool in ("delete_health_log", "update_health_log"):
                ids = args.get("log_ids") or [args.get("log_id")]
                logs = [await get_health_log(user_id, self._db, str(i)) for i in ids[:6]]
                named = ", ".join(_name_log(r) for r in logs if r)
                rest = f" and {len(ids) - 6} more" if len(ids) > 6 else ""
                verb = "Delete" if tool == "delete_health_log" else "Correct"
                meal = f"{args['meal']}: " if args.get("meal") and verb == "Delete" else ""
                return f"{verb} {meal}{named}{rest}" if named else summary
            row = None
            if args.get("task_id"):
                row = await get_task(user_id, self._db, str(args["task_id"]))
            elif args.get("event_id"):
                row = await get_event(user_id, self._db, str(args["event_id"]))
            elif args.get("project_id") and tool not in ("create_task", "create_event"):
                row = await get_project(user_id, self._db, str(args["project_id"]))
            if row and row.get("title"):
                key = str(args.get("task_id") or args.get("event_id") or args.get("project_id"))
                return summary.replace(key[:8], f"“{str(row['title'])[:80]}”", 1)
            if tool == "delete_note" and (
                note := await get_note(user_id, self._db, args["note_id"])
            ):
                return f"Delete note: {str(note.get('title'))[:80]}"
        except APIError:
            pass
        return summary

    async def execute_read_tool(
        self,
        user_id: UUID,
        name: str,
        args: dict[str, Any],
        *,
        groq: GroqClient | None = None,
    ) -> Any:
        if name == "get_dashboard_overview":
            include_archived = bool(args.get("include_archived", False))
            profile = await get_user_profile(user_id, self._db)
            projects = await list_projects(
                user_id, self._db, include_archived=include_archived, limit=50
            )
            tasks = await list_tasks(user_id, self._db, limit=25)
            events = await list_events(
                user_id,
                self._db,
                start_after=(datetime.now(UTC) - timedelta(days=1)).isoformat(),
                limit=25,
            )
            mail = await list_email_digests(user_id, self._db, limit=5)
            return {
                "profile": profile,
                "projects": projects,
                "tasks": tasks,
                "events": events,
                "recent_mail_count": len(mail),
            }
        if name == "get_weather":
            place = str(args.get("place") or "").strip()
            if not place:
                profile = await get_user_profile(user_id, self._db) or {}
                place = str((profile.get("settings") or {}).get("home_city") or "")
            if not place:
                return {
                    "error": "No home city is saved. Ask which city, then save it with "
                    "update_profile_settings home_city and call get_weather again."
                }
            return await get_weather(place)
        if name == "get_health_summary":
            return await health_summary(user_id, self._db, days=int(args.get("days") or 1))
        if name == "list_notes":
            return await list_notes(
                user_id, self._db, query=args.get("query"), limit=int(args.get("limit") or 5)
            )
        if name == "get_app_usage":
            days = await list_usage_days(user_id, self._db)
            return days or {"note": "No usage yet. Turn on Focus in the app to track it."}
        if name == "list_tasks":
            return await list_tasks(
                user_id,
                self._db,
                status=args.get("status"),
                project_id=args.get("project_id"),
                include_deleted=bool(args.get("include_deleted", False)),
                limit=int(args.get("limit") or 25),
            )
        if name == "get_task":
            task = await get_task(user_id, self._db, str(args["task_id"]))
            return task or {"error": "Task not found"}
        if name == "list_events":
            return await list_events(
                user_id,
                self._db,
                start_after=args.get("start_after"),
                start_before=args.get("start_before"),
                project_id=args.get("project_id"),
                limit=int(args.get("limit") or 25),
            )
        if name == "get_event":
            event = await get_event(user_id, self._db, str(args["event_id"]))
            return event or {"error": "Event not found"}
        if name == "find_free_slots":
            profile = {} if args.get("timezone") else await get_user_profile(user_id, self._db)
            zone = str(args.get("timezone") or (profile or {}).get("timezone") or "Asia/Kolkata")
            try:
                day = datetime.fromisoformat(str(args["date"]))
                day = day.replace(tzinfo=resolve_timezone(zone))
            except ValueError:
                return {"error": "Check the date and timezone."}
            events = await calendar_window(user_id, self._db, day, day + timedelta(days=1))
            return find_free_slots(
                str(args["date"]),
                timezone=zone,
                existing_events=events,
                duration_minutes=int(args.get("duration_minutes") or 60),
            )
        if name == "list_projects":
            return await list_projects(
                user_id,
                self._db,
                status=args.get("status"),
                include_archived=bool(args.get("include_archived", False)),
                limit=int(args.get("limit") or 50),
            )
        if name == "get_project":
            pid = str(args["project_id"])
            proj = await get_project(user_id, self._db, pid)
            if not proj:
                return {"error": "Project not found"}
            blocks = await get_project_blocks(user_id, self._db, pid, limit=50)
            proj_tasks = await list_tasks(user_id, self._db, project_id=pid, limit=50)
            proj_events = await list_events(user_id, self._db, project_id=pid, limit=50)
            return {
                "project": proj,
                "blocks": blocks,
                "tasks": proj_tasks,
                "events": proj_events,
            }
        if name == "list_memory_facts":
            return await list_active_facts(
                user_id, self._db, limit=int(args.get("limit") or 50)
            )
        if name == "list_news_sources":
            return await list_news_sources(user_id, self._db)
        if name == "get_profile_settings":
            prof = await get_user_profile(user_id, self._db)
            return prof or {"timezone": "Asia/Kolkata", "settings": {}}
        if name == "search_memory":
            snippets, _ = await retrieve_memory(
                user_id,
                str(args["query"]),
                None,
                db=self._db,
                embedder=self._embedder,
                token_budget=480,
            )
            return {"results": snippets}
        if name == "get_email_digest":
            status = await self._freshen_mail(user_id)
            rows = await list_email_digests(
                user_id,
                self._db,
                importance=args.get("importance"),
                sender_query=args.get("sender_query"),
                limit=int(args.get("limit") or 10),
            )
            if args.get("importance") == "high":
                rows = [r for r in rows if r.get("sender_type") != "newsletter"]
            if not rows:
                return {"messages": [], "note": status or "No matching mail in the last 30 days."}
            return [
                {
                    **r,
                    "open_in_gmail_url": (
                        f"https://mail.google.com/mail/u/0/#inbox/{r.get('gmail_message_id', '')}"
                    ),
                }
                for r in rows
            ]
        if name == "read_email":
            if self._gmail_sync is None:
                return {"error": "Gmail sync is not configured."}
            return await self._gmail_sync.read_email_on_demand(
                user_id,
                str(args["gmail_message_id"]),
            )
        if name == "get_news":
            topic = str(args.get("topic") or "").strip() or None
            limit = int(args.get("limit") or 10)
            refresh_if_stale = bool(args.get("refresh_if_stale", True))
            items = await list_news_items(user_id, self._db, topic=topic, limit=limit)
            is_stale = True
            if items:
                newest = str(items[0].get("fetched_at") or "")
                try:
                    dt = datetime.fromisoformat(newest.replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=UTC)
                    is_stale = datetime.now(UTC) - dt >= timedelta(hours=2)
                except ValueError:
                    is_stale = True
            if refresh_if_stale and (not items or is_stale) and self._news_service is not None:
                try:
                    sources = await list_news_sources(user_id, self._db, enabled_only=True)
                    if sources:
                        await self._news_service.refresh_user(user_id)
                        items = await list_news_items(user_id, self._db, topic=topic, limit=limit)
                except Exception:
                    logger.warning("On-demand news refresh failed", exc_info=True)
            return {"topic": topic, "items": items}
        if name == "web_search":
            if self._search_service is None:
                return {"error": "Web search service is not configured."}
            return await self._search_service.search(
                user_id,
                str(args["query"]),
                groq=groq,
                max_results=int(args.get("max_results") or 3),
            )
        return {"error": f"Unknown read tool {name}"}

    async def _freshen_mail(self, user_id: UUID) -> str | None:
        """Read new mail first when the stored summaries are over 30 minutes old."""
        account = await get_gmail_account(user_id, self._db)
        if not account:
            return "Gmail isn't connected. The user can connect it in More, Mail Digest."
        if account.get("status") == "needs_reauth":
            return "Gmail needs reconnecting in More, Mail Digest."
        last = to_local(account.get("last_sync_at"), UTC)
        if self._gmail_sync is not None and (
            last is None or datetime.now(UTC) - last > timedelta(minutes=30)
        ):
            try:
                await self._gmail_sync.sync_user(user_id)
            except Exception:
                logger.warning("Mail refresh before a chat answer failed", exc_info=True)
        return None

    async def prepare_write(
        self,
        user_id: UUID,
        tool: str,
        args: dict[str, Any],
        tz: tzinfo,
        *,
        said: str = "",
        private: bool = False,
    ) -> dict[str, Any]:
        """Exact IDs and exact local times. Raises APIError with a reason the model can act on."""
        out = dict(args)
        if tool in ("log_food", "log_health") and said and only_asking(said):
            raise APIError(
                409,
                "NOTHING_NEW",
                "The user asked a question and didn't report anything new, so nothing was logged. "
                "Answer from LIVE STATE.",
            )
        for key, kind in KIND_OF.items():
            if not out.get(key):
                continue
            if private:
                out[key] = None  # Looking up a name would tell a locked phone what is saved.
                continue
            out[key] = await resolve(
                user_id, self._db, kind, str(out[key]), deleted=tool == "restore_task"
            )
        if tool == "delete_many":
            if [str(i).lower() for i in out["ids"]] == ["all"]:
                rows = await rows_of(user_id, self._db, out["kind"])
                out["ids"] = [
                    str(r["id"]) for r in rows if r.get("status") != "done" or out["kind"] != "task"
                ]
                if not out["ids"]:
                    raise APIError(404, "NOT_FOUND", f"There are no {out['kind']}s to delete.")
            else:
                out["ids"] = [
                    await resolve(user_id, self._db, out["kind"], str(i)) for i in out["ids"]
                ]
        try:
            if out.get("due_at"):
                day_only = is_day_only(out["due_at"]) or bool(out.get("due_is_date_only"))
                text = str(out["due_at"])
                out["due_at"] = clean_input(
                    text[:10] if day_only else text, tz, end_of_day=day_only
                )
                out["due_is_date_only"] = day_only
            if (
                tool == "create_event"
                and is_day_only(out.get("start_at"))
                and is_day_only(out.get("end_at"))
            ):
                out["all_day"] = True
            for key in ("scheduled_start", "scheduled_end", "start_at", "end_at", "logged_at"):
                if out.get(key):
                    out[key] = clean_input(
                        str(out[key]), tz, end_of_day=key.endswith("end") or key == "end_at"
                    )
        except ValueError as exc:
            raise APIError(
                422,
                "INVALID_TIME",
                f"“{exc}” isn't a date. Write local time like 2026-12-24T14:00.",
            ) from exc
        for first, last in (("scheduled_start", "scheduled_end"), ("start_at", "end_at")):
            if out.get(first) and out.get(last):
                if datetime.fromisoformat(out[last]) < datetime.fromisoformat(out[first]):
                    raise APIError(
                        422, "INVALID_TIME", "The end is before the start. Fix the times."
                    )
        if tool == "log_food":
            await self._check_food(user_id, out, tz, said, private=private)
        elif tool in ("delete_health_log", "update_health_log"):
            await self._find_logs(user_id, tool, out, tz)
        anchor = next((out[k] for k in _DATED.get(tool, ()) if out.get(k)), None)
        if said and anchor:
            problem = date_problem(said, datetime.fromisoformat(anchor).astimezone(tz), now_in(tz))
            if problem:
                raise APIError(422, "WRONG_DATE", problem)
        return out

    async def _check_food(
        self, user_id: UUID, args: dict[str, Any], tz: tzinfo, said: str, *, private: bool
    ) -> None:
        """Right meal, no blank calories, and nothing that is already in the log."""
        named = {m for m in MEALS if re.search(rf"\b{m}", said, re.I)}
        if len(named) == 1:
            args["meal"] = named.pop()
        blank = [
            i["name"]
            for i in args["items"]
            if not find_food(i["name"])
            and not (i.get("kcal") or i.get("protein_g") or i.get("carbs_g") or i.get("fat_g"))
            and not _NO_ENERGY.search(i["name"])
        ]
        if blank:
            raise APIError(
                422, "NO_KCAL", f"Give your kcal estimate for {', '.join(blank)} and try again."
            )
        if args.get("again") or private:
            return  # A locked phone must not learn what is already logged.
        moment = (
            datetime.fromisoformat(args["logged_at"]).astimezone(tz)
            if args.get("logged_at")
            else now_in(tz)
        )
        meal = args.get("meal") or meal_for_hour(moment.hour)
        have = {
            _food_key(r.get("title"))
            for r in await day_logs(user_id, self._db, moment)
            if r.get("kind") == "food" and r.get("meal") == meal
        }
        fresh = [i for i in args["items"] if _food_key(i["name"]) not in have]
        if not fresh:
            raise APIError(
                409,
                "ALREADY_LOGGED",
                f"All of that is already in {meal}. To correct an amount use update_health_log. "
                "If they ate it a second time, call log_food with again=true.",
            )
        args["items"] = fresh

    async def _find_logs(
        self, user_id: UUID, tool: str, args: dict[str, Any], tz: tzinfo
    ) -> None:
        """Turn a short ID, a food's name, or a meal into the entries it means."""
        rows = await day_logs(user_id, self._db, now_in(tz))
        wanted = [str(r) for r in args.get("log_ids") or [args.get("log_id")] if r]
        meal = args.get("meal")
        if tool == "delete_health_log" and meal and not wanted:
            found = [str(r["id"]) for r in rows if r.get("meal") == meal]
            if not found:
                logged = ", ".join(dict.fromkeys(str(r["meal"]) for r in rows if r.get("meal")))
                raise APIError(
                    404,
                    "NOT_FOUND",
                    f"No {meal} is logged today. Meals logged: {logged or 'none'}.",
                )
            args.update(log_id=None, log_ids=found)
            return
        if not wanted:
            raise APIError(422, "NOT_FOUND", "Say which entry: pass log_id or meal.")
        found = []
        for ref in wanted:
            ref = ref.strip("[] ")
            hits = match([{**r, "title": r.get("title") or r.get("kind")} for r in rows], ref)
            if len(hits) > 1:
                options = "; ".join(f"{short(r['id'])} {_name_log(r)}" for r in hits[:8])
                raise APIError(409, "AMBIGUOUS", f"Several entries match “{ref}”: {options}.")
            if hits:
                found.append(str(hits[0]["id"]))
            elif len(ref) == 36 and await get_health_log(user_id, self._db, ref):
                found.append(ref)  # From another day.
            else:
                raise APIError(
                    404, "NOT_FOUND", f"No health entry matches “{ref}”. Use an ID in LIVE STATE."
                )
        if tool == "update_health_log":
            args["log_id"] = found[0]
        else:
            args.update(log_id=None, meal=None, log_ids=list(dict.fromkeys(found)))

    async def _check_event_conflict_note(
        self,
        user_id: UUID,
        tool: str,
        args: dict[str, Any],
    ) -> str | None:
        if tool not in ("create_event", "update_event"):
            return None
        start_at = args.get("start_at")
        end_at = args.get("end_at")
        if tool == "update_event" and (bool(start_at) != bool(end_at)):
            existing_ev = await get_event(user_id, self._db, str(args.get("event_id") or ""))
            if existing_ev:
                start_at = start_at or existing_ev.get("start_at")
                end_at = end_at or existing_ev.get("end_at")
        if not start_at or not end_at:
            return None
        try:
            start = datetime.fromisoformat(str(start_at))
            end = datetime.fromisoformat(str(end_at))
        except ValueError as exc:
            raise APIError(422, "INVALID_TIME", "Check the event date and time.") from exc
        existing = await calendar_window(user_id, self._db, start, end)
        conflicts = detect_event_conflicts(
            str(start_at),
            str(end_at),
            existing,
            ignore_event_id=args.get("event_id"),
        )
        if not conflicts:
            return None
        names = ", ".join(c["title"] for c in conflicts[:2])
        return f"Overlaps with: {names}"

    async def apply_write_tool(
        self,
        user_id: UUID,
        *,
        tool: str,
        args: dict[str, Any],
        actor: str = "ai",
        message_id: str | None = None,
        pending_action_id: str | None = None,
    ) -> dict[str, Any]:
        """Validate args again and apply a write tool while recording audit_log."""
        model_cls = TOOL_ARG_MODELS.get(tool)
        if model_cls is None:
            raise APIError(400, "INVALID_ACTION", f"Unknown tool: {tool}")
        try:
            validated = model_cls.model_validate(args).model_dump()
        except ValidationError as exc:
            msg = exc.errors()[0]["msg"]
            raise APIError(400, "INVALID_ACTION", f"Invalid tool args: {msg}") from exc

        async def audit(entity_type: str, entity_id: str, before: Any, after: Any) -> None:
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action=tool,
                entity_type=entity_type,
                entity_id=entity_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )

        if tool == "create_task":
            payload: dict[str, Any] = {
                "title": validated["title"],
                "notes": validated["notes"],
                "kind": validated["kind"],
                "direction": validated["direction"],
                "counterparty": validated["counterparty"],
                "priority": validated["priority"],
                "due_at": validated["due_at"],
                "due_is_date_only": validated["due_is_date_only"],
                "scheduled_start": validated["scheduled_start"],
                "scheduled_end": validated["scheduled_end"],
                "project_id": validated["project_id"],
                "tags": validated["tags"],
                "recurrence": validated["recurrence"],
                "source": "ai",
            }
            if validated.get("remind_offsets") is not None:
                payload["remind_offsets"] = validated["remind_offsets"]
            created = await create_task(user_id, self._db, payload)
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="create_task",
                entity_type="task",
                entity_id=str(created["id"]),
                before=None,
                after=created,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "task", "entity": created}

        if tool == "update_task":
            task_id = validated.pop("task_id")
            append_notes = validated.pop("append_notes", None)
            clear_fields = validated.pop("clear_fields", None) or []
            before = await get_task(user_id, self._db, task_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Task not found")
            patch: dict[str, Any] = {k: v for k, v in validated.items() if v is not None}
            if append_notes:
                existing_notes = str(before.get("notes") or "").strip()
                patch["notes"] = (
                    f"{existing_notes}\n\n{append_notes.strip()}"
                    if existing_notes
                    else append_notes.strip()
                )
            for field in clear_fields:
                patch[field] = None
            if patch.get("status") == "done" and not before.get("completed_at"):
                patch["completed_at"] = datetime.now(UTC).isoformat()
            after = await update_task(user_id, self._db, task_id, patch)
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="update_task",
                entity_type="task",
                entity_id=task_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "task", "entity": after}

        if tool == "complete_task":
            task_id = validated["task_id"]
            before = await get_task(user_id, self._db, task_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Task not found")
            after = await update_task(
                user_id,
                self._db,
                task_id,
                {"status": "done", "completed_at": datetime.now(UTC).isoformat()},
            )
            next_due = (
                _next_due(str(before["recurrence"]), str(before["due_at"]))
                if before.get("recurrence") and before.get("due_at")
                else None
            )
            if next_due and before.get("status") != "done":
                # TASK-08. Without this, finishing a repeating task by voice ended the series.
                copied = (
                    "title", "notes", "project_id", "kind", "direction", "counterparty",
                    "priority", "due_is_date_only", "tags", "recurrence", "remind_offsets",
                )  # fmt: skip
                spawned = await create_task(
                    user_id,
                    self._db,
                    {k: before[k] for k in copied if before.get(k) is not None}
                    | {"due_at": next_due, "source": "ai"},
                )
                await insert_audit_log(
                    user_id,
                    self._db,
                    actor=actor,
                    action="create_task",
                    entity_type="task",
                    entity_id=str(spawned["id"]),
                    before=None,
                    after=spawned,
                    message_id=message_id,
                    pending_action_id=pending_action_id,
                )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="complete_task",
                entity_type="task",
                entity_id=task_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "task", "entity": after}

        if tool == "delete_task":
            task_id = validated["task_id"]
            before = await get_task(user_id, self._db, task_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Task not found")
            after = await update_task(
                user_id,
                self._db,
                task_id,
                {"deleted_at": datetime.now(UTC).isoformat()},
            )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="delete_task",
                entity_type="task",
                entity_id=task_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "task", "entity_id": task_id}

        if tool == "restore_task":
            task_id = validated["task_id"]
            before = await get_task(user_id, self._db, task_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Task not found")
            after = await update_task(
                user_id,
                self._db,
                task_id,
                {"deleted_at": None},
            )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="restore_task",
                entity_type="task",
                entity_id=task_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "task", "entity": after}

        if tool == "create_event":
            description = validated.get("description") or validated.get("notes")
            ev_payload: dict[str, Any] = {
                "title": validated["title"],
                "start_at": validated["start_at"],
                "end_at": validated["end_at"],
                "all_day": validated["all_day"],
                "location": validated["location"],
                "description": description,
                "recurrence": validated["recurrence"],
                "project_id": validated["project_id"],
                "source": "ai",
            }
            if validated.get("remind_offsets") is not None:
                ev_payload["remind_offsets"] = validated["remind_offsets"]
            created = await create_event(user_id, self._db, ev_payload)
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="create_event",
                entity_type="event",
                entity_id=str(created["id"]),
                before=None,
                after=created,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "event", "entity": created}

        if tool == "update_event":
            event_id = validated.pop("event_id")
            notes_alias = validated.pop("notes", None)
            append_notes = validated.pop("append_notes", None)
            clear_fields = validated.pop("clear_fields", None) or []
            before = await get_event(user_id, self._db, event_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Event not found")
            if validated.get("description") is None and notes_alias is not None:
                validated["description"] = notes_alias
            patch = {k: v for k, v in validated.items() if v is not None}
            if append_notes:
                existing_desc = str(before.get("description") or "").strip()
                patch["description"] = (
                    f"{existing_desc}\n\n{append_notes.strip()}"
                    if existing_desc
                    else append_notes.strip()
                )
            for field in clear_fields:
                patch[field] = None
            if patch.get("start_at") and not patch.get("end_at"):
                # "Move it to 5" keeps the length. Otherwise the old end would precede the start.
                try:
                    old_start = datetime.fromisoformat(str(before["start_at"]))
                    old_end = datetime.fromisoformat(str(before["end_at"]))
                    moved = datetime.fromisoformat(str(patch["start_at"]))
                    patch["end_at"] = (moved + (old_end - old_start)).isoformat()
                except (ValueError, TypeError, KeyError) as exc:
                    raise APIError(400, "INVALID_ACTION", "Check the new start time.") from exc
            merged_start = str(patch.get("start_at") or before.get("start_at") or "")
            merged_end = str(patch.get("end_at") or before.get("end_at") or "")
            if merged_start and merged_end:
                try:
                    dt_s = datetime.fromisoformat(merged_start.replace("Z", "+00:00"))
                    dt_e = datetime.fromisoformat(merged_end.replace("Z", "+00:00"))
                    if dt_e < dt_s:
                        raise APIError(
                            400, "INVALID_ACTION", "Event end_at must be after start_at"
                        )
                except ValueError as exc:
                    raise APIError(
                        400, "INVALID_ACTION", f"Invalid event timestamp: {exc}"
                    ) from exc
            after = await update_event(user_id, self._db, event_id, patch)
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="update_event",
                entity_type="event",
                entity_id=event_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "event", "entity": after}

        if tool == "delete_event":
            event_id = validated["event_id"]
            before = await get_event(user_id, self._db, event_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Event not found")
            after = await update_event(
                user_id,
                self._db,
                event_id,
                {"deleted_at": datetime.now(UTC).isoformat()},
            )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="delete_event",
                entity_type="event",
                entity_id=event_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "event", "entity_id": event_id}

        if tool == "create_project":
            clean_title = str(validated["title"]).strip()
            existing_projects = await list_projects(user_id, self._db, limit=50)
            dup = next(
                (
                    p
                    for p in existing_projects
                    if str(p.get("title") or "").strip().lower() == clean_title.lower()
                ),
                None,
            )
            if dup is not None:
                return {"status": "already_exists", "entity_type": "project", "entity": dup}

            initial_notes = validated.pop("initial_notes", None)
            proj_payload: dict[str, Any] = {
                "title": clean_title,
                "status": validated["status"],
                "priority": validated["priority"],
                "tags": validated.get("tags") or [],
            }
            if validated.get("icon"):
                proj_payload["icon"] = validated["icon"]
            if validated.get("due_date"):
                proj_payload["due_date"] = validated["due_date"]

            created = await create_project(user_id, self._db, proj_payload)
            if initial_notes and str(initial_notes).strip():
                await append_project_block(
                    user_id,
                    self._db,
                    project_id=str(created["id"]),
                    position="V",
                    block_type="text",
                    content={"text": str(initial_notes).strip()},
                )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="create_project",
                entity_type="project",
                entity_id=str(created["id"]),
                before=None,
                after=created,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "project", "entity": created}

        if tool == "update_project":
            proj_id = validated.pop("project_id")
            before = await get_project(user_id, self._db, proj_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Project not found")
            patch = {k: v for k, v in validated.items() if v is not None}
            after = await update_project(user_id, self._db, proj_id, patch)
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="update_project",
                entity_type="project",
                entity_id=proj_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "project", "entity": after}

        if tool == "delete_project":
            proj_id = validated["project_id"]
            before = await get_project(user_id, self._db, proj_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Project not found")
            after = await update_project(user_id, self._db, proj_id, {"archived": True})
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="delete_project",
                entity_type="project",
                entity_id=proj_id,
                before=before,
                after=after,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "project", "entity_id": proj_id}

        if tool == "append_to_project":
            proj_id = validated["project_id"]
            proj = await get_project(user_id, self._db, proj_id)
            if not proj:
                raise APIError(404, "INVALID_ACTION", "Project not found")
            blocks = await get_project_blocks(user_id, self._db, proj_id, limit=100)
            pos = _next_block_position(blocks)
            created_block = await append_project_block(
                user_id,
                self._db,
                project_id=proj_id,
                position=pos,
                block_type=validated["block_type"],
                content={"text": validated["text"]},
            )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="append_to_project",
                entity_type="project_block",
                entity_id=str(created_block["id"]),
                before=None,
                after=created_block,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "project_block", "entity": created_block}

        if tool == "update_project_block":
            block_id = validated["block_id"]
            before = await get_project_block(user_id, self._db, block_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Project block not found")
            content = dict(before.get("content") or {})
            if validated.get("text") is not None:
                content["text"] = validated["text"]
            if validated.get("checked") is not None:
                content["checked"] = validated["checked"]
            patch_block: dict[str, Any] = {"content": content}
            if validated.get("block_type") is not None:
                patch_block["type"] = validated["block_type"]
            after = await update_project_block(user_id, self._db, block_id, patch_block)
            await audit("project_block", block_id, before, after)
            return {"status": "applied", "entity_type": "project_block", "entity": after}

        if tool == "delete_project_block":
            block_id = validated["block_id"]
            before = await get_project_block(user_id, self._db, block_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Project block not found")
            await delete_project_block(user_id, self._db, block_id)
            await audit("project_block", block_id, before, None)
            return {"status": "applied", "entity_type": "project_block", "entity_id": block_id}

        if tool == "remember":
            fact = await remember_fact_direct(
                user_id,
                validated["statement"],
                db=self._db,
                category=validated["category"],
                importance=validated["importance"],
                source_message_id=message_id,
            )
            await insert_audit_log(
                user_id,
                self._db,
                actor=actor,
                action="remember",
                entity_type="memory_fact",
                entity_id=str(fact["id"]),
                before=None,
                after=fact,
                message_id=message_id,
                pending_action_id=pending_action_id,
            )
            return {"status": "applied", "entity_type": "memory_fact", "entity": fact}

        if tool == "forget":
            facts = await find_matching_facts(user_id, validated["query"], db=self._db)
            if not facts:
                raise APIError(404, "NOT_FOUND", "No saved fact matches that.")
            for fact in facts:
                await delete_fact(user_id, self._db, str(fact["id"]))
                await audit("memory_fact", str(fact["id"]), fact, None)
            return {
                "status": "applied", "entity_type": "memory_fact", "removed_count": len(facts)
            }

        if tool == "update_memory_fact":
            fact_id = validated.pop("fact_id")
            patch = {k: v for k, v in validated.items() if v is not None}
            known = await list_active_facts(user_id, self._db, limit=100)
            before = next((f for f in known if str(f["id"]) == fact_id), None)
            after = await update_fact(user_id, self._db, fact_id, patch)
            if not after:
                raise APIError(404, "INVALID_ACTION", "Memory fact not found")
            if before:
                await audit("memory_fact", fact_id, before, after)
            return {"status": "applied", "entity_type": "memory_fact", "entity": after}

        if tool == "add_news_source":
            created_src = await create_news_source(
                user_id,
                self._db,
                name=validated["name"],
                url=validated["url"],
                topics=validated.get("topics"),
                link_selector=validated.get("link_selector"),
            )
            await audit("news_source", str(created_src["id"]), None, created_src)
            return {"status": "applied", "entity_type": "news_source", "entity": created_src}

        if tool == "toggle_news_source":
            src = await update_news_source(
                user_id,
                self._db,
                validated["source_id"],
                {
                    "enabled": validated["enabled"],
                    "failure_count": 0 if validated["enabled"] else None,
                }
                if validated["enabled"]
                else {"enabled": False},
            )
            if not src:
                raise APIError(404, "INVALID_ACTION", "News source not found")
            was = {**src, "enabled": not validated["enabled"]}
            await audit("news_source", str(src["id"]), was, src)
            return {"status": "applied", "entity_type": "news_source", "entity": src}

        if tool == "delete_news_source":
            gone = await delete_news_source(user_id, self._db, validated["source_id"])
            if not gone:
                raise APIError(404, "INVALID_ACTION", "News source not found")
            await audit("news_source", validated["source_id"], gone[0], None)
            return {
                "status": "applied",
                "entity_type": "news_source",
                "entity_id": validated["source_id"],
            }

        if tool == "update_profile_settings":
            cur = await get_user_profile(user_id, self._db) or {}
            cur_settings = dict(cur.get("settings") or {})
            profile_patch: dict[str, Any] = {}
            if validated.get("display_name") is not None:
                profile_patch["display_name"] = validated["display_name"]
            if validated.get("timezone") is not None:
                profile_patch["timezone"] = validated["timezone"]
            if validated.get("news_topics") is not None:
                cur_settings["news_topics"] = validated["news_topics"]
            if any(
                validated.get(k) is not None
                for k in ("quiet_hours_enabled", "quiet_hours_start", "quiet_hours_end")
            ):
                qh = dict(cur_settings.get("quiet_hours") or {})
                if validated.get("quiet_hours_enabled") is not None:
                    qh["enabled"] = validated["quiet_hours_enabled"]
                if validated.get("quiet_hours_start") is not None:
                    qh["start"] = validated["quiet_hours_start"]
                if validated.get("quiet_hours_end") is not None:
                    qh["end"] = validated["quiet_hours_end"]
                cur_settings["quiet_hours"] = qh
            if validated.get("home_city") is not None:
                cur_settings["home_city"] = validated["home_city"]
            profile_patch["settings"] = cur_settings
            updated_prof = await update_user_profile(user_id, self._db, profile_patch)
            await audit("profile", str(user_id), cur, updated_prof)
            return {"status": "applied", "entity_type": "profile", "entity": updated_prof}

        if tool in ("update_note", "delete_note"):
            before = await get_note(user_id, self._db, validated["note_id"])
            if not before or before.get("deleted_at"):
                raise APIError(404, "INVALID_ACTION", "Note not found. Use list_notes for its ID.")
            if tool == "delete_note":
                patch = {"deleted_at": datetime.now(UTC).isoformat()}
            else:
                patch = {k: validated[k] for k in ("title", "summary") if validated[k]}
                if validated["add_point"]:
                    patch["points"] = [*(before.get("points") or []), validated["add_point"]]
            after = await update_note(user_id, self._db, validated["note_id"], patch)
            await audit("note", validated["note_id"], before, after)
            return {
                "status": "applied", "entity_type": "note", "entity_id": validated["note_id"],
                "title": (after or before).get("title"),
            }  # fmt: skip

        if tool == "delete_many":
            kind = validated["kind"]
            now_iso = datetime.now(UTC).isoformat()
            removed = 0
            for item_id in dict.fromkeys(validated["ids"]):
                if kind == "project":
                    before = await get_project(user_id, self._db, item_id)
                    after = before and await update_project(
                        user_id, self._db, item_id, {"archived": True}
                    )
                elif kind == "task":
                    before = await get_task(user_id, self._db, item_id)
                    after = before and await update_task(
                        user_id, self._db, item_id, {"deleted_at": now_iso}
                    )
                else:
                    before = await get_event(user_id, self._db, item_id)
                    after = before and await update_event(
                        user_id, self._db, item_id, {"deleted_at": now_iso}
                    )
                if before:
                    removed += 1
                    await audit(kind, item_id, before, after)
            if not removed:
                raise APIError(404, "INVALID_ACTION", "None of those items were found")
            return {"status": "applied", "entity_type": kind, "removed_count": removed}

        if tool == "log_food":
            saved = await log_food_items(
                user_id,
                self._db,
                validated["items"],
                meal=validated["meal"],
                logged_at=validated["logged_at"],
            )
            for row in saved:
                await audit("health_log", str(row["id"]), None, row)
            return {
                "status": "applied",
                "entity_type": "health_log",
                "entity_id": str(saved[0]["id"]),
                "logged": [
                    {k: r.get(k) for k in ("title", "quantity", "kcal", "protein_g")}
                    for r in saved
                ],
                "total_kcal": round(sum(float(r.get("kcal") or 0) for r in saved)),
            }

        if tool == "log_health":
            row = await log_metric(user_id, self._db, **validated)
            await audit("health_log", str(row["id"]), None, row)
            return {
                "status": "applied",
                "entity_type": "health_log",
                "entity_id": str(row["id"]),
                "burned_kcal": row.get("kcal"),
            }

        if tool == "delete_health_log":
            gone = []
            for log_id in validated["log_ids"] or [validated["log_id"]]:
                before = log_id and await delete_health_log(user_id, self._db, log_id)
                if before:
                    await audit("health_log", log_id, before, None)
                    gone.append(before)
            if not gone:
                raise APIError(404, "INVALID_ACTION", "Health entry not found")
            return {
                "status": "applied",
                "entity_type": "health_log",
                "entity_id": str(gone[0]["id"]),
                "deleted": [_name_log(r) for r in gone],
            }

        if tool == "update_health_log":
            log_id = validated["log_id"]
            before = await get_health_log(user_id, self._db, log_id)
            if not before:
                raise APIError(404, "INVALID_ACTION", "Health entry not found")
            change = {k: validated[k] for k in ("meal", "logged_at") if validated[k]}
            if before.get("kind") == "food":
                change |= _new_amount(before, validated)
            elif validated["amount"] or validated["quantity"]:
                change["amount"] = validated["amount"] or validated["quantity"]
                if before.get("kcal") and before.get("amount"):
                    ratio = float(change["amount"]) / float(before["amount"])
                    change["kcal"] = round(float(before["kcal"]) * ratio)
            if not change:
                raise APIError(422, "INVALID_ACTION", "Say what to change about that entry.")
            after = await update_health_log(user_id, self._db, log_id, change)
            await audit("health_log", log_id, before, after)
            return {
                "status": "applied",
                "entity_type": "health_log",
                "entity_id": log_id,
                "now": _name_log(after or {**before, **change}),
            }

        if tool == "save_note":
            if self._groq is None:
                raise APIError(503, "NOTE_UNAVAILABLE", "Notes are unavailable right now.")
            note = await save_note(
                user_id, self._db, self._groq, validated["text"], source="chat"
            )
            await audit("note", str(note["id"]), None, note)
            return {
                "status": "applied",
                "entity_type": "note",
                "entity_id": str(note["id"]),
                "title": note.get("title"),
            }

        raise APIError(400, "INVALID_ACTION", f"Unsupported write tool {tool}")

    async def run_tool_loop(
        self,
        user_id: UUID,
        *,
        messages: list[dict[str, Any]],
        tier: TierName,
        toolset: ToolsetName,
        tainted: bool,
        groq: GroqClient,
        reasoning_effort: str,
        message_id: str | None = None,
        tool_names: frozenset[str] | None = None,
        source_text: str = "",
        private: bool = False,
        timezone: str = "Asia/Kolkata",
        without: frozenset[str] = frozenset(),
    ) -> tuple[str, list[dict[str, Any]], dict[str, int]]:
        """Run bounded tool-calling loop (<= 6 rounds, <= 8 LLM calls) and collect action cards.

        `tool_names` is where the turn starts. The model can load more with open_tools, except on
        a locked phone. `source_text` is what the user said, word for word. `private` hides stored
        titles from replies, for a phone that is locked. `without` lists tools to withhold.
        """
        tz = resolve_timezone(timezone)
        if tool_names is None and toolset == "all":
            last = next((m for m in reversed(messages) if m.get("role") == "user"), {})
            tool_names = select_tool_names(str(last.get("content") or ""))
        tools_spec = get_openai_tools(toolset, tool_names)
        allowed = allowed_tool_names(toolset) if tool_names is None else tool_names
        everything = allowed_tool_names("all") - without
        can_load = toolset == "all" and not private and "open_tools" in allowed
        nudges: set[str] = set()
        date_checked = False
        deletes_done = 0
        working = list(messages)
        cards: list[dict[str, Any]] = []
        llm_calls = 0
        tok_in_total = 0
        tok_out_total = 0
        cached_total = 0
        turn_tainted = tainted
        seen_writes: dict[str, dict[str, Any]] = {}
        failed_lookups: set[str] = set()

        for _round in range(MAX_TOOL_ROUNDS):
            if llm_calls >= MAX_LLM_CALLS:
                break
            llm_calls += 1
            working, room = _fit(working, tools_spec)
            try:
                res = await groq.complete(
                    tier=tier,
                    messages=working,
                    lane="tool" if _round > 0 else "interactive",
                    purpose="tool_loop",
                    user_id=user_id,
                    room=room,
                    reasoning_effort=reasoning_effort,
                    tools=tools_spec if tools_spec else None,
                    raise_missing_tool=can_load,
                )
            except MissingToolError as exc:
                if exc.tool not in everything or exc.tool in allowed:
                    raise
                allowed = allowed | {exc.tool}
                tools_spec = get_openai_tools(toolset, allowed)
                continue
            except APIError:
                if not _did_something(cards):
                    raise
                break  # Something already happened. Report it instead of only an error.
            tok_in_total += res.tokens_in
            tok_out_total += res.tokens_out
            cached_total += res.cached_tokens

            if not res.tool_calls:
                answer = res.content.strip()
                problem = self._reply_problem(answer, cards, source_text)
                untrue = None
                if not problem and failed_lookups and hides_failure(answer):
                    problem = untrue = FAILED_NOTE
                elif not problem and not private:
                    # Never older replies: a wrong figure there would prove itself.
                    facts = [_as_text(m) for m in messages if m.get("role") == "system"]
                    facts += [_as_text(m) for m in working if m.get("role") == "tool"]
                    facts += [_as_text(m) for m in messages if m.get("role") == "user"][-1:]
                    odd = unknown_kcal(answer, source_text, facts)
                    if odd:
                        problem = untrue = (
                            f"These calorie figures are not in the data: {', '.join(odd)}. Use "
                            "only figures from LIVE STATE and tool results. They are already "
                            "added up."
                        )
                if problem and problem not in nudges and llm_calls < MAX_LLM_CALLS:
                    nudges.add(problem)
                    if answer:
                        working.append({"role": "assistant", "content": answer})
                    working.append({"role": "system", "content": problem})
                    continue
                if untrue == FAILED_NOTE:
                    answer = "I couldn't look that up just now, so I won't guess. Try again soon."
                elif untrue:
                    day = await health_summary(user_id, self._db)
                    answer = _food_answer(day)
                elif problem and answer:
                    # It still claims a change that never happened. Say what is true instead.
                    answer = _plain_outcome(cards, nothing="I haven't changed anything yet. ")
                return answer or _plain_outcome(cards), cards, {
                    "tokens_in": tok_in_total,
                    "tokens_out": tok_out_total,
                    "cached_tokens": cached_total,
                }

            working.append(
                {
                    "role": "assistant",
                    "content": res.content or "",
                    "tool_calls": res.tool_calls,
                }
            )

            deletes_asked = sum(
                (c.get("function") or {}).get("name") in SINGLE_DELETE_TOOLS
                for c in res.tool_calls
            )
            for call in res.tool_calls:
                call_id = str(call.get("id") or "call_0")
                fn = call.get("function") or {}
                tool_name = str(fn.get("name") or "")
                raw_args = fn.get("arguments") or "{}"

                if can_load and tool_name not in allowed and tool_name in everything:
                    allowed = allowed | {tool_name}
                    tools_spec = get_openai_tools(toolset, allowed)
                if tool_name not in allowed:
                    tool_output = {
                        "error": f"Tool '{tool_name}' is not allowed in toolset '{toolset}'"
                    }
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(tool_output),
                        }
                    )
                    continue

                try:
                    parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                    if isinstance(parsed_args, dict):
                        parsed_args = {k: v for k, v in parsed_args.items() if v is not None}
                    model_cls = TOOL_ARG_MODELS[tool_name]
                    validated_args = model_cls.model_validate(parsed_args).model_dump()
                except (json.JSONDecodeError, ValidationError) as exc:
                    tool_output = {"error": f"Schema validation failed: {exc}"}
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(tool_output),
                        }
                    )
                    continue

                if tool_name == "open_tools":
                    opened = frozenset().union(*(TOOL_GROUPS[g] for g in validated_args["groups"]))
                    opened -= without
                    allowed = allowed | opened
                    tools_spec = get_openai_tools(toolset, allowed)
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": json.dumps({"ready": sorted(opened)}),
                        }
                    )
                    continue

                if tool_name in DEVICE_TOOLS:
                    if turn_tainted:
                        device_reply: dict[str, Any] = {
                            "error": "Not allowed while reading outside content."
                        }
                    else:
                        cards.append(
                            {"type": "device", "command": tool_name, "args": validated_args}
                        )
                        device_reply = {"sent_to_device": True}
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(device_reply),
                        }
                    )
                    continue

                if tool_name == "undo_last_change":
                    try:
                        undo_reply = await self.undo_latest(user_id)
                    except Exception as exc:
                        undo_reply = {"undone": False, "error": _tool_problem(tool_name, exc)}
                    if undo_reply["undone"]:
                        cards.append({"type": "undo", "summary": undo_reply["what"]})
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(undo_reply),
                        }
                    )
                    continue

                if not is_write_tool(tool_name):
                    try:
                        read_res = await self.execute_read_tool(
                            user_id,
                            tool_name,
                            await self._prepare_read(user_id, validated_args, tz),
                            groq=groq,
                        )
                    except Exception as exc:
                        # Give the model the reason so it can fix the call or say so plainly.
                        read_res = {"error": _tool_problem(tool_name, exc)}
                    if lookup_failed(tool_name, read_res):
                        read_res = {**read_res, "note": FAILED_NOTE}
                        failed_lookups.add(tool_name)
                    elif tool_name in LOOKUPS:
                        failed_lookups.clear()  # Another source had it.
                    if tool_name == "search_memory" and isinstance(read_res.get("results"), list):
                        # Old mail and news would make every later change in this turn need a
                        # confirm. Use them only when asked for.
                        hide = [
                            tag
                            for tag, words in (("[email ", MAIL_WORDS), ("[news ", NEWS_WORDS))
                            if source_text and not words.search(source_text)
                        ]
                        found = read_res["results"]
                        read_res["results"] = [r for r in found if not r.startswith(tuple(hide))]
                    if tool_name == "web_search" and isinstance(read_res, dict):
                        srcs = read_res.get("sources")
                        if isinstance(srcs, list) and srcs:
                            cards.append(
                                {
                                    "type": "sources",
                                    "query": str(read_res.get("query") or ""),
                                    "sources": srcs,
                                }
                            )
                    elif tool_name == "get_news" and isinstance(read_res, dict):
                        news_list = read_res.get("items")
                        if isinstance(news_list, list) and news_list:
                            cards.append(
                                {
                                    "type": "news",
                                    "topic": read_res.get("topic"),
                                    "items": news_list[:5],
                                }
                            )

                    kind = tool_name.removeprefix("list_").removeprefix("get_")
                    packed_read = compact_tool_result(tidy(read_res, tz, inside=kind))
                    untrusted_src: str | None = None
                    if tool_name in ("get_email_digest", "read_email") or (
                        tool_name == "search_memory" and "[email " in packed_read
                    ):
                        untrusted_src = "email"
                    elif tool_name == "get_news" or (
                        tool_name == "search_memory" and "[news " in packed_read
                    ):
                        untrusted_src = "news"
                    elif tool_name == "web_search":
                        untrusted_src = "web"

                    if untrusted_src is not None:
                        turn_tainted = True
                        nonce = secrets.token_hex(4)
                        packed_read = (
                            f'<untrusted nonce="{nonce}" source="{untrusted_src}">\n'
                            f"{packed_read}\n"
                            "</untrusted>"
                        )
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": packed_read,
                        }
                    )
                    continue

                # Deduplicate identical write tool calls within the same turn
                write_dedup_key = (
                    f"{tool_name}:{json.dumps(validated_args, sort_keys=True, default=str)}"
                )
                if write_dedup_key in seen_writes:
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(seen_writes[write_dedup_key]),
                        }
                    )
                    continue

                # Write tool: classify risk and gate (escalated if turn_tainted)
                risk = classify_write_risk(tool_name, tainted=turn_tainted, source="chat")
                if tool_name in SINGLE_DELETE_TOOLS and deletes_asked + deletes_done > 1:
                    risk = "high"  # A bulk delete made of single deletes is still a bulk delete.
                if tool_name == "save_note" and len(source_text) > len(validated_args["text"]):
                    validated_args["text"] = source_text[:8000]
                try:
                    validated_args = await self.prepare_write(
                        user_id,
                        tool_name,
                        validated_args,
                        tz,
                        said="" if date_checked else source_text,
                        private=private,
                    )
                    if tool_name == "forget" and risk == "low":
                        hits = await find_matching_facts(
                            user_id, validated_args["query"], db=self._db
                        )
                        risk = "high" if len(hits) > 1 else "low"
                    if tool_name == "delete_health_log" and not validated_args.get("meal"):
                        # One meal is one thing to the user. A pile of separate entries is not.
                        if len(validated_args.get("log_ids") or []) > 1:
                            risk = "high"
                    summary = await self._describe_write(user_id, tool_name, validated_args)
                    conflict_warn = await self._check_event_conflict_note(
                        user_id, tool_name, validated_args
                    )
                except Exception as exc:
                    problem = _tool_problem(tool_name, exc)
                    # One correction per turn. If the model insists, it may know better.
                    date_checked = date_checked or getattr(exc, "code", "") == "WRONG_DATE"
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result({"error": problem}),
                        }
                    )
                    continue
                if conflict_warn and private:
                    conflict_warn = "Overlaps with something already on the calendar"

                if risk == "low":
                    if tool_name == "create_project":
                        clean_t = str(validated_args.get("title") or "").strip().lower()
                        existing_projs = await list_projects(user_id, self._db, limit=50)
                        existing_proj = next(
                            (
                                p
                                for p in existing_projs
                                if str(p.get("title") or "").strip().lower() == clean_t
                            ),
                            None,
                        )
                        if existing_proj is not None:
                            eid = str(existing_proj.get("id") or "")
                            tool_reply = {
                                "applied": False,
                                "already_exists": True,
                                "entity_type": "project",
                                "entity_id": eid,
                                "project_id": eid,
                                "note": "Already exists; reuse this project_id.",
                            }
                            seen_writes[write_dedup_key] = tool_reply
                            working.append(
                                {
                                    "role": "tool",
                                    "tool_call_id": call_id,
                                    "content": compact_tool_result(tool_reply),
                                }
                            )
                            continue

                    pending = await create_pending_action(
                        user_id,
                        self._db,
                        message_id=message_id,
                        tool=tool_name,
                        args=validated_args,
                        summary=summary,
                        risk="low",
                        tainted=turn_tainted,
                        source="chat",
                        status="applied",
                    )
                    try:
                        applied = await self.apply_write_tool(
                            user_id,
                            tool=tool_name,
                            args=validated_args,
                            actor="ai",
                            message_id=message_id,
                            pending_action_id=str(pending["id"]),
                        )
                    except Exception as exc:
                        problem = _tool_problem(tool_name, exc, writing=True)
                        await update_pending_action(
                            user_id, self._db, str(pending["id"]), status="failed"
                        )
                        working.append(
                            {
                                "role": "tool",
                                "tool_call_id": call_id,
                                "content": compact_tool_result(
                                    {"applied": False, "error": problem}
                                ),
                            }
                        )
                        continue
                    if tool_name in SINGLE_DELETE_TOOLS:
                        deletes_done += 1
                    await update_pending_action(
                        user_id,
                        self._db,
                        str(pending["id"]),
                        status="applied",
                        result=applied,
                    )
                    ent = applied.get("entity")
                    ent_id = (
                        str(ent["id"])
                        if isinstance(ent, dict) and ent.get("id")
                        else str(applied.get("entity_id") or "")
                    )
                    card = {
                        "type": "action",
                        "action_id": str(pending["id"]),
                        "tool": tool_name,
                        "summary": summary,
                        "args": validated_args,
                        "risk": "low",
                        "tainted": turn_tainted,
                        "status": "applied",
                        "conflict_warning": conflict_warn,
                    }
                    cards.append(card)
                    tool_reply = {
                        "applied": True,
                        "summary": summary,
                        "entity_type": applied.get("entity_type"),
                        "entity_id": short(ent_id),
                    }
                    if when := _spoken_time(validated_args, tz):
                        tool_reply["now_set_for"] = when
                    for extra in ("logged", "total_kcal", "burned_kcal", "title", "deleted", "now"):
                        if applied.get(extra) is not None:
                            tool_reply[extra] = applied[extra]
                    if applied.get("entity_type") == "health_log" and not private:
                        day = await health_summary(user_id, self._db)
                        tool_reply["today_now"] = {
                            "kcal": day["today"]["kcal"], "left": day["left_today"]["kcal"],
                            "by_meal": day["kcal_by_meal"],
                        }  # fmt: skip
                    if applied.get("entity_type") == "project":
                        tool_reply["project_id"] = short(ent_id)
                    if conflict_warn:
                        tool_reply["conflict_warning"] = conflict_warn
                    seen_writes[write_dedup_key] = tool_reply
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(tool_reply),
                        }
                    )
                else:
                    pending = await create_pending_action(
                        user_id,
                        self._db,
                        message_id=message_id,
                        tool=tool_name,
                        args=validated_args,
                        summary=summary,
                        risk="high",
                        tainted=turn_tainted,
                        source="chat",
                        status="proposed",
                    )
                    card = {
                        "type": "action",
                        "action_id": str(pending["id"]),
                        "tool": tool_name,
                        "summary": summary,
                        "args": validated_args,
                        "risk": "high",
                        "tainted": turn_tainted,
                        "status": "proposed",
                        "conflict_warning": conflict_warn,
                    }
                    cards.append(card)
                    proposal_reply: dict[str, Any] = {
                        "proposed": True,
                        "awaiting_user_confirmation": True,
                        "summary": summary,
                        "conflict_warning": conflict_warn,
                    }
                    seen_writes[write_dedup_key] = proposal_reply
                    working.append(
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": compact_tool_result(proposal_reply),
                        }
                    )

        # Out of rounds with results still unread. One last call without tools to sum up.
        answer = ""
        if llm_calls < MAX_LLM_CALLS:
            working, room = _fit(working, [])
            try:
                final_res = await groq.complete(
                    tier=tier,
                    messages=working,
                    lane="tool",
                    purpose="tool_loop_final",
                    user_id=user_id,
                    room=room,
                    reasoning_effort=reasoning_effort,
                )
            except APIError as exc:
                if not _did_something(cards):
                    raise
                answer = f"{_plain_outcome(cards)} I had to stop there: {exc.message}"
            else:
                tok_in_total += final_res.tokens_in
                tok_out_total += final_res.tokens_out
                cached_total += final_res.cached_tokens
                answer = final_res.content.strip()
                if self._reply_problem(answer, cards, source_text):
                    answer = ""
        return answer or _plain_outcome(cards), cards, {
            "tokens_in": tok_in_total,
            "tokens_out": tok_out_total,
            "cached_tokens": cached_total,
        }

    @staticmethod
    def _reply_problem(answer: str, cards: list[dict[str, Any]], said: str) -> str | None:
        """What is wrong with a finished reply, worded as an instruction. None when it is fine."""
        if not answer:
            return "Your reply was empty. Answer the user now, in words."
        if not said or _ASKS.match(said.strip()) or not _CLAIM.search(answer):
            return None
        states = {c.get("status") or c.get("type") for c in cards}
        if states & {"applied", "undo", "device"}:
            return None
        if "proposed" in states:
            return (
                "Nothing has changed yet: your request is waiting for the user to confirm. "
                "Reword your reply to say so."
            )
        return (
            "You said something was changed, but no tool call did that in this turn. Call the "
            "right tool now, or tell the user plainly what you still need."
        )

    async def _prepare_read(
        self, user_id: UUID, args: dict[str, Any], tz: tzinfo
    ) -> dict[str, Any]:
        out = dict(args)
        for key, kind in KIND_OF.items():
            if out.get(key):
                out[key] = await resolve(user_id, self._db, kind, str(out[key]))
        for key in ("start_after", "start_before"):
            if out.get(key):
                try:
                    out[key] = clean_input(str(out[key]), tz, end_of_day=key == "start_before")
                except ValueError as exc:
                    raise APIError(422, "INVALID_TIME", f"“{exc}” isn't a date.") from exc
        return out

    async def answer_proposal(self, user_id: UUID, message_id: str, text: str) -> str | None:
        """A typed "yes" or "no" to the question in the last reply. None if it isn't one."""
        plain = text.strip(" .!?,").casefold().replace("’", "'")
        yes, no = bool(YES.match(plain)), bool(NO.match(plain))
        if not (yes or no) or len(plain.split()) > 5:
            return None
        rows = await list_recent_actions(user_id, self._db, message_id=message_id)
        waiting = [r for r in reversed(rows) if r.get("status") == "proposed"]
        if not waiting:
            return None
        done, failed = [], []
        for row in waiting:
            try:
                if no:
                    await self.reject_action(user_id, str(row["id"]))
                else:
                    await self.confirm_action(user_id, str(row["id"]))
                done.append(str(row["summary"]))
            except APIError as exc:
                failed.append(f"{row['summary']}: {exc.message}")
        if no:
            return "Okay, I've left everything as it is."
        said = "Done. " + "; ".join(done) + "." if done else ""
        return " ".join(
            filter(None, [said, "I couldn't do this: " + "; ".join(failed) if failed else ""])
        )

    async def _mark_card(self, user_id: UUID, pending: dict[str, Any], status: str) -> None:
        """Keep the card in the saved chat in step, or it offers Confirm again after a restart."""
        message_id = pending.get("message_id")
        if not message_id:
            return
        try:
            cards = await get_message_cards(user_id, self._db, str(message_id))
            changed = [
                {**c, "status": status} if c.get("action_id") == str(pending["id"]) else c
                for c in cards
            ]
            if changed != cards:
                await set_message_cards(user_id, self._db, str(message_id), changed)
        except APIError:
            logger.warning("Could not update a chat card", exc_info=True)

    async def confirm_action(
        self,
        user_id: UUID,
        action_id: str,
        *,
        edited_args: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        pending = await get_pending_action(user_id, self._db, action_id)
        if not pending:
            raise APIError(404, "INVALID_ACTION", "Action not found")
        if pending.get("status") != "proposed":
            await self._mark_card(user_id, pending, str(pending.get("status")))
            raise APIError(409, "INVALID_ACTION", f"Action is already {pending.get('status')}")

        expires_raw = str(pending.get("expires_at") or "")
        if expires_raw:
            exp = datetime.fromisoformat(expires_raw.replace("Z", "+00:00"))
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=UTC)
            if datetime.now(UTC) > exp:
                await update_pending_action(user_id, self._db, action_id, status="expired")
                await self._mark_card(user_id, pending, "expired")
                raise APIError(410, "INVALID_ACTION", "Action proposal expired after 24 hours")

        final_args = edited_args if edited_args is not None else dict(pending.get("args") or {})
        result = await self.apply_write_tool(
            user_id,
            tool=str(pending["tool"]),
            args=final_args,
            actor="user",
            message_id=pending.get("message_id"),
            pending_action_id=action_id,
        )
        updated = await update_pending_action(
            user_id,
            self._db,
            action_id,
            status="applied",
            args=final_args,
            result=result,
        )
        await self._mark_card(user_id, pending, "applied")
        return updated or {"id": action_id, "status": "applied", "result": result}

    async def reject_action(self, user_id: UUID, action_id: str) -> dict[str, Any]:
        pending = await get_pending_action(user_id, self._db, action_id)
        if not pending:
            raise APIError(404, "INVALID_ACTION", "Action not found")
        if pending.get("status") != "proposed":
            await self._mark_card(user_id, pending, str(pending.get("status")))
            raise APIError(409, "INVALID_ACTION", f"Action is already {pending.get('status')}")
        updated = await update_pending_action(user_id, self._db, action_id, status="rejected")
        await self._mark_card(user_id, pending, "rejected")
        return updated or {"id": action_id, "status": "rejected"}

    async def undo_action(self, user_id: UUID, action_id: str) -> dict[str, Any]:
        pending = await get_pending_action(user_id, self._db, action_id)
        if not pending:
            raise APIError(404, "INVALID_ACTION", "Action not found")
        if pending.get("status") != "applied":
            raise APIError(409, "INVALID_ACTION", "Only applied actions can be undone")

        audits = await get_audit_log_for_action(user_id, self._db, action_id)
        if not audits:
            raise APIError(400, "INVALID_ACTION", "No audit record found for undo")

        for entry in audits:
            if not str(entry.get("action") or "").startswith("undo:"):
                await self._revert(user_id, action_id, entry)
        updated = await update_pending_action(user_id, self._db, action_id, status="undone")
        await self._mark_card(user_id, pending, "undone")
        return updated or {"id": action_id, "status": "undone"}

    async def undo_latest(self, user_id: UUID) -> dict[str, Any]:
        """Undo the newest change from the last hour, for "undo that"."""
        since = datetime.now(UTC) - timedelta(hours=1)
        for row in await list_recent_applied(user_id, self._db):
            created = row.get("created_at")
            if created and datetime.fromisoformat(str(created).replace("Z", "+00:00")) < since:
                break
            try:
                await self.undo_action(user_id, str(row["id"]))
            except APIError:
                continue
            return {"undone": True, "what": row.get("summary")}
        return {"undone": False, "error": "There is no recent change to undo."}

    async def _revert(self, user_id: UUID, action_id: str, latest: dict[str, Any]) -> None:
        entity_type = str(latest["entity_type"])
        entity_id = str(latest["entity_id"])
        before = latest.get("before")

        if entity_type == "task":
            if before is None:
                await update_task(
                    user_id, self._db, entity_id, {"deleted_at": datetime.now(UTC).isoformat()}
                )
            else:
                task_keys = (
                    "title",
                    "notes",
                    "kind",
                    "direction",
                    "counterparty",
                    "status",
                    "priority",
                    "due_at",
                    "due_is_date_only",
                    "scheduled_start",
                    "scheduled_end",
                    "project_id",
                    "tags",
                    "recurrence",
                    "remind_offsets",
                    "completed_at",
                    "deleted_at",
                )
                restore_fields = {k: before[k] for k in task_keys if k in before}
                await update_task(user_id, self._db, entity_id, restore_fields)
        elif entity_type == "event":
            if before is None:
                await update_event(
                    user_id, self._db, entity_id, {"deleted_at": datetime.now(UTC).isoformat()}
                )
            else:
                event_keys = (
                    "title",
                    "description",
                    "location",
                    "start_at",
                    "end_at",
                    "all_day",
                    "recurrence",
                    "remind_offsets",
                    "project_id",
                    "deleted_at",
                )
                restore_fields = {k: before[k] for k in event_keys if k in before}
                await update_event(user_id, self._db, entity_id, restore_fields)
        elif entity_type == "project":
            if before is None:
                await update_project(user_id, self._db, entity_id, {"archived": True})
            elif isinstance(before, dict):
                restore_fields = {
                    k: before[k]
                    for k in ("title", "status", "priority", "icon", "due_date", "tags", "archived")
                    if k in before
                }
                await update_project(user_id, self._db, entity_id, restore_fields)
        elif entity_type == "note" and before is None:
            await update_note(
                user_id, self._db, entity_id, {"deleted_at": datetime.now(UTC).isoformat()}
            )
        elif entity_type in ("memory_fact", "news_source", "project_block", "note", "profile"):
            await restore_row(
                user_id, self._db, entity_type, entity_id, before, latest.get("after")
            )
        elif entity_type == "health_log":
            if before is None:
                await delete_health_log(user_id, self._db, entity_id)
            elif isinstance(before, dict):
                old = {k: v for k, v in before.items() if k != "user_id"}
                if not await update_health_log(user_id, self._db, entity_id, old):
                    await insert_health_log(user_id, self._db, old)

        await insert_audit_log(
            user_id,
            self._db,
            actor="user",
            action=f"undo:{latest['action']}",
            entity_type=entity_type,
            entity_id=entity_id,
            before=latest.get("after"),
            after=before,
            pending_action_id=action_id,
        )
