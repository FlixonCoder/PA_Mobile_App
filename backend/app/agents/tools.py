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
SINGLE_DELETE_TOOLS = frozenset(
    {"delete_task", "delete_event", "delete_project", "delete_note", "delete_news_source"}
)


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
    home_city: str | None = Field(default=None, max_length=80)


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
    limit: int = Field(default=10, ge=1, le=20)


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
    kind: Literal["task", "event", "project"]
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
    again: bool = False


class LogHealthArgs(BaseModel):
    kind: Literal["water", "exercise", "weight", "sleep", "steps"]
    amount: float = Field(gt=0, le=150000)
    title: str = Field(default="", max_length=120)
    logged_at: str | None = None


class HealthSummaryArgs(BaseModel):
    days: int = Field(default=1, ge=1, le=30)


class DeleteHealthLogArgs(BaseModel):
    log_id: str | None = None
    meal: Literal["breakfast", "lunch", "snack", "dinner"] | None = None
    log_ids: list[str] | None = Field(default=None, max_length=40)


class UpdateHealthLogArgs(BaseModel):
    log_id: str = Field(min_length=1)
    quantity: float | None = Field(default=None, gt=0, le=3000)
    unit: str | None = Field(default=None, max_length=40)
    kcal: float | None = Field(default=None, ge=0, le=5000)
    amount: float | None = Field(default=None, gt=0, le=150000)
    meal: Literal["breakfast", "lunch", "snack", "dinner"] | None = None
    logged_at: str | None = None


class SaveNoteArgs(BaseModel):
    text: str = Field(min_length=2, max_length=8000)


class ListNotesArgs(BaseModel):
    query: str | None = Field(default=None, max_length=120)
    limit: int = Field(default=5, ge=1, le=10)


class UpdateNoteArgs(BaseModel):
    note_id: str = Field(min_length=1)
    title: str | None = Field(default=None, min_length=1, max_length=120)
    summary: str | None = Field(default=None, min_length=1, max_length=600)
    add_point: str | None = Field(default=None, min_length=1, max_length=300)


class NoteIdArgs(BaseModel):
    note_id: str = Field(min_length=1)


class WeatherArgs(BaseModel):
    place: str | None = Field(default=None, max_length=80)


class AppControlArgs(BaseModel):
    action: Literal[
        "open_microphone_permission",
        "open_notification_permission",
        "start_listening",
        "stop_listening",
        "open_health",
        "open_focus",
        "open_notes",
        "open_mail",
        "open_calendar",
        "open_tasks",
        "open_projects",
        "open_settings",
    ]


GroupName = Literal[
    "tasks", "calendar", "projects", "health", "focus", "notes", "mail", "news", "memory",
    "settings", "web",
]  # fmt: skip


class OpenToolsArgs(BaseModel):
    groups: list[GroupName] = Field(min_length=1, max_length=4)


class StartFocusArgs(BaseModel):
    minutes: int = Field(ge=5, le=480)
    strict: bool = False
    label: str = Field(default="Focus", max_length=60)


class SetAppLimitArgs(BaseModel):
    app: str = Field(min_length=1, max_length=60)
    minutes: int = Field(ge=0, le=1440)


