-- 0008_jarvis.sql
-- Voice notes (NOTE), health logs (HLTH), app usage (FOCUS), urgent mail alerts (MAIL-10),
-- and on-device reminder sync (NOT-05). Safe to run on a live project; adds only.

-- 1. Notes: a short structured summary plus the full transcript, so nothing is lost.
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  title text not null,
  summary text not null default '',
  points jsonb not null default '[]'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  transcript text not null default '',
  tags text[] not null default '{}',
  source text not null default 'voice' check (source in ('voice', 'chat', 'manual')),
  pinned boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists notes_user_created_idx
  on public.notes (user_id, created_at desc) where deleted_at is null;
create trigger trg_notes_updated_at before update on public.notes
  for each row execute function public.set_updated_at();
create trigger trg_notes_index after insert or update or delete on public.notes
  for each row execute function public.enqueue_index('note');
alter table public.notes enable row level security;
create policy "notes_own_all" on public.notes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 2. Health logs. `amount` is ml for water, minutes for exercise and sleep, kg for weight,
-- and a count for steps. Food uses the nutrient columns.
create table if not exists public.health_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('food', 'water', 'exercise', 'weight', 'sleep', 'steps')),
  logged_at timestamptz not null default now(),
  title text not null default '',
  meal text check (meal in ('breakfast', 'lunch', 'snack', 'dinner')),
  quantity text,
  amount numeric check (amount is null or amount between 0 and 200000),
  kcal numeric check (kcal is null or kcal between 0 and 20000),
  protein_g numeric check (protein_g is null or protein_g between 0 and 2000),
  carbs_g numeric check (carbs_g is null or carbs_g between 0 and 5000),
  fat_g numeric check (fat_g is null or fat_g between 0 and 2000),
  fibre_g numeric check (fibre_g is null or fibre_g between 0 and 1000),
  estimated boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists health_logs_user_time_idx
  on public.health_logs (user_id, logged_at desc);
alter table public.health_logs enable row level security;
create policy "health_logs_own_all" on public.health_logs for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create table if not exists public.health_goals (
  user_id uuid primary key references auth.users on delete cascade,
  sex text check (sex in ('male', 'female')),
  age smallint check (age between 13 and 100),
  height_cm numeric check (height_cm between 100 and 250),
  weight_kg numeric check (weight_kg between 25 and 300),
  activity text not null default 'light'
    check (activity in ('sedentary', 'light', 'moderate', 'active')),
  goal text not null default 'maintain' check (goal in ('lose', 'maintain', 'gain')),
  kcal integer not null default 2000 check (kcal between 1200 and 6000),
  protein_g integer not null default 75 check (protein_g between 20 and 400),
  carbs_g integer not null default 275 check (carbs_g between 50 and 900),
  fat_g integer not null default 65 check (fat_g between 20 and 300),
  fibre_g integer not null default 30 check (fibre_g between 10 and 80),
  water_ml integer not null default 2500 check (water_ml between 500 and 6000),
  exercise_min integer not null default 30 check (exercise_min between 0 and 300),
  sleep_min integer not null default 480 check (sleep_min between 240 and 720),
  updated_at timestamptz not null default now()
);
create trigger trg_health_goals_updated_at before update on public.health_goals
  for each row execute function public.set_updated_at();
