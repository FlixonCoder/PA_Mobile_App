"""Internal cron/trigger endpoints secured by x-tick-secret (Arch §11, §13)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.jwt import verify_tick_secret
from app.scheduler.runner import TickKind
from app.state import ServicesDep

router = APIRouter(
    prefix="/internal",
    tags=["internal"],
    dependencies=[Depends(verify_tick_secret)],
)


class TickRequest(BaseModel):
    kind: TickKind
    slot: str | None = None
    retry: bool = False


@router.post("/index/drain")
async def drain_index_queue(services: ServicesDep) -> dict[str, int]:
    """Drain pending index_queue entries and unload idle embedding model if needed."""
    processed = await services.index_worker.drain_once(batch_size=50)
    return {"processed": processed}


@router.post("/tick")
async def run_scheduled_tick(
    services: ServicesDep,
    body: TickRequest | None = None,
) -> dict[str, Any]:
    """Run an idempotent scheduled tick. A ping without a body runs whichever one is due."""
    if body is None:
        kind = services.tick_runner.due_kind()
        if kind is None:
            return {"status": "idle"}
        return await services.tick_runner.handle_tick(kind)
    return await services.tick_runner.handle_tick(body.kind, slot=body.slot)
