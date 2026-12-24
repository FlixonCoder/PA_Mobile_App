/** Mono 16 kHz 16-bit WAV, the exact header the backend accepts. */
export function toWav(frames: Int16Array[]): Uint8Array {
  const samples = frames.reduce((n, f) => n + f.length, 0);
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples * 2, true);
  let at = 44;
  for (const f of frames) for (const s of f) { view.setInt16(at, s, true); at += 2; }
  return out;
}
