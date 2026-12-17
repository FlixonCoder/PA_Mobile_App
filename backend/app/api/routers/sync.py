"""Warm-up and catch-up sync endpoint (CHAT-04, P2-10, MAIL-02)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, status

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.gmail import get_gmail_account
from app.db.repos.news import list_news_sources
from app.state import ServicesDep

router = APIRouter(prefix="/v1/sync", tags=["sync"])

_GMAIL_STALE_AFTER = timedelta(hours=2)


def _is_gmail_sync_stale(last_sync_at: object) -> bool:
    if not last_sync_at:
        return True
    try:
        dt = datetime.fromisoformat(str(last_sync_at).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return datetime.now(UTC) - dt >= _GMAIL_STALE_AFTER
    except ValueError:
        return True


@router.post("/open", status_code=status.HTTP_202_ACCEPTED)
async def sync_on_open(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, object]:
    """Lightweight wake-up and catch-up hook called on app launch/foreground."""
    queued: list[str] = []
    if services.db.is_configured:
        services.spawn_background(services.index_worker.drain_once(user_id=user.user_id))
        queued.append("index_drain")

        try:
            acc = await get_gmail_account(user.user_id, services.db)
        except Exception:
            acc = None
        if (
            acc
            and acc.get("status") == "active"
            and _is_gmail_sync_stale(acc.get("last_sync_at"))
        ):
            services.spawn_background(services.gmail_sync.sync_user(user.user_id))
            queued.append("gmail_sync")

        try:
            news_sources = await list_news_sources(user.user_id, services.db, enabled_only=True)
        except Exception:
            news_sources = []
        if news_sources and any(
            _is_gmail_sync_stale(s.get("last_fetch_at")) for s in news_sources
        ):
            services.spawn_background(services.news_service.refresh_user(user.user_id))
            queued.append("news_refresh")

        services.spawn_background(services.tick_runner.catch_up_on_open(user.user_id))
        queued.append("catch_up")

    return {"status": "ok", "user_id": str(user.user_id), "queued": queued}
