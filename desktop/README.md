# Jarvis for Windows

Sits next to the clock until you call it. It uses the same account, backend, and data as the phone app.

## Install

1. In Supabase → SQL Editor, run [`0009_desktop.sql`](../supabase/migrations/0009_desktop.sql) once.
2. Push, and let Render deploy the backend. Do this after step 1, because the new backend reads the new column.
3. Double-click **Build Jarvis.cmd**. It needs [Node.js](https://nodejs.org) 22.13 or newer and `mobile/.env`, which you already have from the phone build. The first run takes several minutes.
4. Sign in. Jarvis then stays in the tray and starts with Windows.

The app isn't signed with a paid certificate, so Windows may show “Windows protected your PC”. Choose **More info → Run anyway**. You built this file yourself, on this computer.

To update, run **Build Jarvis.cmd** again. To remove it, use Windows Settings → Apps → Jarvis, which also deletes the sign-in saved on this computer.

## Use

| Do this | To |
| --- | --- |
| Press **Ctrl + Alt + J** in any app | Talk to Jarvis. Press it again when you've finished, or just pause |
| Say **“Hey Jarvis”** | The same, hands-free. Turn it on from the tray icon, the first pop-up, or the radio icon |
| Say **“go to sleep”**, “that’s all”, or “thanks, Jarvis” | End the conversation. A falling tone confirms it. “Hey Jarvis” wakes it again |
| Right-click the tray icon | Talk, talk out an idea, start a focus session, turn listening on or off, quit |
| Click the tray icon | Open the full app |

Answers, reminders, and urgent mail appear in a small pop-up at the bottom right. It never takes the keyboard from what you're doing. Closing the main window leaves Jarvis running.

## What differs from the phone

- **Focus** covers apps and sites. A site is recognised by its browser tab title and blocked by minimising the browser until you close that tab. Titles are checked and dropped, never saved or sent. Reels and Shorts can't be blocked apart from the rest of Instagram or YouTube here.
- **Limits are separate** for each device. Thirty minutes of YouTube on the phone doesn't use up the computer's allowance.
- **Reminders** ring on both. Turn the computer's off in the radio menu. Anything due while the computer was locked or asleep appears when you're back.
- **Both devices hear “Hey Jarvis”?** The first to reach the backend answers. The other stays quiet.
- **Locked computer:** the same rule as the phone. Jarvis can add things, but won't read out, change, or delete.
- **Half-heard calls:** on Normal and Keen, a doubtful “Hey Jarvis” is checked on your server first. If you weren't calling, nothing shows and nothing sounds. Strict never sends a doubtful clip.
- **Microphone:** with “Hey Jarvis” on, Windows shows its microphone icon all the time. With it off, the microphone opens only while you're talking.

## Folders

```
desktop/
├─ Build Jarvis.cmd    Double-click to build and install
├─ src/
│  ├─ main/            Background process: tray, shortcut, reminders, mail, notes, backend calls
│  │  └─ focus/        App and site limits
│  ├─ voice/           Hidden window: microphone, “Hey Jarvis”, speech
│  ├─ overlay/         The pop-up
│  ├─ preload/         The only functions each window may call
│  └─ shared/          Types used by all of them
├─ scripts/            Build steps
├─ assets/             Icons
└─ test/
```

The main window shows the screens in `../mobile`, built for a wide window, so a change to a screen reaches both apps. `mobile/src/lib/desktop.ts` lists what the desktop adds.

`build/`, `release/`, `models/*.onnx`, `.cache/`, and `node_modules/` are generated and ignored by git.

## Develop

```powershell
npm ci
npm run build       # Voice models, screens, code
npm start           # Rebuilds src/ and opens the app
npm run typecheck
npm test
```

After changing a screen in `mobile`, run `npm run ui` first.

## Security

- The app holds only the three public values from `mobile/.env`. Groq, Google, and service-role keys stay on the server.
- Your sign-in and the 30-day voice key are encrypted with your Windows account. The voice key never reaches a window.
- Each window runs sandboxed on its own origin and can call only its own short list of functions. Web links open in your normal browser.
- Voice models are checked against pinned SHA-256 hashes. The wake model is for personal, non-commercial use. See [voice credits](../mobile/modules/tabs-voice/NOTICE.md).
