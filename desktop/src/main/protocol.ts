/**
 * Serves the windows from app://, each on its own origin. app://tabs/api/ passes requests to the
 * backend, so the backend needs no browser access rules (HARD-17).
 */
import { app, net, protocol } from 'electron';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

import { apiBase } from './backend.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};
const LOCKED_DOWN = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'";
const POLICY: Record<string, string> = {
  tabs: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; "
    + "connect-src 'self' data: blob: https://*.supabase.co wss://*.supabase.co; object-src 'none'; base-uri 'none'; form-action 'none'",
  voice: LOCKED_DOWN.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self'"),
  overlay: LOCKED_DOWN,
};

export const registerScheme = () => protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

export function fileFor(root: string, host: string, path: string): string | null {
  const base = host === 'voice' && path.startsWith('/models/') ? root : join(root, 'build', host === 'tabs' ? 'ui' : host);
  const file = resolve(base, '.' + decodeURIComponent(path));
  return file === base || file.startsWith(base + sep) ? file : null;
}

async function forward(request: Request, url: URL): Promise<Response> {
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'accept']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
    const reply = await net.fetch(apiBase + url.pathname.slice('/api'.length) + url.search, {
      method: request.method, headers, body, redirect: 'error', signal: request.signal,
    });
    // The body streams straight through, so chat replies still appear word by word.
    return new Response(reply.body, { status: reply.status, headers: { 'Content-Type': reply.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: { code: 'OFFLINE', message: 'I can’t reach the server. Check your connection.' } }, { status: 503 });
  }
}

export function serveWindows() {
  const root = app.getAppPath();
  protocol.handle('app', async request => {
    const url = new URL(request.url);
    if (!(url.hostname in POLICY)) return new Response(null, { status: 404 });
    if (url.hostname === 'tabs' && url.pathname.startsWith('/api/')) return forward(request, url);
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    let file = fileFor(root, url.hostname, path);
    if (!file) return new Response(null, { status: 404 });
    let data = await readFile(file).catch(() => null);
    if (!data && !extname(path) && url.hostname === 'tabs') { // A screen such as /health.
      file = join(root, 'build/ui/index.html');
      data = await readFile(file).catch(() => null);
    }
    if (!data) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(data), { headers: {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Security-Policy': POLICY[url.hostname], 'X-Content-Type-Options': 'nosniff',
    } });
  });
}
