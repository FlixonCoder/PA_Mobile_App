"""Account data export and permanent data deletion endpoints (SET-05)."""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.account import delete_all_user_data, export_all_user_data
from app.errors import APIError
from app.state import ServicesDep

router = APIRouter(tags=["account"])

DELETE_CONFIRMATION_PHRASE = "DELETE ALL MY DATA"


class DeleteDataRequest(BaseModel):
    confirmation: str = Field(min_length=1, max_length=100)


class DeleteDataResponse(BaseModel):
    deleted: bool
    counts: dict[str, int]


@router.post("/v1/export")
async def export_user_data(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    """Export all user-owned Pilot data as JSON (excluding encrypted credentials)."""
    return await export_all_user_data(user.user_id, services.db)


@router.post("/v1/account/delete-data", response_model=DeleteDataResponse)
async def delete_user_data(
    body: DeleteDataRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> DeleteDataResponse:
    """Delete all user-owned data after verifying the exact typed confirmation phrase."""
    if body.confirmation.strip() != DELETE_CONFIRMATION_PHRASE:
        raise APIError(
            400,
            "CONFIRMATION_REQUIRED",
            f'Type "{DELETE_CONFIRMATION_PHRASE}" exactly to confirm permanent deletion.',
        )
    uid: UUID = user.user_id
    counts = await delete_all_user_data(uid, services.db)
    return DeleteDataResponse(deleted=True, counts=counts)
