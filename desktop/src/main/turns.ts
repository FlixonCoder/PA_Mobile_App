/** Carries out what the backend decided after one spoken request. */
import type { Reminder, ServerReply, Turn } from '../shared/types.ts';

export interface TurnTools { reminders(list: Reminder[]): void; command(c: Record<string, unknown>): string | null; expired(): void }

export function readTurn(reply: ServerReply, viaWake: boolean, tools: TurnTools, sure = true): Turn {
  const { code, body } = reply;
  const heard = String(body.heard ?? '');
  const say = (text: string, listen = false): Turn => ({ say: text, listen, heard });
  // Nobody may have called, so a problem isn't worth saying aloud.
  if (!sure && code !== 200) return say('');
  if (code === 200) {
    if (body.sleep === true) return { ...say(''), sleep: true };
    if (Array.isArray(body.reminders)) tools.reminders(body.reminders as Reminder[]);
    let text = String(body.answer ?? '');
    for (const c of Array.isArray(body.commands) ? body.commands as Record<string, unknown>[] : []) {
      text = tools.command(c) ?? text;
    }
    if (body.mode === 'note') return { ...say(text), note: String(body.text ?? '') };
    return say(text, body.listen === true);
  }
  if (code === 401) { tools.expired(); return { ...say('Your voice session has expired. Open Jarvis once to turn me back on.'), expired: true }; }
  if (code === 422) return viaWake ? say('Sorry, I missed that.', true) : say('');
  if (code === 429) return say('I’m being asked too much at once. Give me a minute.');
  if (code === 0) return say('I can’t reach the server. Check your connection.');
  return say('Something went wrong on my side. Please try again.');
}
