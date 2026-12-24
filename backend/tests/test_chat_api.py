"""API integration tests for /v1/chat/*, /v1/sync/open, and /v1/usage (P2-8, P2-10, P2-11)."""

from __future__ import annotations

import json
import time
from datetime import datetime
from typing import Any
from uuid import uuid4

import httpx
import jwt
import respx
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings
from app.db.client import SupabaseRestClient
from app.llm.client import GROQ_CHAT_URL
from app.main import create_app
from app.state import AppServices


class InMemorySupabaseClient(SupabaseRestClient):
    """Fake Supabase PostgREST client storing tables in memory for API tests."""

    def __init__(self) -> None:
        self._base_url = "https://mock.supabase.co"
        self._service_key = "mock-service-key"
        self._owns_client = False
        self.tables: dict[str, list[dict[str, Any]]] = {
            "messages": [],
            "conversation_state": [],
            "llm_usage": [],
            "memory_facts": [],
        }
        self._seq = 0

    @property
    def is_configured(self) -> bool:
        return True

    async def close(self) -> None:
        return None

    async def select(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = list(self.tables.get(table, []))
        for key, expr in params.items():
            if key in ("select", "order", "limit"):
                continue
            if expr.startswith("in.("):
                rows = [r for r in rows if r.get(key) in expr[4:-1].split(",")]
            elif expr.startswith("eq."):
                val = expr[3:]
                rows = [r for r in rows if str(r.get(key)) == val]
            elif expr.startswith("gt.") and key == "fire_at":
                after = datetime.fromisoformat(expr[3:])
                rows = [r for r in rows if datetime.fromisoformat(r[key]) > after]
            elif expr.startswith("gt."):
                val = int(expr[3:])
                rows = [r for r in rows if int(r.get(key) or 0) > val]
            elif expr.startswith("lt.") and key in ("due_at", "start_at"):
                cutoff = datetime.fromisoformat(expr[3:])
                rows = [r for r in rows if r.get(key) and datetime.fromisoformat(r[key]) < cutoff]
            elif expr.startswith("lt."):
                val = int(expr[3:])
                rows = [r for r in rows if int(r.get(key) or 0) < val]
        order = params.get("order")
        if order == "seq.desc":
            rows.sort(key=lambda r: int(r.get("seq") or 0), reverse=True)
        elif order == "seq.asc":
            rows.sort(key=lambda r: int(r.get("seq") or 0))
        if "limit" in params:
            rows = rows[: int(params["limit"])]
        return rows

    async def insert(
        self,
        table: str,
        payload: dict[str, Any],
        *,
        on_conflict: str | None = None,
        ignore_duplicates: bool = False,
    ) -> list[dict[str, Any]]:
        rows = self.tables.setdefault(table, [])
        if on_conflict == "user_id,client_msg_id" and ignore_duplicates:
            for r in rows:
                if (
                    r.get("user_id") == payload.get("user_id")
                    and r.get("client_msg_id") == payload.get("client_msg_id")
                ):
                    return []
        if on_conflict == "user_id" and ignore_duplicates:
            for r in rows:
                if r.get("user_id") == payload.get("user_id"):
                    return []

        row = dict(payload)
        if table not in ("llm_usage", "conversation_state"):
            row.setdefault("id", str(uuid4()))
        if table in ("messages",):
            self._seq += 1
            row["seq"] = self._seq
            row.setdefault("cards", [])
            row.setdefault("created_at", "2026-12-16T12:00:00Z")
        rows.append(row)
        return [row]

    async def update(
        self,
        table: str,
        *,
        params: dict[str, str],
        payload: dict[str, Any],
    ) -> list[dict[str, Any]]:
        updated: list[dict[str, Any]] = []
        for r in self.tables.get(table, []):
            matched = True
            for key, expr in params.items():
                if expr.startswith("eq.") and str(r.get(key)) != expr[3:]:
                    matched = False
                    break
            if matched:
                r.update(payload)
                updated.append(dict(r))
        return updated


def _auth_header(secret: str, user_id: str) -> dict[str, str]:
    now = int(time.time())
    token = jwt.encode(
        {
            "sub": user_id,
            "aud": "authenticated",
            "role": "authenticated",
            "iat": now,
            "exp": now + 3600,
        },
        secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


def _build_test_client() -> tuple[TestClient, InMemorySupabaseClient, str, str]:
    secret = "test-jwt-secret-at-least-32-chars!"
    user_id = str(uuid4())
    settings = Settings(
        env="test",
        supabase_jwt_secret=SecretStr(secret),
        groq_key_1=SecretStr("fake-" + "groq-key-one"),
        owner_user_id=user_id,
    )
    app = create_app(settings)
    fake_db = InMemorySupabaseClient()
    app.state.services = AppServices(settings, db_client=fake_db)
    client = TestClient(app)
    return client, fake_db, secret, user_id


def test_sync_open_and_persona_switch() -> None:
    client, fake_db, secret, user_id = _build_test_client()
    headers = _auth_header(secret, user_id)

    with client:
        r_sync = client.post("/v1/sync/open", headers=headers)
        assert r_sync.status_code == 202
        assert r_sync.json()["status"] == "ok"

        r_pers = client.post("/v1/chat/persona", headers=headers, json={"persona": "critic"})
        assert r_pers.status_code == 200
        assert r_pers.json()["active_persona"] == "critic"
        assert any(m["role"] == "system_event" for m in fake_db.tables["messages"])


def test_chat_messages_streams_sse_and_replays_idempotently() -> None:
    client, fake_db, secret, user_id = _build_test_client()
    headers = _auth_header(secret, user_id)
    msg_uuid = str(uuid4())

    sse_body = (
        'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"there!"}}]}\n\n'
        'data: {"choices":[],"usage":{"prompt_tokens":32,"completion_tokens":4}}\n\n'
        "data: [DONE]\n\n"
    )

    with client:
        with respx.mock(assert_all_called=True) as mock:
            route = mock.post(GROQ_CHAT_URL).mock(
                return_value=httpx.Response(
                    200,
                    headers={"content-type": "text/event-stream"},
                    content=sse_body.encode("utf-8"),
                )
            )
            resp1 = client.post(
                "/v1/chat/messages",
                headers=headers,
                json={"client_msg_id": msg_uuid, "content": "Hello"},
            )
            assert resp1.status_code == 200
            assert "event: meta" in resp1.text
            assert "Hi " in resp1.text
            assert "there!" in resp1.text
            assert "event: done" in resp1.text
            assert route.call_count == 1

            # Retry with same client_msg_id -> replays without calling Groq again
            resp2 = client.post(
                "/v1/chat/messages",
                headers=headers,
                json={"client_msg_id": msg_uuid, "content": "Hello"},
            )
            assert resp2.status_code == 200
            assert "Hi there!" in resp2.text
            assert route.call_count == 1

        # Verify usage endpoint reflects recorded tokens and hides secrets
        usage_resp = client.get("/v1/usage", headers=headers)
        assert usage_resp.status_code == 200
        usage_json = usage_resp.json()
        assert usage_json["today_tokens_in"] == 32
        assert usage_json["today_tokens_out"] == 4
        assert "fake-groq-key-one" not in json.dumps(usage_json)
        assert len([m for m in fake_db.tables["messages"] if m["role"] == "user"]) == 1


def test_slash_persona_command_executes_without_llm() -> None:
    client, fake_db, secret, user_id = _build_test_client()
    headers = _auth_header(secret, user_id)

    with client:
        resp = client.post(
            "/v1/chat/messages",
            headers=headers,
            json={"client_msg_id": str(uuid4()), "content": "/persona mentor"},
        )
        assert resp.status_code == 200
        assert "Mentor" in resp.text
        assert fake_db.tables["conversation_state"][0]["active_persona"] == "mentor"
