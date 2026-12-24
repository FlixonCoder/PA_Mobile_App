/// <reference types="jest" />
jest.mock('@/lib/nativeVoice', () => ({ nativeVoice: null }));
jest.mock('@/api/supabase', () => ({ supabase: {} }));
jest.mock('@/api/backend', () => ({ apiBaseUrl: '' }));
jest.mock('@/api/voice', () => ({}));
jest.mock('@/api/queries/notes', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () => ({}));

import { clock, limitStreak, readFocus, suggestApps, type UsageDay } from '@/lib/focus';
import { byDay, dayKey, dayRange, exerciseKcal, foodStreak, hours, mealFor, shiftDay, totals } from '@/lib/health';
import { toAlarms, waterNudges } from '@/lib/phoneSync';
import type { HealthLog } from '@/types/db';

const log = (kind: HealthLog['kind'], at: Date, rest: Partial<HealthLog> = {}) =>
  ({ kind, logged_at: at.toISOString(), ...rest }) as HealthLog;

it('totals a day and accepts numbers the database returns as text', () => {
  const at = new Date(2026, 11, 24, 9);
  const sum = totals([
    log('food', at, { kcal: '210' as unknown as number, protein_g: 7 }), log('food', at, { kcal: 150, protein_g: 8 }),
    log('water', at, { amount: 250 }), log('water', at, { amount: '500' as unknown as number }),
    log('exercise', at, { amount: 30, kcal: 120 }), log('weight', at, { amount: 68 }), log('sleep', at, { amount: 450 }),
  ]);
  expect(sum).toMatchObject({ kcal: 360, protein_g: 15, water: 750, exercise: 30, burned: 120, weight: 68, sleep: 450 });
});

it('groups by local day, not UTC day', () => {
  const late = new Date(2026, 11, 24, 23, 50), early = new Date(2026, 11, 25, 0, 10);
  const days = byDay([log('food', late), log('food', early)]);
  expect(Object.keys(days)).toEqual(['2026-12-24', '2026-12-25']);
  const { start, end } = dayRange('2026-12-24');
  expect(late.toISOString() >= start && late.toISOString() < end).toBe(true);
  expect(early.toISOString() < end).toBe(false);
  expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
  expect(dayKey(new Date(2027, 0, 3))).toBe('2027-01-03');
});

it('keeps a streak alive until the day is over', () => {
  const on = (d: number) => log('food', new Date(2026, 11, d, 12));
  expect(foodStreak(byDay([on(22), on(23)]), '2026-12-24')).toBe(2);
  expect(foodStreak(byDay([on(22), on(23), on(24)]), '2026-12-24')).toBe(3);
  expect(foodStreak(byDay([on(21), on(22)]), '2026-12-24')).toBe(0);
});

it('formats and classifies', () => {
  expect([hours(45), hours(60), hours(95)]).toEqual(['45m', '1h', '1h 35m']);
  expect([mealFor(8), mealFor(13), mealFor(17), mealFor(22), mealFor(2)]).toEqual(['breakfast', 'lunch', 'snack', 'dinner', 'dinner']);
  expect(exerciseKcal('Running', 30, 70)).toBeGreaterThan(exerciseKcal('Yoga', 30, 70));
  expect([clock(1_500_000), clock(3_661_000), clock(-5)]).toEqual(['25:00', '1:01:01', '0:00']);
});

it('reads focus settings from an empty phone', () => {
  expect(readFocus('{"rules":{},"session":null,"today":null}').rules)
    .toEqual({ distracting: [], limits: {}, shorts: false, nudge: 0, schedules: [] });
  expect(suggestApps([{ id: 'com.instagram.android' }, { id: 'com.whatsapp' }])).toEqual(['com.instagram.android']);
});

it('counts days within limits from the latest day back', () => {
  const day = (d: string, minutes: number) => ({ day: d, apps: [{ id: 'ig', app: 'IG', minutes, opens: 1 }] }) as UsageDay;
  const days = [day('2026-12-22', 50), day('2026-12-23', 20), day('2026-12-24', 10)];
  expect(limitStreak(days, { ig: 30 })).toBe(2);
  expect(limitStreak(days, {})).toBe(0);
});

it('turns reminders into alarms and never schedules a nudge in the past', () => {
  const rows = [{ id: '1', target_type: 'task' as const, target_id: 't', fire_at: '2026-12-24T11:30:00+00:00', title: 'Lab' }];
  expect(toAlarms(rows)).toEqual([{ id: '1', type: 'task', target: 't', at: Date.UTC(2026, 11, 24, 11, 30), title: 'Lab' }]);
  expect(toAlarms([{ ...rows[0], fire_at: 'bad' }])).toEqual([]);
  const now = new Date(2026, 11, 24, 15, 30);
  const nudges = waterNudges(now);
  expect(nudges).toHaveLength(3 + 6);
  expect(nudges.every(n => n.at > now.getTime())).toBe(true);
});