TOOL_ARG_MODELS: dict[str, type[BaseModel]] = {
    "open_tools": OpenToolsArgs,
    "app_control": AppControlArgs,
    "get_weather": WeatherArgs,
    "update_note": UpdateNoteArgs,
    "delete_note": NoteIdArgs,
    "delete_many": DeleteManyArgs,
    "undo_last_change": EmptyArgs,
    "log_food": LogFoodArgs,
    "log_health": LogHealthArgs,
    "get_health_summary": HealthSummaryArgs,
    "update_health_log": UpdateHealthLogArgs,
    "delete_health_log": DeleteHealthLogArgs,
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
DEVICE_TOOLS = frozenset({"start_focus", "stop_focus", "set_app_limit", "app_control"})

WRITE_TOOLS = frozenset(
    {
        "delete_many",
        "log_food",
        "log_health",
        "update_health_log",
        "delete_health_log",
        "save_note",
        "update_note",
        "delete_note",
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
    "open_tools": (
        "Get the tools for another part of the app when the ones you have can't do the job. "
        "Never tell the user you can't do something before trying this."
    ),
    "app_control": (
        "Act on this device: open a screen or a permission page, or turn Hey Jarvis listening on "
        "or off."
    ),
    "get_weather": "Today's weather and a 5-day forecast. Leave place empty for the home city.",
    "update_note": "Rename a saved note, change its summary, or add a point. note_id: list_notes.",
    "delete_note": "Delete one saved note by note_id from list_notes.",
    "delete_many": (
        'Delete several tasks, events, or projects at once. Pass ids, or ["all"]. The user '
        "confirms first."
    ),
    "undo_last_change": "Undo your most recent change.",
    "log_food": (
        "Log what the user ate. Use Indian dish names and units (roti, katori, plate, glass, g). "
        "Give your kcal and macro estimate for the whole amount of each item. Pass only what is "
        "new: never repeat items already in LIVE STATE. again=true if they ate it a second time."
    ),
    "log_health": (
        "Log water (ml; a glass is 250), exercise (minutes, with title), weight (kg), "
        "sleep (minutes), or steps."
    ),
    "get_health_summary": "Food, water, exercise, sleep and weight totals against daily targets.",
    "update_health_log": (
        "Correct a health entry: its amount, unit, kcal, meal, or time. log_id is in LIVE STATE."
    ),
    "delete_health_log": (
        "Delete health entries: one by log_id, or everything in one of today's meals by meal."
    ),
    "save_note": "Save an idea or note. Pass everything the user said about it, not a summary.",
    "list_notes": "Find saved notes and ideas, newest first.",
    "get_app_usage": "Screen time per app for recent days: phone, and computer under desktop.",
    "start_focus": "Block distracting apps on this device for a while. strict cannot end early.",
    "stop_focus": "End the current focus session on this device.",
    "set_app_limit": "Set a daily limit in minutes for one app on this device. 0 removes it.",
    "get_dashboard_overview": (
        "Fetch full user dashboard snapshot: profile/timezone, ALL projects (up to 50), "
        "tasks, upcoming events, and recent mail summary."
    ),
    "list_tasks": "List user's tasks/commitments (up to 50, optionally filtered or deleted).",
    "get_task": "Get full details (including notes, tags, recurrence, schedule) of a task.",
    "create_task": (
        "Create something to do, or a commitment. due_at is local: 2026-12-24T17:00, or "
        "2026-12-24 for a day with no time. A thing over several days uses scheduled_start and "
        "scheduled_end."
    ),
    "update_task": (
        "Change a task: rename, move, set its date or time, link a project, mark in progress, "
        "edit notes (append_notes adds)."
    ),
    "complete_task": "Mark a task done by task_id.",
    "delete_task": "Soft-delete a task by task_id.",
    "restore_task": "Restore a recently soft-deleted task by task_id.",
    "list_events": "List calendar events/meetings in optional UTC range or project_id (up to 50).",
    "get_event": "Get full details (including description/meeting notes) of an event.",
    "create_event": (
        "Put something with a start time or a place on the calendar. Local times: "
        "2026-12-24T14:00. For whole days set all_day and pass the first and last date."
    ),
    "update_event": (
        "Change a calendar event: move, rename, place, notes, reminders, project. A new start_at "
        "alone keeps its length."
    ),
    "delete_event": "Soft-delete a calendar event by event_id.",
    "find_free_slots": "Find free time slots on YYYY-MM-DD in the user's timezone.",
    "list_projects": "List all projects, up to 50.",
    "get_project": "Get project properties, content blocks, linked tasks, and linked events.",
    "create_project": (
        "Create a single project page (reuses existing active project if same title exists; "
        "never call twice for one project). Optionally accepts initial_notes."
    ),
    "update_project": "Update project title, status, priority, icon, due_date, tags, or archived.",
    "delete_project": "Remove one project (it goes to the archive).",
    "append_to_project": "Append a text/todo/bullet/h2/quote/callout block to a project.",
    "update_project_block": "Edit an existing project block's text, type, or todo checked state.",
    "delete_project_block": "Delete a block from a project by block_id.",
    "list_memory_facts": "List all active stored memory facts (up to 50).",
    "update_memory_fact": "Update statement, category, importance, or pin status of a memory fact.",
    "search_memory": "Hybrid search across stored chats, facts, tasks, events, projects.",
    "remember": "Store a durable user fact.",
    "forget": "Delete matching stored user facts.",
    "get_email_digest": (
        "Summaries of recent mail, newest first, up to 20. Checks Gmail first if it is out of date."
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
    "update_profile_settings": "Set display_name, timezone, home_city, news_topics, quiet hours.",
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
        "open_tools",
        "app_control",
        "get_weather",
        "update_note",
        "delete_note",
        "log_food",
        "log_health",
        "get_health_summary",
        "update_health_log",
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
        {"list_tasks", "get_task", "create_task", "update_task", "complete_task", "delete_task",
         "restore_task"}
    ),
    "calendar": frozenset(
        {"list_events", "get_event", "create_event", "update_event", "delete_event",
         "find_free_slots"}
    ),
    "projects": frozenset(
        {"list_projects", "get_project", "create_project", "update_project", "delete_project",
         "append_to_project", "update_project_block", "delete_project_block"}
    ),
    "health": frozenset(
        {"log_food", "log_health", "get_health_summary", "update_health_log",
         "delete_health_log"}
    ),
    "focus": frozenset({"get_app_usage", "start_focus", "stop_focus", "set_app_limit"}),
    "notes": frozenset({"save_note", "list_notes", "update_note", "delete_note"}),
    "mail": frozenset({"get_email_digest", "read_email"}),
    "news": frozenset(
        {"get_news", "list_news_sources", "add_news_source", "toggle_news_source",
         "delete_news_source"}
    ),
    "memory": frozenset({"remember", "forget", "list_memory_facts", "update_memory_fact"}),
    "settings": frozenset({"get_profile_settings", "update_profile_settings", "app_control"}),
    "web": frozenset({"web_search", "get_weather"}),
}  # fmt: skip
# Always there, so "mark it done" or "move it to 5" never lacks a tool. The model opens the rest.
CORE_TOOLS = frozenset(
    {
        "create_task", "update_task", "complete_task", "delete_task", "create_event",
        "update_event", "delete_event", "delete_many", "undo_last_change", "search_memory",
        "open_tools",
    }
)  # fmt: skip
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
    r"youtube|reels|shorts|limit|pickups?|procrastinat\w*|block",
    "notes": r"notes?|ideas?|jot|brain ?dump|wrote down|save this",
    "mail": r"mails?|emails?|inbox|gmail",
    "news": r"news|headlines?",
    "memory": r"remember|forget|memory|facts?|you know about me|told you",
    "settings": r"settings?|timezone|quiet hours|permissions?|microphone|mic|notifications?|enable|"
    r"listening|my city",
    "web": r"search|google|look up|web|online|latest|price of|who won|weather|rain\w*|forecast|"
    r"temperature|umbrella",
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


def select_tool_names(text: str, previous: str = "", *, max_groups: int = 2) -> frozenset[str]:
    """The core tools plus the parts of the app this message or the one before it is about."""
    score = {
        name: 2 * len(rx.findall(text)) + len(rx.findall(previous))
        for name, rx in _GROUP_RES.items()
    }
    ranked = sorted((n for n, c in score.items() if c), key=lambda n: -score[n])[:max_groups]
    return CORE_TOOLS.union(*(TOOL_GROUPS[g] for g in ranked)) if ranked else CORE_TOOLS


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
        "pattern",
    )  # Limits are enforced when the call arrives, so they need not use up tokens here.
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
    - The user's own requests apply at once, with Undo. Asking "Confirm?" for every small change
      left them half done.
    - delete_many ALWAYS requires Confirm. run_tool_loop also escalates two or more single
      deletes in one turn, and forgetting several facts, so a bulk delete can't be split up.
    """
    if tainted or source != "chat" or tool_name == "delete_many":
        return "high"
    return "low"


def compact_tool_result(data: Any, *, max_tokens: int = 1200) -> str:
    """Fit a result into the budget by leaving out whole items, never by cutting JSON in half."""
    max_chars = int(max_tokens * 3.5)
    if isinstance(data, list):
        data = data[:50]
    raw = json.dumps(data, ensure_ascii=False, default=str)
    while len(raw) > max_chars:
        lists = (
            [data]
            if isinstance(data, list)
            else [v for v in data.values() if isinstance(v, list)]
            if isinstance(data, dict)
            else []
        )
        longest = max(lists, key=len, default=[])
        if len(longest) < 2:
            return raw[: max_chars - 15] + "... [trimmed]"
        keep = max(1, int(len(longest) * min(0.9, max_chars / len(raw))))
        dropped = [x for x in longest[keep:] if not (isinstance(x, dict) and "more" in x)]
        before = sum(int(x["more"]) for x in longest if isinstance(x, dict) and set(x) == {"more"})
        trimmed = [*longest[:keep], {"more": len(dropped) + before}]
        if isinstance(data, list):
            data = trimmed
        else:
            data = {k: (trimmed if v is longest else v) for k, v in data.items()}
        if len(trimmed) >= len(longest):
            return (
                json.dumps(data, ensure_ascii=False, default=str)[: max_chars - 15]
                + "... [trimmed]"
            )
        raw = json.dumps(data, ensure_ascii=False, default=str)
    return raw
