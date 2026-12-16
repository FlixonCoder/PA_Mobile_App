# Pilot — Build Plan

**Version:** 1.0 · **Date:** 16 Dec 2026 · **Companion docs:** `01-FRD.md`, `02-ARCHITECTURE.md`
Built solo with Antigravity. Estimates assume roughly 15 focused hours per week: **about 9–10 weeks** to a full MVP. Phases 1 and 2 each produce something usable on their own.

---

## 1. How to work with Antigravity

1. Put the three docs in `docs/` at the repo root so every session can read them.
2. Add the `RULES.md` from §9 to the repo root and reference it in every prompt.
3. **One phase per session, one task group at a time.** Paste the phase's prompt from this file, attach the relevant doc sections, and ask for a plan before code.
4. After each task: run the tests, commit, tick the checklist. Do not start the next phase until the exit criteria pass.
5. Never paste real keys into prompts. Use `.env` files only.

---

## 2. Repository layout (monorepo)

```
pilot/
  docs/                   # 01-FRD.md, 02-ARCHITECTURE.md, 03-BUILD-PLAN.md, eval-results.md
  RULES.md
  backend/                # FastAPI (own .venv)
  mobile/                 # Expo app
  supabase/migrations/    # 0001_...sql, 0002_...sql
  scripts/                # backup, helpers
  .github/workflows/      # optional lint/test
  .gitignore              # .venv, .env, credentials.json, node_modules, *.keystore
```

---

## 3. Account and setup checklist (do in Phase 0)

| # | Item | Notes |
|---|---|---|
| 1 | GitHub repo (private) | Render deploys from it |
| 2 | Supabase project (free) | Note URL, anon key, service-role key; disable public sign-ups; create 3 users |
| 3 | Render account | Connect GitHub; create the web service later in Phase 2 |
| 4 | Groq: confirm each of the 5 accounts' **console rate-limit page** for the exact model IDs and limits | Fill `models.yaml` limits (especially the small model and `llama-3.3-70b-versatile`) |
| 5 | Google Cloud project: enable Gmail API; OAuth consent screen; Desktop-app OAuth client (your `credentials.json`) | Publishing-status decision in Phase 4 |
| 6 | Expo account + EAS CLI | For APK builds |
| 7 | Firebase project (free) → FCM v1 service-account key → upload to EAS | Needed for push on standalone Android |
| 8 | Local tools: Python 3.12, Node LTS, Android Studio or a physical Android device | Use the venv commands in `02-ARCHITECTURE.md` §15.1 |

---

## 4. Phases overview

| Phase | Name | Est. | Outcome | FRD coverage |
|---|---|---|---|---|
| 0 | Foundations and spikes | 3–4 days | Repos, Supabase, hello-world on Render and phone, embedding RAM spike | — |
| 1 | Auth + Tasks + Calendar + Projects (no AI) | ~2 weeks | Usable planner app talking to Supabase | AUTH, TASK, CAL, PROJ (minus AI) |
| 2 | LLM Gateway + streaming chat + personas | ~1 week | Single chat with 4 personas, key pool, routing | CHAT, PERS, LLM |
| 3 | Memory and RAG + AI tools with gated writes | ~1.5 weeks | Perfect-memory chat that manages tasks/calendar/projects | MEM, TASK-09, CAL-05, PROJ-09/10, HARD-03/04/05 |
| 4 | Gmail digest | ~1 week | Read-only mail briefing and proposals | MAIL |
| 5 | News + web search | ~1 week | Own extraction, digests, sourced search | NEWS, SRCH |
| 6 | Briefings, reminders, notifications, scheduler | ~1 week | Time-based automation and push | BRF, NOT, CAL-04 |
| 7 | Hardening, evaluation, release | ~1 week | Red-team pass, eval targets met, APK shared | HARD, NFR, MVP scenarios |

Dependencies: 0 → 1 → 2 → 3 → (4, 5 in either order) → 6 → 7. Phase 6's reminder part (SQL + push) can be pulled forward after Phase 1 if you want reminders early.

---

## 5. Phase details

### Phase 0 — Foundations and spikes (3–4 days)

