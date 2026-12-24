"""User-scoped tasks, events, projects, and blocks repository (RULES.md, row caps <= 10)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def list_calendar_window(
    user_id: UUID, db: SupabaseRestClient, start: datetime, end: datetime
) -> list[dict[str, Any]]:
    """Include overlapping events and series that started before the window."""
    return await db.select(
        "events",
        params={
            "user_id": f"eq.{user_id}",
            "deleted_at": "is.null",
            "start_at": f"lt.{end.astimezone(UTC).isoformat()}",
            "or": f"(end_at.gt.{start.astimezone(UTC).isoformat()},recurrence.not.is.null)",
            "select": "id,title,start_at,end_at,all_day,recurrence,location",
            "order": "start_at.desc",
            "limit": "101",
        },
    )


async def list_open_deadlines(
    user_id: UUID, db: SupabaseRestClient, before: datetime
) -> list[dict[str, Any]]:
    return await db.select(
        "tasks",
        params={
            "user_id": f"eq.{user_id}",
            "deleted_at": "is.null",
            "status": "in.(todo,in_progress)",
            "due_at": f"lt.{before.astimezone(UTC).isoformat()}",
            "select": "title,due_at,due_is_date_only,priority,status",
            "order": "priority.asc,due_at.asc",
            "limit": "10",
        },
    )


async def list_tasks(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    status: str | None = None,
    project_id: str | None = None,
    include_deleted: bool = False,
    limit: int = 25,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "order": "priority.asc,due_at.asc.nullslast",
        "limit": str(min(50, max(1, limit))),
        "select": (
            "id,title,kind,direction,counterparty,status,priority,"
            "due_at,due_is_date_only,scheduled_start,scheduled_end,"
            "notes,project_id,tags,recurrence,remind_offsets,deleted_at"
        ),
    }
    if not include_deleted:
        params["deleted_at"] = "is.null"
    if status:
        params["status"] = f"eq.{status}"
    if project_id:
        params["project_id"] = f"eq.{project_id}"
    return await db.select("tasks", params=params)


async def get_task(user_id: UUID, db: SupabaseRestClient, task_id: str) -> dict[str, Any] | None:
    rows = await db.select(
        "tasks",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{task_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def create_task(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    rows = await db.insert("tasks", {**payload, "user_id": str(user_id)})
    return rows[0]


async def update_task(
    user_id: UUID,
    db: SupabaseRestClient,
    task_id: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "tasks",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{task_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def list_events(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    start_after: str | None = None,
    start_before: str | None = None,
    project_id: str | None = None,
    limit: int = 25,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "deleted_at": "is.null",
        "order": "start_at.asc",
        "limit": str(min(50, max(1, limit))),
        "select": (
            "id,title,description,start_at,end_at,all_day,"
            "location,project_id,recurrence,remind_offsets"
        ),
    }
    if project_id:
        params["project_id"] = f"eq.{project_id}"
    if start_after and start_before:
        params["and"] = f"(start_at.gte.{start_after},start_at.lte.{start_before})"
    elif start_after:
        params["start_at"] = f"gte.{start_after}"
    elif start_before:
        params["start_at"] = f"lte.{start_before}"
    return await db.select("events", params=params)


async def get_event(user_id: UUID, db: SupabaseRestClient, event_id: str) -> dict[str, Any] | None:
    rows = await db.select(
        "events",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{event_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def create_event(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    rows = await db.insert("events", {**payload, "user_id": str(user_id)})
    return rows[0]


async def update_event(
    user_id: UUID,
    db: SupabaseRestClient,
    event_id: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "events",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{event_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def list_projects(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    status: str | None = None,
    include_archived: bool = False,
    limit: int = 50,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "order": "updated_at.desc",
        "limit": str(min(50, max(1, limit))),
        "select": "id,title,icon,status,priority,due_date,tags,archived,last_activity_at",
    }
    if not include_archived:
        params["archived"] = "eq.false"
    if status:
        params["status"] = f"eq.{status}"
    return await db.select("projects", params=params)


async def get_project(
    user_id: UUID,
    db: SupabaseRestClient,
    project_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "projects",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{project_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def get_project_blocks(
    user_id: UUID,
    db: SupabaseRestClient,
    project_id: str,
    *,
    limit: int = 50,
) -> list[dict[str, Any]]:
    return await db.select(
        "project_blocks",
        params={
            "user_id": f"eq.{user_id}",
            "project_id": f"eq.{project_id}",
            "order": "position.asc",
            "limit": str(limit),
            "select": "id,project_id,position,type,content,updated_at",
        },
    )


async def create_project(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    rows = await db.insert("projects", {**payload, "user_id": str(user_id)})
    return rows[0]


async def update_project(
    user_id: UUID,
    db: SupabaseRestClient,
    project_id: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "projects",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{project_id}"},
        payload={**payload, "last_activity_at": datetime.now(UTC).isoformat()},
    )
    return rows[0] if rows else None


async def append_project_block(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    project_id: str,
    position: str,
    block_type: str = "text",
    content: dict[str, Any],
) -> dict[str, Any]:
    rows = await db.insert(
        "project_blocks",
        {
            "user_id": str(user_id),
            "project_id": project_id,
            "position": position,
            "type": block_type,
            "content": content,
        },
    )
    return rows[0]


async def get_project_block(
    user_id: UUID,
    db: SupabaseRestClient,
    block_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "project_blocks",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{block_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def update_project_block(
    user_id: UUID,
    db: SupabaseRestClient,
    block_id: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "project_blocks",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{block_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def delete_project_block(
    user_id: UUID,
    db: SupabaseRestClient,
    block_id: str,
) -> None:
    await db.delete(
        "project_blocks",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{block_id}"},
    )


async def get_message_by_id(
    user_id: UUID,
    db: SupabaseRestClient,
    message_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "messages",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{message_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def get_fact_by_id(
    user_id: UUID,
    db: SupabaseRestClient,
    fact_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "memory_facts",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{fact_id}", "select": "*"},
    )
    return rows[0] if rows else None
