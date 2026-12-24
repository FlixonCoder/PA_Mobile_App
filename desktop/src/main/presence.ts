/** Is Windows locked, and is anyone here? Unknown counts as locked. */
import { powerMonitor } from 'electron';

let locked: boolean | null = null;

export function watchPresence(changed: (locked: boolean) => void) {
  powerMonitor.on('lock-screen', () => { locked = true; changed(true); });
  powerMonitor.on('unlock-screen', () => { locked = false; changed(false); });
}

export function isLocked(): boolean {
  const now = powerMonitor.getSystemIdleState(60);
  if (now === 'locked') return true;
  if (now === 'unknown') return locked ?? true;
  return locked ?? false;
}

export const idleSeconds = () => powerMonitor.getSystemIdleTime();
