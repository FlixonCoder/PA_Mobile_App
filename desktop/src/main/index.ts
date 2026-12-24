import { Menu, Tray, app, dialog, globalShortcut, ipcMain, nativeImage, powerMonitor, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';

import { IDLE, type Card, type Reminder, type Settings, type VoiceStatus } from '../shared/types.ts';
import { clearSession, hasSession, post, postJson, saveSession } from './backend.ts';
import { FocusGuard, NO_FOCUS, type FocusFile } from './focus/guard.ts';
import type { FocusRules } from './focus/policy.ts';
import type { Desktop } from './focus/win32.ts';
import { checkMail, dueCheck, RETRY_MS, type MailFile } from './mail.ts';
import { NoteKeeper } from './notes.ts';
import { idleSeconds, isLocked, watchPresence } from './presence.ts';
import { registerScheme, serveWindows } from './protocol.ts';
import { NO_REMINDERS, Reminders, type ReminderFile } from './reminders.ts';
import { JsonFile, dataPath, getSecret, setSecret, settings } from './store.ts';
import { tidyHotkey } from './hotkey.ts';
import { readTurn } from './turns.ts';
import { appWindow, lockDown, overlayWindow, placeOverlay, voiceWindow } from './windows.ts';

registerScheme();
app.setName('Jarvis');
app.setAppUserModelId('cloud.trixon.jarvis');
if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(start);

function start() {
  serveWindows();
  lockDown();
  const icon = join(app.getAppPath(), 'assets/icon.png');
  const hidden = process.argv.includes('--hidden');
  let quitting = false;
  let voice: VoiceStatus = IDLE;
  let cards: Card[] = [];
  let overlayTimer: NodeJS.Timeout | undefined;

  const main = appWindow(icon), ears = voiceWindow(), pop = overlayWindow();
  const present = () => !isLocked() && idleSeconds() < 180;

  // ---- Main window: closing it leaves Jarvis running.
  const open = (path?: string) => {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    if (path) main.webContents.send('open', path);
  };
  main.on('close', e => { if (!quitting) { e.preventDefault(); main.hide(); } });
  main.on('focus', () => drawOverlay());
  main.on('blur', () => drawOverlay());
  main.on('hide', () => drawOverlay());
  main.once('ready-to-show', () => { if (!hidden || !hasSession()) main.show(); });
  app.on('second-instance', () => open());
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {});

  // ---- Talking to the voice window.
  const waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
  let calls = 0;
  let earsReady: () => void = () => {};
  const earsUp = new Promise<void>(r => { earsReady = r; });
  const tellVoice = async (op: string, arg?: unknown): Promise<unknown> => {
    await earsUp;
    const id = ++calls;
    return new Promise((ok, no) => { waiting.set(id, { ok, no }); ears.webContents.send('do', id, op, arg); });
  };
  const talking = () => !['off', 'loading', 'armed'].includes(voice.wake);
  ears.webContents.on('render-process-gone', () => { voice = IDLE; ears.webContents.reload(); });

  // ---- Pop-up.
  function drawOverlay() {
    const showVoice = talking() && !main.isFocused();
    const visible = (showVoice || cards.length > 0) && !isLocked();
    pop.webContents.send('view', { voice, showVoice, cards, hotkey: settings.all.hotkey });
    clearTimeout(overlayTimer);
    if (visible) { if (!pop.isVisible()) pop.showInactive(); pop.moveTop(); }
    else overlayTimer = setTimeout(() => pop.hide(), 180);
  }
  const addCard = (card: Card) => { cards = [...cards.filter(c => c.key !== card.key), card].slice(-4); drawOverlay(); };
  const dropCard = (key: string) => { cards = cards.filter(c => c.key !== key); drawOverlay(); };

  const announce = async (text: string) => {
    if (voice.wake === 'armed' && !isLocked()) await tellVoice('announce', text).catch(() => {});
  };

  // ---- Reminders, mail, notes, focus.
  const reminderFile = new JsonFile<ReminderFile>(dataPath('reminders.json'), NO_REMINDERS);
  const reminders = new Reminders(reminderFile, r => {
    addCard({ kind: 'reminder', key: r.id, reminder: r });
    if (r.type !== 'nudge') void announce(`Reminder. ${r.title}`);
    else setTimeout(() => dropCard(r.id), 60_000);
  }, () => present() && settings.all.ringReminders);

  const mailFile = new JsonFile<MailFile>(dataPath('mail.json'), { times: ['08:00', '13:00', '19:00'], last: '' });
  let checking = false, retryAt = 0;
  const mailTick = async () => {
    const slot = dueCheck(mailFile.all.times, mailFile.all.last, new Date());
    if (!slot || checking || Date.now() < retryAt || !hasSession() || !present()) return;
    checking = true;
    retryAt = Date.now() + RETRY_MS;
    try {
      const ok = await checkMail(postJson, mail => addCard({ kind: 'mail', key: mail.id, mail }));
      if (ok) { mailFile.set({ last: slot }); retryAt = 0; }
    } finally { checking = false; }
  };

  const doneTick = async () => {
    for (const id of reminderFile.all.done) {
      const { code } = await postJson('/v1/voice/done', { task_id: id });
      if (code !== 200 && code !== 404) return;
      reminders.clearDone([id]);
      main.webContents.send('changed');
    }
  };

  const notes = new NoteKeeper(dataPath('notes'), post);
  const guard = new FocusGuard(new JsonFile<FocusFile>(dataPath('focus.json'), NO_FOCUS), loadDesktop(), {
    blocked: b => addCard({ kind: 'block', key: 'block', ...b }),
    nudge: (label, minutes) => {
      addCard({ kind: 'info', key: 'nudge', title: `${minutes} minutes on ${label}`, body: 'Still what you want to be doing?' });
      setTimeout(() => dropCard('nudge'), 15_000);
    },
  }, { locked: isLocked, idle: idleSeconds });

  setInterval(() => { try { guard.tick(); } catch { /* One failed look must not stop the next. */ } }, 2000);
  setInterval(() => { reminders.tick(); void mailTick().catch(() => {}); void doneTick().catch(() => {}); }, 10_000);
  watchPresence(locked => { drawOverlay(); if (locked) void tellVoice('lock').catch(() => {}); });
  powerMonitor.on('resume', () => void tellVoice('reopen').catch(() => {}));

  const deviceState = (viaWake: boolean, sure: boolean) => {
    const locked = isLocked(), day = guard.day(0);
    return {
      device: 'computer', locked, wake: viaWake, sure,
      ...(locked || !day ? {} : {
        screen_min: Math.min(1440, day.screen_min), apps: day.apps.slice(0, 6).map(a => ({ app: a.app.slice(0, 60), minutes: Math.min(1440, a.minutes) })),
        ...(guard.describe() ? { focus: guard.describe() } : {}),
      }),
    };
  };

  // ---- Settings, hotkey, tray.
  const tray = new Tray(nativeImage.createFromPath(join(app.getAppPath(), 'assets/tray.png')));
  const hotkeyPressed = () => {
    if (voice.wake === 'command' || voice.wake === 'note') void tellVoice('finish');
    else if (talking()) void tellVoice('cancel');
    else void begin('talk').catch(e => addCard({ kind: 'info', key: 'voice', title: 'Jarvis can’t listen', body: String(e.message) }));
  };
  const begin = async (kind: 'talk' | 'note') => {
    if (!hasSession()) { open(); throw new Error('Sign in first, then try again.'); }
    dropCard('voice');
    dropCard('ready');
    await tellVoice(kind);
  };
  const setListening = async (listen: boolean) => {
    if (listen && !hasSession()) { open(); return; }
    settings.set({ listen });
    dropCard('ready');
    drawTray();
    await tellVoice(listen ? 'listen' : 'stop');
  };
  function applySettings(patch: Partial<Settings>) {
    const before = settings.all.hotkey;
    if (patch.hotkey) patch = { ...patch, hotkey: tidyHotkey(patch.hotkey) };
    if (patch.hotkey && patch.hotkey !== before) {
      globalShortcut.unregister(before);
      let ok = false;
      try { ok = globalShortcut.register(patch.hotkey, hotkeyPressed); } catch { /* Not a valid shortcut. */ }
      if (!ok) { globalShortcut.register(before, hotkeyPressed); throw new Error('Another app already uses that shortcut.'); }
    }
    settings.set(patch);
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.all.startWithWindows, args: ['--hidden'] });
    if (patch.sensitivity !== undefined) void tellVoice('sensitivity', patch.sensitivity);
    drawTray();
  }
  const quietly = (work: () => unknown) => { void Promise.resolve().then(work).catch(e => dialog.showErrorBox('Jarvis', (e as Error).message)); };
  function drawTray() {
    const s = settings.all;
    tray.setToolTip(s.listen ? 'Jarvis is listening for “Hey Jarvis”' : 'Jarvis');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Talk to Jarvis', accelerator: s.hotkey, click: hotkeyPressed },
      { label: 'Talk out an idea', click: () => quietly(() => begin('note')) },
      { label: 'Open Jarvis', click: () => open() },
      { type: 'separator' },
      { label: 'Listen for “Hey Jarvis”', type: 'checkbox', checked: s.listen, click: i => quietly(() => setListening(i.checked)) },
      { label: 'Focus for 25 minutes', click: () => quietly(() => guard.start(25, false, 'Focus')) },
      { label: 'Focus for 50 minutes', click: () => quietly(() => guard.start(50, false, 'Focus')) },
      { type: 'separator' },
      { label: 'Start with Windows', type: 'checkbox', checked: s.startWithWindows, click: i => quietly(() => applySettings({ startWithWindows: i.checked })) },
      { label: 'Quit Jarvis', click: () => app.quit() },
    ]));
  }
  tray.on('click', () => open());
  drawTray();
  const hotkeyFree = globalShortcut.register(settings.all.hotkey, hotkeyPressed);
  if (!hotkeyFree) addCard({ kind: 'info', key: 'hotkey', title: 'Shortcut unavailable', body: `Another app uses ${settings.all.hotkey}. Choose a different one in voice settings.` });
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.all.startWithWindows, args: ['--hidden'] });

  // ---- Requests from the windows. Each window can reach only its own list.
  const fromApp: Record<string, (...a: never[]) => unknown> = {
    saveSession: (_base: string, token: string) => {
      const first = !hasSession();
      saveSession(token);
      if (first) addCard({ kind: 'info', key: 'ready', title: 'Jarvis is ready', body: `Press ${settings.all.hotkey.replace('Control', 'Ctrl').replaceAll('+', ' + ')} to talk from anywhere. With “Hey Jarvis” on, the microphone stays open and the phrase is matched on this computer.`, offerListen: true });
    },
    hasSession, wantsListening: () => settings.all.listen, sensitivity: () => settings.all.sensitivity, status: () => voice,
    listen: () => setListening(true), disable: () => setListening(false),
    talk: (kind: 'talk' | 'note') => begin(kind),
    finishTurn: () => tellVoice('finish'), cancelTurn: () => tellVoice('cancel'),
    start: () => tellVoice('manualStart'), finish: (cancel: boolean) => tellVoice('manualFinish', cancel),
    muteWake: (on: boolean) => tellVoice('mute', on),
    speak: (text: string) => tellVoice('speak', text), stopSpeech: () => tellVoice('hush'), voices: () => tellVoice('voices'),
    chooseVoice: (id: string) => { settings.set({ voice: id }); return tellVoice('voice', id); },
    setSensitivity: (n: Settings['sensitivity']) => applySettings({ sensitivity: n }),
    forget: async () => {
      await tellVoice('stop');
      clearSession(); reminderFile.clear(); notes.clear(); guard.forget(); mailFile.clear(); settings.set({ listen: false });
      cards = []; drawOverlay(); drawTray();
    },
    leftoverNotes: () => notes.leftovers(), discardNote: (id: string) => notes.drop(id),
    setReminders: (json: string) => reminders.replace(JSON.parse(json) as Reminder[]),
    setNudges: (json: string) => reminders.nudges(JSON.parse(json) as Reminder[]),
    setMailTimes: (times: string[]) => mailFile.set({ times }),
    doneFromAlarms: () => reminderFile.all.done, clearDone: (ids: string[]) => reminders.clearDone(ids),
    focusState: () => JSON.stringify({ rules: guard.rules, session: guard.session(), today: guard.day(0) }),
    usageDays: (n: number) => JSON.stringify(Array.from({ length: Math.min(7, n) }, (_, i) => guard.day(i)).filter(Boolean)),
    installedApps: () => guard.choices(),
    setFocusRules: (json: string) => guard.setRules(JSON.parse(json) as FocusRules),
    startFocus: (minutes: number, strict: boolean, label: string) => guard.start(minutes, strict, label), stopFocus: () => guard.stop(),
    runCommand: (json: string) => guard.command(JSON.parse(json) as Record<string, unknown>),
    settings: () => settings.all, changeSettings: (patch: Partial<Settings>) => applySettings(pick(patch)),
    secureGet: (key: string) => getSecret('app:' + key), secureSet: (key: string, value: string | null) => setSecret('app:' + key, value),
  };
  const fromVoice: Record<string, (...a: never[]) => unknown> = {
    ready: () => { earsReady(); return settings.all; },
    status: (next: VoiceStatus) => { voice = next; main.webContents.send('status', next); drawOverlay(); },
    result: (id: number, error: string | null, value: unknown) => {
      const call = waiting.get(id);
      waiting.delete(id);
      if (error !== null) call?.no(new Error(error)); else call?.ok(value);
    },
    ask: async (wav: Uint8Array, viaWake: boolean, sure: boolean) => {
      const turn = readTurn(await post('/v1/chat/hands-free', 'audio/wav', wav, deviceState(viaWake, sure)), viaWake, {
        reminders: list => reminders.replace(list), command: c => guard.command(c), expired: clearSession,
      }, sure);
      main.webContents.send('changed');
      return turn;
    },
    noteStart: (seed: string) => notes.start(seed), notePiece: (id: string, wav: Uint8Array) => notes.add(id, wav),
    noteEnd: async (id: string) => { const said = await notes.end(id); main.webContents.send('changed'); return said; },
    noteDrop: (id: string) => notes.drop(id),
  };
  const fromOverlay: Record<string, (...a: never[]) => unknown> = {
    size: (height: number) => placeOverlay(pop, Number(height) || 60),
    listen: () => setListening(true), finish: () => tellVoice('finish'), cancel: () => tellVoice('cancel'), dismiss: (key: string) => dropCard(key),
    done: (key: string) => { const c = find(key); if (c?.kind === 'reminder') reminders.markDone(c.reminder.target); dropCard(key); void doneTick(); },
    snooze: (key: string) => { const c = find(key); if (c?.kind === 'reminder') reminders.snooze(c.reminder); dropCard(key); },
    openCard: (key: string) => {
      const c = find(key);
      const path = c?.kind === 'mail' ? '/mail' : c?.kind === 'reminder' ? { task: '/tasks', event: '/calendar', nudge: '/health' }[c.reminder.type] : '/focus';
      dropCard(key);
      open(path);
    },
    extend: (key: string) => { const c = find(key); if (c?.kind === 'block') guard.extend(c.id); dropCard(key); },
  };
  const find = (key: string) => cards.find(c => c.key === key);
  const owner = new Map([[main.webContents.id, fromApp], [ears.webContents.id, fromVoice], [pop.webContents.id, fromOverlay]]);
  const run = (event: IpcMainEvent | IpcMainInvokeEvent, name: string, args: never[]) => {
    const list = owner.get(event.sender.id);
    // Only the window's own top page may call, never a frame inside it.
    if (!list || !Object.hasOwn(list, name) || event.senderFrame !== event.sender.mainFrame) throw new Error('Not allowed');
    return list[name](...args);
  };
  ipcMain.handle('call', async (event, name: string, ...args) => {
    try { return { value: await run(event, name, args as never[]) }; } catch (e) { return { error: e instanceof Error ? e.message : 'That did not work.' }; }
  });
  ipcMain.on('now', (event, name: string) => { try { event.returnValue = run(event, name, []); } catch { event.returnValue = null; } });

  if (settings.all.listen && hasSession()) void tellVoice('listen').catch(() => {});
  if (process.env.JARVIS_TEST) Object.assign(globalThis, { jarvis: { main, ears, pop, reminders, guard, addCard, tellVoice, status: () => voice } });
}

function pick(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (typeof patch.startWithWindows === 'boolean') out.startWithWindows = patch.startWithWindows;
  if (typeof patch.ringReminders === 'boolean') out.ringReminders = patch.ringReminders;
  if (typeof patch.hotkey === 'string') out.hotkey = patch.hotkey;
  return out;
}

function loadDesktop(): Desktop | null {
  if (process.platform !== 'win32') return null;
  try { return (require('./win32.cjs') as typeof import('./focus/win32.ts')).openDesktop(); } catch { return null; }
}

