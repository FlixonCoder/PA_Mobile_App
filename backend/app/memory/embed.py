"""Lazy-loaded CPU embeddings using fastembed (BAAI/bge-small-en-v1.5, 384-dim, P3-2)."""

from __future__ import annotations

import asyncio
import logging
import math
import os
import time
from typing import Any

logger = logging.getLogger(__name__)

RETRY_AFTER_S = 600.0  # The model is downloaded on first use, and that can fail for a while.


class LocalEmbedder:
    """Lazy-loads fastembed on first use and unloads after idle timeout to save Render RAM."""

    def __init__(
        self,
        model_name: str = "BAAI/bge-small-en-v1.5",
        *,
        idle_unload_seconds: float = 300.0,
    ) -> None:
        self.model_name = model_name
        self._idle_unload_seconds = idle_unload_seconds
        self._model: Any = None
        self._last_used_at: float = 0.0
        self._lock = asyncio.Lock()
        self._off_until: float = 0.0

    @property
    def available(self) -> bool:
        """False for a while after a failure. Callers use plain word search until then."""
        return time.monotonic() >= self._off_until

    def _ensure_loaded_sync(self) -> Any:
        if self._model is None:
            os.environ.setdefault("OMP_NUM_THREADS", "1")
            os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
            from fastembed import TextEmbedding

            cache_dir = os.environ.get("FASTEMBED_CACHE_PATH", "").strip()
            logger.info("Loading local embedding model %s", self.model_name)
            if cache_dir:
                self._model = TextEmbedding(
                    model_name=self.model_name, threads=1, cache_dir=cache_dir
                )
            else:
                self._model = TextEmbedding(model_name=self.model_name, threads=1)
        self._last_used_at = time.monotonic()
        return self._model

    def _embed_sync(self, texts: list[str]) -> list[list[float]]:
        model = self._ensure_loaded_sync()
        vectors = list(model.embed(texts, batch_size=16))
        self._last_used_at = time.monotonic()
        return [[float(x) for x in vec] for vec in vectors]

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        if not texts or not self.available:
            return []
        async with self._lock:
            try:
                return await asyncio.to_thread(self._embed_sync, texts)
            except Exception as exc:
                # A failed download is a plain ValueError. It must never end a chat reply.
                logger.warning("LocalEmbedder unavailable (%s); falling back to FTS", exc)
                self._off_until = time.monotonic() + RETRY_AFTER_S
                self._model = None
                return []

    async def embed_query(self, query: str) -> list[float] | None:
        vecs = await self.embed_texts([query])
        return vecs[0] if vecs else None

    async def maybe_unload_if_idle(self) -> bool:
        if self._model is None:
            return False
        if time.monotonic() - self._last_used_at < self._idle_unload_seconds:
            return False
        async with self._lock:
            if self._model is not None and (
                time.monotonic() - self._last_used_at >= self._idle_unload_seconds
            ):
                self._model = None
                logger.info("Unloaded idle embedding model %s", self.model_name)
                return True
        return False


def format_pg_vector(vec: list[float]) -> str:
    """Format a 384-dim float vector as PostgREST halfvec string '[v1,v2,...]'."""
    return "[" + ",".join(f"{x:.6f}" for x in vec) + "]"


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)
