-- 0009_desktop.sql
-- Computer usage sits beside phone usage in the same daily row (FOCUS-05). The phone never sends
-- this column and the computer sends only this column, so neither overwrites the other.
alter table public.usage_days
  add column if not exists desktop jsonb not null default '{}'::jsonb;
