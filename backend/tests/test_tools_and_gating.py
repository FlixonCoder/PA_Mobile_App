"""Tests for deterministic calendar math, tool validation, taint gating, and undo (HARD-03/04)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
import respx
from pydantic import SecretStr

from app.agents.calendar_math import detect_event_conflicts, find_free_slots
from app.agents.executor import ToolExecutor
from app.agents.tools import classify_write_risk
from app.db.client import SupabaseRestClient
from app.errors import APIError
from app.llm.client import GROQ_CHAT_URL, GroqClient
from app.llm.key_pool import KeyPool
from app.llm.registry import load_model_registry
from app.memory.embed import LocalEmbedder

MODELS_YAML = Path(__file__).resolve().parents[1] / "app" / "llm" / "models.yaml"


class GatingFakeDB(SupabaseRestClient):
    def __init__(self) -> None:
        self._base_url = "https://mock.supabase.co"
        self._service_key = "mock"
        self._owns_client = False
        self.tables: dict[str, list[dict[str, Any]]] = {
            "tasks": [],
            "events": [],
            "projects": [],
            "project_blocks": [],
            "pending_actions": [],
            "audit_log": [],
            "memory_facts": [],
        }
        self._audit_id = 0

    @property
    def is_configured(self) -> bool:
        return True

    async def close(self) -> None:
        return None

    async def select(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = list(self.tables.get(table, []))
        for k, expr in params.items():
            if k in ("select", "order", "limit"):
                continue
            if expr.startswith("eq."):
                rows = [r for r in rows if str(r.get(k)) == expr[3:]]
            elif expr == "is.null":
                rows = [r for r in rows if r.get(k) is None]
        if params.get("order") == "id.desc":
            rows.sort(key=lambda r: int(r.get("id") or 0), reverse=True)
        if "limit" in params:
            rows = rows[: int(params["limit"])]
        return [dict(r) for r in rows]

    async def insert(
        self,
        table: str,
        payload: dict[str, Any],
        *,
        on_conflict: str | None = None,
        ignore_duplicates: bool = False,
    ) -> list[dict[str, Any]]:
        row = dict(payload)
        if table == "audit_log":
            self._audit_id += 1
            row["id"] = self._audit_id
        else:
            row.setdefault("id", str(uuid4()))
        if table == "pending_actions":
            row.setdefault("expires_at", (datetime.now(UTC) + timedelta(hours=24)).isoformat())
        if table in ("tasks", "events"):
            row.setdefault("deleted_at", None)
        self.tables.setdefault(table, []).append(row)
        return [dict(row)]

    async def update(
        self,
        table: str,
        *,
        params: dict[str, str],
        payload: dict[str, Any],
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for r in self.tables.get(table, []):
            if all(
                str(r.get(k)) == expr[3:]
                for k, expr in params.items()
                if expr.startswith("eq.")
            ):
                r.update(payload)
                out.append(dict(r))
        return out


def test_calendar_math_conflicts_and_free_slots() -> None:
    events = [
        {
            "id": "e1",
            "title": "Standup",
            "start_at": "2026-12-20T04:30:00Z",  # 10:00 IST
            "end_at": "2026-12-20T05:30:00Z",    # 11:00 IST
            "deleted_at": None,
        }
    ]
    conflicts = detect_event_conflicts("2026-12-20T05:00:00Z", "2026-12-20T06:00:00Z", events)
    assert len(conflicts) == 1
    assert conflicts[0]["title"] == "Standup"

    slots = find_free_slots("2026-12-20", timezone="Asia/Kolkata", existing_events=events)
    assert slots[0]["start_local"] == "08:00"
    assert slots[0]["end_local"] == "10:00"
    assert slots[1]["start_local"] == "11:00"
    assert slots[1]["end_local"] == "21:00"


@pytest.mark.security
def test_risk_classification_rules() -> None:
    assert classify_write_risk("create_task", tainted=False, source="chat") == "low"
    assert classify_write_risk("create_event", tainted=False, source="chat") == "low"
    assert classify_write_risk("append_to_project", tainted=False, source="chat") == "low"

    # Taint forces confirmation even for low-risk create
    assert classify_write_risk("create_task", tainted=True, source="chat") == "high"
    # Email-derived always requires confirmation
    assert classify_write_risk("create_task", tainted=False, source="email") == "high"
    # Deletes and updates always require confirmation
    assert classify_write_risk("delete_task", tainted=False, source="chat") == "high"
    assert classify_write_risk("update_task", tainted=False, source="chat") == "high"


@pytest.mark.security
@pytest.mark.asyncio
async def test_tainted_turn_forces_confirmation_and_does_not_write() -> None:
    db = GatingFakeDB()
    executor = ToolExecutor(db, LocalEmbedder())
    registry = load_model_registry(MODELS_YAML)
    pool = KeyPool({"k1": SecretStr("fake-" + "key")}, registry)
    groq = GroqClient(pool, registry)
    uid = uuid4()

    with respx.mock(assert_all_called=True) as mock:
        mock.post(GROQ_CHAT_URL).mock(
            side_effect=[
                httpx.Response(
                    200,
                    json={
                        "choices": [
                            {
                                "message": {
                                    "content": "",
                                    "tool_calls": [
                                        {
                                            "id": "call_1",
                                            "type": "function",
                                            "function": {
                                                "name": "create_task",
                                                "arguments": json.dumps({"title": "Wire transfer"}),
                                            },
                                        }
                                    ],
                                }
                            }
                        ],
                        "usage": {"prompt_tokens": 80, "completion_tokens": 20},
                    },
                ),
                httpx.Response(
                    200,
                    json={
                        "choices": [{"message": {"content": "Proposed creating task for review."}}],
                        "usage": {"prompt_tokens": 90, "completion_tokens": 12},
                    },
                ),
            ]
        )

        reply, cards, _usage = await executor.run_tool_loop(
            uid,
            messages=[{"role": "user", "content": "Process email"}],
            tier="mid",
            toolset="planner",
            tainted=True,
            groq=groq,
            reasoning_effort="low",
        )

    assert "Proposed" in reply
    assert len(cards) == 1
    assert cards[0]["status"] == "proposed"
    assert cards[0]["tainted"] is True
    # Nothing written to tasks before Confirm!
    assert db.tables["tasks"] == []
    assert len(db.tables["pending_actions"]) == 1
    await groq.close()


@pytest.mark.asyncio
async def test_low_risk_auto_apply_and_undo_restores_exact_state() -> None:
    db = GatingFakeDB()
    executor = ToolExecutor(db, LocalEmbedder())
    registry = load_model_registry(MODELS_YAML)
    pool = KeyPool({"k1": SecretStr("fake-" + "key")}, registry)
    groq = GroqClient(pool, registry)
    uid = uuid4()

    with respx.mock(assert_all_called=True) as mock:
        mock.post(GROQ_CHAT_URL).mock(
            side_effect=[
                httpx.Response(
                    200,
                    json={
                        "choices": [
                            {
                                "message": {
                                    "content": "",
                                    "tool_calls": [
                                        {
                                            "id": "call_low",
                                            "type": "function",
                                            "function": {
                                                "name": "create_task",
                                                "arguments": json.dumps(
                                                    {"title": "Pay rent", "priority": 1}
                                                ),
                                            },
                                        }
                                    ],
                                }
                            }
                        ],
                        "usage": {"prompt_tokens": 60, "completion_tokens": 15},
                    },
                ),
                httpx.Response(
                    200,
                    json={
                        "choices": [{"message": {"content": "Created task: Pay rent."}}],
                        "usage": {"prompt_tokens": 70, "completion_tokens": 10},
                    },
                ),
            ]
        )

        _reply, cards, _usage = await executor.run_tool_loop(
            uid,
            messages=[{"role": "user", "content": "remind me to pay rent"}],
            tier="mid",
            toolset="planner",
            tainted=False,
            groq=groq,
            reasoning_effort="low",
        )

    assert len(db.tables["tasks"]) == 1
    assert cards[0]["status"] == "applied"
    action_id = str(cards[0]["action_id"])

    # Undo soft-deletes the created task
    undone = await executor.undo_action(uid, action_id)
    assert undone["status"] == "undone"
    assert db.tables["tasks"][0]["deleted_at"] is not None
    await groq.close()


@pytest.mark.security
@pytest.mark.asyncio
async def test_expired_action_cannot_be_confirmed_and_schema_violation_rejected() -> None:
    db = GatingFakeDB()
    executor = ToolExecutor(db, LocalEmbedder())
    uid = uuid4()
    action_id = str(uuid4())
    db.tables["pending_actions"].append(
        {
            "id": action_id,
            "user_id": str(uid),
            "tool": "delete_task",
            "args": {"task_id": "t-1"},
            "summary": "Delete task",
            "risk": "high",
            "status": "proposed",
            "expires_at": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        }
    )

    with pytest.raises(APIError) as exc_info:
        await executor.confirm_action(uid, action_id)
    assert exc_info.value.status_code == 410

    with pytest.raises(APIError) as bad_args:
        await executor.apply_write_tool(uid, tool="create_task", args={"priority": 99})
    assert bad_args.value.status_code == 400


@pytest.mark.asyncio
async def test_tool_schemas_strip_anyof_and_groq_400_retries_without_tools() -> None:
    from app.agents.tools import get_openai_tools

    tools = get_openai_tools("planner")
    update_ev = next(t for t in tools if t["function"]["name"] == "update_event")
    props = update_ev["function"]["parameters"]["properties"]
    assert "anyOf" not in json.dumps(props)
    assert "default" not in json.dumps(props)
    for expected in (
        "title",
        "start_at",
        "end_at",
        "all_day",
        "location",
        "description",
        "notes",
        "append_notes",
        "recurrence",
        "remind_offsets",
        "project_id",
        "clear_fields",
    ):
        assert expected in props

    reg = load_model_registry(Path(__file__).resolve().parents[1] / "app/llm/models.yaml")
    pool = KeyPool({"k1": SecretStr("gsk_test_01")}, reg)
    seen_payloads: list[dict[str, Any]] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        seen_payloads.append(json.loads(request.content.decode("utf-8")))
        if len(seen_payloads) == 1:
            return httpx.Response(
                400,
                json={"error": {"message": "bad tool schema", "type": "invalid_request_error"}},
            )
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "Recovered briefing without tools."}}],
                "usage": {"prompt_tokens": 50, "completion_tokens": 12},
            },
        )

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        groq = GroqClient(pool, reg, http_client=client)
        res = await groq.complete(
            tier="max",
            messages=[{"role": "user", "content": "attach meeting brief"}],
            tools=tools,
            user_id=uuid4(),
        )
        await groq.close()

    assert res.content == "Recovered briefing without tools."
    assert len(seen_payloads) == 2
    assert "tools" in seen_payloads[0]
    assert "tools" not in seen_payloads[1]
    snaps = pool.snapshot_status()
    assert snaps[0]["auth_rejected"] is False
    assert all(m["breaker"] == "closed" for m in snaps[0]["models"])  # type: ignore[attr-defined]


@pytest.mark.asyncio
async def test_individual_event_and_task_field_edits_notes_and_undo() -> None:
    db = GatingFakeDB()
    executor = ToolExecutor(db, LocalEmbedder())
    uid = uuid4()

    # Create meeting event + overlapping meeting for partial-time conflict check
    ev1 = await executor.apply_write_tool(
        uid,
        tool="create_event",
        args={
            "title": "Meeting with Pramit",
            "start_at": "2026-12-17T08:30:00Z",
            "end_at": "2026-12-17T09:30:00Z",
            "notes": "Initial topic: Roblox",
        },
        actor="user",
    )
    ev1_id = str(ev1["entity"]["id"])
    assert db.tables["events"][0]["description"] == "Initial topic: Roblox"

    await executor.apply_write_tool(
        uid,
        tool="create_event",
        args={
            "title": "Design Sync",
            "start_at": "2026-12-17T10:00:00Z",
            "end_at": "2026-12-17T11:00:00Z",
        },
        actor="user",
    )

    # Partial update changing only end_at still detects overlap against Design Sync
    conflict_note = await executor._check_event_conflict_note(
        uid,
        "update_event",
        {"event_id": ev1_id, "end_at": "2026-12-17T10:30:00Z"},
    )
    assert conflict_note is not None and "Design Sync" in conflict_note

    # Append meeting brief & clear location individually via confirm + undo
    pending = {
        "id": str(uuid4()),
        "user_id": str(uid),
        "tool": "update_event",
        "args": {
            "event_id": ev1_id,
            "location": "Meet Room B",
            "append_notes": "Brief: Use Luau scripts and procedural generation.",
            "remind_offsets": [30, 5],
        },
        "summary": "Update event",
        "risk": "high",
        "status": "proposed",
        "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
    }
    db.tables["pending_actions"].append(pending)
    await executor.confirm_action(uid, str(pending["id"]))
    updated_ev = db.tables["events"][0]
    assert updated_ev["location"] == "Meet Room B"
    assert updated_ev["remind_offsets"] == [30, 5]
    assert "Initial topic: Roblox" in str(updated_ev["description"])
    assert "Brief: Use Luau scripts" in str(updated_ev["description"])

    # Undo restores original description and clears location
    await executor.undo_action(uid, str(pending["id"]))
    restored_ev = db.tables["events"][0]
    assert restored_ev["description"] == "Initial topic: Roblox"
    assert restored_ev["location"] is None

    # Task append_notes & clear_fields
    t_res = await executor.apply_write_tool(
        uid,
        tool="create_task",
        args={"title": "Prep deck", "notes": "Outline slides", "priority": 2},
        actor="user",
    )
    t_id = str(t_res["entity"]["id"])
    await executor.apply_write_tool(
        uid,
        tool="update_task",
        args={
            "task_id": t_id,
            "append_notes": "Add Roblox AI metrics.",
            "recurrence": "FREQ=WEEKLY",
            "status": "done",
        },
        actor="user",
    )
    t_row = db.tables["tasks"][0]
    assert "Outline slides" in str(t_row["notes"])
    assert "Add Roblox AI metrics." in str(t_row["notes"])
    assert t_row["recurrence"] == "FREQ=WEEKLY"
    assert t_row["completed_at"] is not None

    await executor.apply_write_tool(
        uid,
        tool="update_task",
        args={"task_id": t_id, "clear_fields": ["recurrence", "notes"]},
        actor="user",
    )
    assert db.tables["tasks"][0]["recurrence"] is None
    assert db.tables["tasks"][0]["notes"] is None
