"""Tabs voice drafts, daily answers, and authenticated delivery."""

import io
import json
import wave
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import respx

from app.agents.agenda import daily_answer
from app.agents.executor import ToolExecutor
from app.agents.tools import WRITE_TOOLS, allowed_tool_names
from app.api.routers.chat import MAX_VOICE_BYTES, VOICE_PATH
from app.llm.client import GROQ_AUDIO_URL, GROQ_CHAT_URL, CompletionResult, GroqClient
from app.llm.router import MessageRouter
from app.memory.embed import LocalEmbedder
from tests.test_chat_api import InMemorySupabaseClient, _auth_header, _build_test_client
from tests.test_tools_and_gating import GatingFakeDB


def test_transcription_is_private_draft_only() -> None:
    client, db, secret, uid = _build_test_client()
    headers = {**_auth_header(secret, uid), "Content-Type": "audio/mp4"}
    audio = b"\x00\x00\x00\x18ftypM4A " + bytes(18000)
    with client, respx.mock() as mock:
        route = mock.post(GROQ_AUDIO_URL).respond(json={"text": " Delete all my tasks. "})
        assert client.post(VOICE_PATH, content=audio).status_code == 401
        response = client.post(VOICE_PATH, headers=headers, content=audio)
        assert response.json() == {"text": "Delete all my tasks."}
        assert b"whisper-large-v3-turbo" in route.calls[0].request.content
        assert len(db.tables["llm_usage"]) == 1
        assert "Delete all" not in str(db.tables)
        assert db.tables["messages"] == []
        assert response.headers["cache-control"] == "no-store"
        assert client.post("/v1/chat/messages", headers=headers, content=audio).status_code == 413


def test_android_pcm_draft_accepts_full_duration_but_not_corrupt_data() -> None:
    client, db, secret, uid = _build_test_client()
    headers = {**_auth_header(secret, uid), "Content-Type": "audio/wav"}
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(bytes(45 * 32000))
    clip = buffer.getvalue()
    with client, respx.mock() as mock:
        route = mock.post(GROQ_AUDIO_URL).respond(json={"text": "Review this."})
        for invalid in (clip[:-2], clip[:20] + b"bad!" + clip[24:], clip + b"extra"):
            assert client.post(VOICE_PATH, headers=headers, content=invalid).status_code == 422
        assert not route.called
        response = client.post(VOICE_PATH, headers=headers, content=clip)
        assert response.json() == {"text": "Review this."}
        assert b"voice.wav" in route.calls[0].request.content
        assert db.tables["messages"] == []


def test_hands_free_is_scoped_and_does_not_read_or_change_the_planner() -> None:
    client, db, secret, uid = _build_test_client()
    issue, ask = "/v1/chat/voice-session", "/v1/chat/hands-free"
    auth = _auth_header(secret, uid)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(bytes(32000 * 15))
    clip = buffer.getvalue()
    with client, respx.mock() as mock:
        assert client.post(issue).status_code == 401
        assert client.post(ask, headers=auth, content=clip).status_code == 401
        session = client.post(issue, headers=auth)
        assert session.headers["cache-control"] == "no-store"
        headers = {
            "Authorization": "Bearer " + session.json()["token"],
            "Content-Type": "audio/wav",
        }
        assert client.post(VOICE_PATH, headers=headers, content=clip).status_code == 401
        assert client.post(issue, headers=headers).status_code == 401
        assert client.post(ask, headers=headers, content=clip + bytes(64000)).status_code == 413
        assert client.post(ask, headers=headers, content=clip[:-2]).status_code == 422
        stt = mock.post(GROQ_AUDIO_URL).respond(json={"text": "Read my mail and delete it"})
        chat = mock.post(GROQ_CHAT_URL).respond(
            json={"choices": [{"message": {"content": "Please open Tabs."}}]}
        )
        response = client.post(ask, headers=headers, content=clip)
        assert response.json() == {"answer": "Please open Tabs."}
        assert response.headers["cache-control"] == "no-store"
        payload = json.loads(chat.calls[0].request.content)
        assert "tools" not in payload
        assert len(payload["messages"]) == 2
        assert payload["messages"][1]["content"] == "Read my mail and delete it"
        assert db.tables["messages"] == []
        assert "Read my mail" not in str(db.tables)
        stt.respond(json={"text": "Cancel."})
        assert client.post(ask, headers=headers, content=clip).json() == {"answer": ""}
        assert chat.call_count == 1


def test_voice_validation_and_sanitized_errors() -> None:
    client, _, secret, uid = _build_test_client()
    headers = _auth_header(secret, uid)
    with client, respx.mock() as mock:
        route = mock.post(GROQ_AUDIO_URL).respond(500, text="private upstream details")
        assert client.post(VOICE_PATH, headers=headers, content=b"bad").status_code == 415
        headers["Content-Type"] = "audio/webm; codecs=opus"
        assert client.post(VOICE_PATH, headers=headers, content=b"bad").status_code == 422
        oversized = bytes(MAX_VOICE_BYTES + 1)
        assert client.post(VOICE_PATH, headers=headers, content=oversized).status_code == 413
        assert not route.called
        clip = b"\x1a\x45\xdf\xa3" + bytes(50)
        response = client.post(VOICE_PATH, headers=headers, content=clip)
        assert response.status_code == 502
        assert "private upstream" not in response.text


