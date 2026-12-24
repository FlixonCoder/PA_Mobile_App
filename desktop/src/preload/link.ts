import { ipcRenderer } from 'electron';

/** Errors cross as text, so a window shows the sentence and not Electron's wrapper around it. */
export async function call<T>(name: string, ...args: unknown[]): Promise<T> {
  const reply = await ipcRenderer.invoke('call', name, ...args) as { value: T } | { error: string };
  if ('error' in reply) throw new Error(reply.error);
  return reply.value;
}
export const send = (name: string, ...args: unknown[]) => { void call(name, ...args).catch(() => {}); };
export const now = <T>(name: string) => ipcRenderer.sendSync('now', name) as T;
export const on = <T extends unknown[]>(channel: string, run: (...args: T) => void) =>
  ipcRenderer.on(channel, (_e, ...args) => run(...args as T));
