/**
 * Saves a long spoken idea in pieces. Each piece is on disk before it is uploaded and only then
 * replaced by its text, so a lost connection or a crash never loses what was said.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ServerReply } from '../shared/types.ts';

type Post = (path: string, type: string, body: Uint8Array | string) => Promise<ServerReply>;
export type NotePart = { text: string } | { uri: string };

export class NoteKeeper {
  private open = new Map<string, { count: number; failed: boolean; work: Promise<void> }>();
  constructor(private root: string, private post: Post, private wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))) {}

  start(seed: string): string {
    let id = Date.now();
    while (this.open.has(String(id))) id++;
    mkdirSync(join(this.root, String(id)), { recursive: true });
    this.open.set(String(id), { count: 0, failed: false, work: Promise.resolve() });
    if (seed.trim()) writeFileSync(join(this.root, String(id), this.name(String(id), 'txt')), seed);
    return String(id);
  }

  private name(id: string, type: string) { return String(this.open.get(id)!.count++).padStart(4, '0') + '.' + type; }

  add(id: string, wav: Uint8Array) {
    const note = this.open.get(id);
    if (!note) return;
    const file = join(this.root, id, this.name(id, 'wav'));
    writeFileSync(file, wav);
    note.work = note.work.then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const reply = await this.post('/v1/voice/transcribe', 'audio/wav', readFileSync(file));
        if (reply.code === 200 || reply.code === 422) { // 422 is a piece with no words in it.
          const text = String(reply.body.text ?? '').trim();
          if (text) writeFileSync(file.replace(/wav$/, 'txt'), text);
          rmSync(file);
          return;
        }
        if (reply.code === 401) break;
        await this.wait(3000 * (attempt + 1));
      }
      note.failed = true;
    }).catch(() => { note.failed = true; });
  }

  /** Returns what to say. */
  async end(id: string): Promise<string> {
    const note = this.open.get(id);
    if (!note) return '';
    await note.work;
    const kept = 'I’ve kept your idea on this computer. I’ll finish saving it when I can reach the server.';
    try {
      if (note.failed) return kept;
      const text = this.files(id).map(f => readFileSync(f, 'utf8').trim()).join(' ').trim();
      if (text.length < 2) { this.drop(id); return 'I didn’t catch anything to save.'; }
      const reply = await this.post('/v1/voice/note', 'application/json', JSON.stringify({ text }));
      if (reply.code !== 200) return kept;
      this.drop(id);
      return String(reply.body.answer ?? 'Saved.');
    } finally { this.open.delete(id); }
  }

  drop(id: string) {
    this.open.delete(id);
    if (/^\d+$/.test(id)) rmSync(join(this.root, id), { recursive: true, force: true });
  }

  private files(id: string) {
    return readdirSync(join(this.root, id)).sort().map(f => join(this.root, id, f));
  }

  /** Unfinished notes for the app to upload once it is signed in and online. */
  leftovers(): { id: string; parts: NotePart[] }[] {
    let ids: string[] = [];
    try { ids = readdirSync(this.root); } catch { return []; }
    return ids.filter(id => /^\d+$/.test(id) && !this.open.has(id)).map(id => ({
      id,
      parts: this.files(id).map(f => f.endsWith('.txt')
        ? { text: readFileSync(f, 'utf8') }
        : { uri: 'data:audio/wav;base64,' + readFileSync(f).toString('base64') }),
    }));
  }

  clear() { rmSync(this.root, { recursive: true, force: true }); }
}
