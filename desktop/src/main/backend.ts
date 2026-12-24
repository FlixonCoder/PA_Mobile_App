/**
 * Calls to the same backend the phone uses. The voice credential stays in this process: no
 * window ever sees it.
 */
import { app, net } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ServerReply } from '../shared/types.ts';
import { getSecret, setSecret } from './store.ts';

const config = JSON.parse(readFileSync(join(app.getAppPath(), 'build/config.json'), 'utf8')) as { apiBase: string };
export const apiBase = config.apiBase;

export const hasSession = () => getSecret('voice') !== null;
export const saveSession = (token: string) => setSecret('voice', token);
export const clearSession = () => setSecret('voice', null);

export async function post(path: string, type: string, body: Uint8Array | string, state?: object): Promise<ServerReply> {
  const token = getSecret('voice');
  if (!token) return { code: 401, body: {} };
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': type };
  if (state) headers['X-Tabs-State'] = Buffer.from(JSON.stringify(state)).toString('base64');
  try {
    const reply = await net.fetch(apiBase + path, {
      method: 'POST', headers, body: typeof body === 'string' ? body : Buffer.from(body), redirect: 'error',
      signal: AbortSignal.timeout(80_000), // A sleeping free server takes about a minute to wake.
    });
    const json = reply.ok ? await reply.json() as Record<string, unknown> : {};
    return { code: reply.status, body: json };
  } catch { return { code: 0, body: {} }; }
}

export const postJson = (path: string, body: object) => post(path, 'application/json', JSON.stringify(body));
