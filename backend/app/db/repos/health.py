"""Health logs, goals, and phone usage (HLTH, FOCUS). user_id is always the first argument."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient
from app.errors import APIError


async def insert_health_log(
    user_id: UUID, db: SupabaseRestClient, payload: dict[str, Any]
) -> dict[str, Any]:
    rows = await db.insert("health_logs", {**payload, "user_id": str(user_id)})
    return rows[0]


async def list_health_logs(
    user_id: UUID, db: SupabaseRestClient, *, start: str, end: str, limit: int = 300
) -> list[dict[str, Any]]:
    return await db.select(
        "health_logs",
        params={
            "user_id": f"eq.{user_id}",
            "and": f"(logged_at.gte.{start},logged_at.lt.{end})",
            "order": "logged_at.asc",
            "limit": str(limit),
            "select": "id,kind,logged_at,title,meal,quantity,amount,"
            "kcal,protein_g,carbs_g,fat_g,fibre_g,estimated",
        },
    )


async def latest_weight(user_id: UUID, db: SupabaseRestClient) -> float | None:
    rows = await db.select(
        "health_logs",
        params={
            "user_id": f"eq.{user_id}",
            "kind": "eq.weight",
            "order": "logged_at.desc",
            "limit": "1",
            "select": "amount",
        },
    )
    if rows and rows[0].get("amount"):
        return float(rows[0]["amount"])
    goals = await get_health_goals(user_id, db)
    return float(goals["weight_kg"]) if goals and goals.get("weight_kg") else None


async def delete_health_log(
    user_id: UUID, db: SupabaseRestClient, log_id: str
) -> dict[str, Any] | None:
    rows = await db.delete(
        "health_logs", params={"user_id": f"eq.{user_id}", "id": f"eq.{log_id}"}
    )
    return rows[0] if rows else None


async def get_health_log(
    user_id: UUID, db: SupabaseRestClient, log_id: str
) -> dict[str, Any] | None:
    rows = await db.select(
        "health_logs", params={"user_id": f"eq.{user_id}", "id": f"eq.{log_id}", "select": "*"}
    )
    return rows[0] if rows else None


async def update_health_log(
    user_id: UUID, db: SupabaseRestClient, log_id: str, patch: dict[str, Any]
) -> dict[str, Any] | None:
    rows = await db.update(
        "health_logs", params={"user_id": f"eq.{user_id}", "id": f"eq.{log_id}"}, payload=patch
    )
    return rows[0] if rows else None


async def get_health_goals(user_id: UUID, db: SupabaseRestClient) -> dict[str, Any] | None:
    rows = await db.select("health_goals", params={"user_id": f"eq.{user_id}", "select": "*"})
    return rows[0] if rows else None


async def upsert_health_goals(
    user_id: UUID, db: SupabaseRestClient, payload: dict[str, Any]
) -> dict[str, Any]:
    rows = await db.insert(
        "health_goals", {**payload, "user_id": str(user_id)}, on_conflict="user_id"
    )
    return rows[0]


async def list_usage_days(
    user_id: UUID, db: SupabaseRestClient, *, limit: int = 7
) -> list[dict[str, Any]]:
    params = {
        "user_id": f"eq.{user_id}",
        "order": "day.desc",
        "limit": str(limit),
        "select": "day,screen_min,pickups,distracting_min,focus_min,apps,desktop,updated_at",
    }
    try:
        return await db.select("usage_days", params=params)
    except APIError:
        # Migration 0009 hasn't been run yet, so there is no computer column to read.
        params["select"] = params["select"].replace("desktop,", "")
        return await db.select("usage_days", params=params)
