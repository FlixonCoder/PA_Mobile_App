"""Notes repository (NOTE). user_id is always the first argument."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def insert_note(
    user_id: UUID, db: SupabaseRestClient, payload: dict[str, Any]
) -> dict[str, Any]:
    rows = await db.insert("notes", {**payload, "user_id": str(user_id)})
    return rows[0]


async def get_note(user_id: UUID, db: SupabaseRestClient, note_id: str) -> dict[str, Any] | None:
    rows = await db.select(
        "notes", params={"user_id": f"eq.{user_id}", "id": f"eq.{note_id}", "select": "*"}
    )
    return rows[0] if rows else None


async def list_notes(
    user_id: UUID, db: SupabaseRestClient, *, query: str | None = None, limit: int = 10
) -> list[dict[str, Any]]:
    params = {
        "user_id": f"eq.{user_id}",
        "deleted_at": "is.null",
        "order": "created_at.desc",
        "limit": str(limit),
        "select": "id,title,summary,points,actions,created_at",
    }
    # Strip PostgREST filter syntax so a query can only ever be a search term.
    clean = " ".join("".join(c if c.isalnum() else " " for c in query or "").split())[:80]
    if clean:
        like = f"ilike.*{clean.replace(' ', '*')}*"
        params["or"] = f"(title.{like},summary.{like},transcript.{like})"
    return await db.select("notes", params=params)


async def soft_delete_note(user_id: UUID, db: SupabaseRestClient, note_id: str) -> None:
    await db.update(
        "notes",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{note_id}"},
        payload={"deleted_at": datetime.now(UTC).isoformat()},
    )


async def update_note(
    user_id: UUID, db: SupabaseRestClient, note_id: str, payload: dict[str, Any]
) -> dict[str, Any] | None:
    rows = await db.update(
        "notes",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{note_id}"},
        payload={**payload, "updated_at": datetime.now(UTC).isoformat()},
    )
    return rows[0] if rows else None
