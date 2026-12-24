"""User-scoped Gmail accounts, email digests, and push-token repository (RULES.md)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def get_gmail_account(
    user_id: UUID,
    db: SupabaseRestClient,
) -> dict[str, Any] | None:
    rows = await db.select(
        "gmail_accounts",
        params={"user_id": f"eq.{user_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def update_gmail_account(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "gmail_accounts",
        params={"user_id": f"eq.{user_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def list_email_digests(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    importance: str | None = None,
    sender_query: str | None = None,
    limit: int = 10,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "order": "received_at.desc",
        "limit": str(min(20, max(1, limit))),
        "select": (
            "id,gmail_message_id,thread_id,from_name,from_addr,subject,"
            "received_at,importance,summary,action_items,deadlines,"
            "sender_type,injection_suspected,confidence,urgent,urgent_reason,created_at"
        ),
    }
    if importance in ("high", "normal", "low"):
        params["importance"] = f"eq.{importance}"
    if sender_query and sender_query.strip():
        clean = sender_query.strip().replace(",", " ")
        params["or"] = f"(from_addr.ilike.*{clean}*,from_name.ilike.*{clean}*)"
    return await db.select("email_digests", params=params)


async def get_email_digest_by_id(
    user_id: UUID,
    db: SupabaseRestClient,
    digest_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "email_digests",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{digest_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def get_email_digest_by_gmail_id(
    user_id: UUID,
    db: SupabaseRestClient,
    gmail_message_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "email_digests",
        params={
            "user_id": f"eq.{user_id}",
            "gmail_message_id": f"eq.{gmail_message_id}",
            "select": "*",
        },
    )
    return rows[0] if rows else None


async def existing_gmail_message_ids(
    user_id: UUID,
    db: SupabaseRestClient,
    gmail_ids: list[str],
) -> set[str]:
    if not gmail_ids:
        return set()
    joined = ",".join(gmail_ids)
    rows = await db.select(
        "email_digests",
        params={
            "user_id": f"eq.{user_id}",
            "gmail_message_id": f"in.({joined})",
            "select": "gmail_message_id",
        },
    )
    return {str(r["gmail_message_id"]) for r in rows if r.get("gmail_message_id")}


async def upsert_email_digest(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    rows = await db.insert(
        "email_digests",
        {**payload, "user_id": str(user_id)},
        on_conflict="user_id,gmail_message_id",
    )
    return rows[0]


async def delete_expired_email_digests(
    user_id: UUID,
    db: SupabaseRestClient,
) -> int:
    now_iso = datetime.now(UTC).isoformat()
    rows = await db.delete(
        "email_digests",
        params={"user_id": f"eq.{user_id}", "expires_at": f"lt.{now_iso}"},
    )
    return len(rows)


async def get_user_triage_settings(
    user_id: UUID,
    db: SupabaseRestClient,
) -> dict[str, Any]:
    rows = await db.select(
        "profiles",
        params={"user_id": f"eq.{user_id}", "select": "settings"},
    )
    if not rows:
        return {}
    settings = rows[0].get("settings")
    if not isinstance(settings, dict):
        return {}
    triage = settings.get("triage")
    return dict(triage) if isinstance(triage, dict) else {}


async def list_user_push_tokens(
    user_id: UUID,
    db: SupabaseRestClient,
) -> list[str]:
    rows = await db.select(
        "push_tokens",
        params={"user_id": f"eq.{user_id}", "select": "expo_token"},
    )
    return [str(r["expo_token"]) for r in rows if r.get("expo_token")]


async def list_unalerted_urgent(
    user_id: UUID, db: SupabaseRestClient, *, limit: int = 5
) -> list[dict[str, Any]]:
    """Urgent mail from the last two days that no phone has shown yet (MAIL-10)."""
    return await db.select(
        "email_digests",
        params={
            "user_id": f"eq.{user_id}",
            "urgent": "eq.true",
            "alerted_at": "is.null",
            "injection_suspected": "eq.false",
            "received_at": f"gt.{(datetime.now(UTC) - timedelta(days=2)).isoformat()}",
            "order": "received_at.desc",
            "limit": str(limit),
            "select": "id,gmail_message_id,from_name,from_addr,subject,summary,urgent_reason",
        },
    )


async def mark_alerted(user_id: UUID, db: SupabaseRestClient, digest_ids: list[str]) -> None:
    if not digest_ids:
        return
    await db.update(
        "email_digests",
        params={"user_id": f"eq.{user_id}", "id": f"in.({','.join(digest_ids)})"},
        payload={"alerted_at": datetime.now(UTC).isoformat()},
    )
