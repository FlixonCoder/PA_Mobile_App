/** Runs on the audio thread: turns microphone audio into 80 ms frames of 16-bit samples. */
declare const registerProcessor: (name: string, type: unknown) => void;
declare class AudioWorkletProcessor { port: MessagePort }

const SIZE = 1280;

registerProcessor('frames', class extends AudioWorkletProcessor {
  private frame = new Int16Array(SIZE);
  private at = 0;
  process(inputs: Float32Array[][]) {
    for (const v of inputs[0]?.[0] ?? []) {
      this.frame[this.at++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      if (this.at === SIZE) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Int16Array(SIZE);
        this.at = 0;
      }
    }
    return true;
  }
});
