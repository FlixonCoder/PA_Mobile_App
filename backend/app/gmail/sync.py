"""Gmail incremental sync orchestration, reauth alerting, and proposal gating."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx

from app.config import Settings
from app.db.client import SupabaseRestClient
from app.db.repos.actions import create_pending_action
from app.db.repos.gmail import (
    delete_expired_email_digests,
    existing_gmail_message_ids,
    get_gmail_account,
    get_user_triage_settings,
    list_user_push_tokens,
    update_gmail_account,
    upsert_email_digest,
)
from app.errors import APIError
from app.gmail.client import (
    GmailApiClient,
    GmailMessageGoneError,
    GmailReauthRequiredError,
    GmailStaleHistoryError,
    GmailUpstreamError,
    extract_clean_body,
)
from app.gmail.crypto import decrypt_refresh_token
from app.gmail.reader import (
    EmailDigestOutput,
    summarize_email_batch,
    summarize_single_email_excerpt,
)
from app.gmail.triage import EmailMeta, TriageRules, parse_email_metadata, should_ingest_email
from app.llm.client import GroqClient

logger = logging.getLogger(__name__)

FIRST_SYNC_QUERY = "newer_than:7d -category:promotions -category:social -category:forums"
MAX_MESSAGES_PER_SYNC = 30
READER_BATCH_SIZE = 5
EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"


def _suggestion_to_action_spec(
    meta: EmailMeta,
    action: Any,
) -> tuple[str, dict[str, Any], str]:
    title = str(action.title).strip()
    reason = str(action.notes or "").strip()
    sender_label = meta.from_name or meta.from_addr or "email"
    notes = f"From email ({sender_label}: {meta.subject[:80]}). {reason}".strip()

    if action.kind == "event" and action.due_at:
        try:
            start_dt = datetime.fromisoformat(str(action.due_at).replace("Z", "+00:00"))
            if start_dt.tzinfo is None:
                start_dt = start_dt.replace(tzinfo=UTC)
            end_dt = start_dt + timedelta(hours=1)
            return (
                "create_event",
                {
                    "title": title,
                    "start_at": start_dt.isoformat(),
                    "end_at": end_dt.isoformat(),
                    "description": notes,
                },
                f"Email event suggestion: {title}",
            )
        except ValueError:
            pass

    task_kind = "commitment" if action.kind == "commitment" else "task"
    return (
        "create_task",
        {
            "title": title,
            "kind": task_kind,
            "due_at": action.due_at,
            "notes": notes,
            "tags": ["email"],
        },
        f"Email {task_kind} suggestion: {title}",
    )


def _unavailable(exc: Exception) -> APIError:
    logger.warning("Gmail request failed: %s", exc)
    return APIError(502, "GMAIL_UNAVAILABLE", "Gmail didn't respond. Try again in a few minutes.")


class GmailSyncService:
    """Handles incremental Gmail syncs, token health alerts, and on-demand reader access."""

    def __init__(
        self,
        settings: Settings,
        db: SupabaseRestClient,
        groq: GroqClient,
        *,
        gmail_api: GmailApiClient | None = None,
        push_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._settings = settings
        self._db = db
        self._groq = groq
        self._gmail = gmail_api or GmailApiClient()
        self._owns_push_client = push_client is None
        self._push_client = push_client or httpx.AsyncClient(timeout=10.0)

    async def close(self) -> None:
        if self._owns_push_client:
            await self._push_client.aclose()

    def _require_oauth_creds(self) -> tuple[str, str, str]:
        client_id = self._settings.google_client_id.strip()
        client_secret = (
            self._settings.google_client_secret.get_secret_value().strip()
            if self._settings.google_client_secret is not None
            else ""
        )
        enc_key = (
            self._settings.token_enc_key.get_secret_value().strip()
            if self._settings.token_enc_key is not None
            else ""
        )
        if not client_id or not client_secret or not enc_key:
            raise APIError(
                503,
                "GMAIL_NOT_CONFIGURED",
                "Google OAuth credentials or TOKEN_ENC_KEY are not configured on the backend.",
            )
        return client_id, client_secret, enc_key

    async def _send_reauth_push(self, user_id: UUID) -> None:
        tokens = await list_user_push_tokens(user_id, self._db)
        if not tokens:
            return
        messages = [
            {
                "to": tok,
                "title": "Reconnect Gmail in Tabs",
                "body": (
                    "Your Gmail read-only token expired or was revoked. "
                    "Open Mail to reconnect."
                ),
                "channelId": "alerts",
                "data": {"route": "/mail"},
            }
            for tok in tokens[:20]
        ]
        try:
            await self._push_client.post(EXPO_PUSH_URL, json=messages)
        except Exception:
            logger.warning("Failed to send Gmail reauth push notification", exc_info=True)

    async def _mark_needs_reauth(
        self,
        user_id: UUID,
        *,
        previous_status: str,
        reason: str,
    ) -> None:
        await update_gmail_account(
            user_id,
            self._db,
            {"status": "needs_reauth", "last_error": reason[:240]},
        )
        if previous_status == "active":
            await self._send_reauth_push(user_id)

    async def _get_fresh_access_token(
        self,
        user_id: UUID,
        account: dict[str, Any],
    ) -> str:
        client_id, client_secret, enc_key = self._require_oauth_creds()
        prev_status = str(account.get("status") or "active")
        refresh_token = decrypt_refresh_token(str(account["refresh_token_enc"]), enc_key)
        try:
            return await self._gmail.refresh_access_token(
                client_id=client_id,
                client_secret=client_secret,
                refresh_token=refresh_token,
            )
        except GmailReauthRequiredError as exc:
            await self._mark_needs_reauth(
                user_id,
                previous_status=prev_status,
                reason=str(exc),
            )
            raise APIError(
                401,
                "GMAIL_REAUTH_REQUIRED",
                "Gmail token expired or revoked. Please run scripts/gmail_auth.py to reconnect.",
            ) from exc

    async def sync_user(self, user_id: UUID) -> dict[str, Any]:
        """Run incremental or initial Gmail sync. Any Gmail failure comes out as an APIError."""
        try:
            return await self._sync_user(user_id)
        except GmailReauthRequiredError as exc:
            account = await get_gmail_account(user_id, self._db) or {}
            raise await self._reauth_needed(user_id, account, exc) from exc
        except GmailUpstreamError as exc:
            raise _unavailable(exc) from exc

    async def _reauth_needed(
        self, user_id: UUID, account: dict[str, Any], exc: Exception
    ) -> APIError:
        await self._mark_needs_reauth(
            user_id, previous_status=str(account.get("status") or "active"), reason=str(exc)
        )
        return APIError(
            401,
            "GMAIL_REAUTH_REQUIRED",
            "Gmail authorization rejected. Please reconnect Gmail.",
        )

    async def _sync_user(self, user_id: UUID) -> dict[str, Any]:
        """Store body-free digests + proposals for new mail."""
        if not self._db.is_configured:
            return {"status": "skipped", "reason": "db_unconfigured", "ingested": 0}

        account = await get_gmail_account(user_id, self._db)
        if not account:
            return {"status": "not_connected", "ingested": 0, "proposals": 0}

        if account.get("status") == "disabled":
            return {"status": "disabled", "ingested": 0, "proposals": 0}

        access_token = await self._get_fresh_access_token(user_id, account)
        raw_triage = await get_user_triage_settings(user_id, self._db)
        triage_rules = TriageRules.model_validate(raw_triage)

        history_id = str(account.get("history_id") or "").strip() or None
        new_history_id: str | None = history_id

        if history_id:
            try:
                candidate_ids, latest_hid = await self._gmail.list_history(
                    access_token, start_history_id=history_id
                )
                if latest_hid:
                    new_history_id = latest_hid
            except GmailStaleHistoryError:
                candidate_ids = await self._gmail.list_messages(
                    access_token, q=FIRST_SYNC_QUERY, max_results=MAX_MESSAGES_PER_SYNC
                )
                prof = await self._gmail.get_profile(access_token)
                if prof.get("historyId"):
                    new_history_id = str(prof["historyId"])
        else:
            candidate_ids = await self._gmail.list_messages(
                access_token, q=FIRST_SYNC_QUERY, max_results=MAX_MESSAGES_PER_SYNC
            )
            prof = await self._gmail.get_profile(access_token)
            if prof.get("historyId"):
                new_history_id = str(prof["historyId"])

        deduped_ids = list(dict.fromkeys(candidate_ids))[:MAX_MESSAGES_PER_SYNC]
        already_seen = await existing_gmail_message_ids(user_id, self._db, deduped_ids)
        pending_ids = [mid for mid in deduped_ids if mid not in already_seen]

        selected_metas: list[EmailMeta] = []
        for mid in pending_ids:
            try:
                raw_meta = await self._gmail.get_message_metadata(access_token, mid)
            except GmailMessageGoneError:
                continue  # Deleted since it arrived. One missing email must not stop the rest.
            meta = parse_email_metadata(raw_meta)
            if should_ingest_email(meta, triage_rules):
                selected_metas.append(meta)

        ingested = 0
        proposals = 0

        for start in range(0, len(selected_metas), READER_BATCH_SIZE):
            meta_chunk = selected_metas[start : start + READER_BATCH_SIZE]
            batch_pairs: list[tuple[EmailMeta, str]] = []
            for meta in meta_chunk:
                try:
                    full_msg = await self._gmail.get_message_full(
                        access_token, meta.gmail_message_id
                    )
                except GmailMessageGoneError:
                    continue
                clean_body = extract_clean_body(full_msg, max_chars=1500)
                batch_pairs.append((meta, clean_body))
            if not batch_pairs:
                continue
            meta_chunk = [meta for meta, _body in batch_pairs]

            digests: list[EmailDigestOutput] = await summarize_email_batch(
                user_id,
                batch_pairs,
                groq=self._groq,
            )
            # Explicitly discard raw message body pairs immediately after reader returns (MAIL-07)
            del batch_pairs

            for meta, digest in zip(meta_chunk, digests, strict=True):
                await upsert_email_digest(
                    user_id,
                    self._db,
                    {
                        "gmail_message_id": meta.gmail_message_id,
                        "thread_id": meta.thread_id,
                        "from_name": meta.from_name,
                        "from_addr": meta.from_addr,
                        "subject": meta.subject,
                        "received_at": meta.received_at,
                        # A newsletter calling itself important isn't.
                        "importance": (
                            "normal"
                            if digest.importance == "high" and digest.sender_type == "newsletter"
                            else digest.importance
                        ),
                        "summary": digest.summary,
                        "action_items": digest.action_items,
                        "deadlines": digest.deadlines,
                        "sender_type": digest.sender_type,
                        "injection_suspected": digest.injection_suspected,
                        "confidence": digest.confidence,
                        "urgent": digest.urgent and digest.sender_type != "newsletter",
                        "urgent_reason": digest.urgent_reason if digest.urgent else None,
                    },
                )
                ingested += 1

                # MAIL-06 & HARD-02: email proposals NEVER auto-apply; flagged mail yields 0 writes
                if not digest.injection_suspected:
                    for suggestion in digest.suggested_actions:
                        tool_name, args, summary = _suggestion_to_action_spec(meta, suggestion)
                        await create_pending_action(
                            user_id,
                            self._db,
                            message_id=None,
                            tool=tool_name,
                            args=args,
                            summary=summary,
                            risk="high",
                            tainted=True,
                            source="email",
                            status="proposed",
                        )
                        proposals += 1

        now_iso = datetime.now(UTC).isoformat()
        await update_gmail_account(
            user_id,
            self._db,
            {
                "status": "active",
                "history_id": new_history_id,
                "last_sync_at": now_iso,
                "last_error": None,
            },
        )
        await delete_expired_email_digests(user_id, self._db)

        return {
            "status": "ok",
            "scanned": len(pending_ids),
            "ingested": ingested,
            "proposals": proposals,
            "history_id": new_history_id,
        }

    async def read_email_on_demand(
        self,
        user_id: UUID,
        gmail_message_id: str,
    ) -> dict[str, Any]:
        """Re-fetch a single email on demand through the quarantined reader (MAIL-07)."""
        account = await get_gmail_account(user_id, self._db)
        if not account:
            return {"error": "Gmail account is not connected."}
        try:
            access_token = await self._get_fresh_access_token(user_id, account)
            full_msg = await self._gmail.get_message_full(access_token, gmail_message_id)
        except GmailMessageGoneError:
            return {
                "error": "That email isn't in the inbox any more, or the ID is wrong. "
                "Take the exact ID from get_email_digest."
            }
        except GmailReauthRequiredError as exc:
            raise await self._reauth_needed(user_id, account, exc) from exc
        except GmailUpstreamError as exc:
            raise _unavailable(exc) from exc
        meta = parse_email_metadata(full_msg)
        clean_body = extract_clean_body(full_msg, max_chars=1500)
        result = await summarize_single_email_excerpt(
            user_id,
            meta,
            clean_body,
            groq=self._groq,
        )
        del clean_body
        return result
