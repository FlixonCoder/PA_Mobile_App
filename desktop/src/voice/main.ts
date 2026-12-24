/** The hidden window that listens and speaks. It holds the microphone only while it is needed. */
import * as ort from 'onnxruntime-web/wasm';

import type { Settings, Turn, VoiceStatus } from '../shared/types.ts';
import { Engine, type Ears } from './engine.ts';
import { loadNets } from './nets.ts';
import { choose, hush, say, voices } from './speech.ts';

declare const desk: {
  call<T>(name: string, ...args: unknown[]): Promise<T>;
  onDo(run: (id: number, op: string, arg: unknown) => void): void;
};

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = 'app://voice/ort/';
let nets: Ears | null = null;
/** Models load on first use, so an idle Jarvis with listening off costs nothing. */
const ears: Ears = {
  mel: x => nets!.mel(x), embed: x => nets!.embed(x), score: x => nets!.score(x),
  speech: x => nets!.speech(x), resetSpeech: () => nets?.resetSpeech(),
};
let loading: Promise<void> | null = null;
const loadModels = () => loading ??= loadNets(ort, async name => new Uint8Array(await (await fetch(`/models/${name}.onnx`)).arrayBuffer()))
  .then(n => { nets = n; }).catch(e => { loading = null; throw e; });

let sent: VoiceStatus | null = null;
const engine = new Engine(ears, {
  ask: (wav, viaWake, sure) => desk.call<Turn>('ask', wav, viaWake, sure).catch(() => ({ say: sure ? 'Something went wrong on my side. Please try again.' : '', listen: false, heard: '' })),
  say, hush, beep: () => beep(660, 880), goodnight: () => beep(660, 440),
  noteStart: seed => desk.call('noteStart', seed), notePiece: (id, wav) => { void desk.call('notePiece', id, wav); },
  noteEnd: id => desk.call('noteEnd', id), noteDrop: id => { void desk.call('noteDrop', id); },
  changed: status => {
    // Level changes twelve times a second. Send it only when it moves enough to see.
    if (sent && sent.wake === status.wake && sent.auto === status.auto && sent.manual === status.manual && sent.error === status.error
      && sent.heard === status.heard && sent.answer === status.answer && Math.abs(sent.level - status.level) < 40) return;
    sent = status;
    void desk.call('status', status);
    void microphone();
  },
});

// ---- Microphone.
let mic: { stop(): void } | null = null;
let opening = false;
let queue: Int16Array[] = [];
let busy = false;

async function drain() {
  if (busy) return;
  busy = true;
  try { while (queue.length) await engine.feed(queue.shift()!); }
  catch { queue = []; engine.fail('Voice detection stopped working. Turn listening off and on.'); }
  finally { busy = false; }
}

async function microphone(reopen = false) {
  if (reopen && mic) { mic.stop(); mic = null; }
  if (!engine.needsMic) { mic?.stop(); mic = null; queue = []; return; }
  if (mic || opening) return;
  opening = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    const audio = new AudioContext({ sampleRate: 16000 });
    await audio.audioWorklet.addModule('mic.js');
    const node = new AudioWorkletNode(audio, 'frames', { numberOfOutputs: 0 });
    node.port.onmessage = e => {
      queue.push(e.data as Int16Array);
      if (queue.length > 60) queue.splice(0, queue.length - 60); // Five seconds behind means the PC is overloaded.
      void drain();
    };
    audio.createMediaStreamSource(stream).connect(node);
    const track = stream.getAudioTracks()[0];
    mic = { stop: () => { track.onended = null; track.stop(); void audio.close(); } };
    track.onended = () => void microphone(true); // Unplugged headset: move to the default microphone.
  } catch (e) {
    const denied = e instanceof DOMException && e.name === 'NotAllowedError';
    engine.fail(denied ? 'Windows is blocking the microphone. Allow desktop apps in Settings, Privacy, Microphone.' : 'No microphone found. Plug one in and try again.');
  } finally { opening = false; }
  if (!engine.needsMic) { mic?.stop(); mic = null; }
}
navigator.mediaDevices.addEventListener('devicechange', () => { if (mic) void microphone(true); });

let speaker: AudioContext | null = null;
/** Two quick notes: rising when Jarvis starts listening, falling when it goes back to sleep. */
function beep(first: number, second: number) {
  speaker ??= new AudioContext();
  const tone = speaker.createOscillator(), volume = speaker.createGain(), t = speaker.currentTime;
  tone.frequency.setValueAtTime(first, t);
  tone.frequency.setValueAtTime(second, t + 0.06);
  volume.gain.setValueAtTime(0.0001, t);
  volume.gain.exponentialRampToValueAtTime(0.09, t + 0.015);
  volume.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
  tone.connect(volume).connect(speaker.destination);
  tone.start(t);
  tone.stop(t + 0.16);
}

// ---- Requests from the background process.
const wav = (bytes: Uint8Array | null) => new Promise<string | null>((ok, no) => {
  if (!bytes) { ok(null); return; }
  const reader = new FileReader();
  reader.onload = () => ok(reader.result as string);
  reader.onerror = () => no(new Error('Could not read the recording.'));
  reader.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }));
});
const aloud = async (text: string) => { engine.muted = true; try { return await say(text); } finally { engine.muted = false; } };

const ops: Record<string, (arg: never) => unknown> = {
  listen: async () => { await loadModels(); engine.listen(); },
  stop: () => engine.stop(),
  talk: async () => { await loadModels(); engine.talk('talk'); },
  note: async () => { await loadModels(); engine.talk('note'); },
  finish: () => engine.finishTurn(), cancel: () => engine.cancelTurn(),
  /** Stop reading aloud, but never interrupt a conversation. */
  hush: () => { if (!engine.talking) hush(); },
  /** Windows was locked. Keep an idea being dictated, but don't answer aloud to an empty room. */
  lock: () => {
    if (engine.status.wake === 'note') engine.finishTurn();
    else if (engine.talking && ['thinking', 'speaking'].includes(engine.status.wake)) engine.cancelTurn();
    else if (!engine.talking) hush();
  },
  manualStart: () => engine.startManual(), manualFinish: (cancel: boolean) => wav(engine.takeManual(cancel)),
  mute: (on: boolean) => { engine.muted = on; }, sensitivity: (n: 0 | 1 | 2) => { engine.sensitivity = n; },
  speak: (text: string) => engine.talking ? false : say(text), announce: aloud,
  voices, voice: (id: string) => choose(id), reopen: () => microphone(true),
};
desk.onDo((id, op, arg) => {
  void Promise.resolve().then(() => ops[op](arg as never)).then(
    value => desk.call('result', id, null, value ?? null),
    e => desk.call('result', id, e instanceof Error ? e.message : 'Voice is unavailable.'));
});
void desk.call<Settings>('ready').then(s => { engine.sensitivity = s.sensitivity; choose(s.voice); });
if (new URLSearchParams(location.search).has('test')) Object.assign(window, { engine });
