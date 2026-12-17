"""Action confirmation, rejection, and undo endpoints (CHAT-06/07, HARD-04)."""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.state import ServicesDep

router = APIRouter(prefix="/v1/actions", tags=["actions"])


class ConfirmActionRequest(BaseModel):
    args: dict[str, Any] | None = None


@router.post("/{action_id}/confirm")
async def confirm_action(
    action_id: UUID,
    body: ConfirmActionRequest | None,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    """Re-validate args and ownership, apply proposed write, and log audit entry."""
    return await services.executor.confirm_action(
        user.user_id,
        str(action_id),
        edited_args=body.args if body is not None else None,
    )


@router.post("/{action_id}/reject")
async def reject_action(
    action_id: UUID,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    """Reject a proposed action without writing domain state."""
    return await services.executor.reject_action(user.user_id, str(action_id))


@router.post("/{action_id}/undo")
async def undo_action(
    action_id: UUID,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    """Restore prior state using audit_log before-snapshot."""
    return await services.executor.undo_action(user.user_id, str(action_id))
