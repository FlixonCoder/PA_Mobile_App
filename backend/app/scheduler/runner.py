"""Scheduled tick handler with job_runs idempotency and app-open catch-up."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from app.briefings.generator import (
    BriefingGenerator,
    BriefingKind,
    configured_briefing_time,
    is_briefing_enabled,
)
from app.db.client import SupabaseRestClient
from app.db.repos.gmail import delete_expired_email_digests, get_gmail_account
from app.db.repos.news import delete_expired_news_items, list_news_sources
from app.db.repos.scheduler import (
    claim_job_run,
    db_keepalive_ping,
    finish_job_run,
    get_briefing_for_slot,
    get_user_profile,
    list_all_profiles,
)
from app.gmail.sync import GmailSyncService
from app.llm.budget import TokenEstimator
from app.llm.client import GroqClient
from app.memory.embed import LocalEmbedder
from app.memory.indexer import IndexWorker
from app.memory.summarizer import maybe_compact_summary
from app.news.service import NewsService
from app.notifications.push import resolve_timezone
from app.scheduler.reminders import materialize_reminders_for_user

logger = logging.getLogger(__name__)

TickKind = Literal["morning", "midday", "evening", "night"]


class TickRunner:
    """Runs idempotent scheduled ticks and catches up missed briefings on app open."""

    def __init__(
        self,
        *,
        db: SupabaseRestClient,
        groq: GroqClient,
        estimator: TokenEstimator,
        embedder: LocalEmbedder,
        index_worker: IndexWorker,
        gmail_sync: GmailSyncService,
        news_service: NewsService,
        briefing_generator: BriefingGenerator,
    ) -> None:
        self._db = db
        self._groq = groq
        self._estimator = estimator
        self._embedder = embedder
        self._index_worker = index_worker
        self._gmail_sync = gmail_sync
        self._news_service = news_service
        self._briefings = briefing_generator

    def default_slot(self, kind: TickKind, now: datetime | None = None) -> str:
        ref = (now or datetime.now(UTC)).astimezone(resolve_timezone("Asia/Kolkata"))
        return f"{ref.date().isoformat()}:{kind}"

    async def handle_tick(
        self,
        kind: TickKind,
        *,
        slot: str | None = None,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Execute a scheduled tick once per (kind, slot) idempotently (BRF-05)."""
        if not self._db.is_configured:
            return {"status": "skipped", "reason": "db_unconfigured"}

        resolved_slot = (slot or self.default_slot(kind, now=now)).strip()
        claimed = await claim_job_run(self._db, kind=kind, slot=resolved_slot)
        if not claimed:
            return {"status": "duplicate_skipped", "kind": kind, "slot": resolved_slot}

        ref_utc = (now or datetime.now(UTC)).astimezone(UTC)
        stats: dict[str, Any] = {
            "users": 0,
            "reminders": 0,
            "gmail_ingested": 0,
            "news_ingested": 0,
            "briefings_created": 0,
            "indexed": 0,
        }

        try:
            await db_keepalive_ping(self._db)
            profiles = await list_all_profiles(self._db)
            stats["users"] = len(profiles)

            for prof in profiles:
                uid = UUID(str(prof["user_id"]))
                tz_name = str(prof.get("timezone") or "Asia/Kolkata")
                settings = prof.get("settings") if isinstance(prof.get("settings"), dict) else {}
                ref_local = ref_utc.astimezone(resolve_timezone(tz_name))
                slot_date = ref_local.date().isoformat()

                stats["reminders"] += await materialize_reminders_for_user(
                    uid, self._db, now=ref_utc
                )

                try:
                    g_acc = await get_gmail_account(uid, self._db)
                    if g_acc and g_acc.get("status") == "active":
                        g_res = await self._gmail_sync.sync_user(uid)
                        stats["gmail_ingested"] += int(g_res.get("ingested") or 0)
                except Exception:
                    logger.warning("Tick gmail sync failed for user", exc_info=True)

                try:
                    n_srcs = await list_news_sources(uid, self._db, enabled_only=True)
                    if n_srcs:
                        n_res = await self._news_service.refresh_user(uid)
                        stats["news_ingested"] += int(n_res.get("ingested") or 0)
                except Exception:
                    logger.warning("Tick news refresh failed for user", exc_info=True)

                if kind == "morning" and is_briefing_enabled(settings, "morning"):
                    b_res = await self._briefings.generate(
                        uid, "morning", slot_date=slot_date, send_push=True, now=ref_utc
                    )
                    if b_res.get("status") == "created":
                        stats["briefings_created"] += 1

                elif (
                    kind == "evening"
                    and ref_local.weekday() == 6
                    and is_briefing_enabled(settings, "weekly")
                ):
                    b_res = await self._briefings.generate(
                        uid, "weekly", slot_date=slot_date, send_push=True, now=ref_utc
                    )
                    if b_res.get("status") == "created":
                        stats["briefings_created"] += 1

                elif kind == "night":
                    if is_briefing_enabled(settings, "evening"):
                        b_res = await self._briefings.generate(
                            uid, "evening", slot_date=slot_date, send_push=True, now=ref_utc
                        )
                        if b_res.get("status") == "created":
                            stats["briefings_created"] += 1

                    # Nightly consolidation and TTL cleanup (MEM-07)
                    try:
                        await maybe_compact_summary(
                            uid, groq=self._groq, db=self._db, estimator=self._estimator
                        )
                        await delete_expired_email_digests(uid, self._db)
                        await delete_expired_news_items(uid, self._db)
                    except Exception:
                        logger.warning("Nightly consolidation error", exc_info=True)

            stats["indexed"] = await self._index_worker.drain_once(batch_size=50)
            await self._embedder.maybe_unload_if_idle()
            await finish_job_run(
                self._db, kind=kind, slot=resolved_slot, status="ok", details=stats
            )
            return {"status": "ok", "kind": kind, "slot": resolved_slot, **stats}
        except Exception as exc:
            logger.exception("Scheduled tick failed (%s, %s)", kind, resolved_slot)
            await finish_job_run(
                self._db,
                kind=kind,
                slot=resolved_slot,
                status="failed",
                details={"error": type(exc).__name__},
            )
            raise

    async def catch_up_on_open(
        self,
        user_id: UUID,
        *,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Recover missed reminders & silently post overdue briefings on app open (Arch §11.4)."""
        if not self._db.is_configured:
            return {"reminders": 0, "briefings": []}

        ref_utc = (now or datetime.now(UTC)).astimezone(UTC)
        reminders_count = await materialize_reminders_for_user(user_id, self._db, now=ref_utc)

        profile = await get_user_profile(user_id, self._db)
        settings = dict(profile.get("settings") or {}) if profile else {}
        tz_name = str(profile.get("timezone") or "Asia/Kolkata") if profile else "Asia/Kolkata"
        ref_local = ref_utc.astimezone(resolve_timezone(tz_name))
        local_time = ref_local.time().replace(tzinfo=None)
        slot_date = ref_local.date().isoformat()

        kinds_to_check: list[BriefingKind] = ["morning", "evening"]
        if ref_local.weekday() == 6:
            kinds_to_check.append("weekly")

        recovered: list[str] = []
        for b_kind in kinds_to_check:
            if not is_briefing_enabled(settings, b_kind):
                continue
            sched_t = configured_briefing_time(settings, b_kind)
            if local_time < sched_t:
                continue
            existing = await get_briefing_for_slot(
                user_id, self._db, kind=b_kind, slot_date=slot_date
            )
            if existing is None:
                res = await self._briefings.generate(
                    user_id,
                    b_kind,
                    slot_date=slot_date,
                    send_push=False,  # Silently posted without push when already late
                    now=ref_utc,
                )
                if res.get("status") == "created":
                    recovered.append(b_kind)

        return {"reminders": reminders_count, "briefings": recovered}