alter table public.health_goals enable row level security;
create policy "health_goals_own_all" on public.health_goals for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 3. One row per day of phone usage, written by the phone.
create table if not exists public.usage_days (
  user_id uuid not null references auth.users on delete cascade,
  day date not null,
  screen_min integer not null default 0,
  pickups integer not null default 0,
  distracting_min integer not null default 0,
  focus_min integer not null default 0,
  apps jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
create trigger trg_usage_days_updated_at before update on public.usage_days
  for each row execute function public.set_updated_at();
alter table public.usage_days enable row level security;
create policy "usage_days_own_all" on public.usage_days for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 4. Urgent mail. alerted_at stays null until a phone or push has really shown the alert.
alter table public.email_digests add column if not exists urgent boolean not null default false;
alter table public.email_digests add column if not exists urgent_reason text;
alter table public.email_digests add column if not exists alerted_at timestamptz;
create index if not exists email_digests_unalerted_idx
  on public.email_digests (user_id, received_at desc) where urgent and alerted_at is null;

-- 5. Alarms on the phone. A phone calls sync_phone_reminders() and sets local alarms for what
-- it returns. Server push then covers only reminders created since that call.
alter table public.reminders add column if not exists created_at timestamptz not null default now();
alter table public.push_tokens add column if not exists reminders_synced_at timestamptz;

create or replace function public.sync_phone_reminders(p_token text default null)
returns table (id uuid, target_type text, target_id uuid, fire_at timestamptz, title text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'not authenticated';
  end if;
  if p_token is not null then
    update public.push_tokens pt set reminders_synced_at = now()
     where pt.expo_token = p_token and pt.user_id = v_user;
  end if;
  return query
    select r.id, r.target_type, r.target_id, r.fire_at, coalesce(t.title, e.title)
      from public.reminders r
      left join public.tasks t
        on r.target_type = 'task' and t.id = r.target_id and t.user_id = v_user
       and t.deleted_at is null and t.status in ('todo', 'in_progress')
      left join public.events e
        on r.target_type = 'event' and e.id = r.target_id and e.user_id = v_user
       and e.deleted_at is null
     where r.user_id = v_user and r.sent_at is null
       and r.fire_at > now() - interval '2 minutes'
       and r.fire_at < now() + interval '14 days'
       and coalesce(t.title, e.title) is not null
     order by r.fire_at
     limit 100;
end;
$$;
revoke execute on function public.sync_phone_reminders(text) from public, anon;
grant execute on function public.sync_phone_reminders(text) to authenticated;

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
    returning rem.user_id, rem.target_type, rem.target_id, rem.created_at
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
      end as item_title
    from claimed c
    join public.push_tokens pt
      on pt.user_id = c.user_id
     -- This phone already holds a local alarm for anything it synced.
     and (pt.reminders_synced_at is null or c.created_at > pt.reminders_synced_at)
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

-- 6. A task due on a day, with no time, is stored as 23:59. Remind at 09:00 that morning, or at
-- 18:00 if it was added later the same day, instead of a minute before midnight.
create or replace function public.reminder_base(
  p_due timestamptz, p_date_only boolean, p_user uuid
)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_day date;
  v_at timestamptz;
begin
  if not coalesce(p_date_only, false) then
    return p_due;
  end if;
  select coalesce(p.timezone, 'Asia/Kolkata') into v_tz from public.profiles p where p.user_id = p_user;
  v_tz := coalesce(v_tz, 'Asia/Kolkata');
  v_day := (p_due at time zone v_tz)::date;
  v_at := (v_day + time '09:00') at time zone v_tz;
  if v_at < now() and v_day = (now() at time zone v_tz)::date then
    v_at := (v_day + time '18:00') at time zone v_tz;
  end if;
  return v_at;
end;
$$;
revoke execute on function public.reminder_base(timestamptz, boolean, uuid) from public, anon, authenticated;

create or replace function public.sync_task_reminders()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_off int;
  v_base timestamptz;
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

  v_base := public.reminder_base(new.due_at, new.due_is_date_only, new.user_id);
  foreach v_off in array coalesce(new.remind_offsets, '{0}'::int[]) loop
    v_fire := v_base - make_interval(mins => v_off);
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

drop trigger if exists trg_tasks_reminders on public.tasks;
create trigger trg_tasks_reminders
  after insert or delete
  or update of due_at, due_is_date_only, status, deleted_at, remind_offsets, recurrence
  on public.tasks
  for each row execute function public.sync_task_reminders();

-- Rebuild reminders already set for open, day-only tasks. Nothing in the task itself changes.
update public.tasks set due_at = due_at
 where due_is_date_only and deleted_at is null and status in ('todo', 'in_progress')
   and due_at > now() - interval '1 day';
delete from public.reminders r using public.tasks t
 where r.target_type = 'task' and r.target_id = t.id and r.sent_at is null
   and t.due_is_date_only and coalesce(btrim(t.recurrence), '') <> '';
