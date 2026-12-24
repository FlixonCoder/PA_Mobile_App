// Runs inside the installer build. A missing file here would only show up as Focus quietly not
// working, so stop the build instead.
import { listPackage } from '@electron/asar';
import { join } from 'node:path';

const NEEDED = [
  'build/main.cjs', 'build/win32.cjs', 'build/config.json', 'build/ui/index.html', 'build/preload-app.cjs',
  'build/voice/voice.js', 'build/voice/ort/ort-wasm-simd-threaded.wasm', 'build/overlay/overlay.js',
  'models/hey_jarvis.onnx', 'models/embedding_model.onnx', 'models/melspectrogram.onnx', 'models/silero_vad.onnx',
  'node_modules/koffi/src/koffi/index.cjs', 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
];

export default async function check({ appOutDir }) {
  const packed = new Set(listPackage(join(appOutDir, 'resources/app.asar')).map(p => p.replaceAll('\\', '/').replace(/^\//, '')));
  const missing = NEEDED.filter(f => !packed.has(f));
  if (missing.length) throw new Error('The app is incomplete. Missing: ' + missing.join(', '));
}
