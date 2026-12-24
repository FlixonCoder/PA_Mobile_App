# Pilot — Operations Runbook

Quick-reference procedures for operating, rotating credentials, backing up, and releasing Pilot (`P7-11`).

---

## 1. Rotate a Groq API Key (`GROQ_KEY_1`..`GROQ_KEY_5`)

1. Generate a replacement key in the Groq Console (`https://console.groq.com`).
2. Update the affected `GROQ_KEY_N` variable locally in `backend/.env` and in **Render Dashboard -> Environment**.
3. Trigger a zero-downtime Render redeploy (or wait for the env update restart).
4. Verify all configured keys locally:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe ..\scripts\spike_groq.py
   ```
5. Confirm `status: 200` on `openai/gpt-oss-120b` and `openai/gpt-oss-20b` and check the Settings -> Usage screen or `GET /v1/usage` shows no active `disabled_until` cooldowns.

---

## 2. Re-Authenticate Gmail OAuth (`gmail.readonly`)

If Gmail sync sets `gmail_accounts.status = 'needs_reauth'` or revokes the refresh token:

1. Place your Google Cloud Desktop/Web OAuth client JSON at `backend/credentials.json` (gitignored).
2. Confirm `TOKEN_ENC_KEY` (32-byte URL-safe base64 Fernet key) and `OWNER_USER_ID` are set in `backend/.env` (and Render).
3. Run the one-time local OAuth script:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe ..\scripts\gmail_auth.py
   ```
4. Complete the Google consent flow (`https://www.googleapis.com/auth/gmail.readonly` only).
5. The script encrypts the new refresh token with `TOKEN_ENC_KEY` and upserts `gmail_accounts` (`status = 'connected'`).
6. In the app, tap **Settings -> Gmail -> Sync Gmail Now** to verify digests resume.

---

## 3. Resume a Paused Supabase Free-Tier Project

1. Open **Supabase Dashboard** -> select the Pilot project -> click **Restore Project**.
2. Wait ~2–5 minutes for Postgres, PostgREST, and Auth services to report Healthy.
3. Verify the backend `/health` endpoint returns `{"status":"ok"}`:
   ```powershell
   Invoke-RestMethod https://<your-render-service>.onrender.com/health
   ```
4. If the Supabase Auth JWKS cache failed during downtime, restart the Render service so `JWKS` and `PostgREST` connections recover immediately.
5. Check **Table Editor** / SQL Editor to confirm migrations `0001` through `0008` remain applied (`briefings`, `reminders`, `pending_actions`, `audit_log`, etc.).

---

## 4. Add or Fix a News Source & Selectors

1. Open **Settings -> News Topics & Sources** in the app (or call `POST /v1/news/sources`).
2. To test extraction across candidate sites or verify a custom CSS selector (`link_selector`), edit `scripts/probe_news_sources.py` or run:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe ..\scripts\probe_news_sources.py
   ```
3. Pilot fetches news exclusively through `backend/app/web/safe_fetch.py` (`SSRF`-hardened) and extracts links via `backend/app/news/discover.py` (`selectolax.lexbor.LexborHTMLParser`) + article text via `backend/app/news/extract.py` (`trafilatura`).
4. Note: Sources with `failure_count >= 5` auto-disable (`enabled = false`). After fixing the `link_selector` or URL, re-enable the source switch in **Settings -> News Topics & Sources** (which resets `failure_count` to `0`).

---

## 5. Fix DuckDuckGo Web Search Selectors

Pilot parses DuckDuckGo HTML endpoints (`https://html.duckduckgo.com/html/` and `https://lite.duckduckgo.com/lite/`) using `selectolax.lexbor.LexborHTMLParser` in `backend/app/search/ddg.py`.

If `/search` returns 0 results even when outbound internet is healthy:
1. Fetch a sample HTML response for `?q=python` using `safe_fetch` in a scratch command and inspect the result anchor / snippet classes.
2. Update the CSS selectors in `backend/app/search/ddg.py` (`parse_ddg_html_results` / `parse_ddg_lite_results`).
3. Run unit tests (`pytest tests/test_news_and_search.py -v`) and verify live via the chat `/search` slash command.

---

## 6. Monthly Backup & Restore Verification (`NFR-11`)

Run once per month from `backend/`:

