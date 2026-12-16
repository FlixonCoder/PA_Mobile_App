"""Protected identity check endpoint for Phase 0 auth verification (P0-3)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.auth.jwt import AuthenticatedUser, get_current_user

router = APIRouter(prefix="/v1", tags=["auth"])


@router.get("/me")
async def read_current_user(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
) -> dict[str, str]:
    """Return verified user_id and role for the presented Supabase JWT."""
    return {"user_id": str(user.user_id), "role": user.role}
