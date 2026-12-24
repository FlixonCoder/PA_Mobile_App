"""Meal recognition and typed notes for the app (HLTH-02/03, NOTE-01). Nothing here writes health
data: the app shows the result, then saves what the user keeps."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.auth.jwt import AuthenticatedUser, get_current_user
from app.errors import APIError
from app.health.goals import daily_targets
from app.health.service import identify_foods
from app.notes.service import MAX_TRANSCRIPT, save_note
from app.state import ServicesDep

router = APIRouter(tags=["wellness"])
PHOTO_PATH = "/v1/health/photo"
APP_NOTE_PATH = "/v1/notes"
MAX_PHOTO = 1_500_000
User = Annotated[AuthenticatedUser, Depends(get_current_user)]


class MealText(BaseModel):
    text: str = Field(min_length=2, max_length=600)


class GoalStats(BaseModel):
    sex: str = Field(pattern="^(male|female)$")
    age: int = Field(ge=13, le=100)
    height_cm: float = Field(ge=100, le=250)
    weight_kg: float = Field(ge=25, le=300)
    activity: str = Field(default="light", pattern="^(sedentary|light|moderate|active)$")
    goal: str = Field(default="maintain", pattern="^(lose|maintain|gain)$")


@router.post("/v1/health/meal")
async def meal_from_text(body: MealText, user: User, services: ServicesDep) -> dict[str, Any]:
    services.rate_limiter.check_and_record(user.user_id)
    return {"items": await identify_foods(user.user_id, services.groq, text=body.text)}


@router.post(PHOTO_PATH)
async def meal_from_photo(request: Request, user: User, services: ServicesDep) -> dict[str, Any]:
    """The photo goes to the vision model and is then dropped. It is never stored or logged."""
    services.rate_limiter.check_and_record(user.user_id)
    image = bytearray()
    async for chunk in request.stream():
        if len(image) + len(chunk) > MAX_PHOTO:
            raise APIError(413, "PHOTO_LARGE", "That photo is too large.")
        image.extend(chunk)
    if not image.startswith(b"\xff\xd8\xff"):
        raise APIError(415, "PHOTO_FORMAT", "Send a JPEG photo.")
    return {"items": await identify_foods(user.user_id, services.groq, image=bytes(image))}


@router.post("/v1/health/targets")
async def suggested_targets(body: GoalStats, _user: User) -> dict[str, int]:
    return daily_targets(
        sex="male" if body.sex == "male" else "female",
        age=body.age,
        height_cm=body.height_cm,
        weight_kg=body.weight_kg,
        activity=body.activity,
        goal=body.goal,
    )


class NoteText(BaseModel):
    text: str = Field(min_length=2, max_length=MAX_TRANSCRIPT)


@router.post(APP_NOTE_PATH)
async def create_note(body: NoteText, user: User, services: ServicesDep) -> dict[str, Any]:
    services.rate_limiter.check_and_record(user.user_id)
    return await save_note(user.user_id, services.db, services.groq, body.text, source="manual")
