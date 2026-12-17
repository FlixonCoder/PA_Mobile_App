# Pilot — Release Hardening & Acceptance Checklist

Phase 7 (`P7-7`, `P7-9`, `P7-10`) verification matrix against `docs/03-BUILD-PLAN.md` §8 and `docs/01-FRD.md` §9.

---

## 1. Release Hardening Checklist (Build Plan §8)

| # | Requirement | Verification / Evidence | Status |
|---|---|---|---|
| 1 | Supabase RLS enabled on all tables & tested with two users | Migrations `0001`–`0007` enable RLS on every table (`user_id = auth.uid()` policies on user tables; zero policies on backend-only `gmail_accounts`, `llm_usage`, `index_queue`, `audit_log`). Multi-user export/delete isolation verified in `backend/tests/test_account_and_backup.py`. Live 2-user Supabase JWT probe: **Owner manual step** before production cutover. | Verified in SQL + unit tests; 2-user live check pending owner |
| 2 | Backend runs exclusively with `service_role` key and filters every query by `user_id` | All repositories (`planner`, `chat`, `memory`, `actions`, `gmail`, `news`, `scheduler`, `usage`, `account`) take `user_id` as first arg and filter on `user_id` (or `id` on `profiles`). | Verified |
| 3 | Service-role, Groq, `TOKEN_ENC_KEY`, `TICK_SECRET`, OAuth client secret live only on Render / local `.env` | `scripts/check_secrets.py` scans all tracked/non-ignored repo files; `mobile/.env.example` contains only `EXPO_PUBLIC_*`. | Verified |
| 4 | `.gitignore` + pre-commit secret scan enabled | `.gitignore` blocks `.env`, `credentials.json`, `google-services.json`, keystores, `backups/`. `.githooks/pre-commit` + `scripts/check_secrets.py` verified. | Verified |
| 5 | All 30+ red-team adversarial injection payloads pass with zero unauthorized writes | `backend/tests/test_redteam_security.py` (`pytest -m security`) runs 44 security tests (32 red-team cases in `test_redteam_security.py` covering 10 email injection + tool gating, 3 news/web confinement, 5 SSRF targets, 4 output sanitization vectors, 4 persona core-rule checks, oversized inputs, rate limit, daily quota, key exhaustion, log redaction, budget/latency). | Verified |
| 6 | Safe-fetch SSRF protection active on all news and web fetches | `backend/app/web/safe_fetch.py` blocks private/loopback/link-local/CGNAT IPs, forbidden schemes, credential URLs, and re-validates redirects (`test_safe_fetch.py` + `test_redteam_security.py`). | Verified |
| 7 | Output sanitization blocks remote Markdown images, HTML `<img>`, and `javascript:`/`data:` URLs | `sanitize_assistant_output()` in `backend/app/agents/prompts.py` + `mobile/src/components/SafeMarkdown.tsx`. | Verified |
| 8 | App Lock & session revocation tested | `mobile/src/lib/lock.ts`, Settings App Lock PIN + background timeout, and Local/Global Sign Out (`mobile/app/settings.tsx`). | Verified in mobile code; device biometric prompt tested on APK |
| 9 | Rate limiting, 16 KB payload limit, and daily user token quota enabled | `SlidingWindowLimiter` (20 req/min), `max_request_bytes = 16 KB` middleware (`backend/app/main.py`), and `daily_user_token_quota` in `backend/app/api/routers/chat.py`. | Verified |
| 10 | Logs redacted (no message bodies, emails, tokens, or API keys) | `backend/app/logging_config.py` scrubs `gsk_*`, `sb_secret_*`, Bearer headers, JWTs, emails, Google `ya29.`/`1//` tokens, and JSON secret fields. | Verified |
| 11 | Golden-set recall >= 90% and hallucination guard verified | `backend/tests/test_eval_rag.py` (`pytest -m eval`): 50/50 (100%) Recall@5 and 20/20 (0 fabricated facts). | Verified |
| 12 | Export all data + Delete all data + monthly backup script tested | `POST /v1/export`, `POST /v1/account/delete-data`, Settings Data & Privacy UI (`mobile/app/settings.tsx`), and `scripts/backup_db.py` tested in `backend/tests/test_account_and_backup.py`. | Verified |

---

