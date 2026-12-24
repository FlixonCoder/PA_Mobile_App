/** Counts time per app and site, and steps in when your own rules say so. */
import type { Desktop } from './win32.ts';
import { MAX_EXTENSIONS, NO_RULES, decide, loosens, type FocusRules, type FocusSession } from './policy.ts';
import { SITES, identify } from './sites.ts';
import type { JsonFile } from '../store.ts';

interface DayUse { seconds: Record<string, number>; opens: Record<string, number>; focus: number; screen: number }
export interface FocusFile {
  rules: FocusRules; session: FocusSession | null; days: Record<string, DayUse>; names: Record<string, string>;
  grace: Record<string, number>; extensions: Record<string, number>;
}
export const NO_FOCUS: FocusFile = { rules: NO_RULES, session: null, days: {}, names: {}, grace: {}, extensions: {} };

export interface Blocked { id: string; label: string; reason: string; canExtend: boolean }
const STEP = 2; // seconds
const TO_CLOSE = 8; // Seconds to close a blocked tab after bringing the browser back.
const AWAY = 300; // Watching a video needs no input, so only a long gap counts as away.
const pad = (n: number) => String(n).padStart(2, '0');
export const dayOf = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

export class FocusGuard {
  private last = '';
  private stretch = 0;
  private nudged = 0;
  private unsaved = 0;
  private blockedAt: Record<string, number> = {};
  private data: FocusFile;

  constructor(
    private file: Pick<JsonFile<FocusFile>, 'all' | 'set'>, private desktop: Desktop | null,
    private on: { blocked(b: Blocked): void; nudge(label: string, minutes: number): void },
    private presence: { locked(): boolean; idle(): number }, private clock = () => Date.now(),
  ) { this.data = structuredClone(file.all) as FocusFile; }

  private save() { this.unsaved = 0; this.file.set(this.data); }

  get rules() { return this.data.rules; }

  setRules(rules: FocusRules) {
    if (this.session()?.strict && loosens(this.data.rules, rules)) {
      throw new Error('Strict focus is on. You can add limits, but not remove them until it ends.');
    }
    this.data.rules = { ...NO_RULES, ...rules };
    this.save();
  }

  private today() {
    const day = dayOf(this.clock());
    const use = this.data.days[day] ??= { seconds: {}, opens: {}, focus: 0, screen: 0 };
    const keep = Object.keys(this.data.days).sort().slice(-14);
    for (const d of Object.keys(this.data.days)) if (!keep.includes(d)) delete this.data.days[d];
    return use;
  }

  session(): FocusSession | null {
    const live = this.data.session;
    if (live && this.clock() >= live.until) { this.credit(live, live.until); this.data.session = null; this.save(); return null; }
    return live;
  }

  private credit(s: FocusSession, end: number) {
    const day = dayOf(s.start);
    (this.data.days[day] ??= { seconds: {}, opens: {}, focus: 0, screen: 0 }).focus += Math.round((end - s.start) / 60000);
  }

  start(minutes: number, strict: boolean, label: string) {
    const now = this.clock(), live = this.session();
    const until = now + Math.min(480, Math.max(1, minutes)) * 60000;
    if (live?.strict && until < live.until) throw new Error('Strict focus is already on.');
    if (live) this.credit(live, now);
    this.data.session = { start: now, until, strict: strict || !!live?.strict, label: label.trim() || 'Focus' };
    this.save();
  }

  stop() {
    const live = this.session();
    if (!live) return;
    if (live.strict) throw new Error('This is a strict session, so it runs until the timer ends.');
    this.credit(live, this.clock());
    this.data.session = null;
    this.save();
  }

  extend(id: string) {
    const key = `${dayOf(this.clock())}:${id}`, used = this.data.extensions[key] ?? 0;
    if (used >= MAX_EXTENSIONS || this.session()?.strict) return false;
    this.data.extensions = { ...Object.fromEntries(Object.entries(this.data.extensions).filter(([k]) => k.startsWith(dayOf(this.clock())))), [key]: used + 1 };
    this.data.grace[id] = this.clock() + 5 * 60000;
    this.save();
    return true;
  }

