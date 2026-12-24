/**
 * Reminders that ring on this computer. The list is a copy and the planner stays the source.
 * Something due while the computer was asleep or locked is shown when you are back.
 */
import type { Reminder } from '../shared/types.ts';
import type { JsonFile } from './store.ts';

export interface ReminderFile { planner: Reminder[]; nudges: Reminder[]; snoozed: Reminder[]; rung: string[]; done: string[] }
export const NO_REMINDERS: ReminderFile = { planner: [], nudges: [], snoozed: [], rung: [], done: [] };

const LATE = 12 * 3600_000; // Older than this is no longer useful to show.
const NUDGE_LATE = 10 * 60_000;
const keyOf = (r: Reminder) => `${r.type}:${r.target}:${r.at}`;

export function due(file: ReminderFile, now: number): Reminder[] {
  const seen = new Set(file.rung);
  return [...file.planner, ...file.nudges, ...file.snoozed].filter(r => {
    const late = now - r.at;
    if (late < 0 || late > (r.type === 'nudge' ? NUDGE_LATE : LATE) || seen.has(keyOf(r))) return false;
    seen.add(keyOf(r));
    return true;
  });
}

export class Reminders {
  constructor(private file: Pick<JsonFile<ReminderFile>, 'all' | 'set'>, private ring: (r: Reminder) => void, private ready: () => boolean) {}

  /** The server leaves out reminders whose time has passed, so keep recent ones not yet shown. */
  replace(planner: Reminder[], now = Date.now()) {
    const ids = new Set(planner.map(keyOf));
    const waiting = due(this.file.all, now).filter(r => r.type !== 'nudge' && !ids.has(keyOf(r)) && this.file.all.planner.includes(r));
    this.file.set({ planner: [...planner, ...waiting] });
  }

  nudges(nudges: Reminder[]) { this.file.set({ nudges }); }

  /** Called every few seconds. Does nothing while nobody is here to see it. */
  tick(now = Date.now()) {
    if (!this.ready()) return;
    const ringing = due(this.file.all, now);
    if (!ringing.length) return;
    this.file.set({
      rung: [...this.file.all.rung, ...ringing.map(keyOf)].slice(-300),
      snoozed: this.file.all.snoozed.filter(r => r.at > now),
    });
    ringing.forEach(this.ring);
  }

  snooze(r: Reminder, now = Date.now()) {
    this.file.set({ snoozed: [...this.file.all.snoozed, { ...r, at: now + 600_000 }] });
  }

  /** Queued first, so it survives having no connection. */
  markDone(target: string) {
    const other = (r: Reminder) => r.target !== target;
    const { done, planner, snoozed } = this.file.all;
    this.file.set({ done: [...new Set([...done, target])], planner: planner.filter(other), snoozed: snoozed.filter(other) });
  }

  clearDone(ids: string[]) { this.file.set({ done: this.file.all.done.filter(d => !ids.includes(d)) }); }
}
