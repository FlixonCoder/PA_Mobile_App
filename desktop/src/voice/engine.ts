/**
 * The conversation, one 80 ms frame at a time.
 *
 *   armed → command → thinking → speaking → command (follow-up, no wake phrase) → armed
 *                 ↘ note → saving → speaking
 *
 * Audio is handed over only after the wake phrase, the hotkey, or a click. Nothing here knows
 * about Electron, the microphone, or the network, so every path runs in plain tests.
 */
import { IDLE, type Turn, type VoiceStatus } from '../shared/types.ts';
import { Endpointer, FRAME, WakeWord, loudness, type WakeNets } from './wake.ts';
import { toWav } from './wav.ts';

export interface Ears extends WakeNets {
  /** Chance that this frame holds speech. */
  speech(frame: Int16Array): Promise<number>;
  resetSpeech(): void;
}

export interface Hands {
  /** `sure` is false when the phrase was only half heard, so the server checks the words. */
  ask(wav: Uint8Array, viaWake: boolean, sure: boolean): Promise<Turn>;
  /** Resolves when speech ends. False if it could not be spoken. */
  say(text: string): Promise<boolean>;
  hush(): void;
  beep(): void;
  /** The sleep word was heard. */
  goodnight(): void;
  noteStart(seed: string): Promise<string>;
  notePiece(id: string, wav: Uint8Array): void;
  noteEnd(id: string): Promise<string>;
  noteDrop(id: string): void;
  changed(status: VoiceStatus): void;
}

const PREROLL = 24; // 1.9 s, so "Hey Jarvis, what's next?" needs no pause
const PIECE = 250; // 20 s of a note, then split at the next pause
const PIECE_MAX = 525; // 42 s
const MANUAL_MAX = 562; // 45 s

export class Engine {
  status: VoiceStatus = { ...IDLE };
  private spotter: WakeWord;
  private recent: Int16Array[] = [];
  private clip: Int16Array[] = [];
  private ends = new Endpointer({ startWithin: 1, endAfter: 1, max: 1 });
  private viaWake = false;
  /** Half heard: nothing shows and nothing sounds until the server confirms it was for us. */
  private unsure = false;
  private note = '';
  private pieceVoiced = false;
  private manual: Int16Array[] | null = null;
  /** Changes with every new turn, so a late answer to a cancelled one is ignored. */
  private turn = 0;
  private resting = 0;
  sensitivity: 0 | 1 | 2 = 1;
  /** True while something else is being read aloud, so it can't wake us. */
  muted = false;

  constructor(private ears: Ears, private hands: Hands) { this.spotter = new WakeWord(ears); }

  get talking() { return !this.unsure && !['off', 'loading', 'armed'].includes(this.status.wake); }
  get needsMic() { return this.status.wake !== 'off' || this.manual !== null; }

  private set(patch: Partial<VoiceStatus>) {
    this.status = { ...this.status, ...patch };
    this.hands.changed(this.unsure ? { ...this.status, wake: 'armed', level: 0 } : this.status);
  }

  fail(error: string) {
    this.turn++;
    this.unsure = false;
    this.manual = null;
    this.set({ wake: 'off', manual: false, level: 0, error });
  }

  /** Stay ready for the wake phrase. */
  listen() {
    this.status.auto = true;
    if (this.status.wake === 'off') this.arm(); else this.set({});
  }

  stop() {
    this.turn++;
    this.unsure = false;
    if (this.note) void this.closeNote();
    this.hands.hush();
    this.clip = [];
    this.set({ wake: 'off', auto: false, level: 0 });
  }

  /** Start a request or a spoken note now, with or without the wake phrase turned on. */
  talk(kind: 'talk' | 'note') {
    if (this.manual || (!this.unsure && ['thinking', 'saving', 'note'].includes(this.status.wake))) return;
    this.hands.hush();
    this.begin(kind, false);
    this.hands.beep();
  }

  /** Done button: act on what was said so far, or stop talking and listen. */
  finishTurn() {
    const { wake } = this.status;
    if (wake === 'command') { if (this.clip.length > 6) void this.ask(); else this.rest(); }
    else if (wake === 'note') void this.endNote();
    else if (wake === 'speaking') this.hands.hush();
  }

  /** Close button. A note in progress is thrown away because the user asked for that. */
  cancelTurn() {
    if (!this.talking || this.status.wake === 'saving') return;
    this.turn++;
    if (this.note) { this.hands.noteDrop(this.note); this.note = ''; }
    this.rest();
    this.hands.hush();
  }

  startManual() {
    if (this.talking || this.manual) throw new Error('Finish talking to Jarvis first.');
    if (this.unsure) { this.turn++; this.rest(); }
    this.manual = [];
    this.set({ manual: true, error: '' });
  }

  takeManual(cancel: boolean): Uint8Array | null {
    const clip = this.manual;
    this.manual = null;
    this.set({ manual: false, level: 0 });
    if (cancel || !clip) return null;
    if (clip.length < 4) throw new Error('Speak for a moment before tapping Finish.');
    return toWav(clip);
  }

  private arm() {
    this.spotter.reset();
    this.recent = [];
    this.resting = 4; // Let the room settle after our own voice.
    this.set({ wake: 'armed', level: 0 });
  }

  private rest() {
    this.clip = [];
    this.unsure = false;
    if (this.status.auto) this.arm(); else this.set({ wake: 'off', level: 0 });
  }

