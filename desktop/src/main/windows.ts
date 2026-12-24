import { BrowserWindow, app, screen, session, shell } from 'electron';
import { join } from 'node:path';

const preload = (name: string) => join(app.getAppPath(), 'build', `preload-${name}.cjs`);
const safe = (name: string) => ({
  preload: preload(name), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: name === 'app',
  // These windows work while hidden: reminders sync, and the voice window listens.
  backgroundThrottling: false,
});

/** Windows can only show their own origin. Web links open in your normal browser. */
export function lockDown() {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== new URL(contents.getURL()).origin) { event.preventDefault(); openOutside(url); }
    });
    contents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
    contents.on('will-attach-webview', e => e.preventDefault());
  });
  const allowed = (origin: string, permission: string) =>
    (permission === 'media' && origin.startsWith('app://voice')) || (permission === 'clipboard-sanitized-write' && origin.startsWith('app://tabs'));
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) => done(allowed(contents.getURL(), permission)));
  session.defaultSession.setPermissionCheckHandler((_c, permission, origin) => allowed(origin, permission));
}

function openOutside(url: string) { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); }

export function appWindow(icon: string) {
  const window = new BrowserWindow({
    width: 1120, height: 780, minWidth: 420, minHeight: 600, show: false, icon, title: 'Jarvis',
    backgroundColor: '#070913', autoHideMenuBar: true, webPreferences: safe('app'),
  });
  window.removeMenu();
  window.webContents.on('dom-ready', () => void window.webContents.insertCSS(
    ':root { color-scheme: dark } * { scrollbar-width: thin; scrollbar-color: #2a3857 transparent }'));
  void window.loadURL('app://tabs/');
  return window;
}

export function voiceWindow() {
  const window = new BrowserWindow({
    show: false, width: 200, height: 200, skipTaskbar: true,
    webPreferences: { ...safe('voice'), autoplayPolicy: 'no-user-gesture-required' },
  });
  void window.loadURL('app://voice/');
  return window;
}

export const OVERLAY_WIDTH = 392;

export function overlayWindow() {
  const window = new BrowserWindow({
    width: OVERLAY_WIDTH, height: 120, show: false, frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, fullscreenable: false,
    focusable: false, // Clickable, but never takes the keyboard from what you're doing.
    webPreferences: safe('overlay'),
  });
  window.setAlwaysOnTop(true, 'screen-saver');
  void window.loadURL('app://overlay/');
  return window;
}

/** Bottom right of the screen you're using. */
export function placeOverlay(window: BrowserWindow, height: number) {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const tall = Math.min(Math.max(60, Math.ceil(height)), area.height - 24);
  window.setBounds({ x: area.x + area.width - OVERLAY_WIDTH - 12, y: area.y + area.height - tall - 12, width: OVERLAY_WIDTH, height: tall });
}
