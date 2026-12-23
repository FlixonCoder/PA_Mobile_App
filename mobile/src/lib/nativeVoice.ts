import { requireOptionalNativeModule } from 'expo';
import { AppState, PermissionsAndroid, Platform, type Permission } from 'react-native';

export type WakeState = 'off' | 'loading' | 'armed' | 'command' | 'ready' | 'thinking' | 'speaking';

export type VoiceChoice = { id: string; label: string; selected: 'yes' | 'no' };

interface AndroidVoice {
  status(): { wake: WakeState; error: string; level: number; manual: boolean; auto: boolean };
  enable(base: string, token: string): Promise<void>;
  voices(): Promise<VoiceChoice[]>;
  chooseVoice(id: string): void;
  disable(): void;
  muteWake(value: boolean): void;
  start(): Promise<void>;
  finish(wake: boolean, cancel: boolean): Promise<string | null>;
  speak(text: string): Promise<boolean>;
  stopSpeech(): void;
}

export const nativeVoice = Platform.OS === 'android'
  ? requireOptionalNativeModule<AndroidVoice>('TabsVoice') : null;

export async function allowAudio(wake: boolean) {
  const permissions: Permission[] = [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
  if (wake && Number(Platform.Version) >= 33) permissions.push(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  for (const p of permissions) {
    if (!await PermissionsAndroid.check(p) &&
        await PermissionsAndroid.request(p) !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error(p === PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
        ? 'Allow microphone access in Android Settings to record.'
        : 'Allow notifications so you can see and stop Hey Tabs.');
    }
  }
  // Android may resolve the permission request before resuming the activity.
  for (let i = 0; i < 30 && AppState.currentState !== 'active'; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (AppState.currentState !== 'active') throw new Error('Return to Tabs and tap the mic again.');
}
