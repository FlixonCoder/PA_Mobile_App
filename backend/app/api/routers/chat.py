"""Chat SSE streaming, idempotency, stop, and persona switching endpoints (CHAT-02/03, PERS-02)."""

from __future__ import annotations

import asyncio
import hmac
import json
import struct
import time
from collections.abc import AsyncIterator, Mapping
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.agents.agenda import daily_answer
from app.agents.personas import PERSONA_LABELS, PERSONA_PROMPTS, PersonaName
from app.agents.prompts import (
    CORE_SYSTEM_PROMPT,
    build_calendar_reference,
    sanitize_assistant_output,
)
from app.auth.jwt import AuthenticatedUser, get_current_user
from app.db.repos.chat import (
    create_assistant_message,
    get_next_assistant_reply,
    get_or_create_conversation_state,
    get_recent_messages,
    insert_system_event,
    insert_user_message_idempotent,
    set_active_persona,
    update_assistant_message,
)
from app.db.repos.memory import get_pinned_facts
from app.db.repos.scheduler import get_user_profile
from app.db.repos.usage import get_user_daily_tokens
from app.errors import APIError
from app.llm.budget import pack_context
from app.llm.registry import TierName
from app.memory.facts import (
    TurnCandidate,
    extract_and_store_facts,
    forget_matching_facts,
    remember_fact_direct,
)
from app.memory.packer import UntrustedItem, build_user_context_block
from app.memory.retrieval import retrieve_memory
from app.memory.summarizer import maybe_compact_summary
from app.state import ServicesDep

router = APIRouter(prefix="/v1/chat", tags=["chat"])
VOICE_PATH = "/v1/chat/transcribe"
HANDS_FREE_PATH = "/v1/chat/hands-free"
VOICE_AUDIENCE = "tabs-hands-free"
MAX_VOICE_BYTES = 2 * 1024 * 1024


@router.post("/transcribe")
async def transcribe_voice(
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, str]:
    """CHAT-14. A transcript is an editable draft and cannot trigger any tools."""
    services.rate_limiter.check_and_record(user.user_id)
    audio, extension = await _read_audio(request, MAX_VOICE_BYTES)
    return {"text": await services.groq.transcribe(user.user_id, audio, extension)}


async def _read_audio(request: Request, limit: int) -> tuple[bytes, str]:
    mime = request.headers.get("content-type", "").split(";")[0].strip().lower()
    extension = {
        "audio/mp4": "m4a",
        "audio/m4a": "m4a",
        "audio/webm": "webm",
        "audio/wav": "wav",
    }.get(mime)
    if not extension:
        raise APIError(415, "VOICE_FORMAT", "Record a WAV, M4A or WebM clip.")
    audio = bytearray()
    async for chunk in request.stream():
        if len(audio) + len(chunk) > limit:
            raise APIError(413, "VOICE_LONG", "Try a shorter recording.")
        audio.extend(chunk)
    if extension == "wav":
        # Android sends canonical 16 kHz mono PCM. Reject compressed or truncated data.
        valid = (
            8044 <= len(audio) <= 44 + 45 * 32000
            and len(audio) % 2 == 0
            and audio[:44]
            == struct.pack(
                "<4sI8sIHHIIHH4sI",
                b"RIFF",
                len(audio) - 8,
                b"WAVEfmt ",
                16,
                1,
                1,
                16000,
                32000,
                2,
                16,
                b"data",
                len(audio) - 44,
            )
        )
    elif extension == "webm":
        valid = audio.startswith(b"\x1a\x45\xdf\xa3")
    else:
        valid = audio[4:8] == b"ftyp"
    if not valid or len(audio) < 12:
        raise APIError(422, "VOICE_INVALID", "No usable audio. Try recording again.")
    return bytes(audio), extension


def _voice_key(services: ServicesDep) -> bytes:
    # Domain-separated signing key. A voice token cannot authenticate normal API calls.
    cfg = services.settings
    source = cfg.token_enc_key or cfg.supabase_service_role_key or cfg.supabase_jwt_secret
    if not source:
        raise APIError(503, "VOICE_DISABLED", "Voice sessions are unavailable.")
    return hmac.digest(source.get_secret_value().encode(), b"tabs/hands-free/v1", "sha256")