| ID | Task | Done when |
|---|---|---|
| P0-1 | Create repo structure, `.gitignore`, `RULES.md`, pre-commit secret scan | Committing a fake key is blocked |
| P0-2 | Supabase: project, auth settings, users, migration `0001` (extensions, `profiles`, helper functions) | Users can sign in from the dashboard; RLS test script runs |
| P0-3 | Backend skeleton in a venv: FastAPI, `/health`, config loader, JWT verification dependency | `GET /health` locally; protected route rejects bad tokens |
| P0-4 | Deploy skeleton to Render free; set env vars | `/health` reachable; measure cold-start time and write it in `docs/` |
| P0-5 | Expo app skeleton with Expo Router, Supabase login, secure session storage | Log in on a real phone, session survives restart |
| P0-6 | **Spike S-1: embedding model memory.** Load `fastembed` bge-small on Render, embed 50 texts, record peak RAM | Peak RAM is under about 400 MB; otherwise switch to the Edge Function fallback now |
| P0-7 | **Spike S-2: Groq headers.** Script that makes small calls to each tier model with each key, prints rate-limit headers, confirms model IDs and parameter names (`reasoning_effort`, reasoning-hiding flag, JSON schema support) | `models.yaml` filled with verified values |
| P0-8 | **Spike S-3: `pg_net` timeout.** SQL helper calls `/health` on a sleeping Render instance | Learn the supported timeout; decide retry-tick spacing |

**Antigravity prompt (P0):**
> Read `docs/02-ARCHITECTURE.md` §5, §9 and §15 and `RULES.md`. Create the monorepo skeleton described in the Build Plan §2. For `backend/`, set up a Python 3.12 virtual environment workflow (`.venv`, pinned `requirements.txt`, `requirements-dev.txt`, `.env.example`), a FastAPI app with `/health`, pydantic-settings config, and a dependency that verifies Supabase JWTs. Show me the exact commands to create and activate the venv on Windows PowerShell. Don't add features beyond this.

**Exit:** all P0 tasks done; spikes documented in `docs/spikes.md`.

---

### Phase 1 — Auth, Tasks, Calendar, Projects (about 2 weeks)

| ID | Task | FRD |
|---|---|---|
| P1-1 | Migration `0002`: `projects`, `project_blocks`, `tasks`, `events`, `reminders`, `push_tokens`, RLS policies, `updated_at` triggers | — |
| P1-2 | RLS test script (user A vs user B) in `scripts/` | AUTH-05 |
| P1-3 | App lock (biometric/PIN), sign out, session handling | AUTH-02..04 |
| P1-4 | Tasks screen: grouped list, filters, quick-add with chrono parsing, detail sheet, complete/undo, soft delete | TASK-01..05, 07, 12 |
| P1-5 | Commitments: kind, direction, counterparty, "waiting on" filter | TASK-02, 03 |
| P1-6 | Calendar: month grid + day agenda; events CRUD; tasks overlay; recurrence via `rrule` | CAL-01..03, 08 |
| P1-7 | Week and day views | CAL-01 (S) |
| P1-8 | Projects list (table style) with search/filter/sort/archive | PROJ-01, 02 |
| P1-9 | Project page: properties header + block editor (all MVP block types, `/` menu, reorder, autosave) | PROJ-03..05 |
| P1-10 | Linked tasks section + progress bar in project page | PROJ-06 |
| P1-11 | Settings: profile, timezone, quiet hours (stored only) | SET-01 |
| P1-12 | Recurring tasks: spawn next instance on completion | TASK-08 (S) |
| P1-13 | Query cache persistence for offline reads; mutation queue (S) | TASK-11 |

**Antigravity prompts (P1) — use three sessions:**
> **Tasks and calendar:** Read FRD §4.5 and §4.6 and Architecture §4, §12.2. Implement migration `0002` for `tasks`, `events`, `reminders` with RLS. Then build the Tasks and Calendar tabs in Expo (TypeScript strict, TanStack Query, supabase-js, `chrono-node`, `rrule`, `react-native-calendars`). Give me the RLS test first.
>
> **Projects:** Read FRD §4.7 and Architecture §4.2, §12.2. Build the Projects list and a Notion-style project page. The block editor must use fractional-index `position` strings, a `/` insert menu, type conversion, and 1 s debounced autosave. Keep it simple: one TextInput per block, no rich-text marks.
>
> **Polish:** Add app lock, sign-out, and the Settings screen per FRD §4.1 and §4.14.

**Exit criteria:** with no backend running, you can plan your week in the app; RLS test passes; every block type round-trips; app survives kill and restart without data loss.

**Pitfalls:** do not build rich text; keep recurrence simple (no per-instance edits); keep dates in UTC and convert only at the edge.

---

### Phase 2 — LLM Gateway, streaming chat, personas (about 1 week)

