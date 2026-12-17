"""Memory search and direct fact endpoints (MEM-03/04/05)."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.memory.facts import remember_fact_direct
from app.memory.retrieval import retrieve_memory
from app.state import ServicesDep

router = APIRouter(prefix="/v1/memory", tags=["memory"])


class MemorySearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=400)
    token_budget: int = Field(default=1000, ge=200, le=2000)


class RememberFactRequest(BaseModel):
    statement: str = Field(min_length=2, max_length=400)
    category: Literal[
        "preference",
        "person",
        "goal",
        "routine",
        "decision",
        "profile",
        "commitment",
        "other",
    ] = "other"
    importance: int = Field(default=4, ge=1, le=5)
    pinned: bool = True


@router.post("/search")
async def search_memory(
    body: MemorySearchRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    """Hybrid semantic + keyword memory search for the Memory screen."""
    snippets, candidates = await retrieve_memory(
        user.user_id,
        body.query,
        None,
        db=services.db,
        embedder=services.embedder,
        token_budget=body.token_budget,
    )
    return {
        "snippets": snippets,
        "items": [
            {
                "id": c.id,
                "source_type": c.source_type,
                "source_id": c.source_id,
                "content": c.content,
                "occurred_at": c.occurred_at,
                "score": round(c.final_score, 4),
            }
            for c in candidates
        ],
    }


@router.post("/facts")
async def add_fact(
    body: RememberFactRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    """Store a user-authored durable fact directly."""
    fact = await remember_fact_direct(
        user.user_id,
        body.statement,
        db=services.db,
        category=body.category,
        importance=body.importance,
        pinned=body.pinned,
    )
    return {"fact": fact}
