"""Scheduler, briefings, reminders, and push token repository (RULES.md)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def db_keepalive_ping(db: SupabaseRestClient) -> bool:
    """Trivial query keeping free Supabase Postgres active on scheduled ticks (Arch §15.3)."""
    if not db.is_configured:
        return False
    await db.select("profiles", params={"limit": "1", "select": "user_id"})
    return True


async def claim_job_run(
    db: SupabaseRestClient,
    *,
    kind: str,
    slot: str,
) -> bool:
    """Atomically claim (kind, slot) in job_runs; return False if already claimed (BRF-05)."""
    existing = await db.select(
        "job_runs",
        params={"kind": f"eq.{kind}", "slot": f"eq.{slot}", "select": "id,status"},
    )
    if existing:
        return False
    try:
        rows = await db.insert(
            "job_runs",
            {"kind": kind, "slot": slot, "status": "running"},
            ignore_duplicates=True,
        )
        return len(rows) > 0
    except Exception:
        return False


async def finish_job_run(
    db: SupabaseRestClient,
    *,
    kind: str,
    slot: str,
    status: str,
    details: dict[str, Any] | None = None,
) -> None:
    await db.update(
        "job_runs",
        params={"kind": f"eq.{kind}", "slot": f"eq.{slot}"},
        payload={
            "status": status,
            "details": details or {},
            "finished_at": datetime.now(UTC).isoformat(),
        },
    )


async def list_all_profiles(db: SupabaseRestClient) -> list[dict[str, Any]]:
    return await db.select(
        "profiles",
        params={"select": "user_id,display_name,role,timezone,settings"},
    )


async def get_user_profile(
    user_id: UUID,
    db: SupabaseRestClient,
) -> dict[str, Any] | None:
    rows = await db.select(
        "profiles",
        params={
            "user_id": f"eq.{user_id}",
            "select": "user_id,display_name,role,timezone,settings",
        },
    )
    return rows[0] if rows else None


async def update_user_profile(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "profiles",
        params={"user_id": f"eq.{user_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def get_briefing_for_slot(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    kind: str,
    slot_date: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "briefings",
        params={
            "user_id": f"eq.{user_id}",
            "kind": f"eq.{kind}",
            "slot_date": f"eq.{slot_date}",
            "select": "*",
        },
    )
    return rows[0] if rows else None


async def insert_briefing(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    kind: str,
    slot_date: str,
    content_md: str,
    cards: list[dict[str, Any]],
    message_id: str | None = None,
) -> dict[str, Any]:
    rows = await db.insert(
        "briefings",
        {
            "user_id": str(user_id),
            "kind": kind,
            "slot_date": slot_date,
            "content_md": content_md,
            "cards": cards,
            "message_id": message_id,
        },
        on_conflict="user_id,kind,slot_date",
    )
    return rows[0]


async def get_briefing_by_id(
    user_id: UUID,
    db: SupabaseRestClient,
    briefing_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "briefings",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{briefing_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def list_briefings(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    limit: int = 10,
) -> list[dict[str, Any]]:
    return await db.select(
        "briefings",
        params={
            "user_id": f"eq.{user_id}",
            "order": "created_at.desc",
            "limit": str(min(20, max(1, limit))),
            "select": "id,kind,slot_date,content_md,cards,message_id,created_at",
        },
    )


async def list_recurring_events(
    user_id: UUID,
    db: SupabaseRestClient,
) -> list[dict[str, Any]]:
    rows = await db.select(
        "events",
        params={
            "user_id": f"eq.{user_id}",
            "deleted_at": "is.null",
            "select": "id,title,start_at,recurrence,remind_offsets",
        },
    )
    return [r for r in rows if str(r.get("recurrence") or "").strip()]


async def list_recurring_tasks(
    user_id: UUID,
    db: SupabaseRestClient,
) -> list[dict[str, Any]]:
    rows = await db.select(
        "tasks",
        params={
            "user_id": f"eq.{user_id}",
            "deleted_at": "is.null",
            "select": "id,title,status,due_at,due_is_date_only,recurrence,remind_offsets",
        },
    )
    return [
        r
        for r in rows
        if r.get("status") in ("todo", "in_progress")
        and r.get("due_at")
        and str(r.get("recurrence") or "").strip()
    ]


async def upsert_reminder(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    target_type: str,
    target_id: str,
    fire_at: str,
) -> None:
    await db.insert(
        "reminders",
        {
            "user_id": str(user_id),
            "target_type": target_type,
            "target_id": target_id,
            "fire_at": fire_at,
        },
        ignore_duplicates=True,
    )


async def delete_push_token(
    user_id: UUID,
    db: SupabaseRestClient,
    expo_token: str,
) -> None:
    await db.delete(
        "push_tokens",
        params={"user_id": f"eq.{user_id}", "expo_token": f"eq.{expo_token}"},
    )


async def list_upcoming_reminders(
    user_id: UUID, db: SupabaseRestClient, *, limit: int = 60
) -> list[dict[str, Any]]:
    """Unsent reminders with their titles, for alarms on the phone (NOT-05)."""
    rows = await db.select(
        "reminders",
        params={
            "user_id": f"eq.{user_id}",
            "sent_at": "is.null",
            "fire_at": f"gt.{datetime.now(UTC).isoformat()}",
            "order": "fire_at.asc",
            "limit": str(limit),
            "select": "id,target_type,target_id,fire_at",
        },
    )
    titles: dict[str, str] = {}
    for table, kind in (("tasks", "task"), ("events", "event")):
        ids = sorted({str(r["target_id"]) for r in rows if r.get("target_type") == kind})
        if ids:
            found = await db.select(
                table,
                params={
                    "user_id": f"eq.{user_id}",
                    "id": f"in.({','.join(ids)})",
                    "deleted_at": "is.null",
                    "select": "id,title",
                },
            )
            titles.update({str(f["id"]): str(f["title"]) for f in found})
    return [
        {
            "id": str(r["id"]),
            "type": r["target_type"],
            "target": str(r["target_id"]),
            "at": int(
                datetime.fromisoformat(str(r["fire_at"]).replace("Z", "+00:00")).timestamp() * 1000
            ),
            "title": titles[str(r["target_id"])],
        }
        for r in rows
        if str(r["target_id"]) in titles
    ]