- **Option A — Compressed Supabase REST JSON snapshot (no `pg_dump` required; omits `refresh_token_enc`):**
  ```powershell
  cd backend
  .\.venv\Scripts\python.exe ..\scripts\backup_db.py --mode json --out ..\backups
  ```
- **Option B — Full PostgreSQL dump (requires `pg_dump` on `PATH` and `SUPABASE_DB_URL`):**
  ```powershell
  cd backend
  .\.venv\Scripts\python.exe ..\scripts\backup_db.py --mode pg_dump --out ..\backups
  ```
- **Verify integrity & secret hygiene of any JSON backup:**
  ```powershell
  .\.venv\Scripts\python.exe ..\scripts\backup_db.py --verify ..\backups\pilot-backup-YYYYMMDD-HHMMSS.json.gz
  ```
- **Test full automated round-trip restore verification:**
  ```powershell
  .\.venv\Scripts\pytest.exe tests/test_account_and_backup.py -v
  ```
- Store verified `.json.gz` / `.sql.gz` + `.sha256` files outside the repo (never commit `backups/`).

---

## 7. Deploy Backend (`Render`) & External 5-Minute Cron

1. Push repository changes and connect to **Render** using `render.yaml` (`PYTHON_VERSION=3.12.9`, `OMP_NUM_THREADS=1`, single uvicorn worker).
2. Configure all secret environment variables in Render Dashboard (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, `GROQ_KEY_1..5`, `TOKEN_ENC_KEY`, `TICK_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OWNER_USER_ID`, `DAILY_TOKEN_LIMIT`).
3. Set up an external 5-minute cron (GitHub Actions workflow or cron-job.org / UptimeRobot) calling:
   - `POST https://<your-render-service>.onrender.com/internal/tick`
   - Header: `X-Tick-Secret: <TICK_SECRET>`

---

## 7a. Voice, Alarms & Focus Checks

- **Microphone won't stay on in Android Settings:** the build is missing the permission. Version 2.0.0 had this fault. Install 2.0.1 or newer.
- **Jarvis doesn't wake:** check the “Jarvis” notification is showing. If not, open the app and start listening. Set **Keen** in the radio menu for noisy rooms. Allow background use, and on Xiaomi, Oppo, Vivo, or Realme also turn on Autostart for tabs.
- **“Voice session has expired”:** open the app once. To revoke every phone, use Settings → Sign out all devices.
- **Reminders don't ring:** check the app's “Reminders” notification channel and Alarms & reminders access.
- **Reels or Shorts not blocked after an app update:** those apps rename their internal views. Update the `players` list in `FocusGuard.kt`. App blocking and limits don't depend on it.
- **Mail alerts:** Gmail must show as connected in Mail Digest. Urgent mail that hasn't been shown yet: `select subject, urgent_reason from email_digests where urgent and alerted_at is null;`

---

## 7b. Windows App Checks

- **Build fails:** the last lines of the `Build Jarvis.cmd` window say why. It never changes the phone build, whose cache and settings are separate.
- **Jarvis doesn't wake:** the tray menu must show “Listen for “Hey Jarvis”” ticked. Check Windows Settings → Privacy → Microphone → Let desktop apps access your microphone, and that the right microphone is the default.
- **The shortcut does nothing:** another app may own it. Choose a different one in the radio menu.
- **A site isn't blocked:** sites are matched by tab title. Update the patterns in `desktop/src/main/focus/sites.ts`.
- **Start again:** quit Jarvis, delete `%APPDATA%\Jarvis`, and open it. This removes only this computer's sign-in, limits, and unsent ideas.

---

## 8. Build & Install the Android Preview APK (`EAS` + `FCM`)

1. Ensure `mobile/.env` / EAS Secrets contain `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_SUPABASE_URL`, and `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
2. Add `google-services.json` from Firebase Console (Android package `com.pilot.assistant`, configured in `mobile/app.json`) locally or via EAS file secret for FCM push delivery.
3. Build the internal APK (`mobile/eas.json` already configures `preview.android.buildType = "apk"`):
   ```powershell
   cd mobile
   npx eas-cli login
   npx eas-cli build --platform android --profile preview
   ```
4. Download the `.apk` from the Expo build link onto your Android phone and install it (enable "Install unknown apps" when prompted).
5. On first launch, sign in, grant notification permission, and verify Settings -> Briefings -> Run Morning produces a notification/chat entry.
