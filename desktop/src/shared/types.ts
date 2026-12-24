/** Contracts between the background process, the voice window, the pop-up, and the app screens. */

export type VoiceState =
  'off' | 'loading' | 'armed' | 'command' | 'note' | 'thinking' | 'saving' | 'speaking';

export interface VoiceStatus {
  wake: VoiceState; error: string; level: number; manual: boolean;
  /** Listening for the wake phrase between requests. */
  auto: boolean;
  heard: string; answer: string;
}

export const IDLE: VoiceStatus = {
  wake: 'off', error: '', level: 0, manual: false, auto: false, heard: '', answer: '',
};

export interface ServerReply {
  /** HTTP status. 0 means the server could not be reached. */
  code: number;
  body: Record<string, unknown>;
}

/** What the voice window should do once the background process has handled a reply. */
export interface Turn { say: string; listen: boolean; note?: string; expired?: boolean; sleep?: boolean; heard: string }

export interface Reminder { id: string; type: 'task' | 'event' | 'nudge'; target: string; at: number; title: string }
export interface MailAlert { id: string; title: string; body: string }

/** One card in the pop-up. */
export type Card =
  | { kind: 'reminder'; key: string; reminder: Reminder }
  | { kind: 'mail'; key: string; mail: MailAlert }
  | { kind: 'block'; key: string; id: string; label: string; reason: string; canExtend: boolean }
  | { kind: 'info'; key: string; title: string; body: string; offerListen?: boolean };

export interface OverlayView { voice: VoiceStatus; showVoice: boolean; cards: Card[]; hotkey: string }

export interface Settings {
  listen: boolean;
  sensitivity: 0 | 1 | 2;
  voice: string;
  startWithWindows: boolean;
  ringReminders: boolean;
  hotkey: string;
}

export const DEFAULT_SETTINGS: Settings = {
  listen: false, sensitivity: 1, voice: '', startWithWindows: true, ringReminders: true, hotkey: 'Control+Alt+J',
};
