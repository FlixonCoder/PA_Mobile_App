"""Async Gmail REST API client and pure in-memory body sanitization (MAIL-01..04)."""

from __future__ import annotations

import base64
import html
import re
from typing import Any

import httpx

GOOGLE_OAUTH_ENDPOINT = "https://oauth2.googleapis.com/token"
GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me"

_STYLE_SCRIPT_RE = re.compile(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", re.I | re.S)
_BR_TAG_RE = re.compile(r"<(?:br|p|div|li|tr)\b[^>]*>", re.I)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_QUOTE_HEADER_RE = re.compile(
    r"(?m)^(?:On .+wrote:\s*$|From:\s+.+$|-----Original Message-----.*$)"
)
_SIG_RE = re.compile(r"(?m)^--\s*$")


class GmailReauthRequiredError(Exception):
    """Raised when Google rejects the refresh token (invalid_grant / revoked)."""


class GmailStaleHistoryError(Exception):
    """Raised when Gmail returns 404 for an expired startHistoryId."""


class GmailUpstreamError(Exception):
    """Raised when Gmail API returns an unexpected non-auth failure."""


class GmailMessageGoneError(GmailUpstreamError):
    """Raised when one message can't be opened, usually because it was deleted."""


def _decode_b64url(data: str) -> str:
    if not data:
        return ""
    padded = data + "=" * (-len(data) % 4)
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8", errors="replace")
    except Exception:
        return ""


def _collect_parts(payload: dict[str, Any], mime: str) -> list[str]:
    out: list[str] = []
    if payload.get("mimeType") == mime:
        body = payload.get("body")
        if isinstance(body, dict) and isinstance(body.get("data"), str):
            text = _decode_b64url(body["data"])
            if text.strip():
                out.append(text)
    parts = payload.get("parts")
    if isinstance(parts, list):
        for part in parts:
            if isinstance(part, dict):
                out.extend(_collect_parts(part, mime))
    return out


def _strip_html(raw_html: str) -> str:
    cleaned = _STYLE_SCRIPT_RE.sub(" ", raw_html)
    cleaned = _BR_TAG_RE.sub("\n", cleaned)
    cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    return html.unescape(cleaned)


def _strip_quotes_and_signature(text: str) -> str:
    lines: list[str] = []
    for line in text.splitlines():
        if _SIG_RE.match(line):
            break
        if _QUOTE_HEADER_RE.match(line):
            break
        if line.lstrip().startswith(">"):
            continue
        lines.append(line)
    collapsed = re.sub(r"[ \t]+", " ", "\n".join(lines))
    collapsed = re.sub(r"\n{3,}", "\n\n", collapsed)
    return collapsed.strip()


def extract_clean_body(message: dict[str, Any], *, max_chars: int = 1500) -> str:
    """Extract plain text, strip HTML/quotes/signatures, and truncate for reader (MAIL-07)."""
    payload = message.get("payload")
    if not isinstance(payload, dict):
        return str(message.get("snippet") or "")[:max_chars]

    plain_parts = _collect_parts(payload, "text/plain")
    if plain_parts:
        raw = "\n".join(plain_parts)
    else:
        html_parts = _collect_parts(payload, "text/html")
        fallback_snippet = str(message.get("snippet") or "")
        raw = _strip_html("\n".join(html_parts)) if html_parts else fallback_snippet

    cleaned = _strip_quotes_and_signature(raw)
    if not cleaned:
        cleaned = str(message.get("snippet") or "").strip()
    if len(cleaned) <= max_chars:
        return cleaned
    return cleaned[: max_chars - 3].rstrip() + "..."


class GmailApiClient:
    """Minimal async Gmail v1 read-only HTTP client over httpx."""

    def __init__(self, *, http_client: httpx.AsyncClient | None = None) -> None:
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(timeout=20.0)

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        try:
            return await self._client.request(method, url, **kwargs)
        except httpx.HTTPError as exc:
            raise GmailUpstreamError(f"Google didn't answer ({type(exc).__name__})") from exc

    async def refresh_access_token(
        self,
        *,
        client_id: str,
        client_secret: str,
        refresh_token: str,
    ) -> str:
        resp = await self._request(
            "POST",
            GOOGLE_OAUTH_ENDPOINT,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
        if resp.status_code == 200:
            tok = str(resp.json().get("access_token") or "")
            if not tok:
                raise GmailReauthRequiredError("Google returned empty access token")
            return tok

        err_code = ""
        try:
            err_code = str(resp.json().get("error") or "")
        except Exception:
            err_code = ""
        if resp.status_code in (400, 401) and err_code in ("invalid_grant", "unauthorized_client"):
            raise GmailReauthRequiredError(f"OAuth refresh rejected ({err_code})")
        raise GmailUpstreamError(f"Google token refresh HTTP {resp.status_code}")

    async def _get(
        self,
        access_token: str,
        path: str,
        *,
        params: httpx.QueryParams | dict[str, str] | None = None,
    ) -> dict[str, Any]:
        resp = await self._request(
            "GET",
            f"{GMAIL_API_BASE}{path}",
            headers={"Authorization": f"Bearer {access_token}"},
            params=params,
        )
        if resp.status_code == 401:
            raise GmailReauthRequiredError("Gmail access token unauthorized (401)")
        if resp.status_code == 404 and path.startswith("/history"):
            raise GmailStaleHistoryError("Gmail historyId expired (404)")
        if resp.status_code == 404 and path.startswith("/messages/"):
            raise GmailMessageGoneError(f"Gmail API {path} HTTP 404")
        if resp.status_code >= 400:
            raise GmailUpstreamError(f"Gmail API {path} HTTP {resp.status_code}")
        data = resp.json()
        return data if isinstance(data, dict) else {}

    async def get_profile(self, access_token: str) -> dict[str, Any]:
        return await self._get(access_token, "/profile")

    async def list_messages(
        self,
        access_token: str,
        *,
        q: str,
        max_results: int = 30,
    ) -> list[str]:
        data = await self._get(
            access_token,
            "/messages",
            params={"q": q, "maxResults": str(max_results)},
        )
        msgs = data.get("messages") or []
        return [str(m["id"]) for m in msgs if isinstance(m, dict) and m.get("id")]

    async def list_history(
        self,
        access_token: str,
        *,
        start_history_id: str,
        max_results: int = 100,
    ) -> tuple[list[str], str | None]:
        msg_ids: list[str] = []
        seen: set[str] = set()
        page_token: str | None = None
        latest_history_id: str | None = None

        while True:
            params: dict[str, str] = {
                "startHistoryId": start_history_id,
                "historyTypes": "messageAdded",
                "maxResults": str(max_results),
            }
            if page_token:
                params["pageToken"] = page_token
            data = await self._get(access_token, "/history", params=params)
            if data.get("historyId"):
                latest_history_id = str(data["historyId"])
            for entry in data.get("history") or []:
                if not isinstance(entry, dict):
                    continue
                for added in entry.get("messagesAdded") or []:
                    msg = added.get("message") if isinstance(added, dict) else None
                    if isinstance(msg, dict) and msg.get("id"):
                        mid = str(msg["id"])
                        if mid not in seen:
                            seen.add(mid)
                            msg_ids.append(mid)
            page_token = data.get("nextPageToken")
            if not page_token or len(msg_ids) >= 60:
                break

        return msg_ids, latest_history_id

    async def get_message_metadata(
        self,
        access_token: str,
        message_id: str,
    ) -> dict[str, Any]:
        params = httpx.QueryParams(
            [
                ("format", "metadata"),
                ("metadataHeaders", "From"),
                ("metadataHeaders", "Subject"),
                ("metadataHeaders", "Date"),
            ]
        )
        return await self._get(access_token, f"/messages/{message_id}", params=params)

    async def get_message_full(
        self,
        access_token: str,
        message_id: str,
    ) -> dict[str, Any]:
        return await self._get(
            access_token,
            f"/messages/{message_id}",
            params={"format": "full"},
        )
