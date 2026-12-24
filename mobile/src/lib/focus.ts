export interface FocusSchedule { days: number[]; start: string; end: string; on: boolean } // 1 is Sunday
export interface FocusRules {
  distracting: string[]; limits: Record<string, number>; shorts: boolean; nudge: number; schedules: FocusSchedule[];
}
export interface AppUse { id: string; app: string; minutes: number; opens: number }
export interface UsageDay {
  day: string; screen_min: number; pickups: number; distracting_min: number; focus_min: number; apps: AppUse[];
}
export interface FocusState {
  rules: FocusRules;
  session: { start: number; until: number; strict: boolean; label: string } | null;
  today: UsageDay | null;
}

export function readFocus(json: string): FocusState {
  const raw = JSON.parse(json) as { rules: Partial<FocusRules>; session: FocusState['session']; today: UsageDay | null };
  return {
    rules: { distracting: [], limits: {}, shorts: false, nudge: 0, schedules: [], ...raw.rules },
    session: raw.session, today: raw.today,
  };
}

/** Apps people usually mean, offered as a one-tap start. Only installed ones are used. */
const USUAL = [
  'com.instagram.android', 'com.google.android.youtube', 'com.facebook.katana', 'com.snapchat.android',
  'com.twitter.android', 'com.reddit.frontpage', 'com.netflix.mediaclient', 'in.startv.hotstar',
  'site:youtube', 'site:instagram', 'site:facebook', 'site:x', 'site:reddit', 'site:netflix',
  'com.discord', 'com.pinterest', 'com.linkedin.android', 'com.jio.media.ondemand', 'com.roblox.client',
];
export const suggestApps = (installed: { id: string }[]) => installed.filter(a => USUAL.includes(a.id)).map(a => a.id);

export const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
};

/** Days in a row up to yesterday, plus today so far, under every daily limit. */
export function limitStreak(days: UsageDay[], limits: Record<string, number>) {
  const set = Object.entries(limits);
  if (!set.length) return 0;
  let n = 0;
  for (const d of [...days].sort((a, b) => b.day.localeCompare(a.day))) {
    if (set.some(([id, max]) => (d.apps.find(a => a.id === id)?.minutes ?? 0) > max + 1)) break;
    n++;
  }
  return n;
}
