"""Gmail integration endpoints: status, manual sync, and digests list (MAIL-01..09)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.gmail import get_gmail_account, list_email_digests
from app.state import ServicesDep

router = APIRouter(prefix="/v1/gmail", tags=["gmail"])


@router.get("/status")
async def gmail_status(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    if not services.db.is_configured:
        return {"connected": False, "status": "not_connected"}
    acc = await get_gmail_account(user.user_id, services.db)
    if not acc:
        return {"connected": False, "status": "not_connected"}
    return {
        "connected": True,
        "email": acc.get("email"),
        "status": acc.get("status"),
        "scopes": acc.get("scopes") or [],
        "last_sync_at": acc.get("last_sync_at"),
        "last_error": acc.get("last_error"),
    }


@router.post("/sync")
async def trigger_gmail_sync(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    return await services.gmail_sync.sync_user(user.user_id)


@router.get("/digests")
async def get_gmail_digests(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
    importance: str | None = Query(default=None),
    sender: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=20),
) -> dict[str, Any]:
    if not services.db.is_configured:
        return {"digests": []}
    rows = await list_email_digests(
        user.user_id,
        services.db,
        importance=importance,
        sender_query=sender,
        limit=limit,
    )
    return {"digests": rows}
