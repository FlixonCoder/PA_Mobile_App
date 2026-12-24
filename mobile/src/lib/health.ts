import type { HealthGoals, HealthLog, Meal } from '@/types/db';

export const DEFAULT_GOALS: Omit<HealthGoals, 'user_id' | 'updated_at'> = {
  sex: null, age: null, height_cm: null, weight_kg: null, activity: 'light', goal: 'maintain',
  kcal: 2000, protein_g: 75, carbs_g: 275, fat_g: 65, fibre_g: 30, water_ml: 2500, exercise_min: 30, sleep_min: 480,
};

export const MEALS: { id: Meal; label: string }[] = [
  { id: 'breakfast', label: 'Breakfast' }, { id: 'lunch', label: 'Lunch' },
  { id: 'snack', label: 'Snack' }, { id: 'dinner', label: 'Dinner' },
];

export function mealFor(hour: number): Meal {
  if (hour >= 4 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'snack';
  return 'dinner';
}

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function shiftDay(day: string, by: number) {
  const [y, m, d] = day.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + by));
}

/** Local midnights for `count` days ending with `day`. */
export function dayRange(day: string, count = 1) {
  const at = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
  return { start: at(shiftDay(day, 1 - count)).toISOString(), end: at(shiftDay(day, 1)).toISOString() };
}

export function totals(logs: HealthLog[]) {
  const out = {
    kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0,
    water: 0, exercise: 0, burned: 0, sleep: 0, steps: 0, weight: null as number | null,
  };
  for (const log of logs) {
    const amount = Number(log.amount ?? 0);
    if (log.kind === 'food') {
      for (const k of ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fibre_g'] as const) out[k] += Number(log[k] ?? 0);
    } else if (log.kind === 'exercise') { out.exercise += amount; out.burned += Number(log.kcal ?? 0); }
    else if (log.kind === 'weight') out.weight = amount;
    else out[log.kind] += amount;
  }
  return out;
}

export function byDay(logs: HealthLog[]) {
  const out: Record<string, HealthLog[]> = {};
  for (const log of logs) (out[dayKey(new Date(log.logged_at))] ??= []).push(log);
  return out;
}

export const hours = (minutes: number) =>
  minutes < 60 ? `${Math.round(minutes)}m` : `${Math.floor(minutes / 60)}h${Math.round(minutes % 60) ? ` ${Math.round(minutes % 60)}m` : ''}`;

export const ACTIVITIES = ['Walking', 'Running', 'Gym', 'Cycling', 'Yoga', 'Badminton', 'Cricket', 'Football'];
const MET: Record<string, number> = {
  walk: 3.5, run: 9, gym: 5, cycl: 7, yoga: 2.8, badminton: 5.5, cricket: 4.8, football: 7.5,
};

/** Energy above resting, matching the server's estimate. */
export function exerciseKcal(activity: string, minutes: number, weight: number | null) {
  const met = Object.entries(MET).find(([k]) => activity.toLowerCase().includes(k))?.[1] ?? 4.5;
  return Math.round((met - 1) * 3.5 * (weight ?? 65) / 200 * minutes);
}

/** Days in a row, ending today or yesterday, with any food logged. */
export function foodStreak(days: Record<string, HealthLog[]>, today: string) {
  const logged = (d: string) => days[d]?.some(l => l.kind === 'food');
  let day = logged(today) ? today : shiftDay(today, -1);
  let n = 0;
  while (logged(day)) { n++; day = shiftDay(day, -1); }
  return n;
}