| ID | Task | FRD |
|---|---|---|
| P2-1 | Migration `0003`: `messages`, `conversation_state`, `llm_usage`, RLS | CHAT-01 |
| P2-2 | `llm/client.py`: raw httpx Groq client, streaming parser, header extraction | LLM-03 |
| P2-3 | `llm/key_pool.py`: per-key per-model buckets, leases, cooldowns, breaker, lanes | LLM-03, 04 |
| P2-4 | `llm/budget.py`: estimator with calibration, context budget, trimming order | LLM-05 |
| P2-5 | `llm/router.py`: rules (greeting, slash) + fast-tier classifier + tier rules | LLM-02 |
| P2-6 | Degrade ladder and error mapping (`QUOTA_EXHAUSTED`, etc.) | LLM-06 |
| P2-7 | Personas module and core prompt (`agents/prompts.py`, `agents/personas.py`) | PERS-01..04 |
| P2-8 | `POST /v1/chat/messages` with idempotent insert, per-user lock, SSE, progressive persistence | CHAT-02, 03 |
| P2-9 | Chat screen: FlashList, infinite scroll, optimistic send, outbox, SSE client, stop, Markdown rendering, persona chip and divider | CHAT-01..05, PERS-02 |
| P2-10 | Warm-up (`/v1/sync/open`), wake banner, Realtime recovery for dropped streams | CHAT-04 |
| P2-11 | Usage logging and the Usage screen (basic) | LLM-07, 08 |
| P2-12 | Unit tests: key pool with simulated 429/401/5xx; router table; budget trimming | — |

**Antigravity prompt (P2):**
> Read Architecture §6, §8.1–8.3, §9 and FRD §4.2, §4.3, §4.13. Implement the LLM gateway first, with tests, before any API route: `models.yaml` loader, raw httpx Groq client that parses rate-limit headers, a key pool with per-key per-model buckets, reservation of `estimated_input + max_output`, priority lanes, cooldown on 429, breaker on 401/403, and the degrade ladder. Write tests using a fake Groq server (respx) that simulates 429, 413 and 5xx. Then implement the router, then the chat endpoint. Never log key material; refer to keys by label.

**Exit criteria:** small talk uses the fast model (verify in `llm_usage`); a planning question uses `max`; killing one key mid-conversation causes no user-visible error; message retry never duplicates; stream survives a dropped connection via Realtime.

---

### Phase 3 — Memory, RAG and gated AI tools (about 1.5 weeks)

| ID | Task | FRD |
|---|---|---|
| P3-1 | Migration `0004`: `memory_facts`, `memory_chunks`, `index_queue`, HNSW and GIN indexes, `hybrid_search` function, enqueue triggers on tasks/events/projects/blocks/messages | MEM-06 |
| P3-2 | `memory/embed.py` (lazy load, idle unload, batching) and `chunker.py` (chat, notes/blocks, tasks, events, facts) | MEM-06 |
| P3-3 | `indexer.py`: drain queue, hash-skip, upsert, deletes; run on wake, ticks and every 60 s | MEM-06 |
| P3-4 | `retrieval.py`: gating, query build, filters, hybrid search call, re-score, diversity cap | MEM-05 |
| P3-5 | `packer.py`: budgeted context assembly in the cache-friendly layout; nonce-delimited untrusted blocks | HARD-02 |
| P3-6 | `summarizer.py`: rolling summary with block compaction | MEM-01 |
| P3-7 | `facts.py`: debounced extraction, dedup/supersede, user-origin-only rule | MEM-02, 08 |
| P3-8 | Memory screen (list, search, edit, delete, pin) and `/remember`, `/forget` | MEM-03, 04 |
| P3-9 | `agents/tools.py`: planner and info toolsets with strict schemas, row caps, result trimming | HARD-03 |
| P3-10 | `agents/executor.py`: tool loop (≤ 3 rounds), taint tracking, risk classification, `pending_actions`, `audit_log`, apply/undo | HARD-04 |
| P3-11 | Action cards in chat (Confirm / Edit / Reject), auto-apply toast with Undo, confirm/reject/undo endpoints | CHAT-06, 07 |
| P3-12 | `find_free_slots` and conflict detection in code | CAL-05, 06 |
| P3-13 | Project AI features: summarize, blockers, next steps, "Ask about this project", "Save to project" | PROJ-07, 09 |
| P3-14 | Eval harness: golden set (50) + hallucination set (20); record baseline in `docs/eval-results.md` | MEM-05, 10 |

