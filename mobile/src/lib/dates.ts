import * as chrono from 'chrono-node';

import type { Priority, Project, Task, TaskDirection, TaskKind } from '@/types/db';

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export type TaskGroupKey =
  | 'overdue'
  | 'today'
  | 'upcoming'
  | 'later'
  | 'no_date'
  | 'completed';

export interface ParsedQuickAdd {
  title: string;
  due_at: string | null;
  due_is_date_only: boolean;
  priority: Priority;
  tags: string[];
  project_id: string | null;
  kind: TaskKind;
  direction: TaskDirection | null;
  counterparty: string | null;
}

/**
 * Convert a Date (or ISO string) to YYYY-MM-DD in the given IANA timezone.
 */
export function toLocalDateKey(
  input: Date | string,
  timezone: string = DEFAULT_TIMEZONE,
): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Convert a Date (or ISO string) to HH:MM (24h) in the given IANA timezone.
 */
export function formatTimeShort(
  input: Date | string,
  timezone: string = DEFAULT_TIMEZONE,
): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatDateShort(
  input: Date | string,
  timezone: string = DEFAULT_TIMEZONE,
): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function formatDateTime(
  input: Date | string,
  isDateOnly = false,
  timezone: string = DEFAULT_TIMEZONE,
): string {
  const dateStr = formatDateShort(input, timezone);
  if (isDateOnly) {
    return dateStr;
  }
  return `${dateStr}, ${formatTimeShort(input, timezone)}`;
}

/** Display the actual proposed times before a calendar or task action is accepted. */
export function actionTiming(args: Record<string, unknown>, timezone: string): string | null {
  function valid(raw: unknown): raw is string {
    return typeof raw === 'string' && Number.isFinite(Date.parse(raw));
  }
  try {
    const { start_at: start, end_at: end, due_at: due } = args;
    if (valid(due)) return 'Due ' + formatDateTime(due, !!args.due_is_date_only, timezone);
    if (!valid(start)) return valid(end) ? 'Ends ' + formatDateTime(end, false, timezone) : null;
    if (args.all_day) return formatDateShort(start, timezone) + ' · All day';
    const begins = formatDateTime(start, false, timezone);
    if (!valid(end)) return 'Starts ' + begins;
    const sameDay = toLocalDateKey(start, timezone) === toLocalDateKey(end, timezone);
    return begins + ' – ' + (sameDay ? formatTimeShort(end, timezone) : formatDateTime(end, false, timezone));
  } catch {
    return null;
  }
}

/**
 * Compute UTC timestamp for a local YYYY-MM-DD + optional HH:MM in the target timezone.
 * Uses Intl.DateTimeFormat offset probing so it stays accurate without heavy timezone libs.
 */
export function localDateTimeToUtcIso(
  dateKey: string,
  timeHm: string | null,
  timezone: string = DEFAULT_TIMEZONE,
): string {
  const [yStr, mStr, dStr] = dateKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const [hh, mm] = timeHm ? timeHm.split(':').map(Number) : [23, 59];

  // Initial UTC guess matching wall clock components
  const guessMs = Date.UTC(year, month - 1, day, hh, mm, 0, 0);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(guessMs));

  const get = (type: string): number => {
    const val = Number(parts.find((p) => p.type === type)?.value ?? 0);
    return type === 'hour' && val === 24 ? 0 : val;
  };
  const tzAsUtcMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  const offsetMs = tzAsUtcMs - guessMs;
  return new Date(guessMs - offsetMs).toISOString();
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Group tasks into Overdue / Today / Upcoming (7 days) / Later / No date / Completed (TASK-01).
 */
export function getTaskGroup(
  task: Pick<Task, 'status' | 'due_at' | 'due_is_date_only'>,
  now: Date = new Date(),
  timezone: string = DEFAULT_TIMEZONE,
): TaskGroupKey {
  if (task.status === 'done' || task.status === 'dropped') {
    return 'completed';
  }
  if (!task.due_at) {
    return 'no_date';
  }

  const todayKey = toLocalDateKey(now, timezone);
  const dueDate = new Date(task.due_at);
  const dueKey = toLocalDateKey(dueDate, timezone);

  if (task.due_is_date_only) {
    if (dueKey < todayKey) return 'overdue';
    if (dueKey === todayKey) return 'today';
  } else {
    if (dueDate.getTime() < now.getTime() && dueKey <= todayKey) {
      return 'overdue';
    }
    if (dueKey === todayKey) {
      return 'today';
    }
  }

  const upcomingCutoff = addDaysToDateKey(todayKey, 7);
  if (dueKey <= upcomingCutoff) {
    return 'upcoming';
  }
  return 'later';
}

