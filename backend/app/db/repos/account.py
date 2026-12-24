"""User account export and permanent data deletion repository (SET-05, HARD-13)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient

EXPORT_TABLES: tuple[str, ...] = (
    "profiles",
    "projects",
    "project_blocks",
    "tasks",
    "events",
    "messages",
    "conversation_state",
    "memory_facts",
    "email_digests",
    "news_sources",
    "news_items",
    "briefings",
    "notes",
    "health_logs",
    "health_goals",
    "usage_days",
    "reminders",
    "pending_actions",
    "audit_log",
)

DELETE_ORDER: tuple[str, ...] = (
    "pending_actions",
    "audit_log",
    "reminders",
    "push_tokens",
    "notes",
    "health_logs",
    "health_goals",
    "usage_days",
    "index_queue",
    "memory_chunks",
    "memory_facts",
    "email_digests",
    "gmail_accounts",
    "news_items",
    "news_sources",
    "briefings",
    "messages",
    "conversation_state",
    "project_blocks",
    "tasks",
    "events",
    "projects",
    "llm_usage",
)


async def export_all_user_data(
    user_id: UUID,
    db: SupabaseRestClient,
) -> dict[str, Any]:
    """Export all user-owned non-secret records in structured JSON format."""
    data: dict[str, list[dict[str, Any]]] = {}
    counts: dict[str, int] = {}

    for table in EXPORT_TABLES:
        rows = await db.select(
            table,
            params={"user_id": f"eq.{user_id}", "select": "*", "limit": "5000"},
        )
        data[table] = rows
        counts[table] = len(rows)

    # Explicitly exclude encrypted refresh tokens (refresh_token_enc) from exports.
    gmail_rows = await db.select(
        "gmail_accounts",
        params={
            "user_id": f"eq.{user_id}",
            "select": "email,status,last_sync_at,created_at,updated_at",
            "limit": "20",
        },
    )
    sanitized_gmail = [
        {k: v for k, v in row.items() if k != "refresh_token_enc"}
        for row in gmail_rows
    ]
    data["gmail_status"] = sanitized_gmail
    counts["gmail_status"] = len(sanitized_gmail)

    return {
        "schema_version": "1.0",
        "exported_at": datetime.now(UTC).isoformat(),
        "user_id": str(user_id),
        "data": data,
        "counts": counts,
    }


async def delete_all_user_data(
    user_id: UUID,
    db: SupabaseRestClient,
) -> dict[str, int]:
    """Permanently delete all user-owned data across tables in FK-safe order."""
    counts: dict[str, int] = {}
    for table in DELETE_ORDER:
        deleted = await db.delete(table, params={"user_id": f"eq.{user_id}"})
        counts[table] = len(deleted)

    # Keep the auth-linked profile row valid while wiping personal settings and name.
    await db.update(
        "profiles",
        params={"user_id": f"eq.{user_id}"},
        payload={"display_name": None, "settings": {}},
    )
    return counts
