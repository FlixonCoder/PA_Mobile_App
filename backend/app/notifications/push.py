"""Expo Push API client, quiet-hours logic, and DeviceNotRegistered cleanup (NOT-01/04)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, time, timedelta, timezone, tzinfo
from typing import Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from app.db.client import SupabaseRestClient
from app.db.repos.gmail import list_user_push_tokens
from app.db.repos.scheduler import delete_push_token

logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
PushChannel = Literal["reminders", "briefings", "alerts"]


def resolve_timezone(tz_name: str | None) -> tzinfo:
    name = (tz_name or "Asia/Kolkata").strip() or "Asia/Kolkata"
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        if name == "Asia/Kolkata":
            return timezone(timedelta(hours=5, minutes=30), name="IST")
        return UTC


def _parse_hhmm(raw: str | None, fallback: time) -> time:
    text = (raw or "").strip()
    if ":" not in text:
        return fallback
    try:
        hh, mm = text.split(":", 1)
        return time(hour=int(hh), minute=int(mm))
    except ValueError:
        return fallback


def is_within_quiet_hours(
    settings: dict[str, Any] | None,
    tz_name: str | None = "Asia/Kolkata",
    *,
    now: datetime | None = None,
) -> bool:
    """Return True if user quiet hours are enabled and active at `now` (NOT-04)."""
    if not isinstance(settings, dict):
        return False
    qh = settings.get("quiet_hours")
    if not isinstance(qh, dict) or not bool(qh.get("enabled")):
        return False

    start_t = _parse_hhmm(str(qh.get("start") or "22:30"), time(22, 30))
    end_t = _parse_hhmm(str(qh.get("end") or "07:00"), time(7, 0))
    if start_t == end_t:
        return False

    ref = (now or datetime.now(UTC)).astimezone(resolve_timezone(tz_name))
    cur_t = ref.time().replace(tzinfo=None)

    if start_t < end_t:
        return start_t <= cur_t < end_t
    # Overnight wrap-around window (e.g. 22:30 -> 07:00)
    return cur_t >= start_t or cur_t < end_t


class PushService:
    """Sends Expo Push API notifications (<= 100 per call) and cleans up invalid tokens."""

    def __init__(
        self,
        db: SupabaseRestClient,
        *,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._db = db
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(timeout=12.0)

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def send_to_user(
        self,
        user_id: UUID,
        *,
        title: str,
        body: str,
        channel: PushChannel,
        data: dict[str, Any] | None = None,
        category_id: str | None = None,
        critical: bool = False,
        settings: dict[str, Any] | None = None,
        timezone_name: str | None = "Asia/Kolkata",
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Deliver Expo push to user devices; respects quiet hours unless critical=True."""
        if not critical and is_within_quiet_hours(settings, timezone_name, now=now):
            return {"sent": 0, "suppressed": "quiet_hours"}

        if not self._db.is_configured:
            return {"sent": 0, "suppressed": "db_unconfigured"}

        tokens = await list_user_push_tokens(user_id, self._db)
        if not tokens:
            return {"sent": 0, "suppressed": "no_tokens"}

        sent = 0
        pruned = 0
        for start in range(0, len(tokens), 100):
            batch_tokens = tokens[start : start + 100]
            messages: list[dict[str, Any]] = []
            for tok in batch_tokens:
                msg: dict[str, Any] = {
                    "to": tok,
                    "title": title[:100],
                    "body": body[:240],
                    "channelId": channel,
                    "sound": "default",
                    "data": data or {},
                }
                if category_id:
                    msg["categoryId"] = category_id
                messages.append(msg)

            try:
                resp = await self._client.post(EXPO_PUSH_URL, json=messages)
                if resp.status_code != 200:
                    logger.warning("Expo push returned HTTP %s", resp.status_code)
                    continue
                payload = resp.json()
                tickets = payload.get("data") if isinstance(payload, dict) else []
                if isinstance(tickets, list):
                    for tok, ticket in zip(batch_tokens, tickets, strict=False):
                        if not isinstance(ticket, dict):
                            continue
                        if ticket.get("status") == "ok":
                            sent += 1
                        else:
                            details = ticket.get("details") or {}
                            if (
                                isinstance(details, dict)
                                and details.get("error") == "DeviceNotRegistered"
                            ):
                                await delete_push_token(user_id, self._db, tok)
                                pruned += 1
            except Exception:
                logger.warning("Failed to post Expo push batch", exc_info=True)

        return {"sent": sent, "pruned": pruned}
