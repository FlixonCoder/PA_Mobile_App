"""Notification reminder action endpoints: snooze (+15m) and complete (NOT-03)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.planner import get_task, update_task
from app.db.repos.scheduler import upsert_reminder
from app.errors import APIError
from app.state import ServicesDep

router = APIRouter(prefix="/v1/reminders", tags=["reminders"])


class ReminderActionRequest(BaseModel):
    target_type: Literal["task", "event"]
    target_id: str = Field(min_length=1)
    action: Literal["snooze", "complete"]
    snooze_minutes: int = Field(default=15, ge=5, le=120)


@router.post("/action")
async def handle_reminder_action(
    body: ReminderActionRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    if not services.db.is_configured:
        return {"status": "ignored", "reason": "db_unconfigured"}

    if body.action == "snooze":
        fire_at = (datetime.now(UTC) + timedelta(minutes=body.snooze_minutes)).isoformat()
        await upsert_reminder(
            user.user_id,
            services.db,
            target_type=body.target_type,
            target_id=body.target_id,
            fire_at=fire_at,
        )
        return {"status": "snoozed", "fire_at": fire_at}

    if body.target_type != "task":
        raise APIError(400, "INVALID_ACTION", "Only task reminders can be marked complete")

    task = await get_task(user.user_id, services.db, body.target_id)
    if not task:
        raise APIError(404, "INVALID_ACTION", "Task not found")

    await update_task(
        user.user_id,
        services.db,
        body.target_id,
        {"status": "done", "completed_at": datetime.now(UTC).isoformat()},
    )
    return {"status": "completed", "target_id": body.target_id}
