-- 0002_planner_tables.sql
-- Phase 1 (P1-1, TASK, CAL, PROJ, AUTH-05): projects, project_blocks, tasks, events, reminders, push_tokens, RLS & triggers.

-- 1. Projects (Notion-style)
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  title text not null default 'Untitled',
  icon text,
  status text not null default 'not_started' check (status in ('not_started', 'active', 'paused', 'done')),
  priority smallint not null default 3 check (priority between 1 and 4),
  start_date date,
  due_date date,
  tags text[] not null default '{}',
  links jsonb not null default '[]'::jsonb,
  props jsonb not null default '{}'::jsonb,
  archived boolean not null default false,
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists projects_user_archived_updated_idx
  on public.projects (user_id, archived, updated_at desc);

create trigger trg_projects_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

alter table public.projects enable row level security;

create policy "projects_own_all"
  on public.projects for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 2. Project blocks (fractional-indexed Notion-style blocks)
create table if not exists public.project_blocks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  parent_id uuid references public.project_blocks(id) on delete cascade,
  position text not null,
  type text not null check (
    type in ('text', 'h1', 'h2', 'h3', 'bullet', 'numbered', 'todo', 'quote', 'callout', 'divider', 'code', 'link')
  ),
  content jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists project_blocks_project_position_idx
  on public.project_blocks (project_id, position);

create index if not exists project_blocks_user_idx
  on public.project_blocks (user_id);

create trigger trg_project_blocks_updated_at
  before update on public.project_blocks
  for each row execute function public.set_updated_at();

create or replace function public.touch_project_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id uuid;
begin
  v_project_id := coalesce(new.project_id, old.project_id);
  if v_project_id is not null then
    update public.projects
       set last_activity_at = now()
     where id = v_project_id;
  end if;
  return null;
end;
$$;

revoke execute on function public.touch_project_activity() from public, anon, authenticated;

create trigger trg_project_blocks_touch_project
  after insert or update or delete on public.project_blocks
  for each row execute function public.touch_project_activity();

alter table public.project_blocks enable row level security;

create policy "project_blocks_own_all"
  on public.project_blocks for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.projects p
      where p.id = project_id
        and p.user_id = (select auth.uid())
    )
  );

-- 3. Tasks and commitments
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  kind text not null default 'task' check (kind in ('task', 'commitment')),
  direction text check (direction in ('owed_by_me', 'owed_to_me')),
  counterparty text,
  title text not null,
  notes text,
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'done', 'dropped')),
  priority smallint not null default 3 check (priority between 1 and 4),
  due_at timestamptz,
  due_is_date_only boolean not null default false,
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  tags text[] not null default '{}',
  subtasks jsonb not null default '[]'::jsonb,
  recurrence text,
  remind_offsets int[] not null default '{0}',
  source text not null default 'manual' check (source in ('manual', 'ai', 'email')),
  source_ref text,
  completed_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tasks_user_status_due_idx
  on public.tasks (user_id, status, due_at)
  where deleted_at is null;

create index if not exists tasks_user_project_idx
  on public.tasks (user_id, project_id)
  where deleted_at is null;

create trigger trg_tasks_updated_at
  before update on public.tasks
  for each row execute function public.set_updated_at();

alter table public.tasks enable row level security;

create policy "tasks_own_all"
  on public.tasks for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and (
      project_id is null
      or exists (
        select 1 from public.projects p
        where p.id = project_id
          and p.user_id = (select auth.uid())
      )
    )
  );

-- 4. Calendar events (internal only; never synced to Google Calendar)
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  title text not null,
  description text,
  location text,
  start_at timestamptz not null,
  end_at timestamptz not null,
  all_day boolean not null default false,
  recurrence text,
  remind_offsets int[] not null default '{10}',
  source text not null default 'manual' check (source in ('manual', 'ai', 'email')),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_at >= start_at)
);

create index if not exists events_user_start_idx
  on public.events (user_id, start_at)
  where deleted_at is null;

create trigger trg_events_updated_at
  before update on public.events
  for each row execute function public.set_updated_at();

alter table public.events enable row level security;

create policy "events_own_all"
  on public.events for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and (
      project_id is null
      or exists (
        select 1 from public.projects p
        where p.id = project_id
          and p.user_id = (select auth.uid())
      )
    )
  );

-- 5. Reminders (read-only for client; populated by triggers/backend in Phase 6)
create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  target_type text not null check (target_type in ('task', 'event')),
  target_id uuid not null,
  fire_at timestamptz not null,
  sent_at timestamptz,
  unique (target_type, target_id, fire_at)
);

create index if not exists reminders_unsent_fire_idx
  on public.reminders (fire_at)
  where sent_at is null;

create index if not exists reminders_user_idx
  on public.reminders (user_id);

alter table public.reminders enable row level security;

create policy "reminders_select_own"
  on public.reminders for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 6. Push tokens
create table if not exists public.push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  expo_token text not null unique,
  device_label text,
  last_seen_at timestamptz not null default now()
);

create index if not exists push_tokens_user_idx
  on public.push_tokens (user_id);

alter table public.push_tokens enable row level security;

create policy "push_tokens_own_all"
  on public.push_tokens for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
