/** openWakeWord and Silero VAD on ONNX Runtime. The same four files the phone uses. */
import type * as Ort from 'onnxruntime-web';

import type { Ears } from './engine.ts';

type Session = Ort.InferenceSession;

export async function loadNets(ort: typeof Ort, load: (name: string) => Promise<Uint8Array>): Promise<Ears> {
  const open = async (name: string) =>
    ort.InferenceSession.create(await load(name), { executionProviders: ['wasm'], logSeverityLevel: 3 });
  const [mel, embedding, phrase, vad] = await Promise.all(
    ['melspectrogram', 'embedding_model', 'hey_jarvis', 'silero_vad'].map(open));
  const run = async (session: Session, data: Float32Array, shape: number[]) => {
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, shape) });
    return out[session.outputNames[0]].data as Float32Array;
  };
  const blank = () => new ort.Tensor('float32', new Float32Array(128), [2, 1, 64]);
  const rate = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
  let h = blank(), c = blank();
  return {
    mel: x => run(mel, x, [1, x.length]),
    embed: x => run(embedding, x, [1, 76, 32, 1]),
    score: async x => (await run(phrase, x, [1, 16, 96])).at(-1)!,
    resetSpeech: () => { h = blank(); c = blank(); },
    speech: async frame => {
      const input = new ort.Tensor('float32', Float32Array.from(frame, s => s / 32768), [1, frame.length]);
      const out = await vad.run({ input, sr: rate, h, c });
      h = out.hn as typeof h;
      c = out.cn as typeof c;
      return (out.output.data as Float32Array)[0];
    },
  };
}
