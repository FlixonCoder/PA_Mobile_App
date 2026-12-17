"""Hybrid RAG retrieval: gating, query building, filters, RRF re-scoring & packing (MEM-05)."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient
from app.db.repos.memory import call_fts_only_search, call_hybrid_search
from app.db.repos.planner import get_project, get_project_blocks
from app.memory.embed import LocalEmbedder, format_pg_vector

_PRONOUN_RE = re.compile(r"\b(it|that|this|they|them|those|he|she|there)\b", re.IGNORECASE)

# Half-lives in days (Arch §7.3); None = unlimited
HALF_LIFE_DAYS: dict[str, float | None] = {
    "chat": 30.0,
    "email": 14.0,
    "news": 7.0,
    "task": 60.0,
    "event": 60.0,
    "project": 365.0,
    "note": 365.0,
    "fact": None,
    "briefing": 14.0,
}


@dataclass
class RetrievalCandidate:
    id: str
    source_type: str
    source_id: str
    content: str
    importance: float
    occurred_at: str
    rrf_score: float
    final_score: float = 0.0


def build_retrieval_query(current_msg: str, prev_user_msg: str | None = None) -> str:
    """Concatenate previous user message if current query is short or elliptical (Arch §7.3)."""
    clean = current_msg.strip()
    if not prev_user_msg:
        return clean
    words = clean.split()
    if len(words) < 12 or _PRONOUN_RE.search(clean):
        return f"{prev_user_msg.strip()} {clean}".strip()
    return clean


def parse_query_filters(
    query: str,
    *,
    now: datetime | None = None,
) -> tuple[list[str] | None, str | None]:
    """Extract optional source_types and since timestamp from natural-language hints."""
    ref = now or datetime.now(UTC)
    low = query.lower()

    source_types: list[str] | None = None
    if re.search(r"\b(mail|email|inbox|gmail)\b", low):
        source_types = ["email"]
    elif re.search(r"\b(news|headline|article)\b", low):
        source_types = ["news"]
    elif re.search(r"\b(project|note|notes|doc)\b", low):
        source_types = ["project", "note", "fact", "chat"]
    elif re.search(r"\b(task|tasks|commitment|todo|calendar|event|meeting)\b", low):
        source_types = ["task", "event", "fact", "chat"]

    since: str | None = None
    if "yesterday" in low:
        since = (ref - timedelta(days=2)).isoformat()
    elif "last week" in low or "past week" in low:
        since = (ref - timedelta(days=8)).isoformat()
    elif "this month" in low or "last month" in low:
        since = (ref - timedelta(days=35)).isoformat()

    return source_types, since


def recency_multiplier(source_type: str, occurred_at: str, now: datetime) -> float:
    half_life = HALF_LIFE_DAYS.get(source_type, 60.0)
    if half_life is None or not occurred_at:
        return 1.0
    try:
        dt = datetime.fromisoformat(occurred_at.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        age_days = max(0.0, (now - dt).total_seconds() / 86400.0)
        return math.pow(0.5, age_days / half_life)
    except ValueError:
        return 1.0


def _jaccard(a: str, b: str) -> float:
    sa = set(re.findall(r"[a-z0-9]+", a.lower()))
    sb = set(re.findall(r"[a-z0-9]+", b.lower()))
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def rescore_and_pack(
    raw_rows: list[dict[str, Any]],
    *,
    token_budget: int = 1000,
    per_source_cap: int = 3,
    now: datetime | None = None,
) -> tuple[list[str], list[RetrievalCandidate]]:
    """Re-score RRF results by importance + recency, enforce diversity & Jaccard dedup, pack."""
    ref = now or datetime.now(UTC)
    scored: list[RetrievalCandidate] = []
    for r in raw_rows:
        s_type = str(r.get("source_type") or "chat")
        occ = str(r.get("occurred_at") or "")
        imp = float(r.get("importance") or 3.0)
        rrf = float(r.get("score") or 0.0)
        final = rrf * (0.6 + 0.4 * (imp / 5.0)) * recency_multiplier(s_type, occ, ref)
        scored.append(
            RetrievalCandidate(
                id=str(r.get("id") or ""),
                source_type=s_type,
                source_id=str(r.get("source_id") or ""),
                content=str(r.get("content") or "").strip(),
                importance=imp,
                occurred_at=occ,
                rrf_score=rrf,
                final_score=final,
            )
        )

    scored.sort(key=lambda c: c.final_score, reverse=True)

    counts: dict[str, int] = {}
    selected: list[RetrievalCandidate] = []
    snippets: list[str] = []
    used_chars = 0
    max_chars = int(token_budget * 3.5)

    for cand in scored:
        if not cand.content:
            continue
        if counts.get(cand.source_type, 0) >= per_source_cap:
            continue
        if any(_jaccard(cand.content, prev.content) > 0.8 for prev in selected):
            continue

        date_tag = cand.occurred_at[:10] if cand.occurred_at else "undated"
        formatted = f"[{cand.source_type} · {date_tag}] {cand.content}"
        if used_chars + len(formatted) > max_chars and snippets:
            break
        if len(formatted) > max_chars:
            formatted = formatted[: max_chars - 3] + "..."

        snippets.append(formatted)
        selected.append(cand)
        counts[cand.source_type] = counts.get(cand.source_type, 0) + 1
        used_chars += len(formatted) + 1

    return snippets, selected


async def retrieve_memory(
    user_id: UUID,
    query: str,
    prev_user_msg: str | None,
    *,
    db: SupabaseRestClient,
    embedder: LocalEmbedder,
    token_budget: int = 1000,
    pinned_project_id: UUID | None = None,
) -> tuple[list[str], list[RetrievalCandidate]]:
    """Run hybrid search (with FTS fallback) and optionally prepend pinned project context."""
    pinned_snippets: list[str] = []
    budget_left = token_budget

    if pinned_project_id is not None:
        proj = await get_project(user_id, db, str(pinned_project_id))
        if proj:
            blocks = await get_project_blocks(user_id, db, str(pinned_project_id), limit=20)
            block_lines = [
                str((b.get("content") or {}).get("text") or "").strip()
                for b in blocks
                if str((b.get("content") or {}).get("text") or "").strip()
            ]
            summary_block = (
                f"[pinned project · {proj.get('title', 'Untitled')} · "
                f"status={proj.get('status')}, P{proj.get('priority', 3)}]\n"
                + "\n".join(block_lines[:12])
            )[:1400]
            pinned_snippets.append(summary_block)
            budget_left = max(300, token_budget - int(len(summary_block) / 3.5))

    effective_query = build_retrieval_query(query, prev_user_msg)
    source_types, since = parse_query_filters(effective_query)

    q_vec = await embedder.embed_query(effective_query) if embedder.available else None
    if q_vec is not None:
        rows = await call_hybrid_search(
            user_id,
            db,
            query_text=effective_query,
            query_embedding_str=format_pg_vector(q_vec),
            match_count=20,
            source_types=source_types,
            since=since,
        )
    else:
        rows = await call_fts_only_search(
            user_id,
            db,
            query_text=effective_query,
            match_count=20,
            source_types=source_types,
            since=since,
        )

    snippets, candidates = rescore_and_pack(rows, token_budget=budget_left)
    return [*pinned_snippets, *snippets], candidates
