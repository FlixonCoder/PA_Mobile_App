/**
 * "Hey Jarvis" detection and end-of-speech detection. A line-for-line match of the phone's
 * WakeWord.kt, with no audio or browser code, so both can be tested on the same recordings.
 */

/** The model calls. Behind an interface so tests can run them on another runtime. */
export interface WakeNets {
  /** 1,760 samples in 16-bit range to rows of 32 mel values. */
  mel(samples: Float32Array): Promise<Float32Array>;
  /** 76 rows of 32 mel values to one 96-value embedding. */
  embed(window: Float32Array): Promise<Float32Array>;
  /** 16 embeddings to a score from 0 to 1. */
  score(embeddings: Float32Array): Promise<number>;
}

export const FRAME = 1280; // 80 ms at 16 kHz
const OVERLAP = 480;
const MEL = 76 * 32;
const EMB = 16 * 96;
const SLEEP_AFTER = 25; // 2 s of quiet
const PARKED = 15; // 1.2 s, longer than the phrase
/**
 * For each strength, one clear frame or two moderate ones in a row. The first pair is certain. The
 * second is "maybe": the words are checked before Jarvis makes any sound. Zero turns it off.
 */
const LEVELS = [
  { sure: [0.75, 0.5], maybe: null },
  { sure: [0.5, 0.25], maybe: [0.35, 0.15] },
  { sure: [0.5, 0.25], maybe: [0.2, 0.08] },
] as const;
const DOUBT = 6; // Half a second for a "maybe" to become certain. Scores climb as the phrase ends.
export type Heard = 'no' | 'maybe' | 'sure';

export function loudness(frame: Int16Array) {
  let total = 0;
  for (const s of frame) total += Math.abs(s);
  return total / frame.length;
}

function push(ring: Float32Array, add: Float32Array) {
  ring.copyWithin(0, add.length);
  ring.set(add, ring.length - add.length);
}

export class WakeWord {
  sensitivity: 0 | 1 | 2 = 1;
  private tail!: Float32Array;
  private mel!: Float32Array;
  private emb!: Float32Array;
  private parked: Int16Array[] = [];
  private floor = 60;
  private quiet = 0;
  private run = 0;
  private maybeRun = 0;
  private doubt = 0;
  private cooldown = 0;

  constructor(private nets: WakeNets) { this.reset(); }

  reset() {
    this.tail = new Float32Array(OVERLAP);
    this.mel = new Float32Array(MEL).fill(1);
    this.emb = new Float32Array(EMB);
    this.parked = [];
    this.quiet = this.run = this.cooldown = this.maybeRun = this.doubt = 0;
  }

  /** Feed 80 ms. Says whether the phrase was just heard. Models sleep through silence. */
  async feed(frame: Int16Array): Promise<Heard> {
    const energy = loudness(frame);
    // The floor drops quickly and rises slowly, so speech doesn't become the new normal.
    this.floor += (energy - this.floor) * (energy < this.floor ? 0.2 : 0.004);
    this.quiet = energy > this.floor * 1.25 + 4 ? 0 : this.quiet + 1;
    if (this.quiet > SLEEP_AFTER) {
      this.parked.push(frame.slice());
      if (this.parked.length > PARKED) this.parked.shift();
      return 'no';
    }
    let heard: Heard = 'no';
    for (const old of [...this.parked.splice(0), frame]) {
      const now = this.decide(await this.process(old));
      if (now !== 'no' && heard !== 'sure') heard = now;
    }
    return heard;
  }

  private decide(score: number): Heard {
    if (this.cooldown > 0) { this.cooldown--; this.run = this.maybeRun = 0; return 'no'; }
    const { sure, maybe } = LEVELS[this.sensitivity];
    this.run = score > sure[1] ? this.run + 1 : 0;
    this.maybeRun = maybe && score > maybe[1] ? this.maybeRun + 1 : 0;
    const certain = score > sure[0] || this.run >= 2;
    if (!certain) {
      if (this.doubt > 0) { if (--this.doubt > 0) return 'no'; }
      else {
        if (maybe && (score > maybe[0] || this.maybeRun >= 2)) this.doubt = DOUBT;
        return 'no';
      }
    }
    this.run = this.maybeRun = this.doubt = 0;
    this.cooldown = 18;
    return certain ? 'sure' : 'maybe';
  }

  private async process(frame: Int16Array) {
    const x = new Float32Array(OVERLAP + FRAME);
    x.set(this.tail);
    x.set(frame, OVERLAP);
    this.tail = x.slice(FRAME);
    push(this.mel, (await this.nets.mel(x)).map(v => v / 10 + 2));
    push(this.emb, await this.nets.embed(this.mel));
    return this.nets.score(this.emb);
  }
}

export type SpeechState = 'waiting' | 'speaking' | 'done' | 'nothing';

/**
 * Decides when someone has started and finished talking. Speech much quieter than the speaker's
 * own voice counts as background, so a conversation across the room doesn't hold the mic open.
 */
export class Endpointer {
  state: SpeechState = 'waiting';
  silence = 0;
  private frames = 0;
  private voiced = 0;
  private voice = 0;

  constructor(private o: { startWithin: number; endAfter: number; max: number; skip?: number }) {}

  feed(speech: number, energy: number): SpeechState {
    if (this.state === 'done' || this.state === 'nothing') return this.state;
    this.frames++;
    if (this.frames <= (this.o.skip ?? 0)) return this.state; // The end of the wake phrase itself.
    this.voice = Math.max(energy, this.voice * 0.985);
    const talking = speech > (this.state === 'speaking' ? 0.35 : 0.5) && energy > this.voice * 0.22;
    if (talking) { this.voiced++; this.silence = 0; } else this.silence++;
    if (this.state === 'waiting') {
      if (this.voiced >= 2) this.state = 'speaking';
      else if (!talking) this.voiced = 0;
      if (this.state === 'waiting' && this.frames >= this.o.startWithin) this.state = 'nothing';
    } else if (this.silence >= this.o.endAfter || this.frames >= this.o.max) this.state = 'done';
    return this.state;
  }
}
