import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { tidyHotkey } from '../src/main/hotkey.ts';
import { checkMail, dueCheck } from '../src/main/mail.ts';
import { NoteKeeper } from '../src/main/notes.ts';
import { NO_REMINDERS, Reminders } from '../src/main/reminders.ts';
import { readTurn } from '../src/main/turns.ts';
import type { Reminder, ServerReply } from '../src/shared/types.ts';
import { memory } from './helpers.ts';

const wav = new Uint8Array(100);

describe('ideas survive a bad connection', () => {
  const at = () => mkdtempSync(join(tmpdir(), 'jarvis-'));

  it('saves the parts in order', async () => {
    const said: string[] = [];
    let n = 0;
    const notes = new NoteKeeper(at(), async (path, _t, body) => {
      if (path.endsWith('transcribe')) return { code: 200, body: { text: `part ${++n}` } };
      said.push(JSON.parse(String(body)).text);
      return { code: 200, body: { answer: 'Saved it.' } };
    }, async () => {});
    const id = notes.start('An idea about');
    notes.add(id, wav); notes.add(id, wav);
    expect(await notes.end(id)).toBe('Saved it.');
    expect(said).toEqual(['An idea about part 1 part 2']);
    expect(notes.leftovers()).toEqual([]);
  });

  it('keeps the audio when offline, and hands it back later', async () => {
    const root = at();
    const notes = new NoteKeeper(root, async () => ({ code: 0, body: {} }), async () => {});
    const id = notes.start('');
    notes.add(id, wav);
    expect(await notes.end(id)).toMatch(/kept your idea/);
    expect(readdirSync(join(root, id))).toEqual(['0000.wav']);
    expect(new NoteKeeper(root, async () => ({ code: 0, body: {} })).leftovers()[0].parts[0]).toHaveProperty('uri');
  });

  it('never leaves its own folder', () => {
    const root = at();
    new NoteKeeper(root, async () => ({ code: 0, body: {} })).drop('../' + root.split('/').at(-1));
    expect(readdirSync(root)).toEqual([]);
  });
});

describe('reminders', () => {
  const now = Date.UTC(2026, 11, 24, 10);
  const r = (id: string, at: number, type: Reminder['type'] = 'task'): Reminder => ({ id, type, target: 't' + id, at, title: id });

  it('rings once, and waits until someone is here', () => {
    const rang: string[] = [];
    let here = false;
    const list = new Reminders(memory(NO_REMINDERS), x => rang.push(x.id), () => here);
    list.replace([r('a', now), r('b', now + 60_000)], now);
    list.tick(now);
    expect(rang).toEqual([]);
    here = true;
    list.replace([r('b', now + 60_000)], now + 5000); // The server no longer lists the first.
    list.tick(now + 5000);
    list.tick(now + 6000);
    expect(rang).toEqual(['a']);
  });

  it('snoozes for ten minutes and queues Done', () => {
    const file = memory(NO_REMINDERS), rang: string[] = [];
    const list = new Reminders(file, x => rang.push(x.id), () => true);
    list.replace([r('a', now)], now);
    list.tick(now);
    list.snooze(r('a', now), now);
    list.tick(now + 599_000);
    expect(rang).toHaveLength(1);
    list.tick(now + 600_000);
    expect(rang).toHaveLength(2);
    list.markDone('ta');
    expect(file.all.done).toEqual(['ta']);
  });

  it('skips a stale water reminder', () => {
    const ring = vi.fn(), list = new Reminders(memory(NO_REMINDERS), ring, () => true);
    list.nudges([r('w', now - 3600_000, 'nudge')]);
    list.tick(now);
    expect(ring).not.toHaveBeenCalled();
  });
});

describe('mail', () => {
  const times = ['08:00', '13:00', '19:00'];
  it('checks once for each time, and catches up once after being off', () => {
    const at = (h: number, m = 0) => new Date(2026, 11, 24, h, m);
    expect(dueCheck(times, '', at(7))).toBeNull();
    expect(dueCheck(times, '', at(13, 5))).toBe('2026-12-24 08:00');
    expect(dueCheck(times, '2026-12-24 08:00', at(13, 10))).toBe('2026-12-24 13:00');
    expect(dueCheck(times, '2026-12-24 13:00', at(18))).toBeNull();
  });

  it('marks mail as seen only after showing it', async () => {
    const order: string[] = [];
    const post = async (path: string): Promise<ServerReply> => {
      order.push(path);
      return { code: 200, body: path.endsWith('check') ? { alerts: [{ id: 'm1', title: 'Fee', body: 'Today' }] } : {} };
    };
    expect(await checkMail(post, m => order.push('show ' + m.id))).toBe(true);
    expect(order).toEqual(['/v1/voice/mail-check', 'show m1', '/v1/voice/mail-seen']);
    expect(await checkMail(async () => ({ code: 503, body: {} }), () => {})).toBe(false);
  });

  it('still shows stored alerts when Gmail itself could not be read, and asks again later', async () => {
    const shown: string[] = [];
    const post = async (): Promise<ServerReply> => ({ code: 200, body: { status: 'error', alerts: [{ id: 'm1', title: 'Fee', body: 'Today' }] } });
    expect(await checkMail(post, m => shown.push(m.id))).toBe(false);
    expect(shown).toEqual(['m1']);
  });
});

describe('shortcut', () => {
  it('accepts normal spellings', () => {
    expect(tidyHotkey('ctrl + alt+j')).toBe('Control+Alt+J');
    expect(tidyHotkey('Win+Shift+Space')).toBe('Super+Shift+Space');
  });
  it.each(['j', 'Shift+J', 'nope+x', 'Control+', 'Control+Alt', ''])('refuses "%s"', k => expect(() => tidyHotkey(k)).toThrow(/Ctrl, Alt/));
});

describe('answers', () => {
  const tools = { reminders: vi.fn(), command: vi.fn(() => null as string | null), expired: vi.fn() };
  const turn = (code: number, body: object = {}, wake = false) => readTurn({ code, body: body as Record<string, unknown> }, wake, tools);
  it('explains every failure in words', () => {
    expect(turn(0).say).toMatch(/can’t reach/);
    expect(turn(401)).toMatchObject({ expired: true });
    expect(tools.expired).toHaveBeenCalled();
    expect(turn(422, {}, true)).toMatchObject({ listen: true });
    expect(turn(422).say).toBe('');
    expect(turn(500).say).toMatch(/went wrong/);
  });
  it('says so when a command could not be done here', () => {
    tools.command.mockReturnValueOnce('I can’t find Zomato on this computer.');
    expect(turn(200, { answer: 'Done.', commands: [{ command: 'set_app_limit' }] }).say).toBe('I can’t find Zomato on this computer.');
  });
  it('continues into a note', () => expect(turn(200, { answer: 'Go on.', mode: 'note', text: 'An app' })).toMatchObject({ note: 'An app' }));
});
