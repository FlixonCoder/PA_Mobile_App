// Builds the app's screens for the desktop window from ../mobile, so there is one set of screens
// to maintain. Uses the same mobile/.env as the phone build. No server secrets are read.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mobile = resolve(root, '../mobile');
const stop = message => { console.error('\n' + message + '\n'); process.exit(1); };

if (!existsSync(join(mobile, '.env'))) stop('mobile/.env is missing. Copy mobile/.env.example to mobile/.env and fill in the three public values.');
const env = Object.fromEntries(readFileSync(join(mobile, '.env'), 'utf8').split(/\r?\n/).map(line => line.match(/^\s*(EXPO_PUBLIC_\w+)\s*=\s*["']?(.*?)["']?\s*$/)).filter(Boolean).map(m => [m[1], m[2]]));
const apiBase = (env.EXPO_PUBLIC_API_BASE_URL ?? '').replace(/\/+$/, '');
if (!apiBase.startsWith('https://')) stop('EXPO_PUBLIC_API_BASE_URL in mobile/.env must be your deployed https:// backend.');
if (!env.EXPO_PUBLIC_SUPABASE_URL || !env.EXPO_PUBLIC_SUPABASE_ANON_KEY) stop('The Supabase values in mobile/.env are empty.');

if (!existsSync(join(mobile, 'node_modules/expo'))) {
  console.log('Installing the app packages (first time only)');
  if (spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: mobile, stdio: 'inherit', shell: true }).status) stop('Could not install the packages in mobile.');
}

// A separate cache, so these settings can never leak into a phone build.
const cache = join(root, '.cache');
mkdirSync(cache, { recursive: true });
rmSync(join(root, 'build/ui'), { recursive: true, force: true });
const result = spawnSync(process.execPath, [join(mobile, 'node_modules/expo/bin/cli'), 'export', '--platform', 'web', '--clear', '--output-dir', join(root, 'build/ui')], {
  cwd: mobile, stdio: 'inherit',
  // The window reaches the backend through app://tabs/api. See src/main/protocol.ts.
  env: { ...process.env, ...env, EXPO_PUBLIC_API_BASE_URL: 'app://tabs/api', CI: '1', EXPO_NO_TELEMETRY: '1', TMPDIR: cache, TEMP: cache, TMP: cache },
});
if (result.status || !existsSync(join(root, 'build/ui/index.html'))) stop('Building the screens failed. The error is above.');
writeFileSync(join(root, 'build/config.json'), JSON.stringify({ apiBase }));
console.log('Screens built for ' + new URL(apiBase).host);
