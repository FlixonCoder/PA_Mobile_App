/**
 * Keeps the phone's own copy in step: alarms, mail check times, screen time, and unfinished notes.
 * Every step stands alone, so one failure never blocks the rest.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { apiBaseUrl } from '@/api/backend';
import { createNote } from '@/api/queries/notes';
import { supabase } from '@/api/supabase';
import { startVoiceSession, transcribeRecording } from '@/api/voice';
import { desktop, nativeVoice } from '@/lib/nativeVoice';

export const DEFAULT_MAIL_TIMES = ['08:00', '13:00', '19:00'];
const SESSION_KEY = 'tabs.voice_session_at';
const NUDGE_KEY = 'tabs.water_nudges';
const RENEW_AFTER = 7 * 86400_000;

let pushToken: string | null = null;
export const setPushToken = (token: string | null) => { pushToken = token; };

interface ReminderRow {
  id: string; target_type: 'task' | 'event'; target_id: string; fire_at: string; title: string;
}

export function toAlarms(rows: ReminderRow[]) {
  return rows.map(r => ({
    id: r.id, type: r.target_type, target: r.target_id, at: Date.parse(r.fire_at), title: r.title,
  })).filter(r => Number.isFinite(r.at));
}

/** Reminders to drink water, every two hours in the day, for today and tomorrow. */
export function waterNudges(now: Date) {
  const out = [];
  for (const day of [0, 1]) {
    for (let hour = 10; hour <= 20; hour += 2) {
      const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour).getTime();
      if (at > now.getTime()) {
        out.push({ id: `water-${at}`, type: 'nudge', target: 'water', at, title: 'Time for a glass of water' });
      }
    }
  }
  return out;
}

export async function syncReminders() {
  if (!nativeVoice) return;
  const { data, error } = await supabase.rpc('sync_phone_reminders', { p_token: pushToken });
  if (error) throw error;
  await nativeVoice.setReminders(JSON.stringify(toAlarms((data ?? []) as ReminderRow[])));
}

export async function wantsWaterNudges() {
  return (await AsyncStorage.getItem(NUDGE_KEY)) === 'on';
}

export async function setWaterNudges(on: boolean) {
  await AsyncStorage.setItem(NUDGE_KEY, on ? 'on' : 'off');
  await nativeVoice?.setNudges(JSON.stringify(on ? waterNudges(new Date()) : []));
}

/** Save the voice credential on the phone, reusing a recent one unless `force` is set. */
export async function ensureVoiceSession(force = false) {
  if (!nativeVoice) return;
  const saved = Number(await AsyncStorage.getItem(SESSION_KEY));
  if (!force && nativeVoice.hasSession() && Date.now() - saved < RENEW_AFTER) return;
  await nativeVoice.saveSession(apiBaseUrl, await startVoiceSession());
  await AsyncStorage.setItem(SESSION_KEY, String(Date.now()));
}

export async function forgetPhone() {
  nativeVoice?.disable();
  nativeVoice?.forget();
  await AsyncStorage.multiRemove([SESSION_KEY, NUDGE_KEY]).catch(() => {});
}

async function flushDone() {
  const ids = await nativeVoice!.doneFromAlarms();
  if (!ids.length) return;
  const { error } = await supabase.from('tasks')
    .update({ status: 'done', completed_at: new Date().toISOString() })
    .in('id', ids).neq('status', 'done');
  if (!error) await nativeVoice!.clearDone(ids);
}

async function uploadUsage(userId: string) {
  const days = JSON.parse(await nativeVoice!.usageDays(7)) as Record<string, unknown>[];
  if (!days.length) return;
  const { error } = await supabase.from('usage_days')
    // Phone and computer share a row per day. Each writes only its own columns.
    .upsert(days.map(d => (desktop ? { user_id: userId, day: d.day, desktop: d } : { ...d, user_id: userId })), { onConflict: 'user_id,day' });
  if (error) throw error;
}

/** Finish ideas that were spoken while the connection was down. */
export async function finishLeftoverNotes(): Promise<number> {
  let saved = 0;
  for (const note of await nativeVoice?.leftoverNotes() ?? []) {
    const text: string[] = [];
    const signal = new AbortController().signal;
    for (const part of note.parts) {
      if ('text' in part) text.push(part.text);
      else {
        try { text.push(await transcribeRecording(part.uri, signal)); }
        catch (e) {
          // A piece with no words is fine to skip. Anything else must be retried later.
          if (!(e instanceof Error && /hear you/.test(e.message))) throw e;
        }
      }
    }
    const full = text.join(' ').trim();
    if (full.length >= 2) { await createNote(full); saved++; }
    nativeVoice!.discardNote(note.id);
  }
  return saved;
}

let running: Promise<number> | null = null;

/** Run on sign-in and whenever the app comes to the front. Returns how many notes were recovered. */
export function syncPhone(userId: string, mailTimes?: string[]): Promise<number> {
  if (!nativeVoice) return Promise.resolve(0);
  running ??= (async () => {
    let notes = 0;
    await flushDone().catch(() => {});
    await syncReminders().catch(() => {});
    if (mailTimes) await nativeVoice.setMailTimes(mailTimes).catch(() => {});
    if (await wantsWaterNudges()) await setWaterNudges(true).catch(() => {});
    await uploadUsage(userId).catch(() => {});
    await ensureVoiceSession().catch(() => {});
    await finishLeftoverNotes().then(n => { notes = n; }).catch(() => {});
    return notes;
  })().finally(() => { running = null; });
  return running;
}
