/**
 * "ctrl + alt+j" becomes "Control+Alt+J". Windows would accept a bare letter as a shortcut and then
 * that letter could no longer be typed anywhere, so Ctrl, Alt, or Win is required.
 */
export function tidyHotkey(typed: string): string {
  const names: Record<string, string> = { ctrl: 'Control', control: 'Control', alt: 'Alt', shift: 'Shift', win: 'Super', super: 'Super', space: 'Space' };
  const parts = typed.split('+').map(p => p.trim().toLowerCase()).filter(Boolean);
  const key = parts.pop() ?? '';
  const held = [...new Set(parts.map(p => names[p]))];
  const plain = /^([a-z0-9]|f([1-9]|1[0-2]))$/.test(key) ? key.toUpperCase() : key === 'space' ? 'Space' : null;
  if (!plain || held.includes(undefined as never) || held.includes('Space') || !held.some(h => h !== 'Shift')) {
    throw new Error('Use Ctrl, Alt, or Win with one other key, like Ctrl+Alt+J.');
  }
  return [...held, plain].join('+');
}
