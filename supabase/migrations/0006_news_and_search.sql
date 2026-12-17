-- 0006_news_and_search.sql
-- Phase 5 (P5-1, NEWS-01..07): news_sources, news_items (14-day TTL), RLS & index trigger.

-- 1. User-managed news sources
create table if not exists public.news_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  name text not null,
  url text not null,
  topics text[] not null default '{}',
  adapter jsonb not null default '{"strategy":"auto"}'::jsonb,
  enabled boolean not null default true,
  failure_count int not null default 0,
  last_error text,
  last_success_at timestamptz,
  last_fetch_at timestamptz,
  etag text,
  last_modified text,
  weight real not null default 1.0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists news_sources_user_enabled_idx
  on public.news_sources (user_id, enabled);

create trigger trg_news_sources_updated_at
  before update on public.news_sources
  for each row execute function public.set_updated_at();

alter table public.news_sources enable row level security;

create policy "news_sources_own_all"
  on public.news_sources for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 2. Extracted news digests (14-day TTL; written by backend)
create table if not exists public.news_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  source_id uuid references public.news_sources(id) on delete cascade,
  url text not null,
  canonical_url text not null,
  title text not null,
  published_at timestamptz,
  summary text,
  topics text[] not null default '{}',
  score real not null default 0.5,
  content_hash text not null,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  unique (user_id, canonical_url)
);

create index if not exists news_items_user_fetched_idx
  on public.news_items (user_id, fetched_at desc);

create index if not exists news_items_user_expires_idx
  on public.news_items (user_id, expires_at);

alter table public.news_items enable row level security;

create policy "news_items_select_own"
  on public.news_items for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Auto-enqueue news_items changes into index_queue for hybrid RAG
create trigger trg_news_items_index
  after insert or update or delete on public.news_items
  for each row execute function public.enqueue_index('news');
