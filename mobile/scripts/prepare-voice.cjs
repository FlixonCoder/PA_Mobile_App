// Both local Android builds and EAS use these exact models. No download at app runtime.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'modules/tabs-voice/android/runtime');
const assets = path.join(runtime, 'voiceAssets', 'tabs');
const base = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/';
const models = {
  'melspectrogram.onnx': ['melspectrogram.onnx', 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f'],
  'embedding_model.onnx': ['embedding_model.onnx', '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f'],
  'hey_jarvis.onnx': ['hey_jarvis_v0.1.onnx', '94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb'],
  'silero_vad.onnx': ['silero_vad.onnx', 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28'],
};

fs.mkdirSync(assets, { recursive: true });
for (const [name, [remote, sha]] of Object.entries(models)) {
  const target = path.join(assets, name);
  const valid = () => fs.existsSync(target) &&
    createHash('sha256').update(fs.readFileSync(target)).digest('hex') === sha;
  if (!valid()) {
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', target, base + remote], { stdio: 'inherit' });
    if (!valid()) throw Error('Checksum failed for ' + name);
  }
}
fs.copyFileSync(path.join(root, 'modules/tabs-voice/NOTICE.md'), path.join(assets, 'NOTICE.md'));
// Left over from the previous detector. Nothing reads these any more.
for (const old of ['wakeAssets', 'jni', 'classes.jar']) {
  try { fs.rmSync(path.join(runtime, old), { recursive: true, force: true }); } catch { /* harmless */ }
}
