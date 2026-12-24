/** Gives the app screens the same functions the Android module provides (mobile/src/lib/nativeVoice.ts). */
import { contextBridge } from 'electron';

import { IDLE, type VoiceStatus } from '../shared/types.ts';
import { call, now, on, send } from './link.ts';

let status: VoiceStatus = now('status') ?? IDLE;
on<[VoiceStatus]>('status', next => { status = next; });
const listeners = { changed: new Set<() => void>(), open: new Set<(path: string) => void>() };
on('changed', () => listeners.changed.forEach(f => f()));
on<[string]>('open', path => listeners.open.forEach(f => f(path)));

const later = (name: string) => (...args: unknown[]) => call(name, ...args);
const fire = (name: string) => (...args: unknown[]) => send(name, ...args);
const from = (names: string[], make: (name: string) => (...args: unknown[]) => unknown) =>
  Object.fromEntries(names.map(n => [n, make(n)]));

contextBridge.exposeInMainWorld('tabsDesktop', {
  status: () => { const s = status; if (s.error) status = { ...s, error: '' }; return s; },
  hasSession: () => now('hasSession'), wantsListening: () => now('wantsListening'), sensitivity: () => now('sensitivity'),
  access: () => ({ usage: true, guard: true, alarms: true, battery: true }), openAccess: () => {},
  ...from(['muteWake', 'finishTurn', 'cancelTurn', 'setSensitivity', 'disable', 'forget', 'chooseVoice', 'stopSpeech', 'discardNote'], fire),
  ...from(['saveSession', 'listen', 'talk', 'start', 'finish', 'voices', 'speak', 'leftoverNotes', 'setReminders', 'setNudges',
    'setMailTimes', 'doneFromAlarms', 'clearDone', 'focusState', 'usageDays', 'installedApps', 'setFocusRules', 'startFocus',
    'stopFocus', 'runCommand', 'settings', 'changeSettings', 'secureGet', 'secureSet'], later),
  onChanged: (run: () => void) => { listeners.changed.add(run); return () => { listeners.changed.delete(run); }; },
  onOpen: (run: (path: string) => void) => { listeners.open.add(run); return () => { listeners.open.delete(run); }; },
});
