# tabs

A private assistant for Android and Windows, built with Expo, Electron, FastAPI, Supabase and Groq. Your planner, chat, memory and four personas share a single conversation.

| Folder | What it holds |
| --- | --- |
| [`backend/`](backend) | The server both apps talk to |
| [`mobile/`](mobile) | The Android app, and the screens both apps show |
| [`desktop/`](desktop/README.md) | The Windows app: tray, shortcut, pop-up, and its own “Hey Jarvis” |
| [`supabase/migrations/`](supabase/migrations) | Database changes, run in order |
| [`docs/`](docs) | Requirements, architecture, runbook |

<img src="docs/tabs-chat.png" width="273" alt="Tabs home screen with sample account data"> <img src="docs/tabs-voice.png" width="273" alt="Tabs listening screen">

## Try it

Tap the **radio icon** and choose **Start listening**. Then say “Hey Jarvis” and carry straight on: “Hey Jarvis, move my lab to four.” After an answer, just reply. You don't need the phrase again. Say “Hey Jarvis” over an answer to interrupt it.

- **Orb or pulse button:** start talking without the phrase.
- **Small microphone:** dictate into the message box and review before sending.
- **“Hey Jarvis, I have an idea”:** talk for up to ten minutes. You get a short note with every point, and your exact words are kept underneath.

| Phone is | Jarvis can | Jarvis can't |
| --- | --- | --- |
| Unlocked | Read, add, move, edit, and delete tasks and events, check mail, log health, control focus | Delete several items without a “yes” |
| Locked | Add tasks, events, notes, meals, water, and exercise, start a focus session, answer general questions | Read out, change, or delete anything saved |

**More → Health** tracks food (typed, spoken, or photographed), water, exercise, sleep, weight, and steps you enter. **More → Focus** shows screen time and blocks apps, Reels, and Shorts. **More → Notes & Ideas** holds everything you've talked out.

In an existing conversation, tap **+** for shortcuts. The greeting and orb appear in an empty thread. Use the persona menu to change how Jarvis answers without starting over.

| Ask Jarvis | What happens |
| --- | --- |
| “Hey Jarvis, what's next?” or `/today` | Lists remaining events and open deadlines from your planner in your profile timezone. |
| “Find me an hour tomorrow” or `/free` | Checks your in-app calendar for openings of at least an hour between 08:00 and 21:00. |
| “Remind me to call Anya tomorrow at 4 pm” | Uses task tools and your reminder settings. Check the returned task card. |
| `/event Design review next Friday 2–3 pm` | Books it and warns you about any overlap. |
| `/mail`, `/news`, `/search <query>`, `/priorities` | Runs a focused read-only request. Mail needs a connected inbox. |
| `/brief morning`, `/brief evening`, `/brief weekly` | Requests a fresh briefing. |
| `/help` | Shows more commands, including memory and persona controls. |

## Update an existing installation to 2.0

Do these in order. The new app needs the new database tables and backend.

1. **Database:** open Supabase → SQL Editor, paste [`supabase/migrations/0008_jarvis.sql`](supabase/migrations/0008_jarvis.sql), and run it once.
2. **Backend:** push to the branch that Render deploys and wait for the deploy to finish. No new environment variables are needed.
3. **App:** build a new APK. The voice service, alarms, and focus guard are native code, so an over-the-air update isn't enough.

   ```powershell
   Set-Location mobile
   npm ci
   npx eas-cli build --platform android --profile preview
   ```

4. **Phone:** install the APK over the old one, open it, and allow what it asks for:
   - Microphone and notifications, when you first start listening.
   - **Radio icon → Keep running in the background.**
   - **More → Focus → Usage access** and **Focus guard**. If Android says “Restricted setting”, open App info, tap ⋮, and choose **Allow restricted settings** first.

Keep the service role, Groq keys, and Google credentials only on the server. The phone gets the three public variables in [mobile/.env.example](mobile/.env.example).

## Add the Windows app

1. **Database:** run [`supabase/migrations/0009_desktop.sql`](supabase/migrations/0009_desktop.sql) once.
2. **Backend:** push, and wait for Render to deploy.
3. **Computer:** double-click `desktop\Build Jarvis.cmd`.

See [desktop/README.md](desktop/README.md) for how to use it and how it differs from the phone.

## Local development

From the project root in PowerShell, use a configured `backend/.env` and `mobile/.env`. For a physical phone use an API address reachable from that phone.

```powershell
Set-Location backend
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt -r requirements-dev.txt
python -m uvicorn app.main:app --reload
```

In a second terminal run `Set-Location mobile`, `npm ci` and `npm start`. The web client uses port 8081 by default. Browser microphone access needs localhost or HTTPS.

To check Jarvis against the real model with made-up data, run `python ../scripts/try_jarvis.py` from `backend`. It uses only your Groq keys and never touches your account.

For a local native Android build, run `npm run prepare:voice` from `mobile` before `npx expo run:android`. EAS runs this automatically. The script checks pinned SHA-256 hashes for the voice models. See [voice credits and licenses](mobile/modules/tabs-voice/NOTICE.md). The wake model is for personal, non-commercial use. Expo Go and the web app lack the native features.

## Voice, alarms, and planner behavior

- The wake phrase is detected on the phone with openWakeWord. Silero VAD decides when you've finished. Audio leaves the phone only after the phrase or a tap, and goes to your backend and Groq Whisper. It isn't stored on the server.
- The phone holds a separate voice credential, encrypted in the Android keystore. It lasts 30 days, renews when you open the app, opens only the voice endpoints, and stops working after **Sign out all devices**.
- A spoken note is saved on the phone piece by piece until it's transcribed. If the connection drops, the app finishes it next time you open it.
- Reminders are Android alarms set on the phone, so they work offline and without Firebase. A task with a day but no time rings at 09:00.
- Mail is checked three times a day. The phone asks the backend itself and shows an alert only for mail that needs you that day. Change the times in **More → Mail Digest**.
- Every message carries a short live picture of the app: your week, open tasks, projects, today's health, recent changes, and what this device allows. Nothing from it is sent while the device is locked.
- Your own requests apply at once, with Undo, in every part of the app. Deleting several things asks first, and you can answer by typing “yes”. Anything prompted by mail, news, or web content always asks first.
- The server checks what the model does. It refuses a date on the wrong weekday, reads times as your local time, finds items by name, and sends back any reply that is blank or claims a change that didn't happen.
- A message starts with about 1,600 to 2,300 tokens of tools, and Jarvis can load the rest when it needs them. Groq allows 8,000 tokens a minute for each account and model, so very fast back-and-forth can hit a short wait.
- `/today` and `/free` use no chat model tokens. They still require the backend and Supabase. The calendar check uses the same daily, weekly, weekday and monthly recurrence expansion as reminders. It declines to infer availability from more than 100 candidate calendar rows. Free time reflects calendar events only.
- Focused commands skip the classifier. Voice uses Groq's separate audio quota.
- An overlapping event is booked with a warning that names the clash. Say “undo that” to reverse the last change.
