-- 0007_briefings_reminders_scheduler.sql
-- Phase 6 (P6-1, P6-3, BRF-01..06, CAL-04, NOT-01..04):
-- briefings, job_runs, reminder triggers, send_due_reminders(), pg_cron schedules, RLS.

-- 1. Briefings (morning, evening, weekly; unique per user_id, kind, slot_date)
create table if not exists public.briefings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('morning', 'evening', 'weekly')),
  slot_date date not null,
  content_md text not null,
  cards jsonb not null default '[]'::jsonb,
  message_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, kind, slot_date)
);

create index if not exists briefings_user_date_idx
  on public.briefings (user_id, slot_date desc);

alter table public.briefings enable row level security;

create policy "briefings_select_own"
  on public.briefings for select
  to authenticated
  using ((select auth.uid()) = user_id);

create trigger trg_briefings_index
  after insert or update or delete on public.briefings
  for each row execute function public.enqueue_index('briefing');

-- 2. Job runs (backend-only idempotency log)
create table if not exists public.job_runs (
  id bigint generated always as identity primary key,
  kind text not null,
  slot text not null,
  status text not null check (status in ('running', 'ok', 'failed')),
  details jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (kind, slot)
);

alter table public.job_runs enable row level security;
-- Intentionally NO RLS policies on job_runs: only backend service_role may read/write.

-- 3. Reminder triggers for non-recurring tasks and events (CAL-04, NOT-02)
create or replace function public.sync_task_reminders()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_off int;
  v_fire timestamptz;
begin
  if tg_op = 'DELETE' then
    delete from public.reminders
     where target_type = 'task' and target_id = old.id and sent_at is null;
    return null;
  end if;

  delete from public.reminders
   where target_type = 'task' and target_id = new.id and sent_at is null;

  if new.deleted_at is not null
     or new.due_at is null
     or new.status not in ('todo', 'in_progress')
     or coalesce(btrim(new.recurrence), '') <> '' then
    return null;
  end if;

  foreach v_off in array coalesce(new.remind_offsets, '{0}'::int[]) loop
    v_fire := new.due_at - make_interval(mins => v_off);
    if v_fire >= now() - interval '5 minutes' then
      insert into public.reminders (user_id, target_type, target_id, fire_at)
      values (new.user_id, 'task', new.id, v_fire)
      on conflict (target_type, target_id, fire_at) do nothing;
    end if;
  end loop;

  return null;
end;
$$;

revoke execute on function public.sync_task_reminders() from public, anon, authenticated;

create trigger trg_tasks_reminders
  after insert or update of due_at, status, deleted_at, remind_offsets, recurrence or delete
  on public.tasks
  for each row execute function public.sync_task_reminders();

create or replace function public.sync_event_reminders()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_off int;
  v_fire timestamptz;
begin
  if tg_op = 'DELETE' then
    delete from public.reminders
     where target_type = 'event' and target_id = old.id and sent_at is null;
    return null;
  end if;

  delete from public.reminders
   where target_type = 'event' and target_id = new.id and sent_at is null;

  if new.deleted_at is not null
     or new.start_at is null
     or coalesce(btrim(new.recurrence), '') <> '' then
    return null;
  end if;

  foreach v_off in array coalesce(new.remind_offsets, '{10}'::int[]) loop
    v_fire := new.start_at - make_interval(mins => v_off);
    if v_fire >= now() - interval '5 minutes' then
      insert into public.reminders (user_id, target_type, target_id, fire_at)
      values (new.user_id, 'event', new.id, v_fire)
      on conflict (target_type, target_id, fire_at) do nothing;
    end if;
  end loop;

  return null;
end;
$$;

revoke execute on function public.sync_event_reminders() from public, anon, authenticated;

create trigger trg_events_reminders
  after insert or update of start_at, deleted_at, remind_offsets, recurrence or delete
  on public.events
  for each row execute function public.sync_event_reminders();

-- 4. Pure-DB push delivery for due reminders via pg_net (Arch §11.5)
create or replace function public.send_due_reminders()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_messages jsonb := '[]'::jsonb;
  v_count int := 0;