  /** Look once. Called every two seconds. */
  tick() {
    this.session();
    if (!this.desktop || this.presence.locked() || this.presence.idle() > AWAY) { this.last = ''; this.stretch = 0; return; }
    const window = this.desktop.front();
    const front = window && identify(window.program, window.title);
    if (!window || !front) return;
    const use = this.today(), { id, label } = front;
    this.data.names[id] = label;
    if (id !== this.last) {
      use.opens[id] = (use.opens[id] ?? 0) + 1;
      this.last = id;
      this.stretch = this.nudged = 0;
    }
    use.seconds[id] = (use.seconds[id] ?? 0) + STEP;
    use.screen += STEP;
    this.stretch += STEP;
    if (++this.unsaved >= 15) this.save();
    const verdict = decide({
      id, rules: this.data.rules, session: this.data.session, used: Math.floor(use.seconds[id] / 60), now: new Date(this.clock()),
      graceUntil: this.data.grace[id] ?? 0, extensions: this.data.extensions[`${dayOf(this.clock())}:${id}`] ?? 0,
    });
    if (verdict.block) {
      const again = id.startsWith('site:') && this.clock() - (this.blockedAt[id] ?? 0) < 10 * 60000;
      if (again && this.stretch < TO_CLOSE) return;
      this.blockedAt[id] = this.clock();
      this.desktop.minimise(window.handle);
      this.last = '';
      this.on.blocked({ id, label, reason: verdict.reason, canExtend: verdict.canExtend });
      return;
    }
    const { nudge, distracting } = this.data.rules, minutes = Math.floor(this.stretch / 60);
    if (nudge > 0 && distracting.includes(id) && minutes >= nudge * (this.nudged + 1)) {
      this.nudged = Math.floor(minutes / nudge);
      this.on.nudge(label, minutes);
    }
  }

  day(back: number) {
    const now = new Date(this.clock());
    const day = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 12).getTime());
    const use = this.data.days[day];
    if (!use && back) return null;
    const seconds = use?.seconds ?? {}, live = back ? null : this.session();
    const min = (s: number) => Math.round(s / 60);
    const apps = Object.entries(seconds).filter(([, s]) => s >= 30).sort((a, b) => b[1] - a[1])
      .map(([id, s]) => ({ id, app: this.data.names[id] ?? id, minutes: min(s), opens: use?.opens[id] ?? 0 }));
    return {
      day, screen_min: min(use?.screen ?? 0), pickups: 0,
      distracting_min: min(Object.entries(seconds).filter(([id]) => this.data.rules.distracting.includes(id)).reduce((n, [, s]) => n + s, 0)),
      focus_min: (use?.focus ?? 0) + (live ? Math.floor((this.clock() - live.start) / 60000) : 0), apps: apps.slice(0, 25),
    };
  }

  /** Known sites first, then programs this computer has used. */
  choices() {
    const seen = Object.entries(this.data.names).filter(([id]) => id.startsWith('app:')).map(([id, label]) => ({ id, label }));
    const usual = ['discord:Discord', 'steam:Steam', 'robloxplayerbeta:Roblox', 'spotify:Spotify', 'whatsapp:WhatsApp']
      .map(x => x.split(':')).map(([id, label]) => ({ id: 'app:' + id, label })).filter(a => !seen.some(s => s.id === a.id));
    return [...SITES.map(({ id, label }) => ({ id, label })), ...[...seen, ...usual].sort((a, b) => a.label.localeCompare(b.label))];
  }

  describe() {
    const live = this.session();
    return live ? `${live.label.slice(0, 40)}, ${Math.ceil((live.until - this.clock()) / 60000)} min left${live.strict ? ', strict' : ''}` : null;
  }

  /** A spoken or typed request. Returns what to say if it could not be done. */
  command(c: Record<string, unknown>): string | null {
    try {
      if (c.command === 'start_focus') {
        this.start(Number(c.minutes), !!c.strict, String(c.label ?? ''));
        return this.data.rules.distracting.length ? null : 'I’ve started the timer. Pick what to block in Jarvis, under Focus.';
      }
      if (c.command === 'stop_focus') { this.stop(); return null; }
      if (c.command === 'set_app_limit') {
        const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        const name = plain(String(c.app)), all = this.choices();
        const match = all.find(a => plain(a.label) === name) ?? all.find(a => plain(a.label).startsWith(name))
          ?? (name.length > 3 ? all.find(a => plain(a.label).includes(name)) : undefined);
        if (!name || !match) return `I can’t find ${String(c.app)} on this computer.`;
        const limits = { ...this.data.rules.limits };
        if (Number(c.minutes) > 0) limits[match.id] = Number(c.minutes); else delete limits[match.id];
        this.setRules({ ...this.data.rules, limits });
      }
      return null;
    } catch (e) { return e instanceof Error ? e.message : 'I couldn’t change that focus setting.'; }
  }

  forget() { if (!this.session()?.strict) { this.data = structuredClone(NO_FOCUS); this.save(); } }
}
