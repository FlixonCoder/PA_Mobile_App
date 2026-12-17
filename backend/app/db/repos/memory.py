"""User-scoped memory_facts, memory_chunks, and index_queue repository (RULES.md)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def get_pinned_facts(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    limit: int = 10,
) -> list[dict[str, Any]]:
    return await db.select(
        "memory_facts",
        params={
            "user_id": f"eq.{user_id}",
            "valid_to": "is.null",
            "pinned": "eq.true",
            "order": "importance.desc,updated_at.desc",
            "limit": str(limit),
            "select": "id,category,statement,entity,importance,pinned,updated_at",
        },
    )


async def list_active_facts(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    limit: int = 50,
) -> list[dict[str, Any]]:
    return await db.select(
        "memory_facts",
        params={
            "user_id": f"eq.{user_id}",
            "valid_to": "is.null",
            "order": "pinned.desc,importance.desc,updated_at.desc",
            "limit": str(limit),
            "select": (
                "id,category,statement,entity,importance,confidence,"
                "pinned,source_message_id,created_at,updated_at"
            ),
        },
    )


async def create_fact(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    statement: str,
    category: str = "other",
    entity: str | None = None,
    importance: int = 3,
    confidence: float = 0.85,
    pinned: bool = False,
    source_message_id: str | None = None,
) -> dict[str, Any]:
    rows = await db.insert(
        "memory_facts",
        {
            "user_id": str(user_id),
            "category": category,
            "statement": statement,
            "entity": entity,
            "importance": max(1, min(5, importance)),
            "confidence": confidence,
            "pinned": pinned,
            "source_message_id": source_message_id,
        },
    )
    return rows[0]


async def update_fact(
    user_id: UUID,
    db: SupabaseRestClient,
    fact_id: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "memory_facts",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{fact_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def supersede_fact(
    user_id: UUID,
    db: SupabaseRestClient,
    old_fact_id: str,
    new_fact_id: str,
) -> None:
    await db.update(
        "memory_facts",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{old_fact_id}"},
        payload={
            "valid_to": datetime.now(UTC).isoformat(),
            "superseded_by": new_fact_id,
        },
    )


async def delete_fact(
    user_id: UUID,
    db: SupabaseRestClient,
    fact_id: str,
) -> bool:
    rows = await db.delete(
        "memory_facts",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{fact_id}"},
    )
    return len(rows) > 0


async def get_existing_chunk_hashes(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    source_type: str,
    source_id: str,
) -> dict[int, str]:
    rows = await db.select(
        "memory_chunks",
        params={
            "user_id": f"eq.{user_id}",
            "source_type": f"eq.{source_type}",
            "source_id": f"eq.{source_id}",
            "select": "chunk_no,content_hash",
        },
    )
    return {int(r["chunk_no"]): str(r["content_hash"]) for r in rows}


async def upsert_memory_chunk(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    source_type: str,
    source_id: str,
    chunk_no: int,
    content: str,
    content_hash: str,
    importance: float,
    embed_model: str,
    embedding_str: str,
    occurred_at: str,
    expires_at: str | None = None,
) -> None:
    await db.insert(
        "memory_chunks",
        {
            "user_id": str(user_id),
            "source_type": source_type,
            "source_id": source_id,
            "chunk_no": chunk_no,
            "content": content,
            "content_hash": content_hash,
            "importance": importance,
            "embed_model": embed_model,
            "embedding": embedding_str,
            "occurred_at": occurred_at,
            "expires_at": expires_at,
        },
        on_conflict="user_id,source_type,source_id,chunk_no",
        ignore_duplicates=False,
    )


async def delete_chunks_for_source(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    source_type: str,
    source_id: str,
    min_chunk_no: int = 0,
) -> None:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "source_type": f"eq.{source_type}",
        "source_id": f"eq.{source_id}",
    }
    if min_chunk_no > 0:
        params["chunk_no"] = f"gte.{min_chunk_no}"
    await db.delete("memory_chunks", params=params)


async def fetch_pending_index_queue(
    db: SupabaseRestClient,
    *,
    user_id: UUID | None = None,
    limit: int = 25,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "attempts": "lt.5",
        "order": "enqueued_at.asc",
        "limit": str(limit),
        "select": "id,user_id,source_type,source_id,op,attempts",
    }
    if user_id is not None:
        params["user_id"] = f"eq.{user_id}"
    return await db.select("index_queue", params=params)


async def delete_index_queue_item(
    user_id: UUID,
    db: SupabaseRestClient,
    queue_id: int,
) -> None:
    await db.delete(
        "index_queue",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{queue_id}"},
    )


async def bump_index_queue_attempt(
    user_id: UUID,
    db: SupabaseRestClient,
    queue_id: int,
    attempts: int,
) -> None:
    await db.update(
        "index_queue",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{queue_id}"},
        payload={"attempts": attempts + 1},
    )


async def call_hybrid_search(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    query_text: str,
    query_embedding_str: str,
    match_count: int = 20,
    source_types: list[str] | None = None,
    since: str | None = None,
) -> list[dict[str, Any]]:
    res = await db.rpc(
        "hybrid_search",
        {
            "p_user": str(user_id),
            "query_text": query_text,
            "query_embedding": query_embedding_str,
            "match_count": match_count,
            "source_types": source_types,
            "since": since,
        },
    )
    return res if isinstance(res, list) else []


async def call_fts_only_search(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    query_text: str,
    match_count: int = 20,
    source_types: list[str] | None = None,
    since: str | None = None,
) -> list[dict[str, Any]]:
    res = await db.rpc(
        "fts_only_search",
        {
            "p_user": str(user_id),
            "query_text": query_text,
            "match_count": match_count,
            "source_types": source_types,
            "since": since,
        },
    )
    return res if isinstance(res, list) else []