@router.post("/voice-session")
async def voice_session(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, str]:
    services.rate_limiter.check_and_record(user.user_id)
    token = jwt.encode(
        {"aud": VOICE_AUDIENCE, "sub": str(user.user_id), "exp": int(time.time()) + 86400},
        _voice_key(services),
        algorithm="HS256",
    )
    return {"token": token}


@router.post("/hands-free")
async def hands_free(request: Request, services: ServicesDep) -> dict[str, str]:
    """One spoken question. Never pass account data or tools to this conversation."""
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer "):
        raise APIError(401, "VOICE_SESSION", "Enable hands-free again.")
    try:
        claims = jwt.decode(
            auth[7:],
            _voice_key(services),
            algorithms=["HS256"],
            audience=VOICE_AUDIENCE,
            options={"require": ["exp", "aud", "sub"]},
        )
        user_id = UUID(claims["sub"])
    except (jwt.InvalidTokenError, ValueError, TypeError, AttributeError):
        raise APIError(401, "VOICE_SESSION", "Enable hands-free again.") from None
    services.rate_limiter.check_and_record(user_id)
    audio, extension = await _read_audio(request, 44 + 16 * 32000)
    if extension != "wav":
        raise APIError(415, "VOICE_FORMAT", "Expected a WAV recording.")
    question = await services.groq.transcribe(user_id, audio, extension)
    if question.strip(" .!?").casefold() in {"stop", "cancel", "never mind", "nevermind"}:
        return {"answer": ""}
    response = await services.groq.complete(
        tier="fast",
        user_id=user_id,
        purpose="chat",
        max_output=120,
        messages=[
            {
                "role": "system",
                "content": (
                    "You are Tabs, a calm and quick-witted spoken assistant on a shared speaker. "
                    "Answer the single question directly in one or two short natural sentences. "
                    "No markdown or links. You have no account, memory, device, live data "
                    "or tools. For personal information or actions, ask the speaker to open Tabs "
                    "after unlocking. Never claim to have accessed data or performed an action. "
                    "If speech was unclear, ask them to repeat it."
                ),
            },
            {"role": "user", "content": question},
        ],
    )
    answer = sanitize_assistant_output(response.content).strip()
    return {"answer": answer[:650] or "Could you repeat that?"}


class SendMessageRequest(BaseModel):
    client_msg_id: UUID
    content: str = Field(min_length=1, max_length=4000)
    persona: PersonaName | None = None
    pinned_project_id: UUID | None = None


class SetPersonaRequest(BaseModel):
    persona: PersonaName


def _sse(event: str, data: Mapping[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=True)}\n\n"


