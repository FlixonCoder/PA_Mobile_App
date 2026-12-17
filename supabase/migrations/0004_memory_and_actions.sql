-- 0004_memory_and_actions.sql
-- Phase 3 (P3-1, MEM-01..06, HARD-04/13/14):
-- memory_facts, memory_chunks, index_queue, pending_actions, audit_log,
-- enqueue triggers, and hybrid_search / fts_only_search RPCs.

-- 1. Durable atomic facts with temporal history (MEM-02, MEM-04)
create table if not exists public.memory_facts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  category text not null default 'other'
    check (category in ('preference', 'person', 'goal', 'routine', 'decision', 'profile', 'commitment', 'other')),
  statement text not null,
  entity text,
  importance smallint not null default 3 check (importance between 1 and 5),
  confidence real not null default 0.8,
  pinned boolean not null default false,
  source_message_id uuid references public.messages(id) on delete set null,
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  superseded_by uuid references public.memory_facts(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists memory_facts_active_user_idx
  on public.memory_facts (user_id)
  where valid_to is null;

create trigger trg_memory_facts_updated_at
  before update on public.memory_facts
  for each row execute function public.set_updated_at();

alter table public.memory_facts enable row level security;

create policy "memory_facts_select_own"
  on public.memory_facts for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "memory_facts_update_own"
  on public.memory_facts for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "memory_facts_delete_own"
  on public.memory_facts for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- 2. Hybrid RAG chunks (backend-only: RLS enabled, NO policies)
create table if not exists public.memory_chunks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  source_type text not null
    check (source_type in ('chat', 'fact', 'note', 'task', 'event', 'project', 'email', 'news', 'briefing')),
  source_id uuid not null,
  chunk_no int not null default 0,
  content text not null,
  content_hash text not null,
  importance real not null default 3,
  embed_model text not null default 'bge-small-en-v1.5',
  embedding extensions.halfvec(384) not null,
  fts tsvector generated always as (to_tsvector('english', content)) stored,
  occurred_at timestamptz not null default now(),
  expires_at timestamptz,
  unique (user_id, source_type, source_id, chunk_no)
);

create index if not exists memory_chunks_vec
  on public.memory_chunks using hnsw (embedding extensions.halfvec_cosine_ops);

create index if not exists memory_chunks_fts
  on public.memory_chunks using gin (fts);

create index if not exists memory_chunks_user_src
  on public.memory_chunks (user_id, source_type, occurred_at desc);

alter table public.memory_chunks enable row level security;

-- 3. Asynchronous indexing queue (backend-only: RLS enabled, NO policies)
create table if not exists public.index_queue (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  source_type text not null,
  source_id uuid not null,
  op text not null check (op in ('upsert', 'delete')),
  enqueued_at timestamptz not null default now(),
  attempts int not null default 0,
  locked_until timestamptz
);

create index if not exists index_queue_pending_idx
  on public.index_queue (enqueued_at)
  where attempts < 5;

alter table public.index_queue enable row level security;

-- 4. Gated write proposals (CHAT-06/07, HARD-04)
create table if not exists public.pending_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  message_id uuid references public.messages(id) on delete set null,
  tool text not null,
  args jsonb not null,
  summary text not null,
  risk text not null default 'high' check (risk in ('low', 'high')),
  tainted boolean not null default false,
  source text not null default 'chat' check (source in ('chat', 'email', 'briefing')),
  status text not null default 'proposed'
    check (status in ('proposed', 'confirmed', 'rejected', 'expired', 'applied', 'undone', 'failed')),
  result jsonb,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create index if not exists pending_actions_user_status_idx
  on public.pending_actions (user_id, status, expires_at);

alter table public.pending_actions enable row level security;

create policy "pending_actions_select_own"
  on public.pending_actions for select
  to authenticated
  using ((select auth.uid()) = user_id);

do $$
begin
  alter publication supabase_realtime add table public.pending_actions;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

-- 5. Immutable audit log (HARD-14)
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  actor text not null check (actor in ('user', 'ai', 'system')),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before jsonb,
  after jsonb,
  message_id uuid,
  pending_action_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_user_created_idx
  on public.audit_log (user_id, created_at desc);

alter table public.audit_log enable row level security;

create policy "audit_log_select_own"
  on public.audit_log for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 6. Enqueue triggers on domain tables (MEM-06)
create or replace function public.enqueue_index()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_user uuid;
begin
  if tg_op = 'DELETE' then
    v_id := old.id;
    v_user := old.user_id;
  else
    v_id := new.id;
    v_user := new.user_id;
  end if;
  insert into public.index_queue (user_id, source_type, source_id, op)
  values (
    v_user,
    tg_argv[0],
    v_id,
    case when tg_op = 'DELETE' then 'delete' else 'upsert' end
  );
  return null;
end;
$$;

