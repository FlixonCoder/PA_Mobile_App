/**
 * Three mail checks a day. An alert counts as shown only when someone is at the computer, so an
 * urgent message is never used up on an empty room. Until then your phone can still show it.
 */
import type { MailAlert, ServerReply } from '../shared/types.ts';

export interface MailFile { times: string[]; last: string }

const DELAY = 10; // Minutes after the phone's check, so the two don't read the inbox at once.
export const RETRY_MS = 15 * 60_000; // After a failed check. Asking again at once only adds to the trouble.

/** The check that should have happened by now and hasn't, as "2026-12-24 13:00". */
export function dueCheck(times: string[], last: string, now: Date): string | null {
  const pad = (n: number) => String(n).padStart(2, '0');
  const minute = now.getHours() * 60 + now.getMinutes();
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const passed = times.filter(t => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m + DELAY <= minute;
  }).sort();
  if (!passed.length) return null;
  const slot = `${day} ${passed.at(-1)}`;
  return slot > last ? slot : null;
}

/** True when the inbox was read. On false, ask again after RETRY_MS. */
export async function checkMail(
  post: (path: string, body: object) => Promise<ServerReply>, show: (mail: MailAlert) => void,
): Promise<boolean> {
  const reply = await post('/v1/voice/mail-check', {});
  if (reply.code !== 200) return false;
  const alerts = (reply.body.alerts ?? []) as MailAlert[];
  alerts.forEach(show);
  if (alerts.length) await post('/v1/voice/mail-seen', { ids: alerts.map(a => a.id) });
  return reply.body.status !== 'error';
}