  private begin(kind: 'talk' | 'note', viaWake: boolean, seed = '', sure = true) {
    const turn = ++this.turn;
    this.unsure = !sure;
    this.clip = viaWake ? this.recent.splice(0) : [];
    this.viaWake = viaWake;
    this.ears.resetSpeech();
    if (kind === 'note') {
      this.pieceVoiced = false;
      this.ends = new Endpointer({ startWithin: 125, endAfter: 45, max: 7500 }); // 10 s, 3.6 s, 10 min
      this.set({ wake: 'note', error: '', heard: '', answer: '' });
      void this.hands.noteStart(seed).then(id => {
        // Cancelled while the note was being created.
        if (this.turn === turn && this.status.wake === 'note') this.note = id; else this.hands.noteDrop(id);
      });
    } else {
      // A doubtful call is checked within two seconds, and never records a long conversation.
      this.ends = new Endpointer(sure
        ? { startWithin: 75, endAfter: 11, max: 500, skip: viaWake ? 3 : 0 }
        : { startWithin: 20, endAfter: 11, max: 250, skip: 3 });
      this.set({ wake: 'command', error: '', heard: '', answer: '' });
    }
  }

  private async ask() {
    const turn = this.turn;
    const wav = toWav(this.clip);
    this.clip = [];
    this.set({ wake: 'thinking', level: 0 });
    const reply = await this.hands.ask(wav, this.viaWake, !this.unsure);
    if (turn !== this.turn || this.status.wake !== 'thinking') return;
    if (reply.expired) this.status.auto = false;
    if (reply.sleep) { this.unsure = false; this.hands.goodnight(); this.rest(); return; }
    if (!reply.say) { this.rest(); return; }
    this.unsure = false;
    this.status.heard = reply.heard;
    if (reply.note !== undefined) await this.speak(reply.say, () => this.begin('note', false, reply.note));
    else await this.speak(reply.say, () => { if (reply.listen) this.begin('talk', false); else this.rest(); });
  }

  private async speak(answer: string, next: () => void) {
    const turn = this.turn;
    this.spotter.reset();
    this.recent = [];
    this.set({ wake: 'speaking', answer, level: 0 });
    const spoken = await this.hands.say(answer);
    if (turn !== this.turn || this.status.wake !== 'speaking') return;
    // With no voice installed, leave the answer up long enough to read it.
    if (!spoken) await new Promise(r => setTimeout(r, Math.min(9000, 1500 + answer.length * 45)));
    if (turn !== this.turn || this.status.wake !== 'speaking') return;
    next();
    if (this.talking) this.hands.beep();
  }

  private closeNote() {
    const id = this.note;
    this.note = '';
    if (this.pieceVoiced && this.clip.length > 6) this.hands.notePiece(id, toWav(this.clip));
    this.clip = [];
    return this.hands.noteEnd(id);
  }

  private async endNote() {
    if (!this.note) { this.cancelTurn(); return; }
    const turn = this.turn;
    const saving = this.closeNote();
    this.set({ wake: 'saving', level: 0 });
    const answer = await saving;
    if (turn === this.turn && this.status.wake === 'saving') await this.speak(answer, () => this.rest());
  }

  /** One frame from the microphone. Calls must not overlap. */
  async feed(frame: Int16Array): Promise<void> {
    if (frame.length !== FRAME) throw new Error('Wrong frame size');
    const energy = loudness(frame);
    if (this.manual) {
      if (this.manual.length < MANUAL_MAX) this.manual.push(frame);
      this.set({ level: energy });
      return;
    }
    const { wake } = this.status;
    if (wake === 'armed' || wake === 'speaking') {
      if (wake === 'armed' && this.muted) { this.recent = []; return; }
      if (wake === 'armed' && this.resting > 0) { this.resting--; return; }
      this.recent.push(frame);
      if (this.recent.length > PREROLL) this.recent.shift();
      // Saying the phrase over an answer interrupts it, at a stricter level.
      this.spotter.sensitivity = wake === 'speaking' ? 0 : this.sensitivity;
      const heard = await this.spotter.feed(frame);
      if (heard === 'no' || this.status.wake !== wake || this.manual) return;
      this.begin('talk', true, '', heard === 'sure');
      if (heard === 'maybe') return;
      this.hands.hush();
      this.hands.beep();
      return;
    }
    if (this.unsure) {
      // With no beep, people call again. A clear second call takes over from the doubtful one.
      this.recent.push(frame);
      if (this.recent.length > PREROLL) this.recent.shift();
      const turn = this.turn;
      const again = await this.spotter.feed(frame) === 'sure';
      if (turn !== this.turn || !this.unsure) return;
      if (again) { this.begin('talk', true); this.hands.beep(); return; }
    }
    if (wake !== 'command' && wake !== 'note') return;
    const turn = this.turn;
    this.clip.push(frame);
    const speech = await this.ears.speech(frame);
    if (turn !== this.turn) return;
    this.set({ level: energy });
    const now = this.ends.feed(speech, energy);
    if (wake === 'command') {
      if (now === 'done') void this.ask();
      // Only the phrase was said. Let the server answer "Yes?".
      else if (now === 'nothing') { if (this.viaWake) void this.ask(); else this.rest(); }
      return;
    }
    if (speech > 0.5) this.pieceVoiced = true;
    if (now === 'done' || now === 'nothing') void this.endNote();
    else if (this.note && ((this.clip.length >= PIECE && this.ends.silence >= 4) || this.clip.length >= PIECE_MAX)) {
      if (this.pieceVoiced) this.hands.notePiece(this.note, toWav(this.clip));
      this.clip = [];
      this.pieceVoiced = false;
    }
  }
}
