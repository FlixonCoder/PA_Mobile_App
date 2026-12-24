/** Spoken replies from the voices installed in Windows. They work offline. */
let chosen = '';
export const choose = (id: string) => { chosen = id; };

async function installed(): Promise<SpeechSynthesisVoice[]> {
  for (let i = 0; i < 20 && !speechSynthesis.getVoices().length; i++) await new Promise(r => setTimeout(r, 100));
  const rank = (v: SpeechSynthesisVoice) => (/george|ryan|daniel/i.test(v.name) ? 0 : /GB/.test(v.lang) ? 1 : /IN/.test(v.lang) ? 2 : 3);
  return speechSynthesis.getVoices().filter(v => v.lang.startsWith('en') && v.localService).sort((a, b) => rank(a) - rank(b));
}

export async function voices() {
  const all = await installed();
  const current = all.find(v => v.voiceURI === chosen) ?? all[0];
  return all.map(v => ({ id: v.voiceURI, label: v.name.replace(/^Microsoft | - .*$/g, '') + (v.lang.slice(3) ? ` · ${v.lang.slice(3)}` : ''), selected: v === current ? 'yes' : 'no' }));
}

/** Resolves when finished or stopped. False means it could not be spoken at all. */
export async function say(text: string): Promise<boolean> {
  const all = await installed();
  if (!all.length) return false;
  speechSynthesis.cancel();
  return new Promise(done => {
    const words = new SpeechSynthesisUtterance(text);
    words.voice = all.find(v => v.voiceURI === chosen) ?? all[0];
    words.lang = words.voice.lang;
    words.rate = 1.05;
    // Some voices never report the end, so don't wait on them forever.
    const timer = setTimeout(() => { speechSynthesis.cancel(); done(true); }, 10_000 + text.length * 120);
    const end = (ok: boolean) => { clearTimeout(timer); done(ok); };
    words.onend = () => end(true);
    words.onerror = e => end(e.error === 'canceled' || e.error === 'interrupted');
    speechSynthesis.speak(words);
  });
}

export const hush = () => speechSynthesis.cancel();