revoke execute on function public.enqueue_index() from public, anon, authenticated;

create or replace function public.enqueue_project_block_index()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proj uuid;
  v_user uuid;
begin
  if tg_op = 'DELETE' then
    v_proj := old.project_id;
    v_user := old.user_id;
  else
    v_proj := new.project_id;
    v_user := new.user_id;
  end if;
  insert into public.index_queue (user_id, source_type, source_id, op)
  values (v_user, 'project', v_proj, 'upsert');
  return null;
end;
$$;

revoke execute on function public.enqueue_project_block_index() from public, anon, authenticated;

create or replace function public.enqueue_message_index()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role in ('user', 'assistant') and new.status = 'complete' and length(trim(new.content)) > 0 then
    insert into public.index_queue (user_id, source_type, source_id, op)
    values (new.user_id, 'chat', new.id, 'upsert');
  end if;
  return null;
end;
$$;

revoke execute on function public.enqueue_message_index() from public, anon, authenticated;

create trigger trg_tasks_index
  after insert or update or delete on public.tasks
  for each row execute function public.enqueue_index('task');

create trigger trg_events_index
  after insert or update or delete on public.events
  for each row execute function public.enqueue_index('event');

create trigger trg_projects_index
  after insert or update or delete on public.projects
  for each row execute function public.enqueue_index('project');

create trigger trg_memory_facts_index
  after insert or update or delete on public.memory_facts
  for each row execute function public.enqueue_index('fact');

create trigger trg_project_blocks_index
  after insert or update or delete on public.project_blocks
  for each row execute function public.enqueue_project_block_index();

create trigger trg_messages_index
  after insert or update of status, content on public.messages
  for each row execute function public.enqueue_message_index();

-- 7. Hybrid search & FTS-only fallback RPCs (backend service_role only)
create or replace function public.hybrid_search(
  p_user uuid,
  query_text text,
  query_embedding extensions.halfvec(384),
  match_count int default 20,
  source_types text[] default null,
  since timestamptz default null,
  full_text_weight float default 1.0,
  semantic_weight float default 1.0,
  rrf_k int default 60
)
returns table (
  id uuid,
  source_type text,
  source_id uuid,
  content text,
  importance real,
  occurred_at timestamptz,
  score float
)
language sql
stable
set search_path = public, extensions
as $$
with ft as (
  select
    c.id,
    row_number() over (
      order by ts_rank_cd(c.fts, websearch_to_tsquery('english', query_text)) desc
    ) as r
  from public.memory_chunks c
  where c.user_id = p_user
    and (source_types is null or c.source_type = any(source_types))
    and (since is null or c.occurred_at >= since)
    and (c.expires_at is null or c.expires_at > now())
    and c.fts @@ websearch_to_tsquery('english', query_text)
  order by r
  limit match_count * 2
),
sem as (
  select
    c.id,
    row_number() over (order by c.embedding <=> query_embedding) as r
  from public.memory_chunks c
  where c.user_id = p_user
    and (source_types is null or c.source_type = any(source_types))
    and (since is null or c.occurred_at >= since)
    and (c.expires_at is null or c.expires_at > now())
  order by c.embedding <=> query_embedding
  limit match_count * 2
)
select
  c.id,
  c.source_type,
  c.source_id,
  c.content,
  c.importance,
  c.occurred_at,
  (
    coalesce(1.0 / (rrf_k + ft.r), 0) * full_text_weight
    + coalesce(1.0 / (rrf_k + sem.r), 0) * semantic_weight
  )::float as score
from ft
full outer join sem on ft.id = sem.id
join public.memory_chunks c on c.id = coalesce(ft.id, sem.id)
order by score desc
limit match_count;
$$;

revoke execute on function public.hybrid_search(
  uuid, text, extensions.halfvec(384), int, text[], timestamptz, float, float, int
) from public, anon, authenticated;

create or replace function public.fts_only_search(
  p_user uuid,
  query_text text,
  match_count int default 20,
  source_types text[] default null,
  since timestamptz default null
)
returns table (
  id uuid,
  source_type text,
  source_id uuid,
  content text,
  importance real,
  occurred_at timestamptz,
  score float
)
language sql
stable
set search_path = public
as $$
select
  c.id,
  c.source_type,
  c.source_id,
  c.content,
  c.importance,
  c.occurred_at,
  ts_rank_cd(c.fts, websearch_to_tsquery('english', query_text))::float as score
from public.memory_chunks c
where c.user_id = p_user
  and (source_types is null or c.source_type = any(source_types))
  and (since is null or c.occurred_at >= since)
  and (c.expires_at is null or c.expires_at > now())
  and c.fts @@ websearch_to_tsquery('english', query_text)
order by score desc
limit match_count;
$$;

revoke execute on function public.fts_only_search(
  uuid, text, int, text[], timestamptz
) from public, anon, authenticated;
