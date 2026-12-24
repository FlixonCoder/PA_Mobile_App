import { describe, expect, it } from 'vitest';

import { FocusGuard, NO_FOCUS, type Blocked } from '../src/main/focus/guard.ts';
import { NO_RULES, scheduled } from '../src/main/focus/policy.ts';
import { identify } from '../src/main/focus/sites.ts';
import { memory } from './helpers.ts';

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

describe('which site is open', () => {
  it.each([
    ['(3) Lofi beats - YouTube - Google Chrome', 'site:youtube'],
    ['YouTube - Google Chrome', 'site:youtube'],
    ['Instagram - Google Chrome', 'site:instagram'],
    ['Home / X - Google Chrome', 'site:x'],
    ['Best ESP32 board? : r/esp32 - Google Chrome', 'site:reddit'],
    ['How the YouTube algorithm works - Wikipedia - Google Chrome', 'app:chrome'],
    ['Planet X - Wikipedia - Google Chrome', 'app:chrome'],
    ['Facebook SDK docs - Expo - Google Chrome', 'app:chrome'],
  ])('%s', (title, id) => expect(identify(chrome, title)?.id).toBe(id));

  it('knows programs, and leaves Windows and Jarvis alone', () => {
    expect(identify('C:\\x\\Discord.exe', '#general')).toEqual({ id: 'app:discord', label: 'Discord' });
    expect(identify('C:\\x\\Jarvis.exe', 'Jarvis')).toBeNull();
    expect(identify('C:\\Windows\\explorer.exe', '')).toBeNull();
  });
});

function setup(title = 'x - YouTube - Google Chrome') {
  const t = { now: new Date(2026, 11, 24, 10).getTime(), title, program: chrome, locked: false, idle: 0 };
  const blocked: Blocked[] = [], nudges: string[] = [];
  let minimised = 0;
  const file = memory(NO_FOCUS);
  const make = () => new FocusGuard(file, { front: () => ({ handle: 1, program: t.program, title: t.title }), minimise: () => { minimised++; } },
    { blocked: b => blocked.push(b), nudge: l => nudges.push(l) }, { locked: () => t.locked, idle: () => t.idle }, () => t.now);
  let guard = make();
  const run = (seconds: number) => { for (let i = 0; i < seconds; i += 2) { guard.tick(); t.now += 2000; } };
  return { t, file, blocked, nudges, run, get guard() { return guard; }, restart: () => { guard = make(); }, minimised: () => minimised };
}

describe('focus', () => {
  it('blocks a chosen site in a session, then gives time to close the tab', () => {
    const s = setup();
    s.guard.setRules({ ...NO_RULES, distracting: ['site:youtube'] });
    s.run(4);
    expect(s.minimised()).toBe(0);
    s.guard.start(25, false, 'Study');
    s.run(2);
    expect(s.minimised()).toBe(1);
    expect(s.blocked[0]).toMatchObject({ label: 'YouTube', reason: 'Study is on', canExtend: true });
    s.run(6);
    expect(s.minimised()).toBe(1);
    s.run(6);
    expect(s.minimised()).toBe(2);
  });

  it('never touches anything you did not choose', () => {
    const s = setup('Circuits notes - Google Docs - Google Chrome');
    s.guard.setRules({ ...NO_RULES, distracting: ['site:youtube'] });
    s.guard.start(25, true, 'Study');
    s.run(600);
    expect(s.minimised()).toBe(0);
  });

  it('allows two extensions a day and none in a strict session', () => {
    const s = setup();
    s.guard.setRules({ ...NO_RULES, limits: { 'site:youtube': 1 } });
    s.run(64);
    expect(s.blocked.at(-1)).toMatchObject({ reason: 'You’ve used your 1 minutes for today', canExtend: true });
    expect(s.guard.extend('site:youtube')).toBe(true);
    const before = s.minimised();
    s.run(290);
    expect(s.minimised()).toBe(before);
    expect(s.guard.extend('site:youtube')).toBe(true);
    expect(s.guard.extend('site:youtube')).toBe(false);
    s.guard.start(30, true, 'Exam');
    expect(() => s.guard.stop()).toThrow(/strict/);
    expect(() => s.guard.setRules(NO_RULES)).toThrow(/Strict/);
  });

  it('keeps a strict session after a restart', () => {
    const s = setup();
    s.guard.start(30, true, 'Exam');
    s.restart();
    expect(s.guard.session()?.strict).toBe(true);
  });

  it('counts time only while you are here, and never keeps page titles', () => {
    const s = setup('My private search - YouTube - Google Chrome');
    s.run(120);
    s.t.locked = true; s.run(600);
    s.t.locked = false; s.t.idle = 400; s.run(600);
    s.t.idle = 0; s.run(60);
    expect(s.guard.day(0)).toMatchObject({ screen_min: 3, apps: [{ app: 'YouTube', minutes: 3 }] });
    expect(JSON.stringify(s.file.all)).not.toContain('private');
  });

  it('nudges at each multiple', () => {
    const s = setup();
    s.guard.setRules({ ...NO_RULES, distracting: ['site:youtube'], nudge: 10 });
    s.run(21 * 60);
    expect(s.nudges).toHaveLength(2);
  });

  it('carries out spoken commands', () => {
    const s = setup();
    expect(s.guard.command({ command: 'set_app_limit', app: 'you tube', minutes: 30 })).toBeNull();
    expect(s.guard.rules.limits).toEqual({ 'site:youtube': 30 });
    expect(s.guard.command({ command: 'set_app_limit', app: 'Zomato', minutes: 5 })).toMatch(/can’t find Zomato/);
    expect(s.guard.command({ command: 'start_focus', minutes: 45, label: 'DSP' })).toMatch(/Pick what to block/);
    expect(s.guard.describe()).toBe('DSP, 45 min left');
  });

  it('carries quiet hours past midnight', () => {
    const rules = { ...NO_RULES, schedules: [{ days: [5], start: '22:00', end: '06:00', on: true }] }; // Thursday
    expect(scheduled(rules, new Date(2026, 11, 24, 23))).toBe(true);
    expect(scheduled(rules, new Date(2026, 11, 25, 5, 59))).toBe(true);
    expect(scheduled(rules, new Date(2026, 11, 25, 23))).toBe(false);
  });
});
