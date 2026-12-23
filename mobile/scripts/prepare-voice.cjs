// Both local Android builds and EAS use these exact models. No download at app runtime.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cache = path.join(root, '.expo');
const out = path.join(root, 'modules/tabs-voice/android/runtime');
const assets = path.join(out, 'assets', 'tabs');
const base = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/';
const kws = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
const tts = 'vits-piper-en_GB-northern_english_male-medium-int8';

function download(file, url, sha) {
  const target = path.join(cache, file);
  const valid = () => fs.existsSync(target) &&
    createHash('sha256').update(fs.readFileSync(target)).digest('hex') === sha;
  if (!valid()) {
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', target, base + url], { stdio: 'inherit' });
    if (!valid()) throw Error('Checksum failed for ' + file);
  }
  return target;
}

fs.mkdirSync(cache, { recursive: true });
fs.mkdirSync(assets, { recursive: true });
const aar = download('speech.aar', 'v1.12.39/sherpa-onnx-static-link-onnxruntime-1.12.39.aar',
  'fc2264f9c1bd287ab3a645a8f4941581ba55b110db082f65ba1fe0b6028dc471');
const model = download('kws.tar.bz2', 'kws-models/' + kws + '.tar.bz2',
  'f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a');
const voice = download('voice.tar.bz2', 'tts-models/' + tts + '.tar.bz2',
  '9b2afdc8f35426f6b2739f255e67841679a52b56d19ece874a1eae208cb88ad1');
if (process.platform === 'win32') {
  execFileSync('tar', ['-xf', aar, 'classes.jar', 'jni'], { cwd: out });
} else {
  execFileSync('unzip', ['-oq', aar, 'classes.jar', 'jni/*'], { cwd: out });
}
for (const archive of [model, voice]) execFileSync('tar', ['-xf', archive], { cwd: cache });
function copy(from, to) {
  fs.cpSync(path.join(cache, from), path.join(assets, to), { recursive: true });
}
for (const part of ['encoder', 'decoder', 'joiner']) {
  copy(kws + '/' + part + '-epoch-12-avg-2-chunk-16-left-64.int8.onnx', part + '.onnx');
}
copy(kws + '/tokens.txt', 'tokens.txt');
copy(tts + '/en_GB-northern_english_male-medium.onnx', 'piper.onnx');
copy(tts + '/tokens.txt', 'piper.txt');
copy(tts + '/espeak-ng-data', 'espeak-ng-data');
copy(tts + '/MODEL_CARD', 'MODEL_CARD');
fs.copyFileSync(path.join(root, 'modules/tabs-voice/NOTICE.md'), path.join(assets, 'NOTICE.md'));
