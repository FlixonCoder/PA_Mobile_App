/// <reference types="jest" />

import {
  actionTiming,
  getTaskGroup,
  localDateTimeToUtcIso,
  parseQuickAdd,
  toLocalDateKey,
} from '@/lib/dates';

it('shows the local time range and date-only deadlines on proposals', () => {
  const zone = 'Asia/Kolkata';
  const start_at = '2026-12-23T04:30:00Z';
  expect(actionTiming({ start_at, end_at: '2026-12-23T05:00:00Z' }, zone))
    .toContain('10:00 – 10:30');
  expect(actionTiming({ due_at: start_at, due_is_date_only: true }, zone)).not.toContain('10:00');
  expect(actionTiming({ start_at: 'unknown' }, zone)).toBeNull();
});

describe('dates & quick-add parser', () => {
  const ref = new Date('2026-12-16T08:00:00.000Z'); // 13:30 IST on Wed Dec 16, 2026

  it('parses quick-add with date, time, priority, project tag, and commitment', () => {
    const parsed = parseQuickAdd(
      'send report to Ravi friday 5pm p1 #projectx',
      ref,
      [{ id: 'proj-1', title: 'ProjectX' }],
      'Asia/Kolkata',
    );

    expect(parsed.title).toBe('send report to Ravi');
    expect(parsed.priority).toBe(1);
    expect(parsed.project_id).toBe('proj-1');
    expect(parsed.tags).toEqual([]);
    expect(parsed.kind).toBe('commitment');
    expect(parsed.direction).toBe('owed_by_me');
    expect(parsed.counterparty).toBe('Ravi');
    expect(parsed.due_is_date_only).toBe(false);
    expect(parsed.due_at).not.toBeNull();
    expect(toLocalDateKey(parsed.due_at as string, 'Asia/Kolkata')).toBe('2026-12-18');
  });

  it('detects waiting-on commitments as owed_to_me and keeps #tags', () => {
    const parsed = parseQuickAdd(
      'waiting on Alice for invoice tomorrow p2 #finance',
      ref,
      [],
      'Asia/Kolkata',
    );

    expect(parsed.kind).toBe('commitment');
    expect(parsed.direction).toBe('owed_to_me');
    expect(parsed.counterparty).toBe('Alice');
    expect(parsed.priority).toBe(2);
    expect(parsed.tags).toEqual(['finance']);
    expect(parsed.due_is_date_only).toBe(true);
    expect(toLocalDateKey(parsed.due_at as string, 'Asia/Kolkata')).toBe('2026-12-17');
  });

  it('groups tasks into overdue, today, upcoming, later, no_date, completed', () => {
    expect(
      getTaskGroup({ status: 'done', due_at: '2026-12-10T00:00:00Z', due_is_date_only: true }, ref),
    ).toBe('completed');
    expect(
      getTaskGroup({ status: 'todo', due_at: null, due_is_date_only: false }, ref),
    ).toBe('no_date');
    expect(
      getTaskGroup(
        {
          status: 'todo',
          due_at: localDateTimeToUtcIso('2026-12-15', null, 'Asia/Kolkata'),
          due_is_date_only: true,
        },
        ref,
      ),
    ).toBe('overdue');
    expect(
      getTaskGroup(
        {
          status: 'todo',
          due_at: localDateTimeToUtcIso('2026-12-16', null, 'Asia/Kolkata'),
          due_is_date_only: true,
        },
        ref,
      ),
    ).toBe('today');
    expect(
      getTaskGroup(
        {
          status: 'todo',
          due_at: localDateTimeToUtcIso('2026-12-21', null, 'Asia/Kolkata'),
          due_is_date_only: true,
        },
        ref,
      ),
    ).toBe('upcoming');
    expect(
      getTaskGroup(
        {
          status: 'todo',
          due_at: localDateTimeToUtcIso('2026-12-30', null, 'Asia/Kolkata'),
          due_is_date_only: true,
        },
        ref,
      ),
    ).toBe('later');
  });
});
