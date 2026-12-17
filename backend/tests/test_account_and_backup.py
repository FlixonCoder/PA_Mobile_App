"""Tests for user data export, permanent deletion, and backup/restore round-trip (P7-6, P7-8)."""

from __future__ import annotations

import gzip
import importlib.util
import json
import sys
import time
from pathlib import Path
from typing import Any
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.api.routers.account import DELETE_CONFIRMATION_PHRASE
from app.config import Settings
from app.db.client import SupabaseRestClient
from app.main import create_app
from app.state import AppServices

BACKUP_SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "backup_db.py"
_SPEC = importlib.util.spec_from_file_location("backup_db", BACKUP_SCRIPT_PATH)
assert _SPEC is not None and _SPEC.loader is not None
backup_db = importlib.util.module_from_spec(_SPEC)
sys.modules["backup_db"] = backup_db
_SPEC.loader.exec_module(backup_db)


class AccountFakeDB(SupabaseRestClient):
    """Fake Supabase DB supporting multi-user isolation, delete, and profile reset."""

    def __init__(self) -> None:
        self._base_url = "https://mock.supabase.co"
        self._service_key = "mock"
        self._owns_client = False
        self.tables: dict[str, list[dict[str, Any]]] = {
            "profiles": [],
            "projects": [],
            "project_blocks": [],
            "tasks": [],
            "events": [],
            "messages": [],
            "conversation_state": [],
            "memory_facts": [],
            "memory_chunks": [],
            "index_queue": [],
            "email_digests": [],
            "gmail_accounts": [],
            "news_sources": [],
            "news_items": [],
            "briefings": [],
            "reminders": [],
            "push_tokens": [],
            "pending_actions": [],
            "audit_log": [],
            "llm_usage": [],
        }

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
        if "limit" in params:
            rows = rows[: int(params["limit"])]
        select_cols = params.get("select", "*")
        if select_cols != "*":
            wanted = {c.strip() for c in select_cols.split(",")}
            return [{k: v for k, v in r.items() if k in wanted} for r in rows]
        return [dict(r) for r in rows]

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
            for k, expr in params.items():
                if expr.startswith("eq.") and str(r.get(k)) != expr[3:]:
                    matched = False
                    break
            if matched:
                r.update(payload)
                updated.append(dict(r))
        return updated

    async def delete(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = self.tables.get(table, [])
        kept: list[dict[str, Any]] = []
        removed: list[dict[str, Any]] = []
        for r in rows:
            matched = True
            for k, expr in params.items():
                if expr.startswith("eq.") and str(r.get(k)) != expr[3:]:
                    matched = False
                    break
            if matched:
                removed.append(dict(r))
            else:
                kept.append(r)
        self.tables[table] = kept
        return removed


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


def _build_client() -> tuple[TestClient, AccountFakeDB, str, str, str]:
    secret = "account-test-jwt-secret-32-chars!"
    user_a = str(uuid4())
    user_b = str(uuid4())
    settings = Settings(
        env="test",
        supabase_jwt_secret=SecretStr(secret),
        groq_key_1=SecretStr("fake-" + "key-1"),
        owner_user_id=user_a,
    )
    app = create_app(settings)
    fake_db = AccountFakeDB()
    fake_db.tables["profiles"].extend(
        [
            {"user_id": user_a, "display_name": "Alice", "settings": {"news_topics": ["AI"]}},
            {"user_id": user_b, "display_name": "Bob", "settings": {"news_topics": ["Finance"]}},
        ]
    )
    fake_db.tables["tasks"].extend(
        [
            {"id": str(uuid4()), "user_id": user_a, "title": "Alice task"},
            {"id": str(uuid4()), "user_id": user_b, "title": "Bob task"},
        ]
    )
    fake_db.tables["gmail_accounts"].append(
        {
            "id": str(uuid4()),
            "user_id": user_a,
            "email": "alice@gmail.com",
            "status": "connected",
            "refresh_token_enc": "TOP_SECRET_ENCRYPTED_BLOB",
        }
    )
    fake_db.tables["memory_facts"].append(
        {"id": str(uuid4()), "user_id": user_a, "statement": "Alice drinks pour-over coffee"}
    )

    app.state.services = AppServices(settings, db_client=fake_db)
    return TestClient(app), fake_db, secret, user_a, user_b


def test_export_user_data_excludes_secrets_and_isolates_users() -> None:
    client, _db, secret, user_a, _user_b = _build_client()
    headers = _auth_header(secret, user_a)

    with client:
        resp = client.post("/v1/export", headers=headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["schema_version"] == "1.0"
        assert body["user_id"] == user_a
        assert body["counts"]["tasks"] == 1
        assert body["data"]["tasks"][0]["title"] == "Alice task"
        assert body["data"]["gmail_status"][0]["email"] == "alice@gmail.com"
        assert "refresh_token_enc" not in json.dumps(body)
        assert "TOP_SECRET_ENCRYPTED_BLOB" not in json.dumps(body)
        assert "Bob task" not in json.dumps(body)


def test_delete_all_user_data_requires_exact_confirmation_and_preserves_other_users() -> None:
    client, fake_db, secret, user_a, user_b = _build_client()
    headers = _auth_header(secret, user_a)

    with client:
        bad = client.post(
            "/v1/account/delete-data",
            headers=headers,
            json={"confirmation": "delete"},
        )
        assert bad.status_code == 400
        assert bad.json()["error"]["code"] == "CONFIRMATION_REQUIRED"

        ok = client.post(
            "/v1/account/delete-data",
            headers=headers,
            json={"confirmation": DELETE_CONFIRMATION_PHRASE},
        )
        assert ok.status_code == 200
        assert ok.json()["deleted"] is True

    assert [t for t in fake_db.tables["tasks"] if t["user_id"] == user_a] == []
    assert [f for f in fake_db.tables["memory_facts"] if f["user_id"] == user_a] == []
    assert [g for g in fake_db.tables["gmail_accounts"] if g["user_id"] == user_a] == []
    assert [t for t in fake_db.tables["tasks"] if t["user_id"] == user_b] != []
    profile_a = next(p for p in fake_db.tables["profiles"] if p["user_id"] == user_a)
    assert profile_a["display_name"] is None
    assert profile_a["settings"] == {}


def test_backup_and_restore_roundtrip_and_tamper_detection(tmp_path: Path) -> None:
    snapshot = {
        "profiles": [{"id": "u1", "display_name": "Pilot Owner", "settings": {}}],
        "tasks": [{"id": "t1", "user_id": "u1", "title": "Backup task"}],
        "gmail_accounts": [{"user_id": "u1", "refresh_token_enc": "SHOULD_BE_STRIPPED"}],
    }
    archive, checksum = backup_db.write_json_backup(snapshot, tmp_path, timestamp="20261217-120000")
    assert archive.is_file()
    assert checksum.is_file()

    restored_db: dict[str, list[dict[str, Any]]] = {}

    def _restore(table: str, rows: list[dict[str, Any]]) -> None:
        restored_db[table] = list(rows)

    counts = backup_db.simulate_restore_roundtrip(archive, _restore)
    assert counts["tasks"] == 1
    assert restored_db["tasks"][0]["title"] == "Backup task"
    assert restored_db["profiles"][0]["display_name"] == "Pilot Owner"

    # Tampering with archive triggers SHA-256 verification failure
    bad_gz = gzip.compress(b'{"schema_version":"1.0","tables":{}}')
    archive.write_bytes(bad_gz)
    try:
        backup_db.verify_json_backup(archive)
        raise AssertionError("Expected checksum mismatch ValueError")
    except ValueError as exc:
        assert "Checksum mismatch" in str(exc)