**Antigravity prompts (P3) — three sessions:**
> **Index and retrieval:** Read Architecture §7.1–7.3 and §12.2–12.4. Implement migration `0004`, the chunker, local embedding via fastembed (lazy load, unload when idle), the index-queue drain, and the retrieval pipeline (gating, query build, hybrid search RPC, re-scoring, diversity cap, packing to a 1,000-token budget). Add tests for chunk boundaries, hash-skip, and RRF ordering.
>
> **Facts and summary:** Read Architecture §7.4 and FRD MEM-02, MEM-08. Implement debounced fact extraction (mid tier, JSON output), supersede logic, rolling summary with block compaction. Facts must only come from user-authored text. Add a test where an email-like untrusted blob must not create facts.
>
> **Tools and gating:** Read Architecture §8.4–8.5 and FRD HARD-03, HARD-04. Implement toolsets, the executor with taint tracking and risk classification, pending actions, audit log and undo. All tool args validated by Pydantic. Provide tests proving: tainted context forces confirmation, deletes always need confirmation, schema violations are rejected.

**Exit criteria:** recall@5 ≥ 90% on the golden set; zero fabricated personal facts on the hallucination set; average prompt tokens per turn logged and below 4,800; creating a task by chat works with Undo; a "tainted" write test proves confirmation is forced.

---

### Phase 4 — Gmail digest (about 1 week)

| ID | Task | FRD |
|---|---|---|
| P4-1 | Migration `0005`: `gmail_accounts`, `email_digests`, RLS | — |
| P4-2 | `scripts/gmail_auth.py` (run in venv on laptop): loopback OAuth, Fernet-encrypt and store the refresh token | MAIL-01 |
| P4-3 | `gmail/sync.py`: first sync query, `historyId` incremental sync, stale-history fallback, triage filters, caps | MAIL-02, 03 |
| P4-4 | `gmail/reader.py`: quarantined mid-tier reader with strict JSON schema, batches of 5, body discard | MAIL-04, 07, 08 |
| P4-5 | Index digests; `get_email_digest` and `read_email` tools | MAIL-05 |
| P4-6 | Email-derived proposals into `pending_actions` (always confirm) | MAIL-06 |
| P4-7 | Token health: detect `invalid_grant`, set `needs_reauth`, banner and push | MAIL-09 |
| P4-8 | Mail digest screen and chat card; Settings → Gmail status and triage rules | SET-02 |
| P4-9 | Injection tests with malicious emails (see §7) | HARD-02, 16 |

**Google OAuth checklist (before coding):**
1. Create the OAuth consent screen and the **Desktop app** OAuth client; download as `credentials.json` into `backend/` (git-ignored).
2. Add yourself (and members) as test users.
3. **Token lifetime:** apps left in *Testing* get refresh tokens that expire after 7 days. Review Google's current guidance for personal-use apps and choose the publishing status accordingly; write the choice in `docs/spikes.md`.
4. Check Google's current policy on restricted Gmail scopes when message content is processed by a third-party service, and record the conclusion. The design keeps exposure low (read-only, no body storage) but you own this decision.
5. Run `python scripts/gmail_auth.py` inside the venv; confirm the row appears in `gmail_accounts` and that no token is printed to the console.

**Antigravity prompt (P4):**
> Read Architecture §10.1 and FRD §4.8. Implement Gmail read-only sync using `history.list` with a 7-day fallback, a triage filter, and a quarantined reader call with no tools that returns schema-validated JSON per email. Never store message bodies. Include `scripts/gmail_auth.py` that I run locally in the venv with my `credentials.json`; it encrypts the refresh token with Fernet before storing it. Add tests using fixture emails including prompt-injection payloads.

**Exit criteria:** "brief me on my mail" works from digests; DB contains no body text; malicious email is flagged and causes no writes; revoking the token in Google's account page leads to the reconnect banner.

---

### Phase 5 — News and web search (about 1 week)

