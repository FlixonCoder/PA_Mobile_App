"""LLM usage logging and aggregation repository (user_id required first arg, RULES.md)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def log_llm_usage(
    user_id: UUID | None,
    db: SupabaseRestClient,
    *,
    purpose: str,
    lane: str,
    tier: str,
    model: str,
    key_label: str,
    tokens_in: int | None,
    tokens_out: int | None,
    cached_tokens: int | None,
    latency_ms: int,
    status: str,
    error_code: str | None = None,
) -> None:
    await db.insert(
        "llm_usage",
        {
            "user_id": str(user_id) if user_id is not None else None,
            "purpose": purpose,
            "lane": lane,
            "tier": tier,
            "model": model,
            "key_label": key_label,
            "tokens_in": tokens_in,
            "tokens_out": tokens_out,
            "cached_tokens": cached_tokens,
            "latency_ms": latency_ms,
            "status": status,
            "error_code": error_code,
        },
    )


async def get_usage_today(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    include_all_users: bool = False,
) -> list[dict[str, Any]]:
    start_of_day = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    params: dict[str, str] = {
        "ts": f"gte.{start_of_day}",
        "select": (
            "ts,user_id,purpose,lane,tier,model,key_label,"
            "tokens_in,tokens_out,cached_tokens,latency_ms,status,error_code"
        ),
        "order": "ts.desc",
        "limit": "2000",
    }
    if not include_all_users:
        params["user_id"] = f"eq.{user_id}"
    return await db.select("llm_usage", params=params)


async def get_user_daily_tokens(user_id: UUID, db: SupabaseRestClient) -> int:
    """Tokens used today (UTC) by one user. Cached input is free, so it isn't counted."""
    rows = await get_usage_today(user_id, db, include_all_users=False)
    total = 0
    for row in rows:
        fresh = int(row.get("tokens_in") or 0) - int(row.get("cached_tokens") or 0)
        total += max(0, fresh) + int(row.get("tokens_out") or 0)
    return total
