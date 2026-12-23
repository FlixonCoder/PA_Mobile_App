# tabs

A private Android assistant built with Expo, FastAPI, Supabase and Groq. Your planner, chat, memory and four personas share a single conversation.

<img src="docs/tabs-chat.png" width="273" alt="Tabs home screen with sample account data"> <img src="docs/tabs-voice.png" width="273" alt="Tabs listening screen">

## Try it

Tap the microphone or the animated orb. Speak for up to 45 seconds, tap **Finish**, then review your draft and send it. Cancel discards the recording. The speaker in the header toggles automatic read-aloud for this session. The smaller speaker beside a reply reads just that message.

In an existing conversation, tap **+** for shortcuts. The greeting and orb appear in an empty thread. Use the persona menu to change how Tabs answers without starting over.

| Ask Tabs | What happens |
| --- | --- |
| “Hey Tabs, what's next?” or `/today` | Lists remaining events and open deadlines from your planner in your profile timezone. |
| “Find me an hour tomorrow” or `/free` | Checks your in-app calendar for openings of at least an hour between 08:00 and 21:00. |
| “Remind me to call Anya tomorrow at 4 pm” | Uses task tools and your reminder settings. Check the returned task card. |
| `/event Design review next Friday 2–3 pm` | Checks the proposed time. Overlaps require confirmation. |
| `/mail`, `/news`, `/search <query>`, `/priorities` | Runs a focused read-only request. Mail needs a connected inbox. |
| `/brief morning`, `/brief evening`, `/brief weekly` | Requests a fresh briefing. |
| `/help` | Shows more commands, including memory and persona controls. |

## Update the existing Android installation

1. Let any queued messages finish in the old app. Tabs stores new unsent messages separately for each account. It leaves the old shared outbox untouched because those drafts have no verified owner.
2. Deploy the updated `backend/` to the existing Render service with its current configuration. Check `/health` and confirm the configured Groq project can use [Whisper Large V3 Turbo](https://console.groq.com/docs/speech-to-text). This update needs no new database migrations or phone-side secrets.
3. Check that the existing EAS preview environment provides the three public variables listed in [mobile/.env.example](mobile/.env.example). Use the deployed HTTPS URL for `EXPO_PUBLIC_API_BASE_URL`. Keep the service role, Groq keys and Google credentials only on the server.
4. Build a fresh APK from the same Expo account and signing key. The microphone and speech modules require a native build.

```powershell
Set-Location mobile
npm ci
npx eas-cli build --platform android --profile preview
```

5. Install the APK on the phone as an update. Verify the existing chat, microphone permission, speech playback, an overlapping meeting proposal, and a test reminder on the physical device.

The app label and new URL scheme are `tabs`. The Android package, EAS slug, project ID, original URL scheme and lock settings remain compatible with Pilot. If installing for the first time, follow the [release checklist](docs/release-checklist.md) and [operations runbook](docs/runbook.md) for the existing infrastructure.

## Local development

From the project root in PowerShell, use a configured `backend/.env` and `mobile/.env`. For a physical phone use an API address reachable from that phone.

```powershell
Set-Location backend
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt -r requirements-dev.txt
python -m uvicorn app.main:app --reload
```

In a second terminal run `Set-Location mobile`, `npm ci` and `npm start`. The web client uses port 8081 by default. Browser microphone access needs localhost or HTTPS.

## Voice and planner behavior

- Recording starts only on tap. The app requests microphone permission on demand. Finishing or reaching 45 seconds sends the clip to the authenticated `POST /v1/chat/transcribe` endpoint. It accepts M4A and WebM up to 2 MiB, uses the existing Groq key pool and returns text only. It does not store audio or run chat tools. The app cleans up its temporary recording after use. Read-aloud uses the device's speech engine.
- `/today` and `/free` use no chat model tokens. They still require the backend and Supabase. The calendar check uses the same daily, weekly, weekday and monthly recurrence expansion as reminders. It declines to infer availability from more than 100 candidate calendar rows. Free time reflects calendar events only.
- Focused commands skip the classifier and use a smaller tool list. The updated default persona adds about 80 estimated prompt tokens to model-driven turns. Voice uses Groq's separate audio quota.
- Existing low-risk creates can still apply immediately with Undo. Check the action card for the recorded time and status. A proposal still needs your confirmation. Tabs does not listen in the background or wake on a phrase.
