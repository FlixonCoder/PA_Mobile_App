"""News digest and source endpoints (NEWS-01..07)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.news import list_news_items, list_news_sources
from app.state import ServicesDep

router = APIRouter(prefix="/v1/news", tags=["news"])


@router.post("/refresh")
async def refresh_news(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    return await services.news_service.refresh_user(user.user_id)


@router.get("/items")
async def get_news_items(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
    topic: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=20),
) -> dict[str, Any]:
    if not services.db.is_configured:
        return {"items": []}
    rows = await list_news_items(user.user_id, services.db, topic=topic, limit=limit)
    return {"items": rows}


@router.get("/sources")
async def get_news_sources(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    if not services.db.is_configured:
        return {"sources": []}
    rows = await list_news_sources(user.user_id, services.db)
    return {"sources": rows}
