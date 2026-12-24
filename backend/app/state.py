"""Application-level runtime services container (single worker, in-memory state, Arch §5.2)."""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from collections.abc import Coroutine
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID

from fastapi import Depends, Request

from app.agents.executor import ToolExecutor
from app.briefings.generator import BriefingGenerator
from app.config import Settings
from app.db.client import SupabaseRestClient
from app.db.repos.usage import log_llm_usage
from app.errors import APIError
from app.gmail.sync import GmailSyncService
from app.llm.client import GroqClient, UsageEvent
from app.llm.key_pool import KeyPool
from app.llm.registry import ModelRegistry, load_model_registry
from app.llm.router import MessageRouter
from app.memory.embed import LocalEmbedder
from app.memory.indexer import IndexWorker
from app.news.service import NewsService
from app.notifications.push import PushService
from app.scheduler.runner import TickRunner
from app.search.service import WebSearchService
from app.voice.service import VoiceMemory

_BACKEND_DIR = Path(__file__).resolve().parents[1]
logger = logging.getLogger(__name__)


class SlidingWindowLimiter:
    """Per-user sliding-window request rate limiter (HARD-10: default 20 msgs/min)."""

    def __init__(self, max_requests: int = 20, window_seconds: float = 60.0) -> None:
        self._max = max_requests
        self._window = window_seconds
        self._hits: dict[UUID, deque[float]] = {}

    def check_and_record(self, user_id: UUID) -> None:
        now = time.monotonic()
        dq = self._hits.setdefault(user_id, deque())
        while dq and now - dq[0] >= self._window:
            dq.popleft()
        if len(dq) >= self._max:
            retry_after = max(1, int(self._window - (now - dq[0])))
            raise APIError(
                429,
                "RATE_LIMITED",
                f"Too many messages. Please wait {retry_after}s.",
                retry_after=retry_after,
            )
        dq.append(now)


class AppServices:
    """Holds singleton in-memory services for the FastAPI process."""

    def __init__(
        self,
        settings: Settings,
        *,
        db_client: SupabaseRestClient | None = None,
        groq_client: GroqClient | None = None,
    ) -> None:
        self.settings = settings
        cfg_path = Path(settings.models_config)
        if not cfg_path.is_absolute():
            cfg_path = _BACKEND_DIR / cfg_path
        self.registry: ModelRegistry = load_model_registry(cfg_path)
        self.db: SupabaseRestClient = db_client or SupabaseRestClient(settings)
        self.key_pool = KeyPool(settings.groq_keys, self.registry)

        async def _on_usage(event: UsageEvent) -> None:
            if not self.db.is_configured:
                return
            await log_llm_usage(
                event.user_id,
                self.db,
                purpose=event.purpose,
                lane=event.lane,
                tier=event.tier,
                model=event.model,
                key_label=event.key_label,
                tokens_in=event.tokens_in,
                tokens_out=event.tokens_out,
                cached_tokens=event.cached_tokens,
                latency_ms=event.latency_ms,
                status=event.status,
                error_code=event.error_code,
            )

        self.groq: GroqClient = groq_client or GroqClient(
            self.key_pool,
            self.registry,
            usage_callback=_on_usage,
        )
        self.router = MessageRouter(self.groq)
        self.embedder = LocalEmbedder(settings.embed_model)
        self.index_worker = IndexWorker(self.db, self.embedder)
        self.gmail_sync = GmailSyncService(settings, self.db, self.groq)
        self.news_service = NewsService(self.db, self.groq, self.embedder)
        self.search_service = WebSearchService()
        self.push_service = PushService(self.db)
        self.briefing_generator = BriefingGenerator(
            self.db, self.groq, push_service=self.push_service
        )
        self.tick_runner = TickRunner(
            db=self.db,
            groq=self.groq,
            estimator=self.groq.estimator,
            embedder=self.embedder,
            index_worker=self.index_worker,
            gmail_sync=self.gmail_sync,
            news_service=self.news_service,
            briefing_generator=self.briefing_generator,
            push_service=self.push_service,
        )
        self.executor = ToolExecutor(
            self.db,
            self.embedder,
            gmail_sync=self.gmail_sync,
            news_service=self.news_service,
            search_service=self.search_service,
            groq=self.groq,
        )
        self.rate_limiter = SlidingWindowLimiter(max_requests=20, window_seconds=60.0)
        self.voice_memory: dict[UUID, VoiceMemory] = {}
        self._user_locks: dict[UUID, asyncio.Lock] = {}
        self._abort_events: dict[UUID, asyncio.Event] = {}
        self._user_turn_counters: dict[UUID, tuple[int, float]] = {}
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        self._maintenance_task: asyncio.Task[None] | None = None

    def get_user_lock(self, user_id: UUID) -> asyncio.Lock:
        lock = self._user_locks.get(user_id)
        if lock is None:
            lock = asyncio.Lock()
            self._user_locks[user_id] = lock
        return lock

    def start_abort_token(self, user_id: UUID) -> asyncio.Event:
        ev = asyncio.Event()
        self._abort_events[user_id] = ev
        return ev

    def request_stop(self, user_id: UUID) -> bool:
        ev = self._abort_events.get(user_id)
        if ev is not None:
            ev.set()
            return True
        return False

    def clear_abort_token(self, user_id: UUID) -> None:
        self._abort_events.pop(user_id, None)

    def start_background_loop(self) -> None:
        if self._maintenance_task is not None or self.settings.env == "test":
            return

        async def _loop() -> None:
            while True:
                await asyncio.sleep(60.0)
                try:
                    await self.index_worker.drain_once(batch_size=25)
                    await self.embedder.maybe_unload_if_idle()
                except Exception:
                    logger.warning("background maintenance loop error", exc_info=True)

        self._maintenance_task = asyncio.create_task(_loop())

    def spawn_background(self, coro: Coroutine[Any, Any, Any]) -> None:
        task: asyncio.Task[Any] = asyncio.create_task(coro)
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    def should_extract_facts(self, user_id: UUID) -> bool:
        """Debounce fact extraction: every 3 user turns or after 2 idle minutes (Arch §7.4)."""
        now = time.monotonic()
        count, last_at = self._user_turn_counters.get(user_id, (0, 0.0))
        count += 1
        if count >= 3 or (last_at > 0 and now - last_at >= 120.0):
            self._user_turn_counters[user_id] = (0, now)
            return True
        self._user_turn_counters[user_id] = (count, now)
        return False

    async def close(self) -> None:
        if self._maintenance_task is not None:
            self._maintenance_task.cancel()
            self._maintenance_task = None
        for task in list(self._bg_tasks):
            task.cancel()
        await self.push_service.close()
        await self.news_service.close()
        await self.gmail_sync.close()
        await self.groq.close()
        await self.db.close()


def get_services(request: Request) -> AppServices:
    services = getattr(request.app.state, "services", None)
    if not isinstance(services, AppServices):
        raise APIError(500, "INTERNAL_ERROR", "Application services not initialized")
    return services


ServicesDep = Annotated[AppServices, Depends(get_services)]
