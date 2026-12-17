"""On-demand briefing generation and history endpoints (BRF-01..05)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.briefings.generator import BriefingKind
from app.db.repos.scheduler import list_briefings
from app.state import ServicesDep

router = APIRouter(prefix="/v1/briefing", tags=["briefing"])


class GenerateBriefingRequest(BaseModel):
    kind: BriefingKind = "morning"
    force: bool = False


@router.post("/generate")
async def generate_briefing(
    body: GenerateBriefingRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    return await services.briefing_generator.generate(
        user.user_id,
        body.kind,
        send_push=False,
        force=body.force,
    )


@router.get("/recent")
async def get_recent_briefings(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
    limit: int = Query(default=10, ge=1, le=20),
) -> dict[str, Any]:
    if not services.db.is_configured:
        return {"briefings": []}
    rows = await list_briefings(user.user_id, services.db, limit=limit)
    return {"briefings": rows}
