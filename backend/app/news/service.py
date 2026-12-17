"""News refresh orchestration, health tracking, auto-disable alerts, and dedup."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import httpx

from app.db.client import SupabaseRestClient
from app.db.repos.gmail import list_user_push_tokens
from app.db.repos.news import (
    delete_expired_news_items,
    existing_canonical_urls,
    get_user_news_topics,
    list_news_sources,
    recent_news_titles,
    update_news_source,
    upsert_news_item,
)
from app.llm.client import GroqClient
from app.memory.embed import LocalEmbedder
from app.news.digest import summarize_news_batch, tag_and_rank_articles
from app.news.discover import AdapterConfig, discover_links
from app.news.extract import ExtractedArticle, canonicalize_url, extract_article, title_similarity
from app.web.safe_fetch import (
    DnsResolver,
    DomainRateLimiter,
    FetchContentTypeError,
    FetchError,
    FetchTooLargeError,
    RobotsCache,
    SSRFBlockedError,
    safe_fetch,
)

logger = logging.getLogger(__name__)

MAX_NEW_PER_SOURCE = 6
MAX_NEW_PER_REFRESH = 20
FAILURE_DISABLE_THRESHOLD = 5
EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"


class NewsService:
    """Orchestrates polite news fetching, discovery, extraction, dedup, and digesting."""

    def __init__(
        self,
        db: SupabaseRestClient,
        groq: GroqClient,
        embedder: LocalEmbedder,
        *,
        rate_limiter: DomainRateLimiter | None = None,
        robots_cache: RobotsCache | None = None,
        http_client: httpx.AsyncClient | None = None,
        push_client: httpx.AsyncClient | None = None,
        resolver: DnsResolver | None = None,
    ) -> None:
        self._db = db
        self._groq = groq
        self._embedder = embedder
        self._limiter = rate_limiter or DomainRateLimiter(min_interval_seconds=2.0)
        self._robots = robots_cache or RobotsCache()
        self._http_client = http_client
        self._owns_push = push_client is None
        self._push_client = push_client or httpx.AsyncClient(timeout=10.0)
        self._resolver = resolver

    async def close(self) -> None:
        if self._owns_push:
            await self._push_client.aclose()

    async def _send_disabled_push(self, user_id: UUID, source_name: str) -> None:
        tokens = await list_user_push_tokens(user_id, self._db)
        if not tokens:
            return
        payload = [
            {
                "to": tok,
                "title": f"News source disabled: {source_name}",
                "body": f"{source_name} failed 5 consecutive fetches and was auto-disabled.",
                "channelId": "alerts",
                "data": {"route": "/settings"},
            }
            for tok in tokens[:20]
        ]
        try:
            await self._push_client.post(EXPO_PUSH_URL, json=payload)
        except Exception:
            logger.warning("Failed to send news source disabled push", exc_info=True)

    async def _record_source_failure(
        self,
        user_id: UUID,
        source: dict[str, Any],
        reason: str,
    ) -> bool:
        failures = int(source.get("failure_count") or 0) + 1
        disabled = failures >= FAILURE_DISABLE_THRESHOLD
        await update_news_source(
            user_id,
            self._db,
            str(source["id"]),
            {
                "failure_count": failures,
                "enabled": not disabled,
                "last_error": reason[:240],
                "last_fetch_at": datetime.now(UTC).isoformat(),
            },
        )
        if disabled and bool(source.get("enabled", True)):
            await self._send_disabled_push(user_id, str(source.get("name") or "Source"))
        return disabled

    async def refresh_user(self, user_id: UUID) -> dict[str, Any]:
        """Refresh enabled user news sources, deduplicate, tag topics, and generate digests."""
        if not self._db.is_configured:
            return {"status": "skipped", "reason": "db_unconfigured", "ingested": 0}

        sources = await list_news_sources(user_id, self._db, enabled_only=True)
        if not sources:
            return {"status": "ok", "sources_checked": 0, "ingested": 0, "disabled": []}

        user_topics = await get_user_news_topics(user_id, self._db)
        seen_titles = await recent_news_titles(user_id, self._db, limit=120)

        collected: list[tuple[str, float, list[str], ExtractedArticle]] = []
        disabled_names: list[str] = []
        checked = 0

        for src in sources:
            if len(collected) >= MAX_NEW_PER_REFRESH:
                break
            src_id = str(src["id"])
            src_name = str(src.get("name") or "Source")
            src_url = str(src.get("url") or "").strip()
            src_weight = float(src.get("weight") or 1.0)
            src_topics = [str(t) for t in (src.get("topics") or []) if str(t).strip()]
            raw_adapter_val = src.get("adapter")
            raw_adapter: dict[str, Any] = (
                dict(raw_adapter_val) if isinstance(raw_adapter_val, dict) else {}
            )
            adapter = AdapterConfig.model_validate(raw_adapter)

            if adapter.needs_js:
                continue

            checked += 1
            now_iso = datetime.now(UTC).isoformat()

            try:
                allowed = await self._robots.is_allowed(
                    src_url, client=self._http_client, resolver=self._resolver
                )
                if not allowed:
                    await update_news_source(
                        user_id,
                        self._db,
                        src_id,
                        {"last_fetch_at": now_iso, "last_error": "Blocked by robots.txt"},
                    )
                    continue

                await self._limiter.wait_for_slot(src_url)
                cond_headers: dict[str, str] = {}
                if src.get("etag"):
                    cond_headers["If-None-Match"] = str(src["etag"])
                if src.get("last_modified"):
                    cond_headers["If-Modified-Since"] = str(src["last_modified"])

                listing_resp = await safe_fetch(
                    src_url,
                    client=self._http_client,
                    headers=cond_headers or None,
                    resolver=self._resolver,
                )
                if listing_resp.not_modified:
                    await update_news_source(
                        user_id,
                        self._db,
                        src_id,
                        {
                            "failure_count": 0,
                            "last_error": None,
                            "last_fetch_at": now_iso,
                            "last_success_at": now_iso,
                        },
                    )
                    continue

                links, _strategy, likely_js = discover_links(
                    listing_resp.url, listing_resp.text, adapter, max_links=15
                )
                if likely_js and not links:
                    await update_news_source(
                        user_id,
                        self._db,
                        src_id,
                        {
                            "adapter": {**raw_adapter, "needs_js": True},
                            "last_fetch_at": now_iso,
                            "last_error": "JS-only page (needs_js)",
                        },
                    )
                    continue

                cand_canonicals = [canonicalize_url(lk.url) for lk in links]
                existing_urls = await existing_canonical_urls(user_id, self._db, cand_canonicals)

                added_from_src = 0
                for link in links:
                    if added_from_src >= MAX_NEW_PER_SOURCE:
                        break
                    if len(collected) >= MAX_NEW_PER_REFRESH:
                        break
                    canon_guess = canonicalize_url(link.url)
                    if canon_guess in existing_urls:
                        continue
                    if any(title_similarity(link.title, prev) >= 0.72 for prev in seen_titles):
                        continue

                    try:
                        art_allowed = await self._robots.is_allowed(
                            link.url, client=self._http_client, resolver=self._resolver
                        )
                        if not art_allowed:
                            continue
                        await self._limiter.wait_for_slot(link.url)
                        art_resp = await safe_fetch(
                            link.url,
                            client=self._http_client,
                            timeout=6.0,
                            max_bytes=1_500_000,
                            resolver=self._resolver,
                        )
                    except (
                        SSRFBlockedError,
                        FetchError,
                        FetchTooLargeError,
                        FetchContentTypeError,
                    ):
                        continue

                    extracted = extract_article(
                        art_resp.url,
                        art_resp.text,
                        article_selector=adapter.article_selector,
                        title_selector=adapter.title_selector,
                        date_selector=adapter.date_selector,
                        fallback_title=link.title,
                    )
                    if extracted is None:
                        continue
                    if extracted.canonical_url in existing_urls:
                        continue
                    if any(title_similarity(extracted.title, prev) >= 0.72 for prev in seen_titles):
                        continue

                    existing_urls.add(extracted.canonical_url)
                    seen_titles.append(extracted.title)
                    collected.append((src_id, src_weight, src_topics, extracted))
                    added_from_src += 1

                await update_news_source(
                    user_id,
                    self._db,
                    src_id,
                    {
                        "failure_count": 0,
                        "last_error": None,
                        "last_fetch_at": now_iso,
                        "last_success_at": now_iso,
                        "etag": listing_resp.etag or src.get("etag"),
                        "last_modified": listing_resp.last_modified or src.get("last_modified"),
                    },
                )
            except (SSRFBlockedError, FetchError, FetchTooLargeError, FetchContentTypeError) as exc:
                disabled = await self._record_source_failure(user_id, src, str(exc))
                if disabled:
                    disabled_names.append(src_name)
            except Exception as exc:
                logger.warning("Unexpected news refresh failure for %s", src_name, exc_info=True)
                disabled = await self._record_source_failure(user_id, src, type(exc).__name__)
                if disabled:
                    disabled_names.append(src_name)

        ranked = await tag_and_rank_articles(
            collected,
            user_topics=user_topics,
            embedder=self._embedder,
        )
        summaries = await summarize_news_batch(user_id, ranked, groq=self._groq)

        ingested = 0
        for item in ranked:
            art = item.article
            await upsert_news_item(
                user_id,
                self._db,
                {
                    "source_id": item.source_id,
                    "url": art.url,
                    "canonical_url": art.canonical_url,
                    "title": art.title,
                    "published_at": art.published_at,
                    "summary": summaries.get(art.canonical_url, art.title),
                    "topics": item.matched_topics,
                    "score": item.score,
                    "content_hash": art.content_hash,
                    "fetched_at": datetime.now(UTC).isoformat(),
                },
            )
            ingested += 1

        await delete_expired_news_items(user_id, self._db)
        return {
            "status": "ok",
            "sources_checked": checked,
            "ingested": ingested,
            "disabled": disabled_names,
        }
