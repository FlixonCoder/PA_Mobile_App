"""In-memory Groq key pool with per-(key, model) buckets, leases, lanes & breakers (LLM-03/04)."""

from __future__ import annotations

import asyncio
import re
import secrets
import time
from dataclasses import dataclass, field
from typing import Literal

from pydantic import SecretStr

from app.llm.registry import ModelRegistry

Lane = Literal["interactive", "tool", "background"]
BreakerState = Literal["closed", "open", "half_open"]

INTERACTIVE_RESERVE_RATIO = 0.30
_DURATION_PART_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)")


class PoolExhaustedError(Exception):
    """Raised when no key/model pair in the chain has capacity right now."""

    def __init__(self, retry_after: int) -> None:
        self.retry_after = max(1, retry_after)
        super().__init__(f"All Groq keys exhausted; retry in {self.retry_after}s")


def parse_duration_seconds(raw: str | None) -> float:
    """Parse Groq duration headers like '14m24s', '840ms', '1h2m3s', or '6.5'."""
    if not raw:
        return 0.0
    text = raw.strip().lower()
    if not text:
        return 0.0
    try:
        return max(0.0, float(text))
    except ValueError:
        pass

    total = 0.0
    matched = False
    for num_str, unit in _DURATION_PART_RE.findall(text):
        matched = True
        val = float(num_str)
        if unit == "ms":
            total += val / 1000.0
        elif unit == "s":
            total += val
        elif unit == "m":
            total += val * 60.0
        elif unit == "h":
            total += val * 3600.0
    return total if matched else 0.0


@dataclass
class BucketState:
    """Rate-limit and circuit-breaker state for a single (key_label, model)."""

    tpm_limit: int = 8000
    tpm_remaining: int = 8000
    tpm_reset_at: float = 0.0
    rpd_limit: int | None = 100
    rpd_remaining: int | None = 100
    rpd_reset_at: float = 0.0
    cooldown_until: float = 0.0
    inflight_reserved: int = 0
    consecutive_errors: int = 0
    breaker: BreakerState = "closed"
    breaker_open_until: float = 0.0
    errors_429: int = 0
    last_error: str | None = None

    def refresh_windows(self, now: float) -> None:
        if self.tpm_reset_at and now >= self.tpm_reset_at:
            self.tpm_remaining = self.tpm_limit
            self.tpm_reset_at = 0.0
        if self.rpd_reset_at and now >= self.rpd_reset_at and self.rpd_limit is not None:
            self.rpd_remaining = self.rpd_limit
            self.rpd_reset_at = 0.0
        if self.breaker == "open" and self.breaker_open_until and now >= self.breaker_open_until:
            self.breaker = "half_open"

    def available_tpm(self, now: float) -> int:
        self.refresh_windows(now)
        return max(0, self.tpm_remaining - self.inflight_reserved)

    def has_daily_budget(self, now: float) -> bool:
        self.refresh_windows(now)
        if self.rpd_remaining is None:
            return True
        return self.rpd_remaining > 0

    def is_usable(self, now: float) -> bool:
        self.refresh_windows(now)
        if self.breaker == "open":
            return False
        if self.cooldown_until and now < self.cooldown_until:
            return False
        return self.has_daily_budget(now)

    def next_available_in(self, now: float) -> float:
        self.refresh_windows(now)
        waits: list[float] = []
        if self.cooldown_until > now:
            waits.append(self.cooldown_until - now)
        if self.tpm_reset_at > now:
            waits.append(self.tpm_reset_at - now)
        if self.rpd_remaining is not None and self.rpd_remaining <= 0 and self.rpd_reset_at > now:
            waits.append(self.rpd_reset_at - now)
        if self.breaker == "open" and self.breaker_open_until > now:
            waits.append(self.breaker_open_until - now)
        return max(1.0, min(waits)) if waits else 60.0


@dataclass
class KeySlot:
    """One Groq API key identified strictly by label (k1..k5)."""

    label: str
    secret: SecretStr = field(repr=False)
    enabled: bool = True
    auth_rejected: bool = False


@dataclass
class Lease:
    """Acquired key+model lease."""

    key_label: str
    api_key: str = field(repr=False)
    model: str
    reserved_tokens: int
    degraded: bool


