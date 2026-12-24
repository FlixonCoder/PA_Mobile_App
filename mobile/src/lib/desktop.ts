import { Platform } from 'react-native';

import type { AndroidVoice } from '@/lib/nativeVoice';

/** Extra functions that only the Windows app has. Its side of this is desktop/src/preload/app.ts. */
export interface DesktopExtras {
  settings(): Promise<{ startWithWindows: boolean; ringReminders: boolean; hotkey: string }>;
  changeSettings(patch: { startWithWindows?: boolean; ringReminders?: boolean; hotkey?: string }): Promise<void>;
  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string | null): Promise<void>;
  onChanged(run: () => void): () => void;
  onOpen(run: (path: string) => void): () => void;
}

export const desktop = Platform.OS === 'web'
  ? (globalThis as { tabsDesktop?: AndroidVoice & DesktopExtras }).tabsDesktop ?? null : null;
