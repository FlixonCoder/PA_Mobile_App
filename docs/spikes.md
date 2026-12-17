# Pilot — Phase 0 Spikes & Measurements

Companion docs: `01-FRD.md`, `02-ARCHITECTURE.md`, `03-BUILD-PLAN.md`

---

## Local Setup Commands (Windows PowerShell)

### Backend (`backend/.venv`)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt -r requirements-dev.txt
copy .env.example .env
uvicorn app.main:app --reload --port 8000
```

### Mobile (`mobile/`)
```powershell
cd mobile
npm install
copy .env.example .env
npx expo start
```

---

## P0-4: Render Free Cold-Start Measurement

- **Service URL:** `<fill after Render deploy>`
- **Health endpoint:** `GET /health`

| Attempt | Idle Duration Before Request | Time to `200 OK` (s) | Notes |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |

---

## P0-6 — Spike S-1: Embedding Model Memory (`fastembed` `BAAI/bge-small-en-v1.5`)

Goal: Verify peak RAM stays comfortably under Render free's 512 MB limit (target < 400 MB) when embedding 50 texts.

> Note: Install `fastembed` inside `backend/.venv` first (`pip install fastembed`).

From the repo root (`mobapp\`):
```powershell
.\backend\.venv\Scripts\python.exe .\scripts\spike_embed.py
```

Or if you are already inside `backend\` with `(.venv)` active:
```powershell
pip install fastembed
python ..\scripts\spike_embed.py
```

| Environment | Peak RSS (MB) | 50-Text Embed Time (s) | Vector Dim | Pass (< 400 MB)? | Fallback Needed? |
|---|---|---|---|---|---|
| Local | 226.3 MB (baseline 80.4 MB, load 17.53s) | 0.84s | 384 | YES | No |
| Render Free | | | | | |

---

## P0-7 — Spike S-2: Groq Headers & Model Verification

Goal: Confirm model IDs, `x-ratelimit-*` headers, `reasoning_effort`, and structured-output support across `k1..k5` and fill `backend/app/llm/models.yaml`.

Run after populating `GROQ_KEY_1..5` in `backend/.env`:
```powershell
# From repo root (mobapp\):
.\backend\.venv\Scripts\python.exe .\scripts\spike_groq.py
.\backend\.venv\Scripts\python.exe .\scripts\spike_groq.py --list-models

# Or from inside backend\ with (.venv) active:
python ..\scripts\spike_groq.py
python ..\scripts\spike_groq.py --list-models
```

| Key Label | Model ID | HTTP Status | `x-ratelimit-limit-requests` | `x-ratelimit-limit-tokens` | `reasoning_effort` OK? | JSON Schema OK? |
|---|---|---|---|---|---|---|
| k1..k5 | `openai/gpt-oss-120b` | 200 | 100 | 8000 | Yes (`low`) | Pending probe |
| k1..k5 | `openai/gpt-oss-20b` | 200 | 100 | 8000 | Yes (`low`) | Pending probe |
| k1..k5 | `llama-3.1-8b-instant` | 404 | — | — | — | Not accessible on these accounts |
| k1..k5 | `llama-3.3-70b-versatile` | 404 | — | — | — | Not accessible on these accounts |

**`--list-models` output for `k1` (11 models):**
- Chat/reasoning: `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, `allam-2-7b`
- Safety/guard: `openai/gpt-oss-safeguard-20b`, `meta-llama/llama-prompt-guard-2-22m`, `meta-llama/llama-prompt-guard-2-86m`
- Speech/TTS: `whisper-large-v3`, `whisper-large-v3-turbo`, `canopylabs/orpheus-v1-english`, `canopylabs/orpheus-arabic-saudi`

---

## P0-8 — Spike S-3: Supabase `pg_net` Timeout vs Render Cold Start

Goal: Determine the maximum supported `timeout_milliseconds` in `net.http_get` / `net.http_post` and confirm retry-tick spacing (+5 min) in Phase 6.

Run in Supabase SQL Editor after deploying to Render:
```sql
select net.http_get(
  url := 'https://<your-render-service>.onrender.com/health',
  timeout_milliseconds := 60000
) as request_id;

-- Wait ~70s, then inspect the response row:
select id, status_code, error_msg, timed_out, created
from net._http_response
order by id desc
limit 5;
```

| Tested `timeout_milliseconds` | Accepted by `pg_net`? | Cold-Start Outcome | Retry-Tick Spacing Decision |
|---|---|---|---|
| 60000 | | | |
| 90000 | | | |

---

## Phase 4 — Gmail OAuth Checklist & Policy Notes

- **Scope & Storage:** `scripts/gmail_auth.py` requests strictly `https://www.googleapis.com/auth/gmail.readonly` via Desktop-app loopback OAuth + PKCE (`S256`). Only the Fernet-encrypted `refresh_token` is saved in `gmail_accounts` (RLS backend-only). Raw email bodies are never stored; only metadata + quarantined digests are persisted in `email_digests` with a 90-day TTL.
- **Publishing Status / 7-Day Token Lifetime:** Google Cloud OAuth apps left in **Testing** mode issue refresh tokens that expire after 7 days. For ongoing personal use without weekly re-auth, publish the OAuth consent screen or switch to an Internal Workspace app if applicable; keep the `needs_reauth` detection + `"Reconnect Gmail"` banner and one-shot push alert (MAIL-09) as the safety net.
- **Restricted Scope Policy:** Third-party LLM processing is strictly confined to the quarantined mid-tier reader (`tools=None`) over 1,500-character body excerpts after stripping HTML/quotes/signatures, with zero body retention. Owner retains decision over Google OAuth verification status if distributing beyond test users.

---

## P5-12 — Live News Source Strategy Probe (`scripts/probe_news_sources.py`, 2026-12-16)

Verified `safe_fetch` + `discover_links` (selectolax `lexbor` + JSON-LD/DOM heuristics) across diverse live news sites:

| Source | URL | HTTP | Strategy Used | Links Discovered | Notes |
|---|---|---|---|---|---|
| BBC News | `https://www.bbc.com/news` | 200 | `json` | 10 | Embedded structured JSON (`application/ld+json` / `__NEXT_DATA__`) |
| Hacker News | `https://news.ycombinator.com/` | 200 | `dom` | 10 | Static DOM heuristics |
| The Guardian Tech | `https://www.theguardian.com/uk/technology` | 200 | `dom` | 5 | Static DOM heuristics |
| Lobsters | `https://lobste.rs/` | 200 | `dom` | 10 | Static DOM heuristics |
| TechCrunch | `https://techcrunch.com/` | 200 | `dom` | 10 | Static DOM heuristics |
| AP News | `https://apnews.com/` | 403 | — | 0 | Edge CDN bot challenge (counted by `failure_count`) |
