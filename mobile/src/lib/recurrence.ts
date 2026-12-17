import { RRule } from 'rrule';

import type { CalendarEvent } from '@/types/db';

export type RecurrencePreset = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';

export const RECURRENCE_LABELS: Record<RecurrencePreset, string> = {
  none: 'Does not repeat',
  daily: 'Daily',
  weekdays: 'Weekdays (Mon-Fri)',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

export function presetToRRule(preset: RecurrencePreset): string | null {
  switch (preset) {
    case 'none':
      return null;
    case 'daily':
      return 'FREQ=DAILY';
    case 'weekdays':
      return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly':
      return 'FREQ=WEEKLY';
    case 'monthly':
      return 'FREQ=MONTHLY';
  }
}

export function rruleToPreset(rruleStr: string | null): RecurrencePreset {
  if (!rruleStr) return 'none';
  const norm = rruleStr.toUpperCase();
  if (norm.includes('BYDAY=MO,TU,WE,TH,FR')) return 'weekdays';
  if (norm.includes('FREQ=DAILY')) return 'daily';
  if (norm.includes('FREQ=WEEKLY')) return 'weekly';
  if (norm.includes('FREQ=MONTHLY')) return 'monthly';
  return 'none';
}

export interface ExpandedEventOccurrence {
  event: CalendarEvent;
  start: Date;
  end: Date;
  occurrenceKey: string;
}

/**
 * Expand a single calendar event (possibly recurring) within [rangeStart, rangeEnd] (CAL-03).
 */
export function expandEventOccurrences(
  event: CalendarEvent,
  rangeStart: Date,
  rangeEnd: Date,
): ExpandedEventOccurrence[] {
  const baseStart = new Date(event.start_at);
  const baseEnd = new Date(event.end_at);
  const durationMs = Math.max(0, baseEnd.getTime() - baseStart.getTime());

  if (!event.recurrence) {
    if (baseEnd.getTime() < rangeStart.getTime() || baseStart.getTime() > rangeEnd.getTime()) {
      return [];
    }
    return [
      {
        event,
        start: baseStart,
        end: baseEnd,
        occurrenceKey: `${event.id}:${event.start_at}`,
      },
    ];
  }

  try {
    const parsedOptions = RRule.parseString(event.recurrence);
    const rule = new RRule({
      ...parsedOptions,
      dtstart: baseStart,
    });
    const searchStart = new Date(rangeStart.getTime() - durationMs);
    const occurrences = rule.between(searchStart, rangeEnd, true);
    return occurrences.map((occStart) => ({
      event,
      start: occStart,
      end: new Date(occStart.getTime() + durationMs),
      occurrenceKey: `${event.id}:${occStart.toISOString()}`,
    }));
  } catch {
    if (baseEnd.getTime() < rangeStart.getTime() || baseStart.getTime() > rangeEnd.getTime()) {
      return [];
    }
    return [
      {
        event,
        start: baseStart,
        end: baseEnd,
        occurrenceKey: `${event.id}:${event.start_at}`,
      },
    ];
  }
}

/**
 * Compute the next UTC ISO due_at when completing a recurring task (TASK-08).
 */
export function computeNextTaskDue(
  recurrence: string | null,
  currentDueAt: string | null,
  referenceDate: Date = new Date(),
): string | null {
  if (!recurrence) return null;
  const anchor = currentDueAt ? new Date(currentDueAt) : referenceDate;
  try {
    const parsed = RRule.parseString(recurrence);
    const rule = new RRule({
      ...parsed,
      dtstart: anchor,
    });
    const next = rule.after(anchor, false);
    return next ? next.toISOString() : null;
  } catch {
    return null;
  }
}
