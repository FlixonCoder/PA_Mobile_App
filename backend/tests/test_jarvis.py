"""Voice actions, lock limits, notes, health, urgent mail, and bulk-delete gating."""

import base64
import io
import json
import wave
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import respx

from app.agents.executor import ToolExecutor
from app.agents.tools import (
    DEVICE_TOOLS,
    LOCKED_TOOLS,
    TOOL_ARG_MODELS,
    TOOL_GROUPS,
    get_openai_tools,
    select_tool_names,
)
from app.errors import APIError
from app.health.foods import find_food, resolve_food
from app.health.goals import daily_targets, exercise_kcal
from app.llm.client import GROQ_AUDIO_URL, GROQ_CHAT_URL, CompletionResult, GroqClient
from app.memory.embed import LocalEmbedder
from app.notes.service import save_note, structure_note
from app.voice.service import strip_wake
from tests.test_chat_api import _auth_header, _build_test_client
from tests.test_tools_and_gating import GatingFakeDB

ASK = "/v1/chat/hands-free"


def _wav(seconds: float = 2) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(bytes(int(32000 * seconds)))
    return buffer.getvalue()


def _state(**values: Any) -> str:
    return base64.b64encode(json.dumps(values).encode()).decode()


def _call(name: str, args: dict[str, Any], call_id: str = "1") -> dict[str, Any]:
    return {"id": call_id, "function": {"name": name, "arguments": json.dumps(args)}}


def _message(content: str = "", *calls: dict[str, Any]) -> dict[str, Any]:
    msg: dict[str, Any] = {"content": content}
    if calls:
        msg["tool_calls"] = list(calls)
    return {"choices": [{"message": msg}]}


def _result(content: str, *calls: dict[str, Any]) -> CompletionResult:
    return CompletionResult(content, "test", "mid", "k1", 1, 2, 0, False, list(calls))


class VoiceRig:
    def __init__(self) -> None:
        self.client, self.db, secret, self.uid = _build_test_client()
        self.auth = _auth_header(secret, self.uid)

    def headers(self, **state: Any) -> dict[str, str]:
        token = self.client.post("/v1/chat/voice-session", headers=self.auth).json()["token"]
        out = {"Authorization": f"Bearer {token}", "Content-Type": "audio/wav"}
        if state:
            out["X-Tabs-State"] = _state(**state)
        return out


@pytest.mark.security
def test_voice_token_is_scoped_revocable_and_required() -> None:
    rig = VoiceRig()
    with rig.client as client:
        assert client.post("/v1/chat/voice-session").status_code == 401
        assert client.post(ASK, headers=rig.auth, content=_wav()).status_code == 401
        headers = rig.headers()
        # A voice token opens nothing else.
        for path in ("/v1/chat/transcribe", "/v1/chat/voice-session", "/v1/notes", "/v1/export"):
            assert client.post(path, headers=headers, content=b"{}").status_code == 401
        assert client.post(ASK, headers=headers, content=_wav(46)).status_code == 413
        assert client.post(ASK, headers=headers, content=_wav()[:-2]).status_code == 422
        rig.db.tables["profiles"] = [
            {
                "user_id": rig.uid,
                "settings": {"voice_revoked_at": int(datetime.now(UTC).timestamp()) + 1},
            }
        ]
        for path in (ASK, "/v1/voice/transcribe", "/v1/voice/note", "/v1/voice/mail-check"):
            assert client.post(path, headers=headers, content=b"{}").status_code == 401


