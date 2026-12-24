"""Asynchronous index_queue drainer with content_hash deduplication (MEM-06, P3-3)."""

from __future__ import annotations

import logging
from uuid import UUID

from app.db.client import SupabaseRestClient
from app.db.repos.gmail import get_email_digest_by_id
from app.db.repos.memory import (
    bump_index_queue_attempt,
    delete_chunks_for_source,
    delete_index_queue_item,
    fetch_pending_index_queue,
    get_existing_chunk_hashes,
    upsert_memory_chunk,
)
from app.db.repos.news import get_news_item_by_id
from app.db.repos.notes import get_note
from app.db.repos.planner import (
    get_event,
    get_fact_by_id,
    get_message_by_id,
    get_project,
    get_project_blocks,
    get_task,
)
from app.db.repos.scheduler import get_briefing_by_id
from app.memory.chunker import (
    ChunkDraft,
    chunk_briefing,
    chunk_chat_message,
    chunk_email_digest,
    chunk_event,
    chunk_fact,
    chunk_news_item,
    chunk_note,
    chunk_project_blocks,
    chunk_task,
)
from app.memory.embed import LocalEmbedder, format_pg_vector

logger = logging.getLogger(__name__)


class IndexWorker:
    """Drains index_queue items, skips unchanged hashes, and embeds changed chunks."""

    def __init__(self, db: SupabaseRestClient, embedder: LocalEmbedder) -> None:
        self._db = db
        self._embedder = embedder

    async def _build_drafts(
        self,
        user_id: UUID,
        source_type: str,
        source_id: str,
    ) -> list[ChunkDraft]:
        if source_type == "task":
            row = await get_task(user_id, self._db, source_id)
            return chunk_task(row) if row else []
        if source_type == "event":
            row = await get_event(user_id, self._db, source_id)
            return chunk_event(row) if row else []
        if source_type == "project":
            proj = await get_project(user_id, self._db, source_id)
            if not proj:
                return []
            blocks = await get_project_blocks(user_id, self._db, source_id)
            return chunk_project_blocks(proj, blocks)
        if source_type == "fact":
            row = await get_fact_by_id(user_id, self._db, source_id)
            return chunk_fact(row) if row else []
        if source_type == "chat":
            row = await get_message_by_id(user_id, self._db, source_id)
            return chunk_chat_message(row) if row else []
        if source_type == "email":
            row = await get_email_digest_by_id(user_id, self._db, source_id)
            return chunk_email_digest(row) if row else []
        if source_type == "news":
            row = await get_news_item_by_id(user_id, self._db, source_id)
            return chunk_news_item(row) if row else []
        if source_type == "note":
            row = await get_note(user_id, self._db, source_id)
            return chunk_note(row) if row else []
        if source_type == "briefing":
            row = await get_briefing_by_id(user_id, self._db, source_id)
            return chunk_briefing(row) if row else []
        return []

    async def drain_once(
        self,
        *,
        user_id: UUID | None = None,
        batch_size: int = 25,
    ) -> int:
        if not self._db.is_configured or not self._embedder.available:
            return 0

        items = await fetch_pending_index_queue(self._db, user_id=user_id, limit=batch_size)
        if not items:
            return 0

        # Coalesce multiple queue items for the same (user_id, source_type, source_id)
        processed = 0
        seen_sources: set[tuple[str, str, str]] = set()
        for item in items:
            q_id = int(item["id"])
            u_id = UUID(str(item["user_id"]))
            s_type = str(item["source_type"])
            s_id = str(item["source_id"])
            op = str(item["op"])
            attempts = int(item.get("attempts") or 0)
            key = (str(u_id), s_type, s_id)

            if key in seen_sources and op == "upsert":
                await delete_index_queue_item(u_id, self._db, q_id)
                continue
            seen_sources.add(key)

            try:
                if op == "delete":
                    await delete_chunks_for_source(
                        u_id, self._db, source_type=s_type, source_id=s_id
                    )
                    await delete_index_queue_item(u_id, self._db, q_id)
                    processed += 1
                    continue

                drafts = await self._build_drafts(u_id, s_type, s_id)
                if not drafts:
                    await delete_chunks_for_source(
                        u_id, self._db, source_type=s_type, source_id=s_id
                    )
                    await delete_index_queue_item(u_id, self._db, q_id)
                    processed += 1
                    continue

                existing_hashes = await get_existing_chunk_hashes(
                    u_id, self._db, source_type=s_type, source_id=s_id
                )
                changed = [
                    d for d in drafts if existing_hashes.get(d.chunk_no) != d.content_hash
                ]

                if changed:
                    vectors = await self._embedder.embed_texts([d.content for d in changed])
                    if not vectors and not self._embedder.available:
                        break  # Not this item's fault. Leave the queue for when the model is back.
                    if len(vectors) != len(changed):
                        await bump_index_queue_attempt(u_id, self._db, q_id, attempts)
                        continue
                    for draft, vec in zip(changed, vectors, strict=True):
                        await upsert_memory_chunk(
                            u_id,
                            self._db,
                            source_type=draft.source_type,
                            source_id=draft.source_id,
                            chunk_no=draft.chunk_no,
                            content=draft.content,
                            content_hash=draft.content_hash,
                            importance=draft.importance,
                            embed_model="bge-small-en-v1.5",
                            embedding_str=format_pg_vector(vec),
                            occurred_at=draft.occurred_at,
                        )

                # Prune trailing chunks if a project shrank
                if len(existing_hashes) > len(drafts):
                    await delete_chunks_for_source(
                        u_id,
                        self._db,
                        source_type=s_type,
                        source_id=s_id,
                        min_chunk_no=len(drafts),
                    )

                await delete_index_queue_item(u_id, self._db, q_id)
                processed += 1
            except Exception as exc:
                logger.warning("Index item %s failed: %s", q_id, type(exc).__name__)
                await bump_index_queue_attempt(u_id, self._db, q_id, attempts)

        return processed
