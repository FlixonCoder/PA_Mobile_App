"""Phase 6 briefings, RRULE reminders, quiet hours, catch-up, and tick tests."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.briefings.generator import BriefingGenerator
from app.config import Settings
from app.llm.budget import TokenEstimator
from app.llm.client import GroqClient
from app.llm.key_pool import KeyPool
from app.llm.registry import load_model_registry
from app.main import create_app
from app.memory.embed import LocalEmbedder
from app.memory.indexer import IndexWorker
from app.notifications.push import PushService, is_within_quiet_hours
from app.scheduler.reminders import expand_rrule_occurrences, materialize_reminders_for_user
from app.scheduler.runner import TickRunner
from app.state import AppServices


class SchedulerFakeDB:
    is_configured = True

    def __init__(self) -> None:
        self._seq = 0
        self.tables: dict[str, list[dict[str, Any]]] = {
            "profiles": [],
            "events": [],
            "tasks": [],
            "projects": [],
            "reminders": [],
            "push_tokens": [],
            "briefings": [],
            "job_runs": [],
            "messages": [],
            "conversation_state": [],
            "pending_actions": [],
            "audit_log": [],
            "email_digests": [],
            "news_items": [],
            "news_sources": [],
            "gmail_accounts": [],
            "memory_facts": [],
            "index_queue": [],
            "llm_usage": [],
        }

    async def select(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = [dict(r) for r in self.tables.get(table, [])]
        for k, expr in params.items():
            if k in ("select", "order", "limit", "or", "and"):
                continue
            if expr.startswith("eq."):
                val = expr[3:]
                if val == "true":
                    rows = [r for r in rows if r.get(k) is True]
                elif val == "false":
                    rows = [r for r in rows if r.get(k) is False]
                else:
                    rows = [r for r in rows if str(r.get(k)) == val]
            elif expr == "is.null":
                rows = [r for r in rows if r.get(k) is None]
        if "limit" in params:
            rows = rows[: int(params["limit"])]
        return rows

    async def insert(
        self,
        table: str,
        payload: dict[str, Any] | list[dict[str, Any]],
        *,
        on_conflict: str | None = None,
        ignore_duplicates: bool = False,
    ) -> list[dict[str, Any]]:
        items = payload if isinstance(payload, list) else [payload]
        bucket = self.tables.setdefault(table, [])
        inserted: list[dict[str, Any]] = []
        for raw in items:
            row = dict(raw)
            if table == "messages":
                self._seq += 1
                row.setdefault("seq", self._seq)
            row.setdefault("id", str(uuid4()))
            if ignore_duplicates and table == "reminders":
                dup = any(
                    r.get("target_type") == row.get("target_type")
                    and r.get("target_id") == row.get("target_id")
                    and r.get("fire_at") == row.get("fire_at")
                    for r in bucket
                )
                if dup:
                    continue
            if ignore_duplicates and table == "job_runs":
                dup = any(
                    r.get("kind") == row.get("kind") and r.get("slot") == row.get("slot")
                    for r in bucket
                )
                if dup:
                    continue
            if on_conflict == "user_id,kind,slot_date":
                bucket[:] = [
                    r
                    for r in bucket
                    if not (
                        str(r.get("user_id")) == str(row.get("user_id"))
                        and r.get("kind") == row.get("kind")
                        and r.get("slot_date") == row.get("slot_date")
                    )
                ]
            bucket.append(row)
            inserted.append(dict(row))
        return inserted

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

    async def delete(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = self.tables.get(table, [])
        kept: list[dict[str, Any]] = []
        removed: list[dict[str, Any]] = []
        for r in rows:
            match = all(
                str(r.get(k)) == expr[3:]
                for k, expr in params.items()
                if expr.startswith("eq.")
            )
            if match and not any(k == "expires_at" for k in params):
                removed.append(r)
            else:
                kept.append(r)
        self.tables[table] = kept
        return removed

    async def close(self) -> None:
        return None


@pytest.mark.asyncio
async def test_rrule_materialization_14_days_ahead_and_idempotency() -> None:
    now = datetime(2026, 12, 17, 6, 0, tzinfo=UTC)
    occs = expand_rrule_occurrences(
        "2026-12-17T09:00:00Z",
        "weekdays",
        window_start=now,
        window_end=now + timedelta(days=14),
    )
    assert len(occs) == 10
    assert all(occ.weekday() < 5 for occ in occs)

    uid = uuid4()
    db = SchedulerFakeDB()
    db.tables["events"].append(
        {
            "id": str(uuid4()),
            "user_id": str(uid),
            "title": "Standup",
            "start_at": "2026-12-17T09:00:00Z",
            "recurrence": "FREQ=DAILY",
            "remind_offsets": [10],
            "deleted_at": None,
        }
    )

    c1 = await materialize_reminders_for_user(
        uid, db, days_ahead=14, now=now  # type: ignore[arg-type]
    )
    assert c1 >= 14
    saved_after_first = len(db.tables["reminders"])
    assert saved_after_first >= 14

    # Repeat materialization must not insert duplicates
    await materialize_reminders_for_user(
        uid, db, days_ahead=14, now=now  # type: ignore[arg-type]
    )
    assert len(db.tables["reminders"]) == saved_after_first


@pytest.mark.asyncio
async def test_quiet_hours_and_stale_token_cleanup() -> None:
    settings = {"quiet_hours": {"enabled": True, "start": "22:30", "end": "07:00"}}
    # 23:00 IST == 17:30 UTC
    ist_night = datetime(2026, 12, 17, 17, 30, tzinfo=UTC)
    # 10:00 IST == 04:30 UTC
    ist_day = datetime(2026, 12, 17, 4, 30, tzinfo=UTC)

    assert is_within_quiet_hours(settings, "Asia/Kolkata", now=ist_night) is True
    assert is_within_quiet_hours(settings, "Asia/Kolkata", now=ist_day) is False

    uid = uuid4()
    db = SchedulerFakeDB()
    db.tables["push_tokens"].extend(
        [
            {"user_id": str(uid), "expo_token": "ExponentPushToken[good]"},
            {"user_id": str(uid), "expo_token": "ExponentPushToken[dead]"},
        ]
    )

    sent_batches: list[Any] = []

    def _expo_handler(req: httpx.Request) -> httpx.Response:
        sent_batches.append(json.loads(req.content.decode("utf-8")))
        return httpx.Response(
            200,
            json={
                "data": [
                    {"status": "ok", "id": "rec-1"},
                    {"status": "error", "details": {"error": "DeviceNotRegistered"}},
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(_expo_handler)) as http:
        push = PushService(db, http_client=http)  # type: ignore[arg-type]

        # Non-critical briefing suppressed in quiet hours
        suppressed = await push.send_to_user(
            uid,
            title="Briefing",
            body="Morning",
            channel="briefings",
            critical=False,
            settings=settings,
            now=ist_night,
        )
        assert suppressed["suppressed"] == "quiet_hours"
        assert len(sent_batches) == 0

        # Critical alert sends and prunes dead token
        res = await push.send_to_user(
            uid,
            title="Alert",
            body="Reconnect Gmail",
            channel="alerts",
            critical=True,
            settings=settings,
            now=ist_night,
        )
        assert res["sent"] == 1
        assert res["pruned"] == 1
        remaining = [t["expo_token"] for t in db.tables["push_tokens"]]
        assert remaining == ["ExponentPushToken[good]"]


@pytest.mark.asyncio
async def test_briefing_idempotency_and_evening_reschedule_proposals() -> None:
    uid = uuid4()
    db = SchedulerFakeDB()
    db.tables["profiles"].append(
        {"user_id": str(uid), "timezone": "Asia/Kolkata", "settings": {}}
    )
    db.tables["tasks"].append(
        {
            "id": str(uuid4()),
            "user_id": str(uid),
            "title": "Submit GST filing",
            "status": "todo",
            "priority": 1,
            "due_at": "2026-12-16T10:00:00Z",  # overdue/slipped
            "deleted_at": None,
        }
    )

    reg = load_model_registry(Path(__file__).resolve().parents[1] / "app/llm/models.yaml")
    pool = KeyPool({}, reg)
    groq = GroqClient(pool, reg)
    gen = BriefingGenerator(db, groq)  # type: ignore[arg-type]

    now = datetime(2026, 12, 17, 4, 0, tzinfo=UTC)
    r1 = await gen.generate(uid, "morning", slot_date="2026-12-17", send_push=False, now=now)
    r2 = await gen.generate(uid, "morning", slot_date="2026-12-17", send_push=False, now=now)
    assert r1["status"] == "created"
    assert r2["status"] == "already_exists"
    assert len(db.tables["briefings"]) == 1
    assert len(db.tables["messages"]) == 1

    ev_res = await gen.generate(uid, "evening", slot_date="2026-12-17", send_push=False, now=now)
    assert ev_res["status"] == "created"
    # Evening wrap-up proposes update_task in pending_actions without mutating task directly
    assert len(db.tables["pending_actions"]) == 1
    pa = db.tables["pending_actions"][0]
    assert pa["source"] == "briefing"
    assert pa["risk"] == "high"
    assert pa["status"] == "proposed"
    assert db.tables["tasks"][0]["due_at"] == "2026-12-16T10:00:00Z"
    await groq.close()


@pytest.mark.asyncio
async def test_tick_runner_idempotency_and_catch_up_on_open() -> None:
    uid = uuid4()
    db = SchedulerFakeDB()
    db.tables["profiles"].append(
        {
            "user_id": str(uid),
            "timezone": "Asia/Kolkata",
            "settings": {"briefings": {"morning_time": "07:00"}},
        }
    )

    reg = load_model_registry(Path(__file__).resolve().parents[1] / "app/llm/models.yaml")
    pool = KeyPool({}, reg)
    groq = GroqClient(pool, reg)
    embedder = LocalEmbedder()

    class _NoopGmail:
        async def sync_user(self, _u: UUID) -> dict[str, Any]:
            return {"ingested": 0}

    class _NoopNews:
        async def refresh_user(self, _u: UUID) -> dict[str, Any]:
            return {"ingested": 0}

    runner = TickRunner(
        db=db,  # type: ignore[arg-type]
        groq=groq,
        estimator=TokenEstimator(),
        embedder=embedder,
        index_worker=IndexWorker(db, embedder),  # type: ignore[arg-type]
        gmail_sync=_NoopGmail(),  # type: ignore[arg-type]
        news_service=_NoopNews(),  # type: ignore[arg-type]
        briefing_generator=BriefingGenerator(db, groq),  # type: ignore[arg-type]
    )

    # 08:30 IST = 03:00 UTC -> missed morning briefing silently recovered on app open
    missed_open = await runner.catch_up_on_open(
        uid, now=datetime(2026, 12, 17, 3, 0, tzinfo=UTC)
    )
    assert "morning" in missed_open["briefings"]
    assert len(db.tables["briefings"]) == 1

    # Duplicate scheduled tick for the same slot executes once then skips
    t1 = await runner.handle_tick(
        "midday", slot="2026-12-17:midday", now=datetime(2026, 12, 17, 6, 30, tzinfo=UTC)
    )
    t2 = await runner.handle_tick(
        "midday", slot="2026-12-17:midday", now=datetime(2026, 12, 17, 6, 35, tzinfo=UTC)
    )
    assert t1["status"] == "ok"
    assert t2["status"] == "duplicate_skipped"
    await groq.close()


def test_reminder_action_internal_tick_and_brief_slash_routes() -> None:
    uid = uuid4()
    secret = "test-jwt-secret-must-be-at-least-32-bytes"
    settings = Settings(
        env="test",
        supabase_jwt_secret=SecretStr(secret),
        tick_secret=SecretStr("tick-secret-xyz"),
    )
    app = create_app(settings)
    db = SchedulerFakeDB()
    db.tables["profiles"].append({"user_id": str(uid), "timezone": "Asia/Kolkata", "settings": {}})
    t_id = str(uuid4())
    db.tables["tasks"].append(
        {"id": t_id, "user_id": str(uid), "title": "Call dentist", "status": "todo"}
    )

    token = jwt.encode(
        {
            "sub": str(uid),
            "aud": "authenticated",
            "role": "authenticated",
            "exp": datetime(2099, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    with TestClient(app) as client:
        services: AppServices = app.state.services
        services.db = db  # type: ignore[assignment]
        services.groq._pool = KeyPool({}, services.registry)
        services.index_worker = IndexWorker(db, services.embedder)  # type: ignore[arg-type]
        services.briefing_generator = BriefingGenerator(db, services.groq)  # type: ignore[arg-type]
        services.tick_runner = TickRunner(
            db=db,  # type: ignore[arg-type]
            groq=services.groq,
            estimator=services.groq.estimator,
            embedder=services.embedder,
            index_worker=services.index_worker,
            gmail_sync=services.gmail_sync,
            news_service=services.news_service,
            briefing_generator=services.briefing_generator,
        )

        snooze_res = client.post(
            "/v1/reminders/action",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "target_type": "task",
                "target_id": t_id,
                "action": "snooze",
                "snooze_minutes": 15,
            },
        )
        assert snooze_res.status_code == 200
        assert snooze_res.json()["status"] == "snoozed"
        assert len(db.tables["reminders"]) == 1

        comp_res = client.post(
            "/v1/reminders/action",
            headers={"Authorization": f"Bearer {token}"},
            json={"target_type": "task", "target_id": t_id, "action": "complete"},
        )
        assert comp_res.status_code == 200
        assert comp_res.json()["status"] == "completed"
        assert db.tables["tasks"][0]["status"] == "done"

        tick_res = client.post(
            "/internal/tick",
            headers={"x-tick-secret": "tick-secret-xyz"},
            json={"kind": "morning", "slot": "2026-12-17:morning"},
        )
        assert tick_res.status_code == 200
        assert tick_res.json()["status"] == "ok"

        slash_res = client.post(
            "/v1/chat/messages",
            headers={"Authorization": f"Bearer {token}"},
            json={"client_msg_id": str(uuid4()), "content": "/brief morning"},
        )
        assert slash_res.status_code == 200
        assert "Morning Briefing" in slash_res.text