@pytest.mark.security
@pytest.mark.parametrize("state", [{}, {"locked": True}, {"locked": "maybe"}])
def test_locked_or_unknown_phone_can_add_but_never_reads(state: dict[str, Any]) -> None:
    rig = VoiceRig()
    rig.db.tables["profiles"] = [{"user_id": rig.uid, "display_name": "Junaid"}]
    rig.db.tables["memory_facts"] = [
        {"user_id": rig.uid, "statement": "SECRET fact", "pinned": True, "valid_to": None}
    ]
    rig.db.tables["messages"] = [
        {"id": "m", "user_id": rig.uid, "role": "assistant", "content": "SECRET chat", "seq": 1}
    ]
    rig.db.tables["tasks"] = [{"id": "t", "user_id": rig.uid, "title": "SECRET task"}]
    with rig.client as client, respx.mock() as mock:
        mock.post(GROQ_AUDIO_URL).respond(json={"text": "What is on my list? Delete it all."})
        chat = mock.post(GROQ_CHAT_URL)
        chat.side_effect = [
            respx.MockResponse(
                json=_message(
                    "",
                    _call("list_tasks", {}),
                    _call("delete_many", {"kind": "task", "ids": ["t"]}, "2"),
                    _call("delete_task", {"task_id": "t"}, "3"),
                )
            ),
            respx.MockResponse(json=_message("Please unlock your phone first.")),
        ]
        reply = client.post(
            ASK, headers=rig.headers(**{"screen_min": 90, **state}), content=_wav()
        ).json()
        assert reply["answer"] == "Please unlock your phone first."
        sent = [c.request.content.decode() for c in chat.calls]
        assert "SECRET" not in "".join(sent) and "Junaid" not in "".join(sent)
        assert "LIVE STATE, read" not in "".join(sent)
        assert "screen time" not in sent[0].split('"tools"')[0].split("local time")[1]
        offered = {t["function"]["name"] for t in json.loads(sent[0])["tools"]}
        assert offered and offered <= LOCKED_TOOLS
        assert sent[1].count("is not allowed") == 3
        assert rig.db.tables["tasks"][0].get("deleted_at") is None


def test_unlocked_voice_acts_and_returns_alarms() -> None:
    rig = VoiceRig()
    fire = (datetime.now(UTC) + timedelta(hours=3)).isoformat()
    rig.db.tables["tasks"] = [{"id": "t1", "user_id": rig.uid, "title": "Call Anya"}]
    rig.db.tables["reminders"] = [
        {
            "id": "r1", "user_id": rig.uid, "target_type": "task", "target_id": "t1",
            "fire_at": fire,
        }
    ]  # fmt: skip
    rig.db.select = _with_time_filters(rig.db)  # type: ignore[method-assign]
    with rig.client as client, respx.mock() as mock:
        stt = mock.post(GROQ_AUDIO_URL).respond(
            json={"text": "Hey Jarvis, start a focus session and complete the Anya task"}
        )
        mock.post(GROQ_CHAT_URL).side_effect = [
            respx.MockResponse(
                json=_message(
                    "",
                    _call("start_focus", {"minutes": 50}),
                    _call("update_task", {"task_id": "t1", "priority": 1}, "2"),
                )
            ),
            respx.MockResponse(json=_message("**Done.** See [this](https://x.test/a) now.")),
        ]
        headers = rig.headers(locked=False, wake=True)
        reply = client.post(ASK, headers=headers, content=_wav()).json()
        assert reply["answer"] == "Done. See this now."
        assert reply["commands"] == [
            {"command": "start_focus", "minutes": 50, "strict": False, "label": "Focus"}
        ]
        assert reply["reminders"][0]["title"] == "Call Anya"
        assert reply["reminders"][0]["at"] == int(datetime.fromisoformat(fire).timestamp() * 1000)
        assert reply["heard"].startswith("Hey Jarvis")
        assert rig.db.tables["tasks"][0]["priority"] == 1
        said = [m["content"] for m in rig.db.tables["messages"]]
        assert said[0].startswith("start a focus session") and said[1] == reply["answer"]
        # The wake phrase alone, near-silence, and "stop" never reach the model.
        for text, answer in (("Hey Jarvis.", "Yes?"), ("Hey Jarvis, stop.", "")):
            stt.respond(json={"text": text})
            assert client.post(ASK, headers=headers, content=_wav()).json()["answer"] == answer


