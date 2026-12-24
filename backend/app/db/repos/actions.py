"""User-scoped pending_actions and audit_log repository (HARD-04/13/14)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def create_pending_action(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    message_id: str | None,
    tool: str,
    args: dict[str, Any],
    summary: str,
    risk: str,
    tainted: bool,
    source: str = "chat",
    status: str = "proposed",
    result: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "user_id": str(user_id),
        "message_id": message_id,
        "tool": tool,
        "args": args,
        "summary": summary,
        "risk": risk,
        "tainted": tainted,
        "source": source,
        "status": status,
    }
    if result is not None:
        payload["result"] = result
    if status != "proposed":
        payload["decided_at"] = datetime.now(UTC).isoformat()

    rows = await db.insert("pending_actions", payload)
    return rows[0]


async def get_pending_action(
    user_id: UUID,
    db: SupabaseRestClient,
    action_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "pending_actions",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{action_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def update_pending_action(
    user_id: UUID,
    db: SupabaseRestClient,
    action_id: str,
    *,
    status: str,
    args: dict[str, Any] | None = None,
    result: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    payload: dict[str, Any] = {
        "status": status,
        "decided_at": datetime.now(UTC).isoformat(),
    }
    if args is not None:
        payload["args"] = args
    if result is not None:
        payload["result"] = result

    rows = await db.update(
        "pending_actions",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{action_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def insert_audit_log(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    actor: str,
    action: str,
    entity_type: str,
    entity_id: str | None,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
    message_id: str | None = None,
    pending_action_id: str | None = None,
) -> dict[str, Any]:
    rows = await db.insert(
        "audit_log",
        {
            "user_id": str(user_id),
            "actor": actor,
            "action": action,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "before": before,
            "after": after,
            "message_id": message_id,
            "pending_action_id": pending_action_id,
        },
    )
    return rows[0]


async def get_audit_log_for_action(
    user_id: UUID,
    db: SupabaseRestClient,
    pending_action_id: str,
) -> list[dict[str, Any]]:
    return await db.select(
        "audit_log",
        params={
            "user_id": f"eq.{user_id}",
            "pending_action_id": f"eq.{pending_action_id}",
            "order": "id.desc",
            "select": "*",
        },
    )


async def list_recent_applied(
    user_id: UUID, db: SupabaseRestClient, *, limit: int = 5
) -> list[dict[str, Any]]:
    return await db.select(
        "pending_actions",
        params={
            "user_id": f"eq.{user_id}",
            "status": "eq.applied",
            "order": "created_at.desc",
            "limit": str(limit),
            "select": "id,summary,created_at,status",
        },
    )


async def list_recent_actions(
    user_id: UUID, db: SupabaseRestClient, *, limit: int = 8, message_id: str | None = None
) -> list[dict[str, Any]]:
    """The assistant's newest changes and questions, whatever came of them."""
    params = {
        "user_id": f"eq.{user_id}",
        "order": "created_at.desc",
        "limit": str(limit),
        "select": "id,message_id,tool,summary,status,source,tainted,created_at",
    }
    if message_id:
        params["message_id"] = f"eq.{message_id}"
    return await db.select("pending_actions", params=params)


# Tables whose changes are undone by putting the old values back.
RESTORABLE: dict[str, tuple[str, tuple[str, ...]]] = {
    "memory_fact": (
        "memory_facts",
        ("category", "statement", "entity", "importance", "confidence", "pinned",
         "source_message_id"),
    ),
    "news_source": ("news_sources", ("name", "url", "topics", "adapter", "enabled")),
    "project_block": ("project_blocks", ("project_id", "position", "type", "content")),
    "note": ("notes", ("title", "summary", "points", "actions", "deleted_at")),
    "profile": ("profiles", ("display_name", "timezone", "settings")),
}  # fmt: skip


async def restore_row(
    user_id: UUID,
    db: SupabaseRestClient,
    entity_type: str,
    entity_id: str,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
) -> None:
    table, columns = RESTORABLE[entity_type]
    where = {"user_id": f"eq.{user_id}"}
    if entity_type != "profile":
        where["id"] = f"eq.{entity_id}"
    if before is None:
        await db.delete(table, params=where)
        return
    old = {c: before[c] for c in columns if c in before}
    if after is None:
        await db.insert(table, {**old, "id": entity_id, "user_id": str(user_id)})
    else:
        await db.update(table, params=where, payload=old)
