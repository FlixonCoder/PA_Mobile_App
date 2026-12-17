"""Rolling conversation summary block compaction (MEM-01, Arch §7.4)."""

from __future__ import annotations

import logging
from uuid import UUID

from app.db.client import SupabaseRestClient
from app.db.repos.chat import get_or_create_conversation_state
from app.llm.budget import TokenEstimator
from app.llm.client import GroqClient

logger = logging.getLogger(__name__)

_SUMMARIZE_SYSTEM = (
    "Compress the prior summary and older conversation block into a concise, "
    "factual rolling memory summary (under 350 tokens). Keep key user decisions, "
    "context, open questions, and commitments. No fluff."
)


async def maybe_compact_summary(
    user_id: UUID,
    *,
    groq: GroqClient,
    db: SupabaseRestClient,
    estimator: TokenEstimator,
    threshold_tokens: int = 1500,
) -> bool:
    """Compact the oldest block of unsummarized messages when total exceeds threshold."""
    if not db.is_configured or not groq._pool.key_labels:
        return False

    unsummarized = await db.select(
        "messages",
        params={
            "user_id": f"eq.{user_id}",
            "in_summary": "eq.false",
            "status": "eq.complete",
            "order": "seq.asc",
            "limit": "60",
            "select": "id,seq,role,content",
        },
    )
    chat_rows = [r for r in unsummarized if r.get("role") in ("user", "assistant")]
    if len(chat_rows) < 8:
        return False

    total_tokens = sum(estimator.estimate_text(str(r.get("content") or "")) for r in chat_rows)
    if total_tokens <= threshold_tokens:
        return False

    # Compact the oldest half, leaving recent turns intact
    cutoff_idx = max(4, len(chat_rows) // 2)
    to_compact = chat_rows[:cutoff_idx]
    state = await get_or_create_conversation_state(user_id, db)
    prev_summary = str(state.get("rolling_summary") or "").strip()

    transcript = "\n".join(
        f"{str(r['role']).upper()}: {str(r['content']).strip()}" for r in to_compact
    )[:4000]
    prompt_user = (
        (f"Prior summary:\n{prev_summary}\n\n" if prev_summary else "")
        + f"Messages to fold in:\n{transcript}"
    )

    try:
        res = await groq.complete(
            tier="mid",
            messages=[
                {"role": "system", "content": _SUMMARIZE_SYSTEM},
                {"role": "user", "content": prompt_user},
            ],
            lane="background",
            purpose="rolling_summary",
            user_id=user_id,
            max_output=420,
            reasoning_effort="low",
        )
        new_summary = res.content.strip()[:1600]
    except Exception as exc:
        logger.warning("Rolling summary compaction skipped: %s", type(exc).__name__)
        return False

    max_seq = max(int(r["seq"]) for r in to_compact)
    await db.update(
        "conversation_state",
        params={"user_id": f"eq.{user_id}"},
        payload={
            "rolling_summary": new_summary,
            "summary_through_seq": max_seq,
        },
    )
    for r in to_compact:
        await db.update(
            "messages",
            params={"user_id": f"eq.{user_id}", "id": f"eq.{r['id']}"},
            payload={"in_summary": True},
        )
    return True
