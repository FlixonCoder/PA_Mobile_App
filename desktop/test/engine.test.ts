import { describe, expect, it } from 'vitest';

import { Engine, type Ears, type Hands } from '../src/voice/engine.ts';
import type { Turn, VoiceStatus } from '../src/shared/types.ts';

const LOUD = new Int16Array(1280).fill(6000), QUIET = new Int16Array(1280).fill(3);
const settle = () => new Promise(r => setTimeout(r, 0));

function setup(reply: Partial<Turn> = {}) {
  const log: string[] = [], pieces: Uint8Array[] = [];
  let wake = false, lastStatus: VoiceStatus | undefined, endSpeech: ((ok: boolean) => void) | null = null;
  const state = { autoSpeak: true };
  const ears: Ears = {
    mel: async () => new Float32Array(8 * 32), embed: async () => new Float32Array(96), score: async () => (wake ? 1 : 0),
    speech: async (f: Int16Array) => (f === LOUD ? 0.95 : 0.01), resetSpeech: () => {},
  } as unknown as Ears;
  const hands: Hands = {
    ask: async (wav, viaWake) => { log.push(`ask ${viaWake ? 'wake' : 'button'} ${wav.length > 44}`); return { say: 'Done.', listen: false, heard: 'x', ...reply }; },
    say: text => { log.push('say ' + text); return state.autoSpeak ? Promise.resolve(true) : new Promise(r => { endSpeech = r; }); },
    hush: () => { endSpeech?.(true); endSpeech = null; }, beep: () => log.push('beep'),
    noteStart: async seed => { log.push('note ' + seed); return '7'; }, notePiece: (_id, wav) => { pieces.push(wav); },
    noteEnd: async () => { log.push('end'); return 'Saved.'; }, noteDrop: id => { log.push('drop ' + id); },
    changed: s => { lastStatus = s; },
  };
  const engine = new Engine(ears, hands);
  const feed = async (f: Int16Array, n: number) => { for (let i = 0; i < n; i++) await engine.feed(f); await settle(); };
  return { engine, log, pieces, feed, state, status: () => lastStatus!, setWake: (on: boolean) => { wake = on; } };
}

describe('conversation', () => {
  it('sends nothing until it is called', async () => {
    const t = setup();
    t.engine.listen();
    await t.feed(LOUD, 200);
    expect(t.log).toEqual([]);
    expect(t.engine.status.wake).toBe('armed');
  });

  it('hears the phrase, asks once, answers, and goes back to waiting', async () => {
    const t = setup();
    t.engine.listen();
    t.setWake(true);
    await t.feed(LOUD, 60);
    expect(t.engine.status.wake).toBe('command');
    t.setWake(false);
    await t.feed(LOUD, 20);
    await t.feed(QUIET, 14);
    await settle();
    expect(t.log.filter(l => l.startsWith('ask'))).toEqual(['ask wake true']);
    expect(t.log).toContain('say Done.');
    expect(t.engine.status.wake).toBe('armed');
  });

  it('ignores the phrase while another app window is talking', async () => {
    const t = setup();
    t.engine.listen();
    t.engine.muted = true;
    t.setWake(true);
    await t.feed(LOUD, 60);
    expect(t.engine.status.wake).toBe('armed');
  });

  it('keeps listening after an answer that asks something', async () => {
    const t = setup({ say: 'Delete both?', listen: true });
    t.engine.talk('talk');
    await t.feed(LOUD, 10);
    await t.feed(QUIET, 12);
    await settle();
    expect(t.engine.status.wake).toBe('command');
  });

  it('releases the microphone after a shortcut request when listening is off', async () => {
    const t = setup();
    t.engine.talk('talk');
    expect(t.engine.needsMic).toBe(true);
    t.engine.cancelTurn();
    expect(t.engine.needsMic).toBe(false);
  });

  it('drops a late answer to a cancelled request', async () => {
    const t = setup();
    t.engine.talk('talk');
    await t.feed(LOUD, 10);
    t.engine.finishTurn();
    t.engine.cancelTurn();
    await settle();
    expect(t.log.some(l => l.startsWith('say'))).toBe(false);
  });

  it('lets you talk over an answer', async () => {
    const t = setup();
    t.state.autoSpeak = false;
    t.engine.listen();
    t.engine.talk('talk');
    await t.feed(LOUD, 10);
    t.engine.finishTurn();
    await settle();
    expect(t.engine.status.wake).toBe('speaking');
    t.setWake(true);
    await t.feed(LOUD, 60);
    await settle();
    expect(t.engine.status.wake).toBe('command');
  });
});

describe('ideas', () => {
  it('splits a long idea at pauses and keeps every spoken part', async () => {
    const t = setup();
    t.engine.talk('note');
    await settle();
    for (let i = 0; i < 4; i++) { await t.feed(LOUD, 240); await t.feed(QUIET, 15); }
    await t.feed(QUIET, 40);
    await settle();
    expect(t.pieces.length).toBeGreaterThanOrEqual(4);
    const frames = t.pieces.reduce((n, p) => n + (p.length - 44) / 2560, 0);
    expect(frames).toBeGreaterThanOrEqual(960);
    expect(t.log).toContain('say Saved.');
  });

  it('continues a spoken "note this down" with what came after it', async () => {
    const t = setup({ say: 'Go on.', note: 'An app for' });
    t.engine.talk('talk');
    await t.feed(LOUD, 10);
    await t.feed(QUIET, 12);
    await settle();
    expect(t.log).toContain('note An app for');
    expect(t.engine.status.wake).toBe('note');
  });

  it('throws a note away only when asked', async () => {
    const t = setup();
    t.engine.talk('note');
    await settle();
    await t.feed(LOUD, 20);
    t.engine.cancelTurn();
    expect(t.log).toContain('drop 7');
    expect(t.pieces).toHaveLength(0);
  });
});
