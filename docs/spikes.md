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

Run from repo root with `backend/.venv` active (or directly with `backend\.venv\Scripts\python.exe`):
```powershell
.\backend\.venv\Scripts\python.exe .\scripts\spike_embed.py
```
> Note: Install `fastembed` and `psutil` inside `backend/.venv` when running this spike on Render or locally before Phase 3.

| Environment | Peak RSS (MB) | 50-Text Embed Time (s) | Vector Dim | Pass (< 400 MB)? | Fallback Needed? |
|---|---|---|---|---|---|
| Local | | | | | |
| Render Free | | | | | |

---

## P0-7 — Spike S-2: Groq Headers & Model Verification

Goal: Confirm model IDs, `x-ratelimit-*` headers, `reasoning_effort`, and structured-output support across `k1..k5` and fill `backend/app/llm/models.yaml`.

Run after populating `GROQ_KEY_1..5` in `backend/.env`:
```powershell
.\backend\.venv\Scripts\python.exe .\scripts\spike_groq.py
```

| Key Label | Model ID | HTTP Status | `x-ratelimit-limit-requests` | `x-ratelimit-limit-tokens` | `reasoning_effort` OK? | JSON Schema OK? |
|---|---|---|---|---|---|---|
| k1 | `llama-3.1-8b-instant` | | | | | |
| k1 | `openai/gpt-oss-20b` | | | | | |
| k1 | `openai/gpt-oss-120b` | | | | | |
| k1 | `llama-3.3-70b-versatile` | | | | | |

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