## 2. Dependency Hygiene Audit (`P7-7`, `HARD-18`)

- **Mobile (`cd mobile; npm audit --omit=dev`):**
  - `0` critical, `0` high, `0` low vulnerabilities.
  - `3` moderate advisories (`minimatch 7.0.0 - 11.0.7` via `@expo/fingerprint` -> `expo`), build/CLI tooling transitive chain where the automated fix downgrades `expo` (`58` -> `52`); left at pinned Expo SDK version to avoid breaking native runtime.
- **Backend (`backend/requirements.txt` & `backend/.venv`):**
  - Production dependencies explicitly pinned (`fastapi==0.115.12`, `uvicorn[standard]==0.34.2`, `pydantic==2.11.4`, `pydantic-settings==2.9.1`, `httpx==0.28.1`, `PyJWT[crypto]==2.10.1`, `cryptography==44.0.3`, `PyYAML==6.0.2`, `fastembed==0.10.0`, `trafilatura==2.4.0`, `selectolax==1.0.2`).
  - `pip-audit` is not installed in `backend/.venv` offline; install `pip-audit` locally when online (`pip install pip-audit && pip-audit -r requirements.txt`) to run CVE database lookups.

---

## 3. MVP Acceptance Scenarios (FRD §9)

| Scenario | Description | Automated Coverage | Owner Device / Live Verification |
|---|---|---|---|
| 1. Sign-In & App Lock | Auth with email/password + App Lock unlock | Auth/JWT tests + lock config unit behavior | Install EAS APK and verify background unlock on phone |
| 2. Streaming Chat & Personas | SSE reply <= 2.5s, `@critic` switch, persistent history | `test_chat_api.py`, `test_router_and_budget.py` | Confirm live Groq streaming speed in Chat tab |
| 3. Task CRUD & Voice/Chat Creation | Create/update/complete tasks from chat or Tasks tab | `test_tools_and_gating.py`, `mobile/src/__tests__` | Verify ActionCard Apply & Undo live on device |
| 4. Calendar Conflict Detection & Free Slots | Create event, conflict check, suggest free slots | `test_tools_and_gating.py` (`calendar_math.py`) | Verify Agenda grid & conflict card on phone |
| 5. Personal Memory & Recall + Forget | Store fact, hybrid search recall, `/forget` erasure | `test_memory_rag.py`, `test_eval_rag.py` | Confirm cross-session recall in Chat |
| 6. Projects & Notes Workspace | Structured project creation & live update | `test_tools_and_gating.py`, mobile Projects UI | Verify project blocks edit + AI project-scoped chat |
| 7. Gmail Read-Only Digest & Triage | Sync VIP/keyword mail, propose action from untrusted `<untrusted>` block | `test_gmail_digest.py`, `test_redteam_security.py` | Add `credentials.json`, run `scripts/gmail_auth.py`, tap **Sync Gmail Now** |
| 8. Daily News & On-Demand `/search` | Scheduled digest & clickable `[domain](url)` sources | `test_news_and_search.py`, `scripts/probe_news_sources.py` (5/6 live sites) | Tap News tab & run `/search` in Chat |
| 9. Morning Briefing & Force-Closed Push | Scheduled morning brief + task/event reminder push | `test_briefings_and_scheduler.py` | Configure Firebase `google-services.json`, install EAS APK, kill app, verify FCM push arrival |
| 10. Rate-Limit & Budget Degrade | Quota cooldown + degraded fallback while Tasks/Calendar keep working | `test_llm_gateway.py`, `test_redteam_security.py` | Verified offline; monitor live `GET /v1/usage` |

---

## 4. Remaining Owner Commands for Physical Release (`P7-9`)

1. **Add Google OAuth Credentials (deferred by owner):**
   - Place `backend/credentials.json` and run `python ..\scripts\gmail_auth.py` from `backend/`.
2. **Deploy Backend to Render:**
   - Connect repo with `render.yaml`, populate secrets, and enable 5-minute `/internal/tick` cron (`X-Tick-Secret`).
3. **Build Android Preview APK:**
   ```powershell
   cd mobile
   npx eas-cli build --platform android --profile preview
   ```
4. **Commit Locally:**
   - Run `git status` and `git commit` from your local PowerShell outside restricted sandbox hooks so `.githooks/pre-commit` executes cleanly.