@router.post("/messages")
async def send_chat_message(
    body: SendMessageRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> StreamingResponse:
    """Persist user turn idempotently and stream assistant reply via SSE."""
    clean_text = body.content.strip()
    if not clean_text:
        raise APIError(400, "INVALID_INPUT", "Message content cannot be empty")

    services.rate_limiter.check_and_record(user.user_id)

    async def event_stream() -> AsyncIterator[str]:
        user_lock = services.get_user_lock(user.user_id)
        async with user_lock:
            state = await get_or_create_conversation_state(user.user_id, services.db)
            raw_active = str(state.get("active_persona") or "assistant")
            active_persona: PersonaName
            if raw_active == "mentor":
                active_persona = "mentor"
            elif raw_active == "critic":
                active_persona = "critic"
            elif raw_active == "motivator":
                active_persona = "motivator"
            else:
                active_persona = "assistant"
            requested_persona: PersonaName = body.persona or active_persona

            created, user_row = await insert_user_message_idempotent(
                user.user_id,
                services.db,
                client_msg_id=body.client_msg_id,
                content=clean_text,
                persona=requested_persona,
            )

            # Idempotent retry recovery: if already answered, replay stored reply
            if not created:
                if user_row.get("content") != clean_text:
                    yield _sse("error", {
                        "code": "MESSAGE_CONFLICT",
                        "message": "This message ID has already been used.",
                    })
                    return
                existing_reply = await get_next_assistant_reply(
                    user.user_id, services.db, after_seq=int(user_row["seq"])
                )
                if existing_reply and existing_reply.get("status") != "complete":
                    # An interrupted tool call may already have changed the planner.
                    yield _sse("error", {
                        "code": "TURN_INTERRUPTED",
                        "message": "Check the last reply and your planner before trying again.",
                    })
                    return
                if existing_reply is not None and existing_reply.get("status") == "complete":
                    yield _sse(
                        "meta",
                        {
                            "message_id": existing_reply["id"],
                            "persona": existing_reply.get("persona") or requested_persona,
                            "tier": existing_reply.get("tier") or "fast",
                            "model": existing_reply.get("model") or "",
                            "degraded": False,
                            "replayed": True,
                        },
                    )
                    reply_text = str(existing_reply.get("content") or "")
                    if reply_text:
                        yield _sse("token", {"text": reply_text})
                    yield _sse(
                        "done",
                        {
                            "message_id": existing_reply["id"],
                            "tokens_in": existing_reply.get("tokens_in"),
                            "tokens_out": existing_reply.get("tokens_out"),
                            "cached_tokens": existing_reply.get("cached_tokens"),
                        },
                    )
                    return

            plan = await services.router.route(
                clean_text,
                active_persona=requested_persona,
                user_id=user.user_id,
            )

            # Direct slash commands without burning LLM tokens
            if plan.handler == "slash":
                try:
                    reply_text, new_persona = await _handle_slash_command(
                        user.user_id,
                        services,
                        cmd=plan.slash_command or "",
                        args=plan.slash_args,
                        current_persona=requested_persona,
                        source_message_id=str(user_row.get("id")),
                    )
                except APIError as exc:
                    yield _sse("error", exc.to_payload()["error"])
                    return
                reply_text = sanitize_assistant_output(reply_text)
                assistant_row = await create_assistant_message(
                    user.user_id,
                    services.db,
                    persona=new_persona,
                    tier="fast",
                    model="slash-local",
                )
                await update_assistant_message(
                    user.user_id,
                    services.db,
                    assistant_row["id"],
                    content=reply_text,
                    status="complete",
                    tokens_in=0,
                    tokens_out=0,
                    cached_tokens=0,
                )
                yield _sse(
                    "meta",
                    {
                        "message_id": assistant_row["id"],
                        "persona": new_persona,
                        "tier": "fast",
                        "model": "slash-local",
                        "degraded": False,
                    },
                )
                yield _sse("token", {"text": reply_text})
                yield _sse(
                    "done",
                    {
                        "message_id": assistant_row["id"],
                        "tokens_in": 0,
                        "tokens_out": 0,
                        "cached_tokens": 0,
                    },
                )
                return

            quota = services.settings.daily_user_token_quota
            effective_tier: TierName = plan.tier
            quota_degraded = False
            if quota > 0:
                used_today = await get_user_daily_tokens(user.user_id, services.db)
                if used_today >= quota:
                    tomorrow = (datetime.now(UTC) + timedelta(days=1)).replace(
                        hour=0, minute=0, second=0, microsecond=0
                    )
                    yield _sse(
                        "error",
                        {
                            "code": "DAILY_QUOTA_EXCEEDED",
                            "message": (
                                f"Daily AI token quota reached ({used_today:,}/{quota:,} tokens). "
                                f"Resets at {tomorrow.strftime('%Y-%m-%d %H:%M UTC')}. "
                                "Tasks, calendar, and projects remain available."
                            ),
                        },
                    )
                    return
                if used_today >= int(quota * 0.8) and plan.tier != "fast":
                    effective_tier = "fast"
                    quota_degraded = True

            tier_cfg = services.registry.get_tier(effective_tier)
            recent_rows, pinned_rows = await asyncio.gather(
                get_recent_messages(user.user_id, services.db, limit=20),
                get_pinned_facts(user.user_id, services.db, limit=10),
            )
            history_msgs = [
                {"role": str(r["role"]), "content": str(r["content"])}
                for r in recent_rows
                if r.get("role") in ("user", "assistant")
                and str(r.get("id")) != str(user_row.get("id"))
                and str(r.get("content") or "").strip()
            ]
            prev_user_msg = next(
                (m["content"] for m in reversed(history_msgs) if m["role"] == "user"),
                None,
            )

            pinned_facts = [str(r["statement"]) for r in pinned_rows if r.get("statement")]

            retrieved_snippets: list[str] = []
            if plan.needs_retrieval or body.pinned_project_id is not None:
                try:
                    retrieved_snippets, _ = await retrieve_memory(
                        user.user_id,
                        plan.cleaned_content,
                        prev_user_msg,
                        db=services.db,
                        embedder=services.embedder,
                        token_budget=1000,
                        pinned_project_id=body.pinned_project_id,
                    )
                except Exception:
                    retrieved_snippets = []

            trusted_snippets: list[str] = []
            untrusted_items: list[UntrustedItem] = []
            for idx, snip in enumerate(retrieved_snippets):
                if snip.startswith("[email "):
                    untrusted_items.append(
                        UntrustedItem(
                            source="email",
                            label=f"email_digest_{idx}",
                            payload={"digest": snip},
                        )
                    )
                elif snip.startswith("[news "):
                    untrusted_items.append(
                        UntrustedItem(
                            source="news",
                            label=f"news_digest_{idx}",
                            payload={"digest": snip},
                        )
                    )
                else:
                    trusted_snippets.append(snip)

            user_tz = "Asia/Kolkata"
            try:
                profile = await get_user_profile(user.user_id, services.db)
                if profile and profile.get("timezone"):
                    user_tz = str(profile["timezone"])
            except Exception:
                user_tz = "Asia/Kolkata"

            now_utc = datetime.now(UTC)
            calendar_ref = build_calendar_reference(user_tz, now_utc=now_utc)
            wrapped_user_msg, tainted = build_user_context_block(
                now_iso=now_utc.strftime("%Y-%m-%d %H:%M UTC"),
                timezone=user_tz,
                retrieved_snippets=trusted_snippets,
                live_data=calendar_ref,
                untrusted_items=untrusted_items,
                user_message=plan.cleaned_content,
            )

            packed_messages, _est_in = pack_context(
                core_prompt=CORE_SYSTEM_PROMPT,
                persona_prompt=PERSONA_PROMPTS[plan.effective_persona],
                pinned_facts=pinned_facts,
                rolling_summary=str(state.get("rolling_summary") or ""),
                history=history_msgs,
                user_message=wrapped_user_msg,
                max_input_tokens=tier_cfg.max_input,
                estimator=services.groq.estimator,
                model=tier_cfg.primary,
            )

            assistant_row = await create_assistant_message(
                user.user_id,
                services.db,
                persona=plan.effective_persona,
                tier=effective_tier,
                model=tier_cfg.primary,
            )
            assistant_id = str(assistant_row["id"])
            abort_event = services.start_abort_token(user.user_id)

            accumulated = ""
            emitted_cards: list[dict[str, object]] = []
            last_flush_at = time.monotonic()
            last_flush_len = 0
            final_model = tier_cfg.primary
            meta_sent = False
            tok_in: int | None = None
            tok_out: int | None = None
            cached_tok: int | None = None
            degraded = quota_degraded

            try:
                use_tools = plan.toolset != "none" or body.pinned_project_id is not None
                effective_toolset = (
                    plan.toolset
                    if plan.toolset != "none"
                    else ("planner" if body.pinned_project_id is not None else "none")
                )

                if use_tools:
                    yield _sse(
                        "meta",
                        {
                            "message_id": assistant_id,
                            "persona": plan.effective_persona,
                            "tier": effective_tier,
                            "model": final_model,
                            "degraded": degraded,
                        },
                    )
                    meta_sent = True
                    reply_raw, tool_cards, usage_totals = await services.executor.run_tool_loop(
                        user.user_id,
                        messages=packed_messages,
                        tier=effective_tier,
                        toolset=effective_toolset,
                        tainted=tainted,
                        groq=services.groq,
                        reasoning_effort=plan.reasoning_effort,
                        message_id=assistant_id,
                    )
                    accumulated = reply_raw
                    tok_in = usage_totals.get("tokens_in")
                    tok_out = usage_totals.get("tokens_out")
                    cached_tok = usage_totals.get("cached_tokens")
                    for card in tool_cards:
                        emitted_cards.append(card)
                        evt_name = "action" if card.get("type") == "action" else "card"
                        yield _sse(evt_name, card)
                    safe_reply = sanitize_assistant_output(accumulated).strip()
                    if safe_reply:
                        yield _sse("token", {"text": safe_reply})
                else:
                    async for chunk in services.groq.stream_chat(
                        tier=effective_tier,
                        messages=packed_messages,
                        lane="interactive",
                        purpose="chat",
                        user_id=user.user_id,
                        reasoning_effort=plan.reasoning_effort,
                    ):
                        final_model = chunk.model or final_model
                        degraded = degraded or chunk.degraded

                        if not meta_sent:
                            meta_sent = True
                            yield _sse(
                                "meta",
                                {
                                    "message_id": assistant_id,
                                    "persona": plan.effective_persona,
                                    "tier": effective_tier,
                                    "model": final_model,
                                    "degraded": degraded,
                                },
                            )

                        if abort_event.is_set():
                            break

                        if chunk.delta:
                            accumulated += chunk.delta
                            safe_so_far = sanitize_assistant_output(accumulated)
                            yield _sse("token", {"text": chunk.delta})

                            now = time.monotonic()
                            if (
                                now - last_flush_at >= 0.5
                                or len(safe_so_far) - last_flush_len >= 200
                            ):
                                await update_assistant_message(
                                    user.user_id,
                                    services.db,
                                    assistant_id,
                                    content=safe_so_far,
                                    status="streaming",
                                    model=final_model,
                                    tier=effective_tier,
                                )
                                last_flush_at = now
                                last_flush_len = len(safe_so_far)

                        if chunk.done:
                            tok_in = chunk.tokens_in
                            tok_out = chunk.tokens_out
                            cached_tok = chunk.cached_tokens

                final_text = sanitize_assistant_output(accumulated).strip()
                if not final_text and abort_event.is_set():
                    final_text = "[Generation stopped]"
                if degraded and final_text:
                    final_text = (
                        f"{final_text}\n\n"
                        "_(Reply generated on fallback model due to rate or quota limits.)_"
                    )

                await update_assistant_message(
                    user.user_id,
                    services.db,
                    assistant_id,
                    content=final_text,
                    status="complete",
                    model=final_model,
                    tier=effective_tier,
                    tokens_in=tok_in,
                    tokens_out=tok_out,
                    cached_tokens=cached_tok,
                    cards=emitted_cards if emitted_cards else None,
                )
                yield _sse(
                    "done",
                    {
                        "message_id": assistant_id,
                        "model": final_model,
                        "tier": effective_tier,
                        "degraded": degraded,
                        "tokens_in": tok_in,
                        "tokens_out": tok_out,
                        "cached_tokens": cached_tok,
                    },
                )

                # Non-blocking background memory maintenance (MEM-02, MEM-06)
                if services.db.is_configured and services.settings.env != "test":
                    services.spawn_background(
                        services.index_worker.drain_once(user_id=user.user_id, batch_size=10)
                    )
                    if services.should_extract_facts(user.user_id):
                        turns = [
                            TurnCandidate(
                                role="user",
                                origin="user",
                                content=clean_text,
                                message_id=str(user_row.get("id")),
                            )
                        ]
                        services.spawn_background(
                            extract_and_store_facts(
                                user.user_id,
                                turns,
                                groq=services.groq,
                                db=services.db,
                                embedder=services.embedder,
                            )
                        )
                    services.spawn_background(
                        maybe_compact_summary(
                            user.user_id,
                            groq=services.groq,
                            db=services.db,
                            estimator=services.groq.estimator,
                        )
                    )
            except APIError as exc:
                await update_assistant_message(
                    user.user_id,
                    services.db,
                    assistant_id,
                    content=sanitize_assistant_output(accumulated) or exc.message,
                    status="failed",
                    model=final_model,
                    tier=effective_tier,
                )
                yield _sse("error", exc.to_payload()["error"])
            finally:
                services.clear_abort_token(user.user_id)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no"},
    )


