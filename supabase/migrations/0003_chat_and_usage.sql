-- 0003_chat_and_usage.sql
-- Phase 2 (P2-1, CHAT-01, PERS-01, LLM-07, HARD-13):
-- messages (immutable log + FTS + Realtime), conversation_state, and llm_usage (backend-only).

-- 1. Chat messages (single persistent thread per user)
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  seq bigint generated always as identity,
  role text not null check (role in ('user', 'assistant', 'system_event')),
  persona text check (persona in ('assistant', 'mentor', 'critic', 'motivator')),
  content text not null default '',
  cards jsonb not null default '[]'::jsonb,
  status text not null default 'complete' check (status in ('streaming', 'complete', 'failed')),
  client_msg_id uuid,
  model text,
  tier text,
  tokens_in int,
  tokens_out int,
  cached_tokens int,
  in_summary boolean not null default false,
  created_at timestamptz not null default now(),
  fts tsvector generated always as (to_tsvector('english', content)) stored,
  unique (user_id, client_msg_id)
);

create index if not exists messages_user_seq_desc_idx
  on public.messages (user_id, seq desc);

create index if not exists messages_fts_gin_idx
  on public.messages using gin (fts);

alter table public.messages enable row level security;

create policy "messages_select_own"
  on public.messages for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Enable Realtime replication for progressive stream recovery (CHAT-03, P2-10)
do $$
begin
  alter publication supabase_realtime add table public.messages;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

-- 2. Conversation state (rolling summary cursor & active persona)
create table if not exists public.conversation_state (
  user_id uuid primary key references auth.users on delete cascade,
  rolling_summary text not null default '',
  summary_through_seq bigint not null default 0,
  active_persona text not null default 'assistant'
    check (active_persona in ('assistant', 'mentor', 'critic', 'motivator')),
  updated_at timestamptz not null default now()
);

create trigger trg_conversation_state_updated_at
  before update on public.conversation_state
  for each row execute function public.set_updated_at();

alter table public.conversation_state enable row level security;

create policy "conversation_state_select_own"
  on public.conversation_state for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. LLM usage logs (backend-only: RLS enabled with NO client policies)
create table if not exists public.llm_usage (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  user_id uuid,
  purpose text not null,
  lane text not null,
  tier text not null,
  model text not null,
  key_label text not null,
  tokens_in int,
  tokens_out int,
  cached_tokens int,
  latency_ms int,
  status text not null,
  error_code text
);

create index if not exists llm_usage_ts_desc_idx
  on public.llm_usage (ts desc);

create index if not exists llm_usage_user_ts_idx
  on public.llm_usage (user_id, ts desc);

alter table public.llm_usage enable row level security;
