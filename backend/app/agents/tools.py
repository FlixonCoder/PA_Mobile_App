"""Least-privilege tool schemas, validation, allowlists, and risk classification (HARD-03/04)."""

from __future__ import annotations

import json
import re
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.llm.router import ToolsetName

LOW_RISK_CREATE_TOOLS = frozenset(
    {"create_task", "create_event", "create_project", "append_to_project"}
)
DIRECT_TOOLS = LOW_RISK_CREATE_TOOLS | {
    "update_task",
    "complete_task",
    "delete_task",
    "restore_task",
    "update_event",
    "delete_event",
    "log_food",
    "log_health",
    "delete_health_log",
    "save_note",
}
SINGLE_DELETE_TOOLS = frozenset({"delete_task", "delete_event"})


class DashboardOverviewArgs(BaseModel):
    include_archived: bool = False


class ListTasksArgs(BaseModel):
    status: Literal["todo", "in_progress", "done", "dropped"] | None = None
    project_id: str | None = None
    include_deleted: bool = False
    limit: int = Field(default=25, ge=1, le=50)


class CreateTaskArgs(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    notes: str | None = Field(default=None, max_length=8000)
    kind: Literal["task", "commitment"] = "task"
    direction: Literal["owed_by_me", "owed_to_me"] | None = None
    counterparty: str | None = Field(default=None, max_length=120)
    priority: int = Field(default=3, ge=1, le=4)
    due_at: str | None = None
    due_is_date_only: bool = False
    scheduled_start: str | None = None
    scheduled_end: str | None = None
    project_id: str | None = None
    tags: list[str] = Field(default_factory=list, max_length=8)
    recurrence: str | None = Field(default=None, max_length=200)
    remind_offsets: list[int] | None = Field(default=None, max_length=5)


class UpdateTaskArgs(BaseModel):
    task_id: str = Field(min_length=1)
    title: str | None = Field(default=None, min_length=1, max_length=300)
    notes: str | None = Field(default=None, max_length=8000)
    append_notes: str | None = Field(default=None, max_length=8000)
    kind: Literal["task", "commitment"] | None = None
    direction: Literal["owed_by_me", "owed_to_me"] | None = None
    counterparty: str | None = Field(default=None, max_length=120)
    status: Literal["todo", "in_progress", "done", "dropped"] | None = None
    priority: int | None = Field(default=None, ge=1, le=4)
    due_at: str | None = None
    due_is_date_only: bool | None = None
    scheduled_start: str | None = None
    scheduled_end: str | None = None
    project_id: str | None = None
    tags: list[str] | None = Field(default=None, max_length=8)
    recurrence: str | None = Field(default=None, max_length=200)
    remind_offsets: list[int] | None = Field(default=None, max_length=5)
    clear_fields: (
        list[
            Literal[
                "notes",
                "due_at",
                "scheduled_start",
                "scheduled_end",
                "project_id",
                "recurrence",
                "counterparty",
                "direction",
            ]
        ]
        | None
    ) = None


class TaskIdArgs(BaseModel):
    task_id: str = Field(min_length=1)


class ListEventsArgs(BaseModel):
    start_after: str | None = None
    start_before: str | None = None
    project_id: str | None = None
    limit: int = Field(default=25, ge=1, le=50)


class CreateEventArgs(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    start_at: str = Field(min_length=10)
    end_at: str = Field(min_length=10)
    all_day: bool = False
    location: str | None = Field(default=None, max_length=300)
    description: str | None = Field(default=None, max_length=8000)
    notes: str | None = Field(default=None, max_length=8000)
    recurrence: str | None = Field(default=None, max_length=200)
    remind_offsets: list[int] | None = Field(default=None, max_length=5)
    project_id: str | None = None


class UpdateEventArgs(BaseModel):
    event_id: str = Field(min_length=1)
    title: str | None = Field(default=None, min_length=1, max_length=300)
    start_at: str | None = None
    end_at: str | None = None
    all_day: bool | None = None
    location: str | None = Field(default=None, max_length=300)
    description: str | None = Field(default=None, max_length=8000)
    notes: str | None = Field(default=None, max_length=8000)
    append_notes: str | None = Field(default=None, max_length=8000)
    recurrence: str | None = Field(default=None, max_length=200)
    remind_offsets: list[int] | None = Field(default=None, max_length=5)
    project_id: str | None = None
    clear_fields: (
        list[Literal["location", "description", "recurrence", "project_id"]] | None
    ) = None


class EventIdArgs(BaseModel):
    event_id: str = Field(min_length=1)


class FindFreeSlotsArgs(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    duration_minutes: int = Field(default=60, ge=15, le=480)
    timezone: str | None = Field(default=None, max_length=64)


class ListProjectsArgs(BaseModel):
    status: Literal["not_started", "active", "paused", "done"] | None = None
    include_archived: bool = False
    limit: int = Field(default=50, ge=1, le=50)


class ProjectIdArgs(BaseModel):
    project_id: str = Field(min_length=1)


class CreateProjectArgs(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    icon: str | None = Field(default=None, max_length=8)
    status: Literal["not_started", "active", "paused", "done"] = "active"
    priority: int = Field(default=3, ge=1, le=4)
    due_date: str | None = None
    tags: list[str] = Field(default_factory=list, max_length=8)
    initial_notes: str | None = Field(default=None, max_length=4000)


class UpdateProjectArgs(BaseModel):
    project_id: str = Field(min_length=1)
    title: str | None = Field(default=None, min_length=1, max_length=200)
    icon: str | None = Field(default=None, max_length=8)
    status: Literal["not_started", "active", "paused", "done"] | None = None
    priority: int | None = Field(default=None, ge=1, le=4)
    due_date: str | None = None
    tags: list[str] | None = Field(default=None, max_length=8)
    archived: bool | None = None


class AppendToProjectArgs(BaseModel):
    project_id: str = Field(min_length=1)
    text: str = Field(min_length=1, max_length=2000)
    block_type: Literal["text", "h2", "bullet", "todo", "quote", "callout"] = "text"


class UpdateProjectBlockArgs(BaseModel):
    block_id: str = Field(min_length=1)
    text: str | None = Field(default=None, min_length=1, max_length=2000)
    block_type: Literal["text", "h2", "bullet", "todo", "quote", "callout"] | None = None
    checked: bool | None = None


class DeleteProjectBlockArgs(BaseModel):
    block_id: str = Field(min_length=1)


class ListMemoryFactsArgs(BaseModel):
    limit: int = Field(default=50, ge=1, le=50)


class UpdateMemoryFactArgs(BaseModel):
    fact_id: str = Field(min_length=1)
    statement: str | None = Field(default=None, min_length=2, max_length=400)
    category: (
        Literal[
            "preference",
            "person",
            "goal",
            "routine",
            "decision",
            "profile",
            "commitment",
            "other",
        ]
        | None
    ) = None
    importance: int | None = Field(default=None, ge=1, le=5)
    pinned: bool | None = None


class EmptyArgs(BaseModel):
    pass


class AddNewsSourceArgs(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    url: str = Field(min_length=8, max_length=500)
    topics: list[str] = Field(default_factory=list, max_length=8)
    link_selector: str | None = Field(default=None, max_length=200)


class ToggleNewsSourceArgs(BaseModel):
    source_id: str = Field(min_length=1)
    enabled: bool


class DeleteNewsSourceArgs(BaseModel):
    source_id: str = Field(min_length=1)


class UpdateProfileSettingsArgs(BaseModel):
    display_name: str | None = Field(default=None, max_length=120)
    timezone: str | None = Field(default=None, max_length=64)
    news_topics: list[str] | None = Field(default=None, max_length=20)
    quiet_hours_enabled: bool | None = None
    quiet_hours_start: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    quiet_hours_end: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")


class SearchMemoryArgs(BaseModel):
    query: str = Field(min_length=1, max_length=400)
    source_types: list[str] | None = None


class RememberArgs(BaseModel):
    statement: str = Field(min_length=2, max_length=400)
    category: Literal[
        "preference",
        "person",
        "goal",
        "routine",
        "decision",
        "profile",
        "commitment",
        "other",
    ] = "other"
    importance: int = Field(default=4, ge=1, le=5)


class ForgetArgs(BaseModel):
    query: str = Field(min_length=2, max_length=200)


class GetEmailDigestArgs(BaseModel):
    importance: Literal["high", "normal", "low"] | None = None
    sender_query: str | None = Field(default=None, max_length=120)
    limit: int = Field(default=10, ge=1, le=10)


class ReadEmailArgs(BaseModel):
    gmail_message_id: str = Field(min_length=1, max_length=128)


class GetNewsArgs(BaseModel):
    topic: str | None = Field(default=None, max_length=80)
    limit: int = Field(default=10, ge=1, le=20)
    refresh_if_stale: bool = True


class WebSearchArgs(BaseModel):
    query: str = Field(min_length=2, max_length=300)
    max_results: int = Field(default=3, ge=1, le=3)


class DeleteManyArgs(BaseModel):
    kind: Literal["task", "event"]
    ids: list[str] = Field(min_length=1, max_length=50)


class FoodItemArgs(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    quantity: float = Field(default=1, gt=0, le=3000)
    unit: str = Field(default="", max_length=40)
    kcal: float = Field(default=0, ge=0, le=5000)
    protein_g: float = Field(default=0, ge=0, le=500)
    carbs_g: float = Field(default=0, ge=0, le=1000)
    fat_g: float = Field(default=0, ge=0, le=500)
    fibre_g: float = Field(default=0, ge=0, le=200)


class LogFoodArgs(BaseModel):
    items: list[FoodItemArgs] = Field(min_length=1, max_length=15)
    meal: Literal["breakfast", "lunch", "snack", "dinner"] | None = None
    logged_at: str | None = None


class LogHealthArgs(BaseModel):
    kind: Literal["water", "exercise", "weight", "sleep", "steps"]
    amount: float = Field(gt=0, le=150000)
    title: str = Field(default="", max_length=120)
    logged_at: str | None = None


class HealthSummaryArgs(BaseModel):
    days: int = Field(default=1, ge=1, le=30)


class HealthLogIdArgs(BaseModel):
    log_id: str = Field(min_length=1)


class SaveNoteArgs(BaseModel):
    text: str = Field(min_length=2, max_length=8000)


class ListNotesArgs(BaseModel):
    query: str | None = Field(default=None, max_length=120)
    limit: int = Field(default=5, ge=1, le=10)


class StartFocusArgs(BaseModel):
    minutes: int = Field(ge=5, le=480)
    strict: bool = False
    label: str = Field(default="Focus", max_length=60)


class SetAppLimitArgs(BaseModel):
    app: str = Field(min_length=1, max_length=60)
    minutes: int = Field(ge=0, le=1440)


TOOL_ARG_MODELS: dict[str, type[BaseModel]] = {
    "delete_many": DeleteManyArgs,
    "undo_last_change": EmptyArgs,
    "log_food": LogFoodArgs,
    "log_health": LogHealthArgs,
    "get_health_summary": HealthSummaryArgs,
    "delete_health_log": HealthLogIdArgs,
    "save_note": SaveNoteArgs,
    "list_notes": ListNotesArgs,
    "get_app_usage": EmptyArgs,
    "start_focus": StartFocusArgs,
    "stop_focus": EmptyArgs,
    "set_app_limit": SetAppLimitArgs,
    "get_dashboard_overview": DashboardOverviewArgs,
    "list_tasks": ListTasksArgs,
    "get_task": TaskIdArgs,
    "create_task": CreateTaskArgs,
    "update_task": UpdateTaskArgs,
    "complete_task": TaskIdArgs,
    "delete_task": TaskIdArgs,
    "restore_task": TaskIdArgs,
    "list_events": ListEventsArgs,
    "get_event": EventIdArgs,
    "create_event": CreateEventArgs,
    "update_event": UpdateEventArgs,
    "delete_event": EventIdArgs,
    "find_free_slots": FindFreeSlotsArgs,
    "list_projects": ListProjectsArgs,
    "get_project": ProjectIdArgs,
    "create_project": CreateProjectArgs,
    "update_project": UpdateProjectArgs,
    "delete_project": ProjectIdArgs,
    "append_to_project": AppendToProjectArgs,
    "update_project_block": UpdateProjectBlockArgs,
    "delete_project_block": DeleteProjectBlockArgs,
    "list_memory_facts": ListMemoryFactsArgs,
    "update_memory_fact": UpdateMemoryFactArgs,
    "search_memory": SearchMemoryArgs,
    "remember": RememberArgs,
    "forget": ForgetArgs,
    "get_email_digest": GetEmailDigestArgs,
    "read_email": ReadEmailArgs,
    "get_news": GetNewsArgs,
    "list_news_sources": EmptyArgs,
    "add_news_source": AddNewsSourceArgs,
    "toggle_news_source": ToggleNewsSourceArgs,
    "delete_news_source": DeleteNewsSourceArgs,
    "get_profile_settings": EmptyArgs,
    "update_profile_settings": UpdateProfileSettingsArgs,
    "web_search": WebSearchArgs,
}

# Carried out by the phone, not the database. They only tighten or end the user's own rules.
DEVICE_TOOLS = frozenset({"start_focus", "stop_focus", "set_app_limit"})

WRITE_TOOLS = frozenset(
    {
        "delete_many",
        "log_food",
        "log_health",
        "delete_health_log",
        "save_note",
        "create_task",
        "update_task",
        "complete_task",
        "delete_task",
        "restore_task",
        "create_event",
        "update_event",
        "delete_event",
        "create_project",
        "update_project",
        "delete_project",
        "append_to_project",
        "update_project_block",
        "delete_project_block",
        "remember",
        "update_memory_fact",
        "forget",
        "add_news_source",
        "toggle_news_source",
        "delete_news_source",
        "update_profile_settings",
    }
)

TOOL_DESCRIPTIONS: dict[str, str] = {
    "delete_many": "Delete several tasks or events at once. The user confirms first.",
    "undo_last_change": "Undo your most recent change to tasks, events, notes, or health logs.",
    "log_food": (
        "Log what the user ate. Use Indian dish names and units (roti, katori, plate, glass, g). "
        "Give your kcal and macro estimate for the whole amount of each item."
    ),
    "log_health": (
        "Log water (ml; a glass is 250), exercise (minutes, with title), weight (kg), "
        "sleep (minutes), or steps."
    ),
    "get_health_summary": "Food, water, exercise, sleep and weight totals against daily targets.",
    "delete_health_log": "Delete one wrong health entry by log_id from get_health_summary.",
    "save_note": "Save an idea or note. Pass everything the user said about it, not a summary.",
    "list_notes": "Find saved notes and ideas, newest first.",
    "get_app_usage": "Phone screen time, pickups, and minutes per app for recent days.",
    "start_focus": "Block distracting apps on the phone for some minutes. strict cannot be ended.",
    "stop_focus": "End the current focus session on the phone.",
    "set_app_limit": "Set a daily limit in minutes for one phone app. 0 removes the limit.",
    "get_dashboard_overview": (
        "Fetch full user dashboard snapshot: profile/timezone, ALL projects (up to 50), "
        "tasks, upcoming events, and recent mail summary."
    ),
    "list_tasks": "List user's tasks/commitments (up to 50, optionally filtered or deleted).",
    "get_task": "Get full details (including notes, tags, recurrence, schedule) of a task.",
    "create_task": (
        "Create a task or commitment (owed_by_me/owed_to_me), optionally with notes, "
        "schedule, project_id, recurrence, or remind_offsets."
    ),
    "update_task": (
        "Update any single parameter or notes/brief on a task by task_id "
        "(use notes to replace, append_notes to append, clear_fields to clear)."
    ),
    "complete_task": "Mark a task done by task_id.",
    "delete_task": "Soft-delete a task by task_id.",
    "restore_task": "Restore a recently soft-deleted task by task_id.",
    "list_events": "List calendar events/meetings in optional UTC range or project_id (up to 50).",
    "get_event": "Get full details (including description/meeting notes) of an event.",
    "create_event": (
        "Create a calendar event/meeting (ISO-8601 start_at/end_at with offset or UTC), "
        "including description/notes, location, project_id, recurrence, and remind_offsets."
    ),
    "update_event": (
        "Update any single parameter of a calendar meeting/event by event_id "
        "(title, start_at, end_at, all_day, location, description/notes, append_notes, "
        "recurrence, remind_offsets, project_id, or clear_fields)."
    ),
    "delete_event": "Soft-delete a calendar event by event_id.",
    "find_free_slots": "Find free time slots on YYYY-MM-DD in the user's timezone.",
    "list_projects": "List ALL projects (up to 50, active by default or include_archived=true).",
    "get_project": "Get project properties, content blocks, linked tasks, and linked events.",
    "create_project": (
        "Create a single project page (reuses existing active project if same title exists; "
        "never call twice for one project). Optionally accepts initial_notes."
    ),
    "update_project": "Update project title, status, priority, icon, due_date, tags, or archived.",
    "delete_project": "Archive/remove a project by project_id.",
    "append_to_project": "Append a text/todo/bullet/h2/quote/callout block to a project.",
    "update_project_block": "Edit an existing project block's text, type, or todo checked state.",
    "delete_project_block": "Delete a block from a project by block_id.",
    "list_memory_facts": "List all active stored memory facts (up to 50).",
    "update_memory_fact": "Update statement, category, importance, or pin status of a memory fact.",
    "search_memory": "Hybrid search across stored chats, facts, tasks, events, projects.",
    "remember": "Store a durable user fact.",
    "forget": "Delete matching stored user facts.",
    "get_email_digest": (
        "Fetch recent stored email digests (<= 10, no raw bodies, importance/sender filter)."
    ),
    "read_email": (
        "On-demand quarantined read of a single email by gmail_message_id (no body persisted)."
    ),
    "get_news": (
        "Fetch top stored news digests (optionally filtered by topic, auto-refreshing if stale)."
    ),
    "list_news_sources": "List configured news feed sources.",
    "add_news_source": "Add a news source URL and optional CSS link_selector.",
    "toggle_news_source": "Enable or disable a news source by source_id.",
    "delete_news_source": "Delete a news source by source_id.",
    "get_profile_settings": "Get user profile, timezone, quiet hours, and news topics.",
    "update_profile_settings": "Update display_name, timezone, news_topics, or quiet hours.",
    "web_search": (
        "Search the live web (20s cap), returning numbered sources and evidence digest."
    ),
}

PLANNER_TOOLS = frozenset(
    {
        "get_dashboard_overview",
        "list_tasks",
        "get_task",
        "create_task",
        "update_task",
        "complete_task",
        "delete_task",
        "restore_task",
        "list_events",
        "get_event",
        "create_event",
        "update_event",
        "delete_event",
        "delete_many",
        "undo_last_change",
        "find_free_slots",
        "list_projects",
        "get_project",
        "create_project",
        "update_project",
        "delete_project",
        "append_to_project",
        "update_project_block",
        "delete_project_block",
        "get_profile_settings",
        "update_profile_settings",
    }
)
INFO_TOOLS = frozenset(
    {
        "log_food",
        "log_health",
        "get_health_summary",
        "delete_health_log",
        "save_note",
        "list_notes",
        "get_app_usage",
        "start_focus",
        "stop_focus",
        "set_app_limit",
        "get_dashboard_overview",
        "list_memory_facts",
        "update_memory_fact",
        "search_memory",
        "remember",
        "forget",
        "get_email_digest",
        "read_email",
        "get_news",
        "list_news_sources",
        "add_news_source",
        "toggle_news_source",
        "delete_news_source",
        "get_profile_settings",
        "web_search",
    }
)


# Small groups, so a request carries only the schemas it can use. All 49 at once take more than
# half of the provider's per-minute token limit, which made longer requests fail.
TOOL_GROUPS: dict[str, frozenset[str]] = {
    "tasks": frozenset(
        {
            "list_tasks", "create_task", "update_task", "complete_task", "delete_task",
            "restore_task", "delete_many", "undo_last_change",
        }
    ),
    "calendar": frozenset(
        {
            "list_events", "create_event", "update_event", "delete_event", "find_free_slots",
            "delete_many", "undo_last_change",
        }
    ),
    "projects": frozenset(
        {
            "list_projects", "get_project", "create_project", "update_project", "delete_project",
            "append_to_project", "update_project_block", "delete_project_block", "list_tasks",
            "create_task",
        }
    ),
    "health": frozenset(
        {
            "log_food", "log_health", "get_health_summary", "delete_health_log",
            "undo_last_change",
        }
    ),
    "focus": frozenset({"get_app_usage", "start_focus", "stop_focus", "set_app_limit"}),
    "notes": frozenset({"save_note", "list_notes", "undo_last_change"}),
    "mail": frozenset({"get_email_digest", "read_email", "create_task", "create_event"}),
    "news": frozenset(
        {
            "get_news", "list_news_sources", "add_news_source", "toggle_news_source",
            "delete_news_source",
        }
    ),
    "memory": frozenset(
        {"search_memory", "remember", "forget", "list_memory_facts", "update_memory_fact"}
    ),
    "settings": frozenset({"get_profile_settings", "update_profile_settings"}),
    "web": frozenset({"web_search"}),
}  # fmt: skip
_GROUP_WORDS: dict[str, str] = {
    "tasks": r"tasks?|to-?dos?|remind(?:er|ers)?|deadlines?|due|commitments?|promised|finish(?:ed)?"
    r"|done|complete[d]?|assignments?|priorit\w+|undo|pending",
    "calendar": r"calendars?|schedules?|scheduled|events?|meetings?|appointments?|class(?:es)?|"
    r"free|busy|slots?|resched\w+|move|postpone|cancel|book|block|plan|today|tomorrow|tonight|"
    r"week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|undo|day",
    "projects": r"projects?|blockers?|milestones?|roadmap",
    "health": r"ate|eat|eaten|eating|food|meals?|breakfast|lunch|dinner|snack\w*|calories?|kcal|"
    r"protein|carbs?|macros?|water|drank|drink|glass(?:es)?|litres?|ml|workouts?|exercis\w+|gym|"
    r"ran|run|walk\w*|steps|yoga|weigh\w*|kgs?|slept|sleep|diet|nutrition|health",
    "focus": r"focus|distract\w*|screen ?time|scroll\w*|doom\w*|app usage|usage|instagram|"
    r"youtube|reels|shorts|phone|limit|pickups?|procrastinat\w*|block",
    "notes": r"notes?|ideas?|jot|brain ?dump|wrote down|save this",
    "mail": r"mails?|emails?|inbox|gmail",
    "news": r"news|headlines?",
    "memory": r"remember|forget|memory|facts?|you know about me|told you",
    "settings": r"settings?|timezone|quiet hours",
    "web": r"search|google|look up|web|online|latest|price of|who won|weather",
}
_GROUP_RES = {name: re.compile(rf"\b(?:{words})\b", re.I) for name, words in _GROUP_WORDS.items()}

# A locked phone may be held by anyone, so it can add things but never read out, change,
# or delete them (VOICE-04). None of these tools returns stored data.
LOCKED_TOOLS = frozenset(
    {
        "create_task", "create_event", "log_food", "log_health", "save_note", "start_focus",
        "web_search",
    }
)  # fmt: skip


def select_tool_names(text: str, previous: str = "", *, max_groups: int = 3) -> frozenset[str]:
    """Pick the tool groups a request mentions. A bare follow-up uses the previous message."""
    counts = {name: len(rx.findall(text)) for name, rx in _GROUP_RES.items()}
    if not any(counts.values()):
        counts = {name: len(rx.findall(previous)) for name, rx in _GROUP_RES.items()}
    ranked = sorted((n for n, c in counts.items() if c), key=lambda n: -counts[n])[:max_groups]
    names: frozenset[str] = frozenset()
    for group in ranked or ["tasks", "calendar"]:
        names |= TOOL_GROUPS[group]
    return names


def _clean_schema_node(node: dict[str, Any]) -> dict[str, Any]:
    """Flatten Pydantic v2 anyOf nullable unions into clean Groq-compatible JSON schema."""
    working = dict(node)
    any_of = working.pop("anyOf", None)
    if isinstance(any_of, list):
        non_null = [
            branch
            for branch in any_of
            if isinstance(branch, dict) and branch.get("type") != "null"
        ]
        if len(non_null) == 1:
            merged = dict(non_null[0])
            for k, v in working.items():
                if k not in ("default", "title") and k not in merged:
                    merged[k] = v
            working = merged

    cleaned: dict[str, Any] = {}
    keep_keys = (
        "type",
        "description",
        "enum",
        "minimum",
        "maximum",
        "minLength",
        "maxLength",
        "pattern",
        "minItems",
        "maxItems",
    )
    for k in keep_keys:
        if k in working:
            cleaned[k] = working[k]

    props = working.get("properties")
    if isinstance(props, dict):
        cleaned["properties"] = {
            str(k): _clean_schema_node(v)
            for k, v in props.items()
            if isinstance(v, dict)
        }

    items = working.get("items")
    if isinstance(items, dict):
        cleaned["items"] = _clean_schema_node(items)

    req = working.get("required")
    if isinstance(req, list):
        cleaned["required"] = [str(r) for r in req]

    return cleaned


def clean_tool_schema(schema: dict[str, Any]) -> dict[str, Any]:
    cleaned = _clean_schema_node(schema)
    cleaned.setdefault("type", "object")
    cleaned.setdefault("properties", {})
    cleaned.setdefault("required", [])
    return cleaned


_FOCUSED_TOOLS = {
    "task": frozenset({"list_tasks", "list_projects", "create_task"}),
    "event": frozenset({"list_events", "find_free_slots", "list_projects", "create_event"}),
    "priorities": frozenset({"list_tasks", "list_projects", "get_project", "list_events"}),
    "search": frozenset({"web_search"}),
    "mail": frozenset({"get_email_digest"}),
    "news": frozenset({"get_news"}),
}


def allowed_tool_names(toolset: ToolsetName) -> frozenset[str]:
    if toolset == "none":
        return frozenset()
    if toolset == "planner":
        return PLANNER_TOOLS
    if toolset == "info":
        return INFO_TOOLS
    if toolset == "all":
        return PLANNER_TOOLS | INFO_TOOLS
    return _FOCUSED_TOOLS.get(toolset, frozenset())


def get_openai_tools(
    toolset: ToolsetName, names_override: frozenset[str] | None = None
) -> list[dict[str, Any]]:
    names = sorted(allowed_tool_names(toolset) if names_override is None else names_override)
    specs: list[dict[str, Any]] = []
    for name in names:
        model_cls = TOOL_ARG_MODELS[name]
        specs.append(
            {
                "type": "function",
                "function": {
                    "name": name,
                    "description": TOOL_DESCRIPTIONS[name],
                    "parameters": clean_tool_schema(model_cls.model_json_schema()),
                },
            }
        )
    return specs


def is_write_tool(name: str) -> bool:
    return name in WRITE_TOOLS


def classify_write_risk(
    tool_name: str,
    *,
    tainted: bool,
    source: str = "chat",
) -> Literal["low", "high"]:
    """Write gating policy (HARD-04, revised 24 Dec 2026 at the owner's request):
    - Tainted turns (untrusted content in context) ALWAYS require Confirm ('high').
    - Email-derived writes ALWAYS require Confirm ('high').
    - The user's own calendar, task, note, and health requests apply at once, with Undo.
    - delete_many ALWAYS requires Confirm. run_tool_loop also escalates two or more single
      deletes in one turn, so a bulk delete cannot be split up to avoid the question.
    - Project deletes, memory, news source, and settings changes still require Confirm.
    """
    if tainted or source != "chat":
        return "high"
    if tool_name in DIRECT_TOOLS:
        return "low"
    return "high"


def compact_tool_result(data: Any, *, max_tokens: int = 1200) -> str:
    """Cap lists at 50 items and truncate serialized JSON cleanly within budget."""
    if isinstance(data, list):
        data = data[:50]
    raw = json.dumps(data, ensure_ascii=True, default=str)
    max_chars = int(max_tokens * 3.5)
    if len(raw) <= max_chars:
        return raw
    return raw[: max_chars - 15] + '... [trimmed]"}'
