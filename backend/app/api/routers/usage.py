"""LLM token & key-pool usage endpoint (LLM-08, P2-11)."""

from __future__ import annotations

from collections import defaultdict
from typing import Annotated

from fastapi import APIRouter, Depends

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.usage import get_usage_today
from app.state import ServicesDep

router = APIRouter(prefix="/v1", tags=["usage"])


@router.get("/usage")
async def read_usage_summary(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, object]:
    """Return today's token totals by tier/key and live key-pool health (labels only)."""
    is_owner = (
        bool(services.settings.owner_user_id)
        and str(user.user_id) == services.settings.owner_user_id
    )
    rows = await get_usage_today(
        user.user_id,
        services.db,
        include_all_users=is_owner,
    ) if services.db.is_configured else []

    total_in = 0
    total_out = 0
    total_cached = 0
    by_tier: dict[str, dict[str, int]] = defaultdict(
        lambda: {"calls": 0, "tokens_in": 0, "tokens_out": 0, "errors": 0}
    )
    by_key: dict[str, dict[str, int]] = defaultdict(
        lambda: {"calls": 0, "tokens_in": 0, "tokens_out": 0, "errors": 0}
    )

    for row in rows:
        t_in = int(row.get("tokens_in") or 0)
        t_out = int(row.get("tokens_out") or 0)
        t_cached = int(row.get("cached_tokens") or 0)
        tier = str(row.get("tier") or "unknown")
        key_lbl = str(row.get("key_label") or "unknown")
        is_err = str(row.get("status") or "") != "ok"

        total_in += t_in
        total_out += t_out
        total_cached += t_cached

        by_tier[tier]["calls"] += 1
        by_tier[tier]["tokens_in"] += t_in
        by_tier[tier]["tokens_out"] += t_out
        if is_err:
            by_tier[tier]["errors"] += 1

        by_key[key_lbl]["calls"] += 1
        by_key[key_lbl]["tokens_in"] += t_in
        by_key[key_lbl]["tokens_out"] += t_out
        if is_err:
            by_key[key_lbl]["errors"] += 1

    pool_snapshot = services.key_pool.snapshot_status()
    rpd_total = 0
    rpd_remaining = 0
    for slot in pool_snapshot:
        models = slot.get("models")
        if not isinstance(models, list):
            continue
        for m in models:
            if isinstance(m, dict) and m.get("rpd_limit") and m.get("rpd_remaining") is not None:
                rpd_total += int(m["rpd_limit"])
                rpd_remaining += int(m["rpd_remaining"])

    pool_remaining_pct = round((rpd_remaining / rpd_total) * 100, 1) if rpd_total > 0 else 100.0
    warning_80pct = pool_remaining_pct <= 20.0

    return {
        "today_tokens_in": total_in,
        "today_tokens_out": total_out,
        "today_cached_tokens": total_cached,
        "by_tier": dict(by_tier),
        "by_key": dict(by_key),
        "pool_remaining_pct": pool_remaining_pct,
        "warning_80pct": warning_80pct,
        "pool": pool_snapshot,
    }
