/** Small settings file plus secrets encrypted with the Windows account key (DPAPI). */
import { app, safeStorage } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { DEFAULT_SETTINGS, type Settings } from '../shared/types.ts';

export class JsonFile<T extends object> {
  private data: T;
  constructor(private path: string, private blank: T) {
    try { this.data = { ...blank, ...JSON.parse(readFileSync(path, 'utf8')) as Partial<T> }; } catch { this.data = { ...blank }; }
  }
  get all(): Readonly<T> { return this.data; }
  set(patch: Partial<T>) {
    this.data = { ...this.data, ...patch };
    mkdirSync(dirname(this.path), { recursive: true });
    // Write beside the file, then swap, so a crash can't leave half a file.
    writeFileSync(this.path + '.tmp', JSON.stringify(this.data));
    renameSync(this.path + '.tmp', this.path);
  }
  /** Replace everything, including keys that `next` leaves out. */
  replace(next: T) { this.data = next; this.set({}); }
  clear() { this.replace({ ...this.blank }); }
}

export const dataPath = (...parts: string[]) => join(app.getPath('userData'), ...parts);

export const settings = new JsonFile<Settings>(dataPath('settings.json'), DEFAULT_SETTINGS);
const secrets = new JsonFile<Record<string, string>>(dataPath('secrets.json'), {});

export function setSecret(key: string, value: string | null) {
  const next = { ...secrets.all };
  if (value === null) delete next[key];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable.');
    next[key] = safeStorage.encryptString(value).toString('base64');
  }
  secrets.replace(next);
}

export function getSecret(key: string): string | null {
  const saved = secrets.all[key];
  if (!saved) return null;
  try { return safeStorage.decryptString(Buffer.from(saved, 'base64')); } catch { return null; }
}
