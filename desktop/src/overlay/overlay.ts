import type { Card, OverlayView, VoiceState } from '../shared/types.ts';

declare const desk: { send(name: string, ...args: unknown[]): void; onView(run: (view: OverlayView) => void): void };

const stack = document.getElementById('stack')!;
const TITLE: Partial<Record<VoiceState, string>> = {
  command: 'Listening', note: 'Go on, I’m writing it down', thinking: 'Thinking', saving: 'Saving your idea', speaking: 'Jarvis',
};

/** Text always goes in as text, so nothing from mail or the server can become markup. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(label: string, run: () => void, main = false) {
  const node = el('button', label, main ? 'main' : '');
  node.onclick = run;
  return node;
}
function row(...buttons: HTMLElement[]) { const r = el('div', '', 'row'); r.append(...buttons); return r; }

const voice = el('article');
const bars = el('div', '', 'bars');
bars.append(...[0.45, 0.75, 1, 0.75, 0.45].map((size, i) => {
  const bar = el('i');
  bar.style.background = ['#72D2FF', '#87C3FF', '#9CB5FF', '#B1A7FF', '#C698FF'][i];
  bar.style.setProperty('--size', String(size));
  bar.style.setProperty('--n', String(i));
  return bar;
}));
const words = el('div');
const top = el('div', '', 'top');
top.append(bars, words);
const actions = row();
voice.append(top, actions);
let drawn = '';

function drawVoice(view: OverlayView) {
  const { wake, level, heard, answer } = view.voice;
  bars.style.setProperty('--level', String(Math.min(1, Math.sqrt(level / 2500))));
  bars.classList.toggle('think', wake === 'thinking' || wake === 'saving' || wake === 'speaking');
  const key = [wake, heard, answer].join('|');
  if (key === drawn) return;
  drawn = key;
  words.replaceChildren(el('h2', TITLE[wake] ?? 'Jarvis'));
  if (wake === 'command') words.append(el('p', 'Just pause when you’re finished, or say “go to sleep”.'));
  if (wake === 'note') words.append(el('p', 'Take your time. Pause for four seconds to save.'));
  if (wake === 'speaking') { if (heard) words.append(el('p', `“${heard}”`)); words.append(el('p', answer, 'answer')); }
  const mic = wake === 'command' || wake === 'note';
  actions.replaceChildren(
    ...(mic || wake === 'speaking' ? [button(mic ? 'Done' : 'Reply now', () => desk.send('finish'), true)] : []),
    ...(wake === 'saving' ? [] : [button(wake === 'note' ? 'Discard' : 'Close', () => desk.send('cancel'))]));
}

const made = new Map<string, { node: HTMLElement; stop?: () => void }>();

function draw(card: Card): { node: HTMLElement; stop?: () => void } {
  const node = el('article'), { key } = card;
  const add = (title: string, body: string, ...buttons: HTMLElement[]) => { node.append(el('h2', title), el('p', body), row(...buttons)); };
  const close = (label = 'Dismiss') => button(label, () => desk.send('dismiss', key));
  if (card.kind === 'reminder') {
    const { type, title, at } = card.reminder;
    const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const open = button('Open', () => desk.send('openCard', key), type !== 'task');
    const snooze = button('10 more minutes', () => desk.send('snooze', key));
    if (type === 'nudge') add(title, 'Log it in one click.', open, close());
    else if (type === 'task') add(title, `Reminder for ${time}`, button('Done', () => desk.send('done', key), true), snooze, close());
    else add(title, `Coming up · ${time}`, open, snooze, close());
  } else if (card.kind === 'mail') add(`Needs you now: ${card.mail.title}`, card.mail.body, button('Open mail', () => desk.send('openCard', key), true), close());
  else if (card.kind === 'info') {
    if (card.offerListen) add(card.title, card.body, button('Turn on “Hey Jarvis”', () => desk.send('listen'), true), close('Not now'));
    else add(card.title, card.body, close('Got it'));
  }
  else {
    const buttons = [button('Back to work', () => desk.send('dismiss', key), true)];
    let stop: (() => void) | undefined;
    if (card.canExtend) {
      // More time is possible, but only after a pause between the impulse and the app.
      let left = 10;
      const more = button(`5 more minutes (${left})`, () => desk.send('extend', key));
      more.disabled = true;
      const timer = setInterval(() => {
        more.textContent = --left > 0 ? `5 more minutes (${left})` : '5 more minutes';
        if (left <= 0) { more.disabled = false; clearInterval(timer); }
      }, 1000);
      stop = () => clearInterval(timer);
      buttons.push(more);
    }
    add(`${card.label} can wait`, `${card.reason}.${card.id.startsWith('site:') ? ' Close that tab to use your browser.' : ''}`, ...buttons);
    return { node, stop };
  }
  return { node };
}

desk.onView(view => {
  for (const [key, old] of made) if (!view.cards.some(c => c.key + JSON.stringify(c) === key)) { old.stop?.(); made.delete(key); }
  const nodes = view.cards.map(card => {
    const key = card.key + JSON.stringify(card);
    if (!made.has(key)) made.set(key, draw(card));
    return made.get(key)!.node;
  });
  if (view.showVoice) { drawVoice(view); nodes.push(voice); } else drawn = '';
  if (nodes.length !== stack.children.length || nodes.some((n, i) => n !== stack.children[i])) stack.replaceChildren(...nodes);
});
new ResizeObserver(() => { if (stack.children.length) desk.send('size', stack.offsetHeight); }).observe(stack);
