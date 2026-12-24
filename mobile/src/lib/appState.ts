import Constants from 'expo-constants';
import { PermissionsAndroid, Platform } from 'react-native';

import { readFocus } from '@/lib/focus';
import { desktop, nativeVoice } from '@/lib/nativeVoice';

/** What only this device knows. Sent with each message so Jarvis can answer about it. */
export interface AppInfo {
  device: 'phone' | 'computer' | 'web';
  version?: string;
  microphone?: boolean; notifications?: boolean; listening?: boolean;
  usage_access?: boolean; focus_guard?: boolean;
  focus?: string; screen_min?: number;
}

export async function microphoneAllowed(): Promise<boolean | undefined> {
  if (Platform.OS !== 'android') return undefined;
  return PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO).catch(() => undefined);
}

export function describeFocus(session: { until: number; strict: boolean; label: string } | null, now = Date.now()) {
  if (!session || session.until <= now) return undefined;
  const left = Math.ceil((session.until - now) / 60_000);
  return `${session.label.slice(0, 40)}, ${left} min left${session.strict ? ', strict' : ''}`;
}

export async function readAppInfo(): Promise<AppInfo> {
  const info: AppInfo = {
    device: desktop ? 'computer' : Platform.OS === 'android' ? 'phone' : 'web',
    version: Constants.expoConfig?.version,
    microphone: await microphoneAllowed(),
  };
  if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    info.notifications = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
  }
  if (!nativeVoice) return info;
  try {
    const access = nativeVoice.access();
    Object.assign(info, { listening: nativeVoice.status().auto, usage_access: access.usage, focus_guard: access.guard });
    const { session, today } = readFocus(await nativeVoice.focusState());
    info.focus = describeFocus(session);
    if (today) info.screen_min = Math.min(1440, Math.round(today.screen_min));
  } catch { /* The message matters more than the extra detail. */ }
  return info;
}
