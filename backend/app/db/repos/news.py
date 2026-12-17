"""User-scoped news_sources and news_items repository (RULES.md, NEWS-01..07)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient


async def list_news_sources(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    enabled_only: bool = False,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "order": "created_at.asc",
        "select": (
            "id,name,url,topics,adapter,enabled,failure_count,last_error,"
            "last_success_at,last_fetch_at,etag,last_modified,weight,created_at,updated_at"
        ),
    }
    if enabled_only:
        params["enabled"] = "eq.true"
    return await db.select("news_sources", params=params)


async def get_news_source(
    user_id: UUID,
    db: SupabaseRestClient,
    source_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "news_sources",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{source_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def update_news_source(
    user_id: UUID,
    db: SupabaseRestClient,
    source_id: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    rows = await db.update(
        "news_sources",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{source_id}"},
        payload=payload,
    )
    return rows[0] if rows else None


async def create_news_source(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    name: str,
    url: str,
    topics: list[str] | None = None,
    link_selector: str | None = None,
) -> dict[str, Any]:
    adapter: dict[str, Any] = {"strategy": "auto"}
    if link_selector and link_selector.strip():
        adapter["link_selector"] = link_selector.strip()
    rows = await db.insert(
        "news_sources",
        {
            "user_id": str(user_id),
            "name": name.strip(),
            "url": url.strip(),
            "topics": [t.strip().lower() for t in (topics or []) if t.strip()],
            "adapter": adapter,
            "enabled": True,
        },
    )
    return rows[0]


async def delete_news_source(
    user_id: UUID,
    db: SupabaseRestClient,
    source_id: str,
) -> list[dict[str, Any]]:
    return await db.delete(
        "news_sources",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{source_id}"},
    )


async def list_news_items(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    topic: str | None = None,
    limit: int = 20,
) -> list[dict[str, Any]]:
    params: dict[str, str] = {
        "user_id": f"eq.{user_id}",
        "order": "score.desc,fetched_at.desc",
        "limit": str(min(20, max(1, limit))),
        "select": (
            "id,source_id,url,canonical_url,title,published_at,"
            "summary,topics,score,fetched_at"
        ),
    }
    if topic and topic.strip():
        clean = topic.strip().lower().replace(",", " ")
        params["topics"] = f"cs.{{{clean}}}"
    return await db.select("news_items", params=params)


async def get_news_item_by_id(
    user_id: UUID,
    db: SupabaseRestClient,
    item_id: str,
) -> dict[str, Any] | None:
    rows = await db.select(
        "news_items",
        params={"user_id": f"eq.{user_id}", "id": f"eq.{item_id}", "select": "*"},
    )
    return rows[0] if rows else None


async def existing_canonical_urls(
    user_id: UUID,
    db: SupabaseRestClient,
    urls: list[str],
) -> set[str]:
    if not urls:
        return set()
    rows = await db.select(
        "news_items",
        params={
            "user_id": f"eq.{user_id}",
            "order": "fetched_at.desc",
            "limit": "200",
            "select": "canonical_url",
        },
    )
    wanted = set(urls)
    return {
        str(r["canonical_url"])
        for r in rows
        if r.get("canonical_url") and str(r["canonical_url"]) in wanted
    }


async def recent_news_titles(
    user_id: UUID,
    db: SupabaseRestClient,
    *,
    limit: int = 100,
) -> list[str]:
    rows = await db.select(
        "news_items",
        params={
            "user_id": f"eq.{user_id}",
            "order": "fetched_at.desc",
            "limit": str(limit),
            "select": "title",
        },
    )
    return [str(r["title"]) for r in rows if r.get("title")]


async def upsert_news_item(
    user_id: UUID,
    db: SupabaseRestClient,
    payload: dict[str, Any],
) -> dict[str, Any]:
    rows = await db.insert(
        "news_items",
        {**payload, "user_id": str(user_id)},
        on_conflict="user_id,canonical_url",
    )
    return rows[0]


async def delete_expired_news_items(
    user_id: UUID,
    db: SupabaseRestClient,
) -> int:
    now_iso = datetime.now(UTC).isoformat()
    rows = await db.delete(
        "news_items",
        params={"user_id": f"eq.{user_id}", "expires_at": f"lt.{now_iso}"},
    )
    return len(rows)


async def get_user_news_topics(
    user_id: UUID,
    db: SupabaseRestClient,
) -> list[str]:
    rows = await db.select(
        "profiles",
        params={"user_id": f"eq.{user_id}", "select": "settings"},
    )
    if not rows:
        return []
    settings = rows[0].get("settings")
    if not isinstance(settings, dict):
        return []
    raw_topics = settings.get("news_topics")
    if not isinstance(raw_topics, list):
        return []
    return [str(t).strip() for t in raw_topics if str(t).strip()]
