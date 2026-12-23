import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { apiBaseUrl } from '@/api/backend';
import { supabase } from '@/api/supabase';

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
      'Content-Type': web ? 'audio/webm' : uri.endsWith('.wav') ? 'audio/wav' : 'audio/mp4',
    },
    signal, body,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.text) {
    throw new Error(result?.error?.message || 'Voice is unavailable. Try typing instead.');
  }
  return result.text;
}