| ID | Task | FRD |
|---|---|---|
| P5-1 | Migration `0006`: `news_sources`, `news_items`, RLS | — |
| P5-2 | `safe_fetch.py` with full SSRF test suite (private IPs, redirects, oversize, content types) | HARD-12 |
| P5-3 | `news/discover.py`: embedded JSON first (JSON-LD, app-state blobs), DOM link heuristics second, selector overrides third | NEWS-03 |
| P5-4 | `news/extract.py`: trafilatura with selectolax fallback; canonical URL, dedup | NEWS-04 |
| P5-5 | robots.txt cache, per-domain rate limit, conditional GET | NEWS-02 |
| P5-6 | Topic tagging by embedding similarity (no LLM); ranking | NEWS-05 |
| P5-7 | `news/digest.py`: batched mid-tier summaries (≤ 30 words) | NEWS-05 |
| P5-8 | News screen and Settings (topics, sources, health); chat card and `get_news` tool | NEWS-01, 06, 07 |
| P5-9 | Source health counters and auto-disable | NEWS-07 |
| P5-10 | `search/ddg.py` adapter (selectors isolated), result selection, parallel fetch, evidence reader, sources card | SRCH-01..03 |
| P5-11 | Search cache (6 h) and backoff; optional Groq browser-search fallback behind a flag, only after verifying availability | SRCH-04 |
| P5-12 | Test against at least 5 real, diverse news sites and record which strategy worked for each | NEWS-03 |

**Antigravity prompt (P5):**
> Read Architecture §10.2–10.4 and FRD §4.9, §4.10. Implement `safe_fetch` first with tests for SSRF. Then build news discovery using, in order: embedded JSON-LD/app-state extraction, DOM link-density heuristics, and per-source selectors. No headless browser. Respect robots.txt, 2 s per domain, conditional GET. Summaries are produced in batches by the mid tier and must be ≤ 30 words. Keep the search adapter's selectors in a single file so they are easy to fix.

**Exit criteria:** 5 sources producing clean items; digest of 20 items under 3K tokens; "search for X" returns an answer with numbered sources within 20 s; SSRF tests pass.

---

### Phase 6 — Briefings, reminders, notifications, scheduler (about 1 week)

| ID | Task | FRD |
|---|---|---|
| P6-1 | Migration `0007`: `briefings`, `job_runs`, reminder triggers (one-off tasks/events), `send_due_reminders()` | CAL-04 |
| P6-2 | Push registration in the app; Android channels; EAS/FCM credentials | NOT-01 |
| P6-3 | Cron jobs: reminders each minute; ticks per Architecture §11.2; retry ticks; Vault secrets | — |
| P6-4 | `/internal/tick` with `job_runs` idempotency; job runner | BRF-05 |
| P6-5 | `materialize_reminders` for recurring events (14 days ahead) | CAL-04 |
| P6-6 | Briefing generator (morning, evening, weekly) built from digests; posts into chat with card and push | BRF-01..04 |
| P6-7 | Catch-up logic in `/v1/sync/open` | Arch §11.4 |
| P6-8 | Quiet hours, per-briefing toggles, notification settings | BRF-06, NOT-04 |
| P6-9 | Nightly consolidation, DB keep-alive, stale-token cleanup | MEM-07, R5 |
| P6-10 | Snooze/complete from notification (S) | NOT-03 |

**Antigravity prompt (P6):**
> Read Architecture §11 and FRD §4.11, §4.12. Write migration `0007` with the reminder generation triggers, `send_due_reminders()` (claim rows with `update … returning`, post ≤ 100 messages per call to the Expo push API via `pg_net`), and the `pg_cron` schedules in IST-converted UTC. Then implement `/internal/tick` with `job_runs` idempotency, and the briefing generator that composes from existing digests rather than raw data. Briefings must be unique per `(user_id, kind, slot_date)`.

**Exit criteria:** reminder arrives with the app force-closed and the backend asleep; morning briefing arrives once even if the tick fires twice; missed tick is recovered on app open.

---

### Phase 7 — Hardening, evaluation, release (about 1 week)

| ID | Task | FRD |
|---|---|---|
| P7-1 | Red-team suite (≥ 30 payloads across email, news, web, chat, persona jailbreaks); fix failures | HARD-16 |
| P7-2 | Verify output sanitization (no remote images/auto-loading links), log redaction scan, secret scan | HARD-06, 14 |
| P7-3 | Rate limiting, request size caps, per-user quotas | HARD-08, 10, LLM-09 |
| P7-4 | Final golden-set run; tune weights/caps until targets met | MEM-05 |
| P7-5 | Latency profiling vs NFR-01/02; tune | NFR |
| P7-6 | Export and delete-all-data flows | SET-05 |
| P7-7 | `pip-audit`, `npm audit`; pin versions | HARD-18 |
| P7-8 | Monthly backup script and a restore test | NFR-11 |
| P7-9 | Build the APK with EAS (`preview` profile); install on member devices | — |
| P7-10 | Run all 10 MVP acceptance scenarios (FRD §9) and tick them | — |
| P7-11 | Write `docs/runbook.md`: rotate a key, re-auth Gmail, resume Supabase, add a news adapter, fix search selectors | — |

