"""Web search endpoint backed by DuckDuckGo + safe_fetch evidence reader (SRCH-01..05)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.state import ServicesDep

router = APIRouter(prefix="/v1/search", tags=["search"])


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=300)
    max_results: int = Field(default=3, ge=1, le=3)


@router.post("")
async def search_web(
    body: SearchRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    return await services.search_service.search(
        user.user_id,
        body.query,
        groq=services.groq,
        max_results=body.max_results,
    )
