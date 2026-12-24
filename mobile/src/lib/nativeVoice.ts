import { requireOptionalNativeModule } from 'expo';
import { AppState, PermissionsAndroid, Platform, type Permission } from 'react-native';

export type WakeState =
  'off' | 'loading' | 'armed' | 'command' | 'note' | 'thinking' | 'saving' | 'speaking';

export type VoiceChoice = { id: string; label: string; selected: 'yes' | 'no' };
export type AccessKind = 'usage' | 'guard' | 'alarms' | 'battery' | 'app';
export type PhoneAccess = Record<Exclude<AccessKind, 'app'>, boolean>;

export interface VoiceStatus {
  wake: WakeState; error: string; level: number; manual: boolean;
  /** Listening for the wake phrase between requests. */
  auto: boolean;
  heard: string; answer: string;
}

interface AndroidVoice {
  status(): VoiceStatus;
  muteWake(value: boolean): void;
  saveSession(base: string, token: string): Promise<void>;
  /** False after sign-out, or once the server rejects an expired credential. */
  hasSession(): boolean;
  wantsListening(): boolean;
  listen(): Promise<void>;
  talk(mode: 'talk' | 'note'): Promise<void>;
  finishTurn(): void;
  cancelTurn(): void;
  sensitivity(): number;
  setSensitivity(value: number): void;
  disable(): void;
  forget(): void;

  start(): Promise<void>;
  finish(cancel: boolean): Promise<string | null>;
  voices(): Promise<VoiceChoice[]>;
  chooseVoice(id: string): void;
  speak(text: string): Promise<boolean>;
  stopSpeech(): void;

  leftoverNotes(): Promise<{ id: string; parts: ({ text: string } | { uri: string })[] }[]>;
  discardNote(id: string): void;

  setReminders(json: string): Promise<void>;
  setNudges(json: string): Promise<void>;
  setMailTimes(times: string[]): Promise<void>;
  doneFromAlarms(): Promise<string[]>;
  clearDone(ids: string[]): Promise<void>;

  focusState(): Promise<string>;
  usageDays(days: number): Promise<string>;
  installedApps(): Promise<{ id: string; label: string }[]>;
  setFocusRules(json: string): Promise<void>;
  startFocus(minutes: number, strict: boolean, label: string): Promise<void>;
  stopFocus(): Promise<void>;
  /** Returns a sentence to show if the phone could not do it. */
  runCommand(json: string): Promise<string | null>;

  access(): PhoneAccess;
  openAccess(kind: AccessKind): void;
}

export const nativeVoice = Platform.OS === 'android'
  ? requireOptionalNativeModule<AndroidVoice>('TabsVoice') : null;

/** Expo wraps native errors in technical text. Keep only the sentence written for people. */
export function plainError(e: unknown, fallback: string) {
  if (!(e instanceof Error)) return fallback;
  const text = e.message.split('Caused by: ').pop()!.replace(/^(?:[a-z]\w*\.)+\w+: /i, '').trim();
  return text || fallback;
}

export async function allowAudio(wake: boolean) {
  const permissions: Permission[] = [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
  if (wake && Number(Platform.Version) >= 33) permissions.push(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  for (const p of permissions) {
    if (!await PermissionsAndroid.check(p) &&
        await PermissionsAndroid.request(p) !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error(p === PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
        ? 'Allow microphone access in Android Settings to talk to Jarvis.'
        : 'Allow notifications so you can always see and stop Jarvis.');
    }
  }
  // Android may resolve the permission request before resuming the activity.
  for (let i = 0; i < 30 && AppState.currentState !== 'active'; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (AppState.currentState !== 'active') throw new Error('Return to tabs and tap the mic again.');
}
