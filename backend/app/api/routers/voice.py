"""Hands-free endpoints for the phone's listening service (VOICE, NOTE-02, MAIL-10)."""

from __future__ import annotations

import base64
import hmac
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, ValidationError

from app.api.routers.chat import read_audio
from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.gmail import get_gmail_account, list_unalerted_urgent, mark_alerted
from app.db.repos.planner import get_task
from app.db.repos.scheduler import get_user_profile
from app.errors import APIError
from app.notes.service import MAX_TRANSCRIPT, save_note
from app.state import AppServices, ServicesDep
from app.voice.service import DeviceState, handle_turn

logger = logging.getLogger(__name__)
router = APIRouter(tags=["voice"])
HANDS_FREE_PATH = "/v1/chat/hands-free"
TRANSCRIBE_PATH = "/v1/voice/transcribe"
NOTE_PATH = "/v1/voice/note"
VOICE_AUDIENCE = "tabs-hands-free"
SESSION_SECONDS = 30 * 86400
MAX_CLIP = 44 + 45 * 32000


def _voice_key(services: AppServices) -> bytes:
    # Domain-separated signing key. A voice token cannot authenticate normal API calls.
    cfg = services.settings
    source = cfg.token_enc_key or cfg.supabase_service_role_key or cfg.supabase_jwt_secret
    if not source:
        raise APIError(503, "VOICE_DISABLED", "Voice sessions are unavailable.")
    return hmac.digest(source.get_secret_value().encode(), b"tabs/hands-free/v2", "sha256")


@router.post("/v1/chat/voice-session")
async def voice_session(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, Any]:
    services.rate_limiter.check_and_record(user.user_id)
    now = int(time.time())
    token = jwt.encode(
        {"aud": VOICE_AUDIENCE, "sub": str(user.user_id), "iat": now, "exp": now + SESSION_SECONDS},
        _voice_key(services),
        algorithm="HS256",
    )
    return {"token": token, "expires_at": now + SESSION_SECONDS}


async def voice_user(request: Request, services: ServicesDep) -> UUID:
    """Accept only a voice token that was issued after the last "sign out everywhere"."""
    invalid = APIError(401, "VOICE_SESSION", "Enable hands-free again.")
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer "):
        raise invalid
    try:
        claims = jwt.decode(
            auth[7:],
            _voice_key(services),
            algorithms=["HS256"],
            audience=VOICE_AUDIENCE,
            options={"require": ["exp", "aud", "sub", "iat"]},
        )
        user_id = UUID(claims["sub"])
        issued = int(claims["iat"])
    except (jwt.InvalidTokenError, ValueError, TypeError, AttributeError):
        raise invalid from None
    profile = await get_user_profile(user_id, services.db)
    settings = (profile or {}).get("settings") or {}
    try:
        revoked = int(settings.get("voice_revoked_at") or 0)
    except (TypeError, ValueError):
        revoked = 0
    if issued <= revoked:
        raise invalid
    services.rate_limiter.check_and_record(user_id)
    return user_id


VoiceUser = Annotated[UUID, Depends(voice_user)]


def _device_state(request: Request) -> DeviceState:
    raw = request.headers.get("x-tabs-state", "")
    if not raw or len(raw) > 4000:
        return DeviceState()
    try:
        return DeviceState.model_validate_json(base64.b64decode(raw, validate=True))
    except (ValueError, ValidationError):
        return DeviceState()  # Unreadable state means locked.


@router.post(HANDS_FREE_PATH)
async def hands_free(request: Request, user_id: VoiceUser, services: ServicesDep) -> dict[str, Any]:
    device = _device_state(request)
    audio, extension = await read_audio(request, MAX_CLIP)
    if extension != "wav":
        raise APIError(415, "VOICE_FORMAT", "Expected a WAV recording.")
    text = await services.groq.transcribe(
        user_id, audio, extension, hint=device.sure or not device.wake
    )
    # The app shows what was heard, so a misheard request is easy to spot.
    return {**await handle_turn(services, user_id, text, device), "heard": text[:400]}


@router.post(TRANSCRIBE_PATH)
async def transcribe_piece(
    request: Request, user_id: VoiceUser, services: ServicesDep
) -> dict[str, str]:
    """One piece of a long note. The phone joins the pieces and sends the text to save."""
    audio, extension = await read_audio(request, MAX_CLIP)
    return {"text": await services.groq.transcribe(user_id, audio, extension)}


class NoteBody(BaseModel):
    text: str = Field(min_length=2, max_length=MAX_TRANSCRIPT)


@router.post(NOTE_PATH)
async def voice_note(body: NoteBody, user_id: VoiceUser, services: ServicesDep) -> dict[str, Any]:
    note = await save_note(user_id, services.db, services.groq, body.text)
    actions = len(note.get("actions") or [])
    extra = f" I noted {actions} thing{'s' if actions != 1 else ''} to do." if actions else ""
    # The title may be private, but the speaker just said it.
    return {
        "answer": f"Saved as {note['title']}.{extra}",
        "note_id": note.get("id"),
        "listen": False,
        "changed": True,
    }


@router.post("/v1/voice/mail-check")
async def mail_check(user_id: VoiceUser, services: ServicesDep) -> dict[str, Any]:
    """Three times a day the phone asks for a fresh check and shows anything urgent itself."""
    account = await get_gmail_account(user_id, services.db)
    status = str((account or {}).get("status") or "not_connected")
    if account and status == "active" and _older_than(account.get("last_sync_at"), 45):
        try:
            await services.gmail_sync.sync_user(user_id)
        except APIError as exc:
            status = "needs_reauth" if exc.code == "GMAIL_REAUTH_REQUIRED" else "error"
        except Exception:
            # Urgent mail that is already stored still gets shown below.
            logger.exception("Mail check failed")
            status = "error"
    rows = await list_unalerted_urgent(user_id, services.db)
    return {
        "status": status,
        "alerts": [
            {
                "id": str(r["id"]),
                "title": str(r.get("from_name") or r.get("from_addr") or "Email")[:80],
                "body": str(r.get("urgent_reason") or r.get("summary") or "")[:240],
            }
            for r in rows
        ],
    }


class DoneBody(BaseModel):
    task_id: UUID


@router.post("/v1/voice/done")
async def task_done(body: DoneBody, user_id: VoiceUser, services: ServicesDep) -> dict[str, bool]:
    """The Done button on a reminder. Audited like any other change, and it can be undone."""
    task = await get_task(user_id, services.db, str(body.task_id))
    if not task or task.get("deleted_at"):
        raise APIError(404, "NOT_FOUND", "Task not found")
    if task.get("status") != "done":
        await services.executor.apply_write_tool(
            user_id, tool="complete_task", args={"task_id": str(body.task_id)}, actor="user"
        )
    return {"ok": True}


class SeenBody(BaseModel):
    ids: list[UUID] = Field(max_length=20)


@router.post("/v1/voice/mail-seen")
async def mail_seen(body: SeenBody, user_id: VoiceUser, services: ServicesDep) -> dict[str, bool]:
    """Called only after the notification is on screen, so a failed alert is tried again."""
    await mark_alerted(user_id, services.db, [str(i) for i in body.ids])
    return {"ok": True}


def _older_than(value: object, minutes: int) -> bool:
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return True
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return datetime.now(UTC) - when > timedelta(minutes=minutes)