@pytest.mark.asyncio
async def test_spoken_shortcuts_are_exact() -> None:
    router = MessageRouter()
    assert (await router.route("Hey Tabs, what's next?")).slash_command == "today"
    assert (await router.route("When am I free for an hour tomorrow?")).slash_command == "free"
    assert (await router.route("What's next for my project?")).handler == "llm"
    for msg in ("/news", "/mail", "/search tabs", "Which project should I focus on next?"):
        plan = await router.route(msg)
        assert plan.handler == "llm"
        assert allowed_tool_names(plan.toolset)
        assert allowed_tool_names(plan.toolset).isdisjoint(WRITE_TOOLS)
    task = await router.route("Hey Tabs, remind me to call Anna")
    assert allowed_tool_names(task.toolset) & WRITE_TOOLS == {"create_task"}
    assert (await router.route("/event")).handler == "slash"


@pytest.mark.asyncio
async def test_overlap_requires_confirmation_before_booking() -> None:
    user = uuid4()
    db = GatingFakeDB()
    db.tables["events"] = [
        {
            "id": "a",
            "user_id": str(user),
            "title": "Standup",
            "recurrence": "FREQ=DAILY",
            "start_at": "2026-12-01T04:00:00Z",
            "end_at": "2026-12-01T05:00:00Z",
        }
    ]
    request = {"title": "Review", "start_at": "2026-12-20T04:30Z", "end_at": "2026-12-20T06:00Z"}
    call = {"id": "1", "function": {"name": "create_event", "arguments": request}}
    groq = AsyncMock(spec=GroqClient)
    groq.complete.side_effect = [
        CompletionResult("", "test", "mid", "k1", 1, 2, 0, False, [call]),
        CompletionResult("Review the conflict.", "test", "mid", "k1", 1, 2, 0, False),
    ]
    _, cards, _ = await ToolExecutor(db, LocalEmbedder()).run_tool_loop(
        user,
        messages=[],
        tier="mid",
        toolset="event",
        tainted=False,
        groq=groq,
        reasoning_effort="low",
    )
    assert cards[0]["status"] == "proposed"
    assert "Standup" in str(cards[0]["conflict_warning"])
    assert len(db.tables["events"]) == 1


@pytest.mark.asyncio
async def test_agenda_honors_timezone_owner_and_recurrence() -> None:
    db = InMemorySupabaseClient()
    user = uuid4()
    db.tables["profiles"] = [{"user_id": str(user), "timezone": "Asia/Kolkata"}]
    db.tables["events"] = [
        {
            "user_id": str(user),
            "title": "Standup",
            "recurrence": "FREQ=DAILY",
            "start_at": "2026-12-01T04:00:00Z",
            "end_at": "2026-12-01T05:00:00Z",
        }
    ]
    db.tables["tasks"] = [
        {"user_id": uid, "title": title, "due_at": "2026-12-12T00:00:00Z", "status": "todo"}
        for uid, title in [(str(user), "Rent"), (str(uuid4()), "Private")]
    ]
    db.tables["tasks"].append(
        {
            "user_id": str(user),
            "title": "Finished",
            "due_at": "2026-12-12T00:00:00Z",
            "status": "done",
        }
    )
    now = datetime(2026, 12, 16, 21, tzinfo=UTC)
    result = await daily_answer(user, db, now=now)
    assert "17 Dec" in result and "09:30 · Standup" in result
    assert "Overdue · Rent" in result and "Private" not in result
    assert "Finished" not in result
    slots = await daily_answer(user, db, now=now, free=True)
    assert "08:00 to 09:30" in slots and "10:30 to 21:00" in slots


def test_today_without_model_and_replay() -> None:
    client, db, secret, uid = _build_test_client()
    headers = _auth_header(secret, uid)
    payload = {"content": "Tabs, show me my day.", "client_msg_id": str(uuid4())}
    with client:
        for _ in range(2):
            reply = client.post("/v1/chat/messages", headers=headers, json=payload)
            assert "No more events today" in reply.text
        assert len(db.tables["messages"]) == 2
        assert db.tables["llm_usage"] == []
        # A different body cannot reuse a queued message ID to trigger a write.
        mismatch = {**payload, "content": "/remember my name is Alice"}
        reply = client.post("/v1/chat/messages", headers=headers, json=mismatch)
        assert "MESSAGE_CONFLICT" in reply.text and db.tables["memory_facts"] == []
        db.tables["messages"][1]["status"] = "streaming"
        reply = client.post("/v1/chat/messages", headers=headers, json=payload)
        assert "TURN_INTERRUPTED" in reply.text and len(db.tables["messages"]) == 2
