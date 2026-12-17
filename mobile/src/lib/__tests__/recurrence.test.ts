/// <reference types="jest" />

import {
  computeNextTaskDue,
  expandEventOccurrences,
  presetToRRule,
  rruleToPreset,
} from '@/lib/recurrence';
import type { CalendarEvent } from '@/types/db';

describe('recurrence utilities', () => {
  it('maps presets cleanly to and from RRULE', () => {
    expect(presetToRRule('none')).toBeNull();
    expect(presetToRRule('daily')).toBe('FREQ=DAILY');
    expect(presetToRRule('weekdays')).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    expect(rruleToPreset('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')).toBe('weekdays');
    expect(rruleToPreset('FREQ=MONTHLY')).toBe('monthly');
  });

  it('expands recurring weekly event occurrences within range', () => {
    const baseEvent: CalendarEvent = {
      id: 'evt-1',
      user_id: 'u-1',
      project_id: null,
      title: 'Weekly sync',
      description: null,
      location: null,
      start_at: '2026-12-01T09:00:00.000Z',
      end_at: '2026-12-01T10:00:00.000Z',
      all_day: false,
      recurrence: 'FREQ=WEEKLY',
      remind_offsets: [10],
      source: 'manual',
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    };

    const expanded = expandEventOccurrences(
      baseEvent,
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-25T23:59:59.000Z'),
    );

    expect(expanded.map((o) => o.start.toISOString())).toEqual([
      '2026-12-01T09:00:00.000Z',
      '2026-12-08T09:00:00.000Z',
      '2026-12-15T09:00:00.000Z',
      '2026-12-22T09:00:00.000Z',
    ]);
    expect(expanded[0].end.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('computes next due date for a recurring task', () => {
    const next = computeNextTaskDue('FREQ=DAILY', '2026-12-16T12:00:00.000Z');
    expect(next).toBe('2026-12-17T12:00:00.000Z');
  });
});