/**
 * Deterministic quick-add parser (no LLM, TASK-04):
 * Parses e.g. "send report to Ravi friday 5pm p1 #projectx"
 * or "waiting on Alice for contract tomorrow p2".
 */
export function parseQuickAdd(
  rawInput: string,
  referenceDate: Date = new Date(),
  projects: Pick<Project, 'id' | 'title'>[] = [],
  timezone: string = DEFAULT_TIMEZONE,
): ParsedQuickAdd {
  let working = rawInput.trim();

  // 1. Priority token: standalone p1..p4 (case-insensitive)
  let priority: Priority = 3;
  working = working.replace(/(?:^|\s)p([1-4])(?=\s|$)/i, (_m, digit: string) => {
    priority = Number(digit) as Priority;
    return ' ';
  });

  // 2. Tags & project matching via #tag
  const tags: string[] = [];
  let projectId: string | null = null;
  const projectByNormalized = new Map(
    projects.map((p) => [p.title.toLowerCase().replace(/[^a-z0-9]/g, ''), p.id]),
  );

  working = working.replace(/(?:^|\s)#([a-zA-Z0-9_-]+)/g, (_m, tag: string) => {
    const clean = tag.toLowerCase();
    const matchedProj = projectByNormalized.get(clean.replace(/[^a-z0-9]/g, ''));
    if (matchedProj && projectId === null) {
      projectId = matchedProj;
    } else if (!tags.includes(clean)) {
      tags.push(clean);
    }
    return ' ';
  });

  // 3. Date & time parsing via chrono-node
  let dueAt: string | null = null;
  let dueIsDateOnly = false;
  const parsedDates = chrono.parse(working, referenceDate, { forwardDate: true });
  if (parsedDates.length > 0) {
    const match = parsedDates[0];
    const hasHour = match.start.isCertain('hour');
    const parsedDate = match.start.date();
    const dateKey = toLocalDateKey(parsedDate, timezone);
    if (hasHour) {
      const hh = String(parsedDate.getHours()).padStart(2, '0');
      const mm = String(parsedDate.getMinutes()).padStart(2, '0');
      dueAt = localDateTimeToUtcIso(dateKey, `${hh}:${mm}`, timezone);
      dueIsDateOnly = false;
    } else {
      dueAt = localDateTimeToUtcIso(dateKey, null, timezone);
      dueIsDateOnly = true;
    }
    working = `${working.slice(0, match.index)} ${working.slice(match.index + match.text.length)}`;
  }

  const cleanTitle = working.replace(/\s+/g, ' ').trim();

  // 4. Deterministic commitment heuristics
  let kind: TaskKind = 'task';
  let direction: TaskDirection | null = null;
  let counterparty: string | null = null;

  const owedToMeMatch =
    cleanTitle.match(/\bwaiting\s+on\s+([A-Z][a-zA-Z]+)\b/) ??
    cleanTitle.match(/\b([A-Z][a-zA-Z]+)\s+owes\s+me\b/);
  if (owedToMeMatch) {
    kind = 'commitment';
    direction = 'owed_to_me';
    counterparty = owedToMeMatch[1];
  } else {
    const owedByMeMatch =
      cleanTitle.match(/\b(?:promised|owe)\s+([A-Z][a-zA-Z]+)\b/) ??
      cleanTitle.match(/\b(?:send|deliver|share)\b.+\bto\s+([A-Z][a-zA-Z]+)\b/);
    if (owedByMeMatch) {
      kind = 'commitment';
      direction = 'owed_by_me';
      counterparty = owedByMeMatch[1];
    }
  }

  return {
    title: cleanTitle || rawInput.trim(),
    due_at: dueAt,
    due_is_date_only: dueIsDateOnly,
    priority,
    tags,
    project_id: projectId,
    kind,
    direction,
    counterparty,
  };
}
