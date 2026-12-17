"""Structured JSON logging with automatic redaction (HARD-07, HARD-14)."""

from __future__ import annotations

import hashlib
import json
import logging
import re
from contextvars import ContextVar
from datetime import UTC, datetime

request_id_ctx: ContextVar[str] = ContextVar("request_id", default="-")
user_hash_ctx: ContextVar[str] = ContextVar("user_hash", default="-")

_GROQ_KEY_RE = re.compile(r"gsk_[A-Za-z0-9]{12,}")
_BEARER_RE = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_SB_SECRET_RE = re.compile(r"\bsb_secret_[A-Za-z0-9_\-]{12,}\b")
_GOOGLE_OAUTH_RE = re.compile(r"\b(?:ya29\.[A-Za-z0-9\-._~+/]+|1//[A-Za-z0-9\-._~+/]+)\b")
_KV_SECRET_RE = re.compile(
    r'(?i)("?(?:refresh_token|access_token|refresh_token_enc|client_secret|'
    r'tick_secret|token_enc_key)"?\s*[:=]\s*"?)([^"\s,}]+)'
)


def hash_user_id(user_id: str) -> str:
    """Return a short non-reversible hash of a user UUID for logs."""
    return hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:12]


def redact_sensitive(text: str) -> str:
    """Scrub keys, JWTs, OAuth tokens, Bearer headers, and email addresses from logs."""
    redacted = _KV_SECRET_RE.sub(r"\1[REDACTED_SECRET]", text)
    redacted = _GROQ_KEY_RE.sub("[REDACTED_GROQ_KEY]", redacted)
    redacted = _SB_SECRET_RE.sub("[REDACTED_SB_KEY]", redacted)
    redacted = _GOOGLE_OAUTH_RE.sub("[REDACTED_OAUTH_TOKEN]", redacted)
    redacted = _BEARER_RE.sub("Bearer [REDACTED_TOKEN]", redacted)
    redacted = _JWT_RE.sub("[REDACTED_JWT]", redacted)
    redacted = _EMAIL_RE.sub("[REDACTED_EMAIL]", redacted)
    return redacted


class JsonFormatter(logging.Formatter):
    """Structured JSON log formatter with contextvars and redaction."""

    def format(self, record: logging.LogRecord) -> str:
        msg = redact_sensitive(record.getMessage())
        payload: dict[str, object] = {
            "ts": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "request_id": request_id_ctx.get(),
            "user_hash": user_hash_ctx.get(),
            "msg": msg,
        }
        if record.exc_info:
            payload["exc"] = redact_sensitive(self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=True)


def configure_logging(level: str = "INFO") -> None:
    """Configure root logger with structured JSON output."""
    root = logging.getLogger()
    root.setLevel(getattr(logging, level.upper(), logging.INFO))
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root.handlers.clear()
    root.addHandler(handler)
