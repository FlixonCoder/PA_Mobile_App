import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { apiBaseUrl } from '@/api/backend';
import { supabase } from '@/api/supabase';
import { desktop } from '@/lib/desktop';

/** Give the phone's voice service its own limited credential. It lasts 30 days and renews here. */
export async function startVoiceSession(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in again to talk to Jarvis.');
  if (!apiBaseUrl.startsWith('https://') && !desktop) throw new Error('Connect a secure backend first.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 65000);
  try {
    const response = await fetch(apiBaseUrl + '/v1/chat/voice-session', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + data.session.access_token },
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.token !== 'string' || !result.token) {
      throw new Error('Could not connect to Jarvis. Check your connection and try again.');
    }
    return result.token;
  } finally { clearTimeout(timeout); }
}

export function discardRecording(uri: string) {
  if (Platform.OS === 'web') URL.revokeObjectURL(uri);
  else {
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch {
      // The OS can evict temporary recordings at any time.
    }
  }
}

export async function transcribeRecording(uri: string, signal: AbortSignal): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in again to use voice.');
  const web = Platform.OS === 'web';
  const body = web ? await (await fetch(uri)).arrayBuffer() : await new File(uri).arrayBuffer();
  const response = await fetch(apiBaseUrl + '/v1/chat/transcribe', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + data.session.access_token,
      'Content-Type': uri.startsWith('data:audio/wav') ? 'audio/wav' : web ? 'audio/webm' : uri.endsWith('.wav') ? 'audio/wav' : 'audio/mp4',
    },
    signal, body,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.text) {
    throw new Error(result?.error?.message || 'Voice is unavailable. Try typing instead.');
  }
  return result.text;
}
