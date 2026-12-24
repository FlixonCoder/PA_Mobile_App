// The same voice models as the phone, checked by hash. Nothing is downloaded while Jarvis runs.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const phone = join(root, '../mobile/modules/tabs-voice/android/runtime/voiceAssets/tabs');
const base = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/';
const models = {
  'melspectrogram.onnx': ['melspectrogram.onnx', 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f'],
  'embedding_model.onnx': ['embedding_model.onnx', '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f'],
  'hey_jarvis.onnx': ['hey_jarvis_v0.1.onnx', '94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb'],
  'silero_vad.onnx': ['silero_vad.onnx', 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28'],
};
const good = (bytes, sha) => createHash('sha256').update(bytes).digest('hex') === sha;

mkdirSync(join(root, 'models'), { recursive: true });
for (const [name, [remote, sha]] of Object.entries(models)) {
  const target = join(root, 'models', name);
  if (existsSync(target) && good(readFileSync(target), sha)) continue;
  const copy = join(phone, name);
  let bytes = existsSync(copy) ? readFileSync(copy) : null;
  if (!bytes || !good(bytes, sha)) {
    console.log('Downloading ' + name);
    const reply = await fetch(base + remote);
    if (!reply.ok) throw new Error(`Could not download ${name} (${reply.status})`);
    bytes = Buffer.from(await reply.arrayBuffer());
  }
  if (!good(bytes, sha)) throw new Error('Checksum failed for ' + name);
  writeFileSync(target, bytes);
}
console.log('Voice models ready');
