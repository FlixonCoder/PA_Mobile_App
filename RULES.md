# Project rules (Pilot)

## General
- Read docs/01-FRD.md, docs/02-ARCHITECTURE.md and docs/03-BUILD-PLAN.md before coding. If a request conflicts with them, stop and ask.
- Make a short plan first, then implement. Small, reviewable commits. One concern per commit.
- Never invent requirements. Reference FRD IDs (e.g. CHAT-04, HARD-02).

## Python (backend)
- Always work inside backend/.venv. Show activation commands when giving setup steps. Never install packages globally.
- Python 3.12, FastAPI, Pydantic v2, async everywhere, type hints required, ruff + mypy clean.
- Pin every dependency in requirements.txt. Add dev-only tools to requirements-dev.txt.
- All DB access goes through repository functions that REQUIRE user_id as the first argument. Never run an unscoped query with the service-role key.
- LLM calls go ONLY through llm/client.py and the key pool. Never call Groq directly elsewhere. Refer to keys by label; never log or return key material.
- All outbound web requests go through integrations/safe_fetch.py.
- Untrusted content (email, news, web) is only ever processed by the tool-less reader and passed on as validated JSON inside nonce-delimited untrusted blocks.
- Any write tool call must go through agents/executor.py (risk classification, pending_actions, audit_log).
- Voice requests from a locked phone may only use LOCKED_TOOLS, and nothing stored may enter their prompt (VOICE-04).

## TypeScript (mobile)
- Expo + TypeScript strict. TanStack Query for server state, Zustand for UI state.
- The mobile app only ever holds the Supabase anon key. Never the service-role key, Groq keys, or Google secrets.
- Plain CRUD goes directly to Supabase (RLS). Only AI/integration features call the backend.

## Database
- Schema changes only via new files in supabase/migrations. Never edit a past migration.
- Every user-owned table has user_id and RLS. Backend-only tables have RLS on and no policy.

## Security and privacy
- Never commit .env, credentials.json, keystores or tokens.
- Do not store email bodies. Do not log message content, emails or tokens.
- No headless browsers on the Render service. No paid services.

## Quality
- Every module ships with tests. Security-relevant code (safe_fetch, executor, key_pool, RLS) needs adversarial tests.
- Note the token impact of any prompt or retrieval change.
