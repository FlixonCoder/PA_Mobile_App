/** Focus rules with no Windows or Electron code. The same decisions as the phone's FocusPolicy.kt. */
export interface Schedule { days: number[]; start: string; end: string; on: boolean } // 1 is Sunday
export interface FocusRules {
  distracting: string[]; limits: Record<string, number>; shorts: boolean; nudge: number; schedules: Schedule[];
}
export interface FocusSession { start: number; until: number; strict: boolean; label: string }
export type Verdict = { block: false } | { block: true; reason: string; canExtend: boolean };

export const NO_RULES: FocusRules = { distracting: [], limits: {}, shorts: false, nudge: 0, schedules: [] };
export const MAX_EXTENSIONS = 2;
const minutes = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/** A window such as 22:00 to 06:00 belongs to the day it began. */
export function scheduled(rules: FocusRules, now: Date) {
  const at = now.getHours() * 60 + now.getMinutes();
  const today = now.getDay() + 1, yesterday = today === 1 ? 7 : today - 1;
  return rules.schedules.some(s => {
    if (!s.on) return false;
    const from = minutes(s.start), to = minutes(s.end);
    if (from < to) return s.days.includes(today) && at >= from && at < to;
    return (s.days.includes(today) && at >= from) || (s.days.includes(yesterday) && at < to);
  });
}

export function decide(o: {
  id: string; rules: FocusRules; session: FocusSession | null; used: number; graceUntil: number; extensions: number; now: Date;
}): Verdict {
  const at = o.now.getTime();
  const live = o.session && at < o.session.until ? o.session : null;
  const distracting = o.rules.distracting.includes(o.id);
  const grace = at < o.graceUntil;
  const canExtend = o.extensions < MAX_EXTENSIONS;
  if (live && distracting) {
    if (live.strict) return { block: true, reason: `${live.label} is on`, canExtend: false };
    return grace ? { block: false } : { block: true, reason: `${live.label} is on`, canExtend };
  }
  if (grace) return { block: false };
  if (distracting && scheduled(o.rules, o.now)) return { block: true, reason: 'This is your quiet time', canExtend };
  const limit = o.rules.limits[o.id];
  if (limit && o.used >= limit) return { block: true, reason: `You’ve used your ${limit} minutes for today`, canExtend };
  return { block: false };
}

/** During a strict session rules can be tightened but never loosened. */
export function loosens(old: FocusRules, next: FocusRules) {
  const plans = next.schedules.map(s => JSON.stringify(s));
  return old.distracting.some(id => !next.distracting.includes(id))
    || Object.entries(old.limits).some(([id, m]) => (next.limits[id] ?? Infinity) > m)
    || old.schedules.some(s => !plans.includes(JSON.stringify(s)));
}