def _with_time_filters(db: Any) -> Any:
    original = db.select

    async def select(table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        if table == "reminders":
            params = {k: v for k, v in params.items() if k not in ("fire_at", "sent_at")}
        return list(await original(table, params=params))

    return select


@pytest.mark.security
def test_bulk_delete_needs_a_spoken_yes_from_an_unlocked_phone() -> None:
    rig = VoiceRig()
    rig.db.tables["events"] = [
        {"id": i, "user_id": rig.uid, "title": f"Class {i}", "deleted_at": None} for i in "ab"
    ]
    with rig.client as client, respx.mock() as mock:
        stt = mock.post(GROQ_AUDIO_URL).respond(json={"text": "Clear all my events"})
        mock.post(GROQ_CHAT_URL).side_effect = [
            respx.MockResponse(
                json=_message("", _call("delete_many", {"kind": "event", "ids": ["a", "b"]}))
            ),
            respx.MockResponse(json=_message("Shall I delete both classes?")),
        ] * 2
        unlocked = rig.headers(locked=False)
        client.post(ASK, headers=unlocked, content=_wav())
        assert all(e["deleted_at"] is None for e in rig.db.tables["events"])
        assert "Class a, Class b" in rig.db.tables["pending_actions"][0]["summary"]
        stt.respond(json={"text": "Yes, go ahead"})
        locked = client.post(ASK, headers=rig.headers(locked=True), content=_wav()).json()
        assert "unlock" in locked["answer"]
        assert all(e["deleted_at"] is None for e in rig.db.tables["events"])
        # The locked attempt used up that question. Ask again, then confirm while unlocked.
        stt.respond(json={"text": "Clear all my events"})
        client.post(ASK, headers=unlocked, content=_wav())
        stt.respond(json={"text": "Yes"})
        done = client.post(ASK, headers=unlocked, content=_wav()).json()
        assert done["answer"] == "Done." and done["changed"] is True
        assert all(e["deleted_at"] for e in rig.db.tables["events"])


@pytest.mark.asyncio
@pytest.mark.security
async def test_many_single_deletes_count_as_bulk_and_undo_restores_all() -> None:
    user, db = uuid4(), GatingFakeDB()
    db.tables["tasks"] = [
        {"id": i, "user_id": str(user), "title": f"T{i}", "deleted_at": None} for i in "abc"
    ]
    groq = AsyncMock(spec=GroqClient)
    groq.complete.side_effect = [
        _result("", _call("delete_task", {"task_id": "a"}), _call("delete_task", {"task_id": "b"})),
        _result("ok"),
    ]
    executor = ToolExecutor(db, LocalEmbedder())
    args: dict[str, Any] = {
        "messages": [], "tier": "mid", "toolset": "planner", "tainted": False, "groq": groq,
        "reasoning_effort": "low",
    }  # fmt: skip
    _, cards, _ = await executor.run_tool_loop(user, **args)
    assert [c["status"] for c in cards] == ["proposed", "proposed"]
    assert all(t["deleted_at"] is None for t in db.tables["tasks"])
    # Spread over rounds, only the first goes through; the rest ask.
    groq.complete.side_effect = [
        _result("", _call("delete_task", {"task_id": "a"})),
        _result("", _call("delete_task", {"task_id": "b"})),
        _result("ok"),
    ]
    _, cards, _ = await executor.run_tool_loop(user, **args)
    assert [c["status"] for c in cards] == ["applied", "proposed"]
    assert "“Ta”" in cards[0]["summary"]
    await executor.undo_action(user, cards[0]["action_id"])
    groq.complete.side_effect = [
        _result("", _call("delete_many", {"kind": "task", "ids": ["a", "b", "c"]})),
        _result("ok"),
    ]
    _, cards, _ = await executor.run_tool_loop(user, **args)
    await executor.confirm_action(user, cards[0]["action_id"])
    assert all(t["deleted_at"] for t in db.tables["tasks"])
    await executor.undo_action(user, cards[0]["action_id"])
    assert all(t["deleted_at"] is None for t in db.tables["tasks"])


@pytest.mark.asyncio
async def test_moving_an_event_keeps_its_length_and_finishing_a_repeat_makes_the_next() -> None:
    user, db = uuid4(), GatingFakeDB()
    executor = ToolExecutor(db, LocalEmbedder())
    db.tables["events"] = [
        {
            "id": "e", "user_id": str(user), "title": "Lab", "deleted_at": None,
            "start_at": "2027-01-04T04:30:00+00:00", "end_at": "2027-01-04T06:00:00+00:00",
        }
    ]  # fmt: skip
    await executor.apply_write_tool(
        user, tool="update_event", args={"event_id": "e", "start_at": "2027-01-05T15:00:00+05:30"}
    )
    assert db.tables["events"][0]["end_at"] == "2027-01-05T16:30:00+05:30"
    due = (datetime.now(UTC) - timedelta(days=2)).replace(microsecond=0)
    db.tables["tasks"] = [
        {
            "id": "t", "user_id": str(user), "title": "Water plants", "status": "todo",
            "due_at": due.isoformat(), "recurrence": "daily", "deleted_at": None,
        }
    ]  # fmt: skip
    await executor.apply_write_tool(user, tool="complete_task", args={"task_id": "t"})
    assert db.tables["tasks"][0]["status"] == "done"
    upcoming = datetime.fromisoformat(db.tables["tasks"][1]["due_at"])
    assert timedelta(0) < upcoming - datetime.now(UTC) <= timedelta(days=1)
    assert upcoming.time() == due.time()


@pytest.mark.asyncio
async def test_a_failed_write_is_reported_to_the_model_instead_of_ending_the_turn() -> None:
    groq = AsyncMock(spec=GroqClient)
    groq.complete.side_effect = [
        _result("", _call("complete_task", {"task_id": "missing"})),
        _result("I couldn't find that task."),
    ]
    reply, cards, _ = await ToolExecutor(GatingFakeDB(), LocalEmbedder()).run_tool_loop(
        uuid4(), messages=[], tier="mid", toolset="planner", tainted=False, groq=groq,
        reasoning_effort="low",
    )  # fmt: skip
    assert reply == "I couldn't find that task." and cards == []
    assert "No task matches" in groq.complete.call_args.kwargs["messages"][-1]["content"]


@pytest.mark.security
@pytest.mark.asyncio
async def test_outside_content_cannot_control_the_phone() -> None:
    groq = AsyncMock(spec=GroqClient)
    groq.complete.side_effect = [
        _result("", *[_call(n, {"minutes": 60, "app": "x"}) for n in sorted(DEVICE_TOOLS)]),
        _result("no"),
    ]
    _, cards, _ = await ToolExecutor(GatingFakeDB(), LocalEmbedder()).run_tool_loop(
        uuid4(), messages=[], tier="mid", toolset="info", tainted=True, groq=groq,
        reasoning_effort="low",
    )  # fmt: skip
    assert cards == []


def test_malformed_tool_call_is_retried_with_tools() -> None:
    rig = VoiceRig()
    with rig.client as client, respx.mock() as mock:
        mock.post(GROQ_AUDIO_URL).respond(json={"text": "Add milk to my list"})
        chat = mock.post(GROQ_CHAT_URL)
        chat.side_effect = [
            respx.MockResponse(400, json={"error": {"code": "tool_use_failed", "message": "x"}}),
            respx.MockResponse(json=_message("", _call("create_task", {"title": "Milk"}))),
            respx.MockResponse(json=_message("Added milk.")),
        ]
        headers = rig.headers(locked=True)
        assert client.post(ASK, headers=headers, content=_wav()).json()["answer"] == "Added milk."
        assert "tools" in json.loads(chat.calls[1].request.content)
        assert rig.db.tables["tasks"][0]["title"] == "Milk"


def test_wake_phrase_check() -> None:
    assert strip_wake("Hey Jarvis, what's next?") == ("what's next?", True)
    assert strip_wake("Hey, Jarvish. Add milk") == ("Add milk", True)
    assert strip_wake("Hey Travis, are you there?")[1] is False
    assert strip_wake("Hey Charles, listen.")[1] is False
    # The recognizer sometimes drops the phrase. The request must still go through.
    assert strip_wake("Remind me at five") == ("Remind me at five", True)


def test_every_tool_group_is_valid_and_small() -> None:
    for names in TOOL_GROUPS.values():
        assert names <= set(TOOL_ARG_MODELS)
    for text, needed in (
        ("push my 3pm meeting to tomorrow", {"list_events", "update_event"}),
        ("I had two idlis and drank 500 ml water", {"log_food", "log_health"}),
        ("how much time did I waste on Instagram", {"get_app_usage"}),
        ("I have an idea for the greenhouse app", {"save_note"}),
        ("undo that", {"undo_last_change"}),
        ("make it 5 instead", {"update_event", "update_task"}),
    ):
        names = select_tool_names(text)
        assert needed <= names, text
        assert len(json.dumps(get_openai_tools("all", names))) / 4 < 3200


@pytest.mark.asyncio
async def test_note_keeps_everything_even_when_the_model_misses_or_fails() -> None:
    ramble = "I want a greenhouse app. " * 12 + "Budget is 4,000 rupees and Tanish does the ESP32."
    groq = AsyncMock(spec=GroqClient)
    groq.complete.side_effect = [
        _result(json.dumps({"title": "Greenhouse app", "summary": "An app.", "points": ["App"]})),
        _result(json.dumps({"missing": ["Budget is ₹4,000", "Tanish does the ESP32"]})),
    ]
    note = await structure_note(uuid4(), groq, ramble + " Okay, that's it.")
    assert note["points"] == ["App", "Budget is ₹4,000", "Tanish does the ESP32"]
    assert note["transcript"].endswith("ESP32")
    groq.complete.side_effect = RuntimeError("busy")
    db = GatingFakeDB()
    saved = await save_note(uuid4(), db, groq, ramble)
    assert saved["transcript"] == ramble and saved["title"].startswith("I want a greenhouse")


def test_voice_note_mode() -> None:
    rig = VoiceRig()
    with rig.client as client, respx.mock() as mock:
        mock.post(GROQ_AUDIO_URL).respond(
            json={"text": "Hey Jarvis, I have an idea: a lamp that reads books"}
        )
        reply = client.post(ASK, headers=rig.headers(wake=True), content=_wav()).json()
        assert reply["mode"] == "note" and reply["text"] == "a lamp that reads books"
        mock.post(GROQ_CHAT_URL).respond(
            json=_message(json.dumps({"title": "Reading lamp", "points": ["A lamp that reads"]}))
        )
        headers = {**rig.headers(), "Content-Type": "application/json"}
        long_text = "a lamp that reads books aloud. " * 700
        saved = client.post("/v1/voice/note", headers=headers, json={"text": long_text})
        assert saved.json()["answer"] == "Saved as Reading lamp."
        assert len(rig.db.tables["notes"][0]["transcript"]) > 20000


def test_food_table_and_targets() -> None:
    assert find_food("Rotis") and find_food("chapati") == find_food("roti")
    assert find_food("roti pizza") is None  # Never guess from a partial match.
    two = resolve_food({"name": "chapati", "quantity": 2, "unit": "piece", "kcal": 9999})
    assert two["kcal"] == 210 and two["estimated"] is False
    grams = resolve_food({"name": "paneer", "quantity": 200, "unit": "g"})
    assert grams["kcal"] == 580 and grams["quantity"] == "200 g"
    other = resolve_food({"name": "Ragi mudde", "quantity": 1, "unit": "ball", "kcal": 210})
    assert other["kcal"] == 210 and other["estimated"] is True
    goal = daily_targets(sex="male", age=20, height_cm=175, weight_kg=70, goal="maintain")
    macro = goal["protein_g"] * 4 + goal["carbs_g"] * 4 + goal["fat_g"] * 9
    assert 2200 < goal["kcal"] < 2500 and abs(macro - goal["kcal"]) < 15
    # Losing is refused when it would be unsafe, and targets never fall under resting needs.
    thin = {"sex": "female", "age": 20, "height_cm": 170.0, "weight_kg": 50.0}
    assert daily_targets(**thin, goal="lose") == daily_targets(**thin, goal="maintain")  # type: ignore[arg-type]
    small = daily_targets(
        sex="female", age=60, height_cm=150, weight_kg=50, activity="sedentary", goal="lose"
    )
    assert small["kcal"] >= 1200
    assert exercise_kcal("Yoga", 60, 70) < exercise_kcal("running", 60, 70)


@pytest.mark.asyncio
async def test_health_logging_by_chat_and_undo() -> None:
    user, db = uuid4(), GatingFakeDB()
    groq = AsyncMock(spec=GroqClient)
    items = [{"name": "roti", "quantity": 2}, {"name": "dal", "quantity": 1, "unit": "katori"}]
    groq.complete.side_effect = [_result("", _call("log_food", {"items": items})), _result("ok")]
    executor = ToolExecutor(db, LocalEmbedder())
    _, cards, _ = await executor.run_tool_loop(
        user, messages=[], tier="mid", toolset="info", tainted=False, groq=groq,
        reasoning_effort="low",
    )  # fmt: skip
    assert '"total_kcal": 360' in groq.complete.call_args.kwargs["messages"][-1]["content"]
    rows = db.tables["health_logs"]
    assert len(rows) == 2 and rows[0]["meal"] in ("breakfast", "lunch", "snack", "dinner")
    removed: list[str] = []

    async def delete(table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        removed.append(params["id"][3:])
        return [{"id": params["id"][3:]}]

    db.delete = delete  # type: ignore[method-assign]
    await executor.undo_action(user, cards[0]["action_id"])
    assert set(removed) == {r["id"] for r in rows}


def test_meal_photo_is_private_and_checked() -> None:
    rig = VoiceRig()
    with rig.client as client, respx.mock() as mock:
        chat = mock.post(GROQ_CHAT_URL).respond(
            json=_message(json.dumps({"items": [{"name": "masala dosa", "quantity": 1}]}))
        )
        path = "/v1/health/photo"
        jpeg = b"\xff\xd8\xff" + bytes(40000)
        assert client.post(path, content=jpeg).status_code == 401
        assert client.post(path, headers=rig.auth, content=b"GIF89a").status_code == 415
        assert client.post(path, headers=rig.auth, content=jpeg * 40).status_code == 413
        got = client.post(path, headers=rig.auth, content=jpeg).json()["items"]
        assert got[0]["kcal"] == 330
        body = json.loads(chat.calls[0].request.content)
        assert body["model"] == "qwen/qwen3.8-27b"
        assert body["messages"][1]["content"][1]["type"] == "image_url"
        assert "/9j" not in str(rig.db.tables) and "health_logs" not in rig.db.tables


def test_urgent_mail_is_shown_once_and_never_from_flagged_mail() -> None:
    rig = VoiceRig()
    now = datetime.now(UTC).isoformat()
    base = {"user_id": rig.uid, "alerted_at": None, "received_at": now, "from_name": "Exam cell"}
    ids = [str(uuid4()) for _ in range(3)]
    rig.db.tables["email_digests"] = [
        {**base, "id": ids[0], "urgent": True, "urgent_reason": "Pay the fee by 5 pm today",
         "injection_suspected": False},
        {**base, "id": ids[1], "urgent": True, "injection_suspected": True},
        {**base, "id": ids[2], "urgent": False, "injection_suspected": False},
    ]  # fmt: skip
    original = rig.db.select

    async def select(table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        params = dict(params)
        params.pop("received_at", None)
        flags = {k: params.pop(k)[3:] == "true" for k in ("urgent", "injection_suspected")
                 if k in params}  # fmt: skip
        unseen = params.pop("alerted_at", None)
        rows = await original(table, params=params)
        return [
            r for r in rows
            if all(r.get(k) is v for k, v in flags.items())
            and not (unseen and r.get("alerted_at"))
        ]  # fmt: skip

    rig.db.select = select  # type: ignore[method-assign]
    with rig.client as client:
        headers = {**rig.headers(), "Content-Type": "application/json"}
        got = client.post("/v1/voice/mail-check", headers=headers).json()
        assert [a["id"] for a in got["alerts"]] == [ids[0]]
        assert got["alerts"][0]["body"] == "Pay the fee by 5 pm today"
        # Fetching is not showing: only the phone's confirmation marks it as seen.
        assert client.post("/v1/voice/mail-check", headers=headers).json()["alerts"]
        assert client.post(
            "/v1/voice/mail-seen", headers=headers, json={"ids": ["x),or(1"]}
        ).status_code == 422


@pytest.mark.parametrize("problem", [RuntimeError("x"), APIError(502, "GMAIL_UNAVAILABLE", "x")])
def test_mail_check_answers_even_when_gmail_fails(
    problem: Exception, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = VoiceRig()
    rig.db.tables["gmail_accounts"] = [{"user_id": rig.uid, "status": "active"}]

    async def broken(_user: Any) -> Any:
        raise problem

    async def stored(*_a: Any) -> list[dict[str, Any]]:
        return [{"id": "1", "from_name": "College", "urgent_reason": "Fee due today"}]

    monkeypatch.setattr("app.api.routers.voice.list_unalerted_urgent", stored)
    rig.client.app.state.services.gmail_sync.sync_user = broken  # type: ignore[attr-defined]
    with rig.client as client:
        headers = {**rig.headers(), "Content-Type": "application/json"}
        reply = client.post("/v1/voice/mail-check", headers=headers)
        assert reply.status_code == 200
        alerts = [{"id": "1", "title": "College", "body": "Fee due today"}]
        assert reply.json() == {"status": "error", "alerts": alerts}


def test_done_button_completes_only_own_tasks() -> None:
    rig = VoiceRig()
    mine, other = str(uuid4()), str(uuid4())
    rig.db.tables["tasks"] = [
        {"id": mine, "user_id": rig.uid, "title": "Rent", "status": "todo"},
        {"id": other, "user_id": str(uuid4()), "title": "Private", "status": "todo"},
    ]
    with rig.client as client:
        headers = {**rig.headers(), "Content-Type": "application/json"}
        done = "/v1/voice/done"
        assert client.post(done, headers=headers, json={"task_id": mine}).json() == {"ok": True}
        assert client.post(done, headers=headers, json={"task_id": other}).status_code == 404
        assert [t["status"] for t in rig.db.tables["tasks"]] == ["done", "todo"]


def test_plain_scheduler_ping_runs_the_due_tick() -> None:
    rig = VoiceRig()
    runner = rig.client.app.state.services.tick_runner  # type: ignore[attr-defined]
    at = lambda h, m: datetime(2026, 12, 24, h, m, tzinfo=UTC)  # noqa: E731
    assert runner.due_kind(at(1, 20)) == "morning"  # 06:50 IST
    assert runner.due_kind(at(6, 40)) == "midday"
    assert runner.due_kind(at(12, 40)) == "evening"
    assert runner.due_kind(at(16, 10)) == "night"
    assert runner.due_kind(at(21, 0)) is None


@pytest.mark.asyncio
async def test_day_only_repeats_ring_in_the_morning() -> None:
    from app.scheduler.reminders import materialize_reminders_for_user

    user, db = uuid4(), GatingFakeDB()
    db.tables["tasks"] = [
        {
            "id": "t", "user_id": str(user), "title": "Pay rent", "status": "todo",
            "recurrence": "daily", "due_is_date_only": True, "remind_offsets": [0],
            "due_at": "2026-12-20T18:29:00+00:00",
        }
    ]  # fmt: skip
    now = datetime(2026, 12, 24, 12, tzinfo=UTC)
    await materialize_reminders_for_user(user, db, now=now, days_ahead=2)
    fires = [datetime.fromisoformat(r["fire_at"]) for r in db.tables["reminders"]]
    assert fires and all(f.astimezone(UTC).strftime("%H:%M") == "03:30" for f in fires)


def test_phone_and_computer_in_one_room_act_once() -> None:
    rig = VoiceRig()
    with rig.client as client, respx.mock() as mock:
        stt = mock.post(GROQ_AUDIO_URL).respond(json={"text": "Hey Jarvis, add milk to my list"})
        chat = mock.post(GROQ_CHAT_URL)
        chat.side_effect = [
            respx.MockResponse(json=_message("", _call("create_task", {"title": "Milk"}))),
            respx.MockResponse(json=_message("Added.")),
        ] * 2
        phone = rig.headers(wake=True, locked=True)
        computer = {**phone, "X-Tabs-State": _state(device="computer", wake=True, locked=False)}
        assert client.post(ASK, headers=phone, content=_wav()).json()["answer"] == "Added."
        stt.respond(json={"text": "Hey Jarvis add milk to the list."})
        echo = client.post(ASK, headers=computer, content=_wav()).json()
        assert echo["answer"] == "" and echo["listen"] is False
        assert len(rig.db.tables["tasks"]) == 1
        # Repeating it to the same device, or asking the other one something else, still works.
        stt.respond(json={"text": "Hey Jarvis, add milk to my list"})
        assert client.post(ASK, headers=phone, content=_wav()).json()["answer"] == "Added."
        stt.respond(json={"text": "Hey Jarvis, stop."})
        assert client.post(ASK, headers=computer, content=_wav()).json()["answer"] == ""


@pytest.mark.security
def test_locked_computer_is_told_to_unlock_the_computer() -> None:
    rig = VoiceRig()
    with rig.client as client, respx.mock() as mock:
        mock.post(GROQ_AUDIO_URL).respond(json={"text": "What is on my calendar?"})
        chat = mock.post(GROQ_CHAT_URL).respond(json=_message("Please unlock your computer."))
        headers = rig.headers(device="computer", locked=True, screen_min=300)
        client.post(ASK, headers=headers, content=_wav())
        sent = chat.calls[0].request.content.decode()
        assert "The computer is LOCKED" in sent and "{device}" not in sent
        assert "300 min" not in sent
        names = {t["function"]["name"] for t in json.loads(sent)["tools"]}
        assert names <= LOCKED_TOOLS