async def _handle_slash_command(
    user_id: UUID,
    services: ServicesDep,
    *,
    cmd: str,
    args: str,
    current_persona: PersonaName,
    source_message_id: str | None = None,
) -> tuple[str, PersonaName]:
    if cmd in ("today", "free"):
        answer = await daily_answer(user_id, services.db, free=cmd == "free")
        return answer, current_persona

    if cmd == "persona":
        target = args.strip().lower()
        if target in ("assistant", "mentor", "critic", "motivator"):
            chosen: PersonaName = target  # type: ignore[assignment]
            await set_active_persona(user_id, services.db, chosen)
            await insert_system_event(
                user_id,
                services.db,
                content=f"Switched persona to {PERSONA_LABELS[chosen]}",
                persona=chosen,
            )
            return f"Switched to **{PERSONA_LABELS[chosen]}**.", chosen
        return (
            "Available personas: `assistant`, `mentor`, `critic`, `motivator`. "
            "Usage: `/persona mentor`",
            current_persona,
        )

    if cmd == "usage":
        snap = services.key_pool.snapshot_status()
        active_keys = sum(1 for item in snap if item["enabled"])
        return (
            f"Active Groq keys: **{active_keys}/{len(snap)}**. "
            "Open **More → Usage** for full per-tier and per-key stats.",
            current_persona,
        )

    if cmd == "remember":
        stmt = args.strip()
        if not stmt:
            return "Usage: `/remember I prefer morning workouts`", current_persona
        await remember_fact_direct(
            user_id,
            stmt,
            db=services.db,
            pinned=True,
            source_message_id=source_message_id,
        )
        return f"Remembered: **{stmt}**", current_persona

    if cmd == "forget":
        q = args.strip()
        if not q:
            return "Usage: `/forget <keyword>`", current_persona
        removed = await forget_matching_facts(user_id, q, db=services.db)
        return f"Forgot **{removed}** matching fact(s).", current_persona

    if cmd == "brief":
        kind_arg = args.strip().lower() or "morning"
        if kind_arg not in ("morning", "evening", "weekly"):
            return (
                "Usage: `/brief morning`, `/brief evening`, or `/brief weekly`",
                current_persona,
            )
        res = await services.briefing_generator.generate(
            user_id,
            kind_arg,  # type: ignore[arg-type]
            send_push=False,
            force=True,
            persist_message=False,
        )
        briefing_obj = res.get("briefing") or {}
        content_md = str(briefing_obj.get("content_md") or "Briefing unavailable.")
        return content_md, current_persona

    if cmd in ("task", "event", "search"):
        return f"Add the details after `/{cmd}`.", current_persona

    if cmd == "help":
        return (
            "Try `/today` for your agenda, `/free` for an hour tomorrow, "
            "`/task <details>`, `/event <details>`, `/mail`, `/news`, `/search <query>`, "
            "`/priorities`, "
            "`/persona <assistant|mentor|critic|motivator>`, "
            "`/remember <fact>`, `/forget <keyword>`, `/brief <morning|evening|weekly>`, "
            "`/usage`, `/help`. Prefix a message with `@critic`, `@mentor`, `@motivator`, "
            "or `@assistant` for a one-off override.",
            current_persona,
        )

    return (
        f"I don't recognize `/{cmd}`. Try `/help` or ask in your own words.",
        current_persona,
    )


@router.post("/stop")
async def stop_chat_generation(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, bool]:
    """Signal the active streaming turn for the user to stop (CHAT-03)."""
    stopped = services.request_stop(user.user_id)
    return {"stopped": stopped}


@router.post("/persona")
async def switch_persona(
    body: SetPersonaRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    services: ServicesDep,
) -> dict[str, str]:
    """Persist active persona and record a system_event divider in the thread (PERS-01/02)."""
    await set_active_persona(user.user_id, services.db, body.persona)
    await insert_system_event(
        user.user_id,
        services.db,
        content=f"Switched persona to {PERSONA_LABELS[body.persona]}",
        persona=body.persona,
    )
    return {"active_persona": body.persona, "label": PERSONA_LABELS[body.persona]}
