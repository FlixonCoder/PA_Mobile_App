"""Least-privilege tool schemas, validation, allowlists, and risk classification (HARD-03/04)."""

from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.llm.router import ToolsetName

LOW_RISK_CREATE_TOOLS = frozenset({"create_task", "create_event", "append_to_project"})


class ListTasksArgs(BaseModel):
    status: Literal["todo", "in_progress", "done", "dropped"] | None = None
    project_id: str | None = None
    limit: int = Field(default=10, ge=1, le=10)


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
    limit: int = Field(default=10, ge=1, le=10)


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
    timezone: str = "Asia/Kolkata"


class ListProjectsArgs(BaseModel):
    status: Literal["not_started", "active", "paused", "done"] | None = None
    limit: int = Field(default=10, ge=1, le=10)


class ProjectIdArgs(BaseModel):
    project_id: str = Field(min_length=1)


class CreateProjectArgs(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    icon: str | None = Field(default="📌", max_length=8)
    status: Literal["not_started", "active", "paused", "done"] = "not_started"
    priority: int = Field(default=3, ge=1, le=4)


class UpdateProjectArgs(BaseModel):
    project_id: str = Field(min_length=1)
    title: str | None = Field(default=None, min_length=1, max_length=200)
    status: Literal["not_started", "active", "paused", "done"] | None = None
    priority: int | None = Field(default=None, ge=1, le=4)


class AppendToProjectArgs(BaseModel):
    project_id: str = Field(min_length=1)
    text: str = Field(min_length=1, max_length=2000)
    block_type: Literal["text", "h2", "bullet", "todo", "quote", "callout"] = "text"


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


TOOL_ARG_MODELS: dict[str, type[BaseModel]] = {
    "list_tasks": ListTasksArgs,
    "get_task": TaskIdArgs,
    "create_task": CreateTaskArgs,
    "update_task": UpdateTaskArgs,
    "complete_task": TaskIdArgs,
    "delete_task": TaskIdArgs,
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
    "append_to_project": AppendToProjectArgs,
    "search_memory": SearchMemoryArgs,
    "remember": RememberArgs,
    "forget": ForgetArgs,
    "get_email_digest": GetEmailDigestArgs,
    "read_email": ReadEmailArgs,
    "get_news": GetNewsArgs,
    "web_search": WebSearchArgs,
}

WRITE_TOOLS = frozenset(
    {
        "create_task",
        "update_task",
        "complete_task",
        "delete_task",
        "create_event",
        "update_event",
        "delete_event",
        "create_project",
        "update_project",
        "append_to_project",
        "remember",
        "forget",
    }
)

TOOL_DESCRIPTIONS: dict[str, str] = {
    "list_tasks": "List user's tasks/commitments (max 10).",
    "get_task": "Get full details (including notes, tags, recurrence, schedule) of a task.",
    "create_task": (
        "Create a task or commitment (owed_by_me/owed_to_me), optionally with notes, "
        "schedule, recurrence, or remind_offsets."
    ),
    "update_task": (
        "Update any single parameter or notes/brief on a task by task_id "
        "(use notes to replace, append_notes to append, clear_fields to clear)."
    ),
    "complete_task": "Mark a task done by task_id.",
    "delete_task": "Soft-delete a task by task_id.",
    "list_events": "List calendar events/meetings in optional UTC range (max 10).",
    "get_event": "Get full details (including description/meeting notes) of an event.",
    "create_event": (
        "Create an internal calendar event/meeting (UTC ISO start_at/end_at), "
        "including description/notes, location, recurrence, and remind_offsets."
    ),
    "update_event": (
        "Update any single parameter of a calendar meeting/event by event_id "
        "(title, start_at, end_at, all_day, location, description/notes, append_notes, "
        "recurrence, remind_offsets, project_id, or clear_fields)."
    ),
    "delete_event": "Soft-delete a calendar event by event_id.",
    "find_free_slots": "Find free time slots on YYYY-MM-DD in Asia/Kolkata.",
    "list_projects": "List active projects (max 10).",
    "get_project": "Get project properties and blocks by project_id.",
    "create_project": "Create a new project page.",
    "update_project": "Update project status, priority, or title.",
    "append_to_project": "Append a text/todo/bullet block to a project.",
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
    "web_search": (
        "Search the live web (20s cap), returning numbered sources and evidence digest."
    ),
}

PLANNER_TOOLS = frozenset(
    {
        "list_tasks",
        "get_task",
        "create_task",
        "update_task",
        "complete_task",
        "delete_task",
        "list_events",
        "get_event",
        "create_event",
        "update_event",
        "delete_event",
        "find_free_slots",
        "list_projects",
        "get_project",
        "create_project",
        "update_project",
        "append_to_project",
    }
)
INFO_TOOLS = frozenset(
    {
        "search_memory",
        "remember",
        "forget",
        "get_email_digest",
        "read_email",
        "get_news",
        "web_search",
    }
)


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


def allowed_tool_names(toolset: ToolsetName) -> frozenset[str]:
    if toolset == "none":
        return frozenset()
    if toolset == "planner":
        return PLANNER_TOOLS
    if toolset == "info":
        return INFO_TOOLS
    return PLANNER_TOOLS | INFO_TOOLS


def get_openai_tools(toolset: ToolsetName) -> list[dict[str, Any]]:
    names = sorted(allowed_tool_names(toolset))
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
    """Write gating policy (HARD-04):
    - Tainted turns (untrusted content in context) ALWAYS require Confirm ('high').
    - Email-derived writes ALWAYS require Confirm ('high').
    - Deletes, updates, completions, remember/forget ALWAYS require Confirm ('high').
    - Only untainted chat low-risk creates (task, event, append project note) are 'low'.
    """
    if tainted or source != "chat":
        return "high"
    if tool_name in LOW_RISK_CREATE_TOOLS:
        return "low"
    return "high"


def compact_tool_result(data: Any, *, max_tokens: int = 500) -> str:
    """Cap lists at 10 items and truncate serialized JSON to <= 500 tokens."""
    if isinstance(data, list):
        data = data[:10]
    raw = json.dumps(data, ensure_ascii=True, default=str)
    max_chars = int(max_tokens * 3.5)
    if len(raw) <= max_chars:
        return raw
    return raw[: max_chars - 15] + '... [trimmed]"}'
