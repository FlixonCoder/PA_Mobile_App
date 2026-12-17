-- 0005_gmail_digest.sql
-- Phase 4 (P4-1, MAIL-01..09): gmail_accounts (backend-only), email_digests (no body storage), RLS & index trigger.

-- 1. Gmail accounts (backend-only; holds Fernet-encrypted refresh token)
create table if not exists public.gmail_accounts (
  user_id uuid primary key references auth.users on delete cascade,
  email text not null,
  refresh_token_enc text not null,
  scopes text[] not null default '{https://www.googleapis.com/auth/gmail.readonly}',
  history_id text,
  status text not null default 'active' check (status in ('active', 'needs_reauth', 'disabled')),
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_gmail_accounts_updated_at
  before update on public.gmail_accounts
  for each row execute function public.set_updated_at();

alter table public.gmail_accounts enable row level security;
-- Intentionally NO RLS policies on gmail_accounts: only backend service_role may read/write.

-- 2. Email digests (metadata + quarantined reader JSON only; NEVER store raw message bodies)
create table if not exists public.email_digests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  gmail_message_id text not null,
  thread_id text,
  from_name text,
  from_addr text,
  subject text,
  received_at timestamptz not null,
  importance text not null check (importance in ('high', 'normal', 'low')),
  summary text not null,
  action_items jsonb not null default '[]'::jsonb,
  deadlines jsonb not null default '[]'::jsonb,
  sender_type text not null default 'other',
  injection_suspected boolean not null default false,
  confidence real not null default 0.8,
  expires_at timestamptz not null default (now() + interval '90 days'),
  created_at timestamptz not null default now(),
  unique (user_id, gmail_message_id)
);

create index if not exists email_digests_user_received_idx
  on public.email_digests (user_id, received_at desc);

create index if not exists email_digests_user_expires_idx
  on public.email_digests (user_id, expires_at);

alter table public.email_digests enable row level security;

create policy "email_digests_select_own"
  on public.email_digests for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Auto-enqueue email_digests changes into index_queue for hybrid RAG
create trigger trg_email_digests_index
  after insert or update or delete on public.email_digests
  for each row execute function public.enqueue_index('email');
