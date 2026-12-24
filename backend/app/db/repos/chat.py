"""Chat and conversation_state repository (user_id required first argument, RULES.md)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def get_or_create_conversation_state(
    user_id: UUID,
    db: SupabaseRestClient,
) -> dict[str, Any]:
    rows = await db.select(
        "conversation_state",
        params={"user_id": f"eq.{user_id}", "select": "*"},
    )
    if rows:
        return rows[0]
    inserted = await db.insert(
        "conversation_state",
        {"user_id": str(user_id), "active_persona": "assistant"},
        on_conflict="user_id",
        ignore_duplicates=True,
    )
    if inserted:
        return inserted[0]
    rows = await db.select(
        "conversation_state",
        params={"user_id": f"eq.{user_id}", "select": "*"},
    )
    return rows[0] if rows else {
        "user_id": str(user_id),
        "rolling_summary": "",
        "summary_through_seq": 0,
        "active_persona": "assistant",
    }


async def set_active_persona(
    user_id: UUID,
    db: SupabaseRestClient,
    persona: str,
) -> dict[str, Any]:
    await get_or_create_conversation_state(user_id, db)
    rows = await db.update(
        "conversation_state",
        params={"user_id": f"eq.{user_id}"},
        payload={"active_persona": persona},
    )
    return rows[0] if rows else {"user_id": str(user_id), "active_persona": persona}


async def insert_user_message_idempotent(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    client_msg_id: UUID,
    content: str,
    persona: str,
) -> tuple[bool, dict[str, Any]]:
    """Insert user message or return existing row on (user_id, client_msg_id) conflict."""
    existing = await db.select(
        "messages",
        params={
            "user_id": f"eq.{user_id}",
            "client_msg_id": f"eq.{client_msg_id}",
            "select": "*",
        },
    )
    if existing:
        return False, existing[0]

    inserted = await db.insert(
        "messages",
        {
            "user_id": str(user_id),
            "role": "user",
            "persona": persona,
            "content": content,
            "status": "complete",
            "client_msg_id": str(client_msg_id),
        },
        on_conflict="user_id,client_msg_id",
        ignore_duplicates=True,
    )
    if inserted:
        return True, inserted[0]

    existing = await db.select(
        "messages",
        params={
            "user_id": f"eq.{user_id}",
            "client_msg_id": f"eq.{client_msg_id}",
            "select": "*",
        },
    )
    return False, existing[0]


async def insert_system_event(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    content: str,
    persona: str | None = None,
) -> dict[str, Any]:
    rows = await db.insert(
        "messages",
        {
            "user_id": str(user_id),
            "role": "system_event",
            "persona": persona,
            "content": content,
            "status": "complete",
        },
    )
    return rows[0]


async def create_assistant_message(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    persona: str,
    tier: str,
    model: str,
) -> dict[str, Any]:
    rows = await db.insert(
        "messages",
        {
            "user_id": str(user_id),
            "role": "assistant",
            "persona": persona,
            "content": "",
            "status": "streaming",
            "tier": tier,
            "model": model,
        },
    )
    return rows[0]


async def update_assistant_message(
    user_id: UUID,
    db: SupabaseRestClient,
    message_id: str,
    *,
    content: str,
    status: str,
    model: str | None = None,
    tier: str | None = None,
    tokens_in: int | None = None,
    tokens_out: int | None = None,
    cached_tokens: int | None = None,
    cards: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    payload: dict[str, Any] = {"content": content, "status": status}
    if model is not None:
        payload["model"] = model
    if tier is not None:
        payload["tier"] = tier
    if tokens_in is not None:
        payload["tokens_in"] = tokens_in
    if tokens_out is not None:
        payload["tokens_out"] = tokens_out
    if cached_tokens is not None:
        payload["cached_tokens"] = cached_tokens
    if cards is not None:
        payload["cards"] = cards

    rows = await db.update(
        "messages",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{message_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def get_recent_messages(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    limit: int = 20,
    before_seq: int | None = None,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "select": (
            "id,seq,role,persona,content,status,model,tier,"
            "tokens_in,tokens_out,cached_tokens,created_at"
        ),
        "order": "seq.desc",
        "limit": str(limit),
    }
    if before_seq is not None:
        params["seq"] = f"lt.{before_seq}"
    rows = await db.select("messages", params=params)
    return list(reversed(rows))


async def get_next_assistant_reply(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    after_seq: int,
) -> dict[str, Any] | None:
    rows = await db.select(
        "messages",
        params={
            "user_id": f"eq.{user_id}",
            "role": "in.(assistant,user)",
            "seq": f"gt.{after_seq}",
            "order": "seq.asc",
            "limit": "1",
            "select": "*",
        },
    )
    # Retry only within this turn. A later reply to a different message is unrelated.
    return next((row for row in rows if row.get("role") == "assistant"), None)


async def get_message_cards(
    user_id: UUID, db: SupabaseRestClient, message_id: str
) -> list[dict[str, Any]]:
    rows = await db.select(
        "messages",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{message_id}", "select": "cards"},
    )
    cards = rows[0].get("cards") if rows else None
    return [c for c in cards if isinstance(c, dict)] if isinstance(cards, list) else []


async def set_message_cards(
    user_id: UUID, db: SupabaseRestClient, message_id: str, cards: list[dict[str, Any]]
) -> None:
    await db.update(
        "messages",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{message_id}"},
        payload={"cards": cards},
    )
