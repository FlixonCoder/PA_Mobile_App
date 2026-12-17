"""Gmail metadata parsing and triage filter rules (MAIL-03)."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parseaddr, parsedate_to_datetime
from typing import Any

from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

DEFAULT_EXCLUDED_CATEGORIES = frozenset(
    {"CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "SPAM", "TRASH"}
)


class TriageRules(BaseModel):
    """Per-user triage settings stored under profiles.settings.triage."""

    vip_senders: list[str] = Field(default_factory=list, max_length=50)
    include_labels: list[str] = Field(default_factory=list, max_length=30)
    keywords: list[str] = Field(default_factory=list, max_length=30)
    exclude_promotions: bool = True
    exclude_social: bool = True
    exclude_forums: bool = True


@dataclass(frozen=True)
class EmailMeta:
    gmail_message_id: str
    thread_id: str | None
    from_name: str
    from_addr: str
    subject: str
    received_at: str
    label_ids: tuple[str, ...]
    snippet: str


def parse_email_metadata(raw: dict[str, Any]) -> EmailMeta:
    raw_payload = raw.get("payload")
    payload: dict[str, Any] = raw_payload if isinstance(raw_payload, dict) else {}
    raw_headers = payload.get("headers")
    headers_list: list[Any] = raw_headers if isinstance(raw_headers, list) else []
    headers: dict[str, str] = {}
    for item in headers_list:
        if isinstance(item, dict) and item.get("name"):
            headers[str(item["name"]).lower()] = str(item.get("value") or "")

    from_name, from_addr = parseaddr(headers.get("from", ""))
    from_name = from_name.strip() or from_addr.strip()
    from_addr = from_addr.strip().lower()
    subject = headers.get("subject", "(No subject)").strip() or "(No subject)"

    received_iso = _parse_received_at(headers.get("date", ""), raw.get("internalDate"))
    labels_raw = raw.get("labelIds") or []
    labels = tuple(str(lbl) for lbl in labels_raw if lbl)

    return EmailMeta(
        gmail_message_id=str(raw["id"]),
        thread_id=str(raw["threadId"]) if raw.get("threadId") else None,
        from_name=from_name,
        from_addr=from_addr,
        subject=subject,
        received_at=received_iso,
        label_ids=labels,
        snippet=str(raw.get("snippet") or "").strip(),
    )


def _parse_received_at(date_header: str, internal_date_ms: Any) -> str:
    if date_header:
        try:
            dt = parsedate_to_datetime(date_header)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=UTC)
            return dt.astimezone(UTC).isoformat()
        except Exception:
            logger.debug("Unable to parse email Date header")
    if internal_date_ms is not None:
        try:
            sec = int(internal_date_ms) / 1000.0
            return datetime.fromtimestamp(sec, tz=UTC).isoformat()
        except (ValueError, TypeError, OSError):
            pass
    return datetime.now(UTC).isoformat()


def should_ingest_email(meta: EmailMeta, rules: TriageRules) -> bool:
    """Apply triage rules: VIP senders and matched keywords bypass category exclusions."""
    labels = set(meta.label_ids)
    if "SPAM" in labels or "TRASH" in labels:
        return False

    vip_set = {v.strip().lower() for v in rules.vip_senders if v.strip()}
    if meta.from_addr and meta.from_addr.lower() in vip_set:
        return True
    if any(v in meta.from_name.lower() for v in vip_set):
        return True

    inc_labels = {lbl.strip().upper() for lbl in rules.include_labels if lbl.strip()}
    if inc_labels & {lbl.upper() for lbl in labels}:
        return True

    haystack = f"{meta.subject} {meta.snippet} {meta.from_addr}".lower()
    if any(kw.strip().lower() in haystack for kw in rules.keywords if kw.strip()):
        return True

    if rules.exclude_promotions and "CATEGORY_PROMOTIONS" in labels:
        return False
    if rules.exclude_social and "CATEGORY_SOCIAL" in labels:
        return False
    if rules.exclude_forums and "CATEGORY_FORUMS" in labels:
        return False

    return True