begin
  with due as (
    select r.id
      from public.reminders r
     where r.sent_at is null
       and r.fire_at <= now()
       and r.fire_at >= now() - interval '30 minutes'
     order by r.fire_at asc
     limit 100
     for update skip locked
  ),
  claimed as (
    update public.reminders rem
       set sent_at = now()
      from due
     where rem.id = due.id
    returning rem.id, rem.user_id, rem.target_type, rem.target_id, rem.fire_at
  ),
  enriched as (
    select
      pt.expo_token,
      c.target_type,
      c.target_id,
      case
        when c.target_type = 'task' then (
          select t.title from public.tasks t
           where t.id = c.target_id and t.deleted_at is null and t.status in ('todo', 'in_progress')
        )
        when c.target_type = 'event' then (
          select e.title from public.events e
           where e.id = c.target_id and e.deleted_at is null
        )
        else null
      end as item_title
    from claimed c
    join public.push_tokens pt on pt.user_id = c.user_id
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'to', expo_token,
          'title', case when target_type = 'task' then 'Task Reminder' else 'Event Reminder' end,
          'body', item_title,
          'channelId', 'reminders',
          'categoryId', 'reminder_actions',
          'sound', 'default',
          'data', jsonb_build_object('target_type', target_type, 'target_id', target_id)
        )
      ) filter (where item_title is not null),
      '[]'::jsonb
    ),
    count(*) filter (where item_title is not null)
  into v_messages, v_count
  from enriched;

  if v_count > 0 and exists (select 1 from pg_namespace where nspname = 'net') then
    perform net.http_post(
      url := 'https://exp.host/--/api/v2/push/send',
      headers := '{"Content-Type": "application/json", "Accept": "application/json"}'::jsonb,
      body := v_messages
    );
  end if;

  return coalesce(v_count, 0);
end;
$$;

revoke execute on function public.send_due_reminders() from public, anon, authenticated;

-- 5. Backend tick caller using Supabase Vault secrets (backend_url, tick_secret)
create or replace function public.invoke_backend_tick(p_kind text, p_retry boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_slot text;
begin
  if not exists (select 1 from pg_namespace where nspname = 'net') then
    return;
  end if;

  begin
    select decrypted_secret into v_url
      from vault.decrypted_secrets
     where name = 'backend_url'
     limit 1;

    select decrypted_secret into v_secret
      from vault.decrypted_secrets
     where name = 'tick_secret'
     limit 1;
  exception when others then
    return;
  end;

  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return;
  end if;

  v_slot := to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') || ':' || p_kind;

  perform net.http_post(
    url := rtrim(v_url, '/') || '/internal/tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-tick-secret', v_secret
    ),
    body := jsonb_build_object('kind', p_kind, 'slot', v_slot, 'retry', p_retry),
    timeout_milliseconds := 60000
  );
end;
$$;

revoke execute on function public.invoke_backend_tick(text, boolean) from public, anon, authenticated;

-- 6. pg_cron schedules in UTC (IST = UTC+5:30, Arch §11.2)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('pilot-send-due-reminders', '* * * * *', $job$select public.send_due_reminders();$job$);

    perform cron.schedule('pilot-tick-morning', '15 1 * * *', $job$select public.invoke_backend_tick('morning', false);$job$);
    perform cron.schedule('pilot-tick-morning-retry', '20 1 * * *', $job$select public.invoke_backend_tick('morning', true);$job$);

    perform cron.schedule('pilot-tick-midday', '30 6 * * *', $job$select public.invoke_backend_tick('midday', false);$job$);
    perform cron.schedule('pilot-tick-midday-retry', '35 6 * * *', $job$select public.invoke_backend_tick('midday', true);$job$);

    perform cron.schedule('pilot-tick-evening', '30 12 * * *', $job$select public.invoke_backend_tick('evening', false);$job$);
    perform cron.schedule('pilot-tick-evening-retry', '35 12 * * *', $job$select public.invoke_backend_tick('evening', true);$job$);

    perform cron.schedule('pilot-tick-night', '0 16 * * *', $job$select public.invoke_backend_tick('night', false);$job$);
    perform cron.schedule('pilot-tick-night-retry', '5 16 * * *', $job$select public.invoke_backend_tick('night', true);$job$);
  end if;
end;
$$;