class KeyPool:
    """Manages 5 Groq API keys across models with reservation and degrade support."""

    def __init__(
        self,
        keys: dict[str, SecretStr],
        registry: ModelRegistry,
        *,
        max_concurrent: int = 4,
    ) -> None:
        self._slots: dict[str, KeySlot] = {
            label: KeySlot(label=label, secret=secret)
            for label, secret in sorted(keys.items())
            if secret.get_secret_value().strip()
        }
        self._registry = registry
        self._buckets: dict[tuple[str, str], BucketState] = {}
        self._semaphore = asyncio.Semaphore(max_concurrent)
        self._lock = asyncio.Lock()

    @property
    def key_labels(self) -> list[str]:
        return list(self._slots.keys())

    def _get_bucket(self, key_label: str, model: str) -> BucketState:
        pair = (key_label, model)
        bucket = self._buckets.get(pair)
        if bucket is None:
            limits = self._registry.get_limits(model)
            tpm = limits.tpm or 8000
            rpd = limits.rpd
            bucket = BucketState(
                tpm_limit=tpm,
                tpm_remaining=tpm,
                rpd_limit=rpd,
                rpd_remaining=rpd,
            )
            self._buckets[pair] = bucket
        return bucket

    async def acquire(
        self,
        model_chain: list[str],
        est_tokens: int,
        lane: Lane = "interactive",
        *,
        excluded_keys: set[str] | None = None,
    ) -> Lease:
        if not self._slots:
            raise PoolExhaustedError(retry_after=60)

        await self._semaphore.acquire()
        try:
            excluded = excluded_keys or set()
            primary_model = model_chain[0] if model_chain else ""

            for idx, model in enumerate(model_chain):
                for attempt in range(2):
                    wait_to_sleep: float | None = None
                    async with self._lock:
                        now = time.monotonic()
                        candidates: list[tuple[KeySlot, BucketState]] = []
                        min_wait: float | None = None

                        for slot in self._slots.values():
                            if not slot.enabled or slot.auth_rejected or slot.label in excluded:
                                continue
                            bucket = self._get_bucket(slot.label, model)
                            if not bucket.is_usable(now):
                                w = bucket.next_available_in(now)
                                min_wait = w if min_wait is None else min(min_wait, w)
                                continue

                            reserve = (
                                int(bucket.tpm_limit * INTERACTIVE_RESERVE_RATIO)
                                if lane == "background"
                                else 0
                            )
                            needed = est_tokens + reserve
                            if bucket.available_tpm(now) >= needed:
                                candidates.append((slot, bucket))
                            elif bucket.tpm_reset_at > now:
                                w = bucket.tpm_reset_at - now
                                min_wait = w if min_wait is None else min(min_wait, w)

                        if candidates:
                            chosen_slot, chosen_bucket = max(
                                candidates,
                                key=lambda pair: (
                                    pair[1].available_tpm(now),
                                    secrets.randbelow(10000),
                                ),
                            )
                            chosen_bucket.inflight_reserved += est_tokens
                            return Lease(
                                key_label=chosen_slot.label,
                                api_key=chosen_slot.secret.get_secret_value(),
                                model=model,
                                reserved_tokens=est_tokens,
                                degraded=(idx > 0 or model != primary_model),
                            )

                        if (
                            lane == "interactive"
                            and attempt == 0
                            and min_wait is not None
                            and 0 < min_wait <= 6.0
                        ):
                            wait_to_sleep = min_wait

                    if wait_to_sleep is not None:
                        await asyncio.sleep(wait_to_sleep)
                    else:
                        break

            # Nothing available across entire chain -> compute earliest reset ETA
            async with self._lock:
                now = time.monotonic()
                etas: list[float] = []
                for model in model_chain:
                    for slot in self._slots.values():
                        if not slot.enabled or slot.auth_rejected:
                            continue
                        bucket = self._get_bucket(slot.label, model)
                        etas.append(bucket.next_available_in(now))
                eta_s = int(round(min(etas))) if etas else 60
                raise PoolExhaustedError(retry_after=max(1, eta_s))
        except BaseException:
            self._semaphore.release()
            raise

    async def release(self, lease: Lease, *, success: bool = True) -> None:
        try:
            async with self._lock:
                bucket = self._get_bucket(lease.key_label, lease.model)
                bucket.inflight_reserved = max(0, bucket.inflight_reserved - lease.reserved_tokens)
                if success:
                    bucket.consecutive_errors = 0
                    if bucket.breaker == "half_open":
                        bucket.breaker = "closed"
        finally:
            self._semaphore.release()

    async def update_from_headers(
        self,
        key_label: str,
        model: str,
        headers: dict[str, str],
    ) -> None:
        lower = {k.lower(): v for k, v in headers.items()}
        now = time.monotonic()
        async with self._lock:
            bucket = self._get_bucket(key_label, model)
            if "x-ratelimit-limit-tokens" in lower:
                try:
                    bucket.tpm_limit = int(lower["x-ratelimit-limit-tokens"])
                except ValueError:
                    pass
            if "x-ratelimit-remaining-tokens" in lower:
                try:
                    bucket.tpm_remaining = max(0, int(lower["x-ratelimit-remaining-tokens"]))
                except ValueError:
                    pass
            if "x-ratelimit-reset-tokens" in lower:
                reset_s = parse_duration_seconds(lower["x-ratelimit-reset-tokens"])
                bucket.tpm_reset_at = now + reset_s if reset_s > 0 else 0.0

            if "x-ratelimit-limit-requests" in lower:
                try:
                    bucket.rpd_limit = int(lower["x-ratelimit-limit-requests"])
                except ValueError:
                    pass
            if "x-ratelimit-remaining-requests" in lower:
                try:
                    bucket.rpd_remaining = max(0, int(lower["x-ratelimit-remaining-requests"]))
                except ValueError:
                    pass
            if "x-ratelimit-reset-requests" in lower:
                reset_s = parse_duration_seconds(lower["x-ratelimit-reset-requests"])
                bucket.rpd_reset_at = now + reset_s if reset_s > 0 else 0.0

    async def record_429(
        self,
        key_label: str,
        model: str,
        retry_after_header: str | None,
        headers: dict[str, str],
    ) -> None:
        await self.update_from_headers(key_label, model, headers)
        cooldown_s = parse_duration_seconds(retry_after_header)
        if cooldown_s <= 0:
            cooldown_s = 15.0
        now = time.monotonic()
        async with self._lock:
            bucket = self._get_bucket(key_label, model)
            bucket.cooldown_until = now + cooldown_s
            # Speech responses may omit token reset headers. Never strand a bucket at zero.
            if bucket.tpm_reset_at <= now:
                bucket.tpm_reset_at = bucket.cooldown_until
            bucket.tpm_remaining = 0
            bucket.errors_429 += 1
            bucket.last_error = f"429 cooldown {int(cooldown_s)}s"

    async def record_auth_failure(self, key_label: str, status_code: int) -> None:
        async with self._lock:
            slot = self._slots.get(key_label)
            if slot is not None:
                slot.auth_rejected = True
            for (k_lbl, _model), bucket in self._buckets.items():
                if k_lbl == key_label:
                    bucket.breaker = "open"
                    bucket.breaker_open_until = float("inf")
                    bucket.last_error = f"HTTP {status_code} rejected"

    async def record_server_error(self, key_label: str, model: str, detail: str) -> None:
        now = time.monotonic()
        async with self._lock:
            bucket = self._get_bucket(key_label, model)
            bucket.consecutive_errors += 1
            bucket.last_error = detail[:80]
            if bucket.consecutive_errors >= 5 or bucket.breaker == "half_open":
                bucket.breaker = "open"
                bucket.breaker_open_until = now + 60.0

    def snapshot_status(self) -> list[dict[str, object]]:
        """Return safe key/model pool snapshot for the Usage screen (no secrets)."""
        now = time.monotonic()
        items: list[dict[str, object]] = []
        for slot in self._slots.values():
            models_info: list[dict[str, object]] = []
            for model in self._registry.limits:
                b = self._get_bucket(slot.label, model)
                b.refresh_windows(now)
                models_info.append(
                    {
                        "model": model,
                        "tpm_limit": b.tpm_limit,
                        "tpm_remaining": b.tpm_remaining,
                        "rpd_limit": b.rpd_limit,
                        "rpd_remaining": b.rpd_remaining,
                        "errors_429": b.errors_429,
                        "breaker": b.breaker,
                        "last_error": b.last_error,
                    }
                )
            items.append(
                {
                    "key_label": slot.label,
                    "enabled": slot.enabled and not slot.auth_rejected,
                    "auth_rejected": slot.auth_rejected,
                    "models": models_info,
                }
            )
        return items
