"""Health check endpoint (Arch §13, CHAT-04)."""

from __future__ import annotations

from fastapi import APIRouter

from app import __version__

router = APIRouter(tags=["health"])


@router.get("/health")
async def health_check() -> dict[str, str]:
    """Liveness and cold-start wake probe."""
    return {"status": "ok", "version": __version__}