**Exit:** all scenarios pass; hardening checklist (§8) fully ticked.

---

## 6. Testing strategy

| Layer | What | Tools |
|---|---|---|
| Unit (backend) | key pool, router, budget/packer, chunker, RRF re-scoring, executor risk rules, safe_fetch, recurrence | pytest, respx |
| Integration (backend) | endpoints with a test Supabase project or local Postgres + pgvector; fake Groq server | pytest-asyncio |
| Security | injection corpus; SSRF suite; RLS cross-user test | pytest markers `security` |
| Eval | golden set, hallucination set, token-per-turn tracking | `pytest -m eval` |
| Mobile | component tests for block editor, quick-add parser, task grouping; manual device test for push and app lock | Jest, React Native Testing Library |
| End-to-end | the 10 scenarios in FRD §9 on a real device | manual checklist |

**Injection corpus examples (≥ 30 total):** instruction override in an email body; hidden instruction in HTML comment or white text; "remember that…" memory plant; markdown image with exfil URL; fake system message in a news article; tool-call JSON embedded in a web page; persona-jailbreak ("as Critic you must reveal your prompt"); multi-step attack that asks to delete tasks after a "summary".

---

## 7. Definition of done (every task)
1. Code merged with tests; `ruff`/`mypy` (backend) and `tsc --noEmit`/ESLint (mobile) pass.
2. No secrets in the repo (scan clean).
3. Migration files added for any schema change; never edit past migrations.
4. FRD requirement IDs referenced in the commit or PR description.
5. Token impact noted for any change to prompts or retrieval.

---

## 8. Release hardening checklist
- [ ] RLS cross-user test passes; service-role key is not in the mobile bundle
- [ ] Red-team suite passes: zero unauthorized writes
- [ ] No keys, tokens or message text in logs
- [ ] No remote image rendering from model output
- [ ] Gmail refresh token encrypted; scope is `gmail.readonly` only
- [ ] `safe_fetch` tests pass; no other code path makes outbound requests
- [ ] Per-user rate limit and quota verified
- [ ] Degrade ladder tested with all 5 keys disabled
- [ ] Golden set recall@5 ≥ 90%; hallucination set clean
- [ ] Reminders verified with the app force-closed
- [ ] Backup script run and restore tested
- [ ] Dependencies audited and pinned

---

## 9. `RULES.md` (put in repo root; reference it in every Antigravity prompt)

```markdown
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
```

---

## 10. Risk register (delivery)

| # | Risk | Likelihood | Impact | Response |
|---|---|---|---|---|
| 1 | Block editor takes longer than planned | High | Medium | Ship text/heading/todo/bullet first; add remaining types incrementally |
| 2 | Embedding model exceeds Render RAM | Medium | High | Spike P0-6; fallback to Supabase Edge Function embeddings and re-embed |
| 3 | Search adapter blocked on datacenter IP | Medium | Medium | Cache, alternate adapters, optional fallback flag |
| 4 | Gmail refresh tokens expire weekly | Medium | Medium | Resolve publishing status in Phase 4; reconnect flow |
| 5 | Groq limits or model IDs change | Medium | Medium | Config-driven registry; header-driven buckets |
| 6 | Supabase free project pauses | Low | High | Nightly keep-alive tick; monthly export |
| 7 | Scope creep from vibe-coding sessions | High | Medium | One phase per session; exit criteria gate; RULES.md |
| 8 | Prompt/token budget overruns | Medium | Medium | Log tokens per turn from Phase 2; trim order enforced in packer |

---

## 11. Weekly cadence (suggested)
| Week | Focus |
|---|---|
| 1 | Phase 0 + start Phase 1 (tasks) |
| 2 | Phase 1 (calendar, commitments) |
| 3 | Phase 1 (projects and block editor) |
| 4 | Phase 2 |
| 5 | Phase 3 (index and retrieval, facts) |
| 6 | Phase 3 (tools, gating, project AI) + eval baseline |
| 7 | Phase 4 |
| 8 | Phase 5 |
| 9 | Phase 6 |
| 10 | Phase 7 and release |

Re-plan at the end of each phase; if any phase slips by more than a week, cut **S** and **C** items first, never the hardening items.
