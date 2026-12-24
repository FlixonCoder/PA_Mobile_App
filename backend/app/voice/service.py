"""One spoken turn: wake check, lock limits, tools, and a short spoken reply (VOICE-01..08)."""

from __future__ import annotations

import re
import time
from collections import deque
from datetime import UTC, datetime
from difflib import SequenceMatcher
from typing import TYPE_CHECKING, Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field

from app.agents.executor import NO, YES
from app.agents.live import AppState, live_state, today_line
from app.agents.prompts import CORE_SYSTEM_PROMPT, sanitize_assistant_output
from app.agents.tools import LOCKED_TOOLS, select_tool_names
from app.db.repos.chat import (
    create_assistant_message,
    get_recent_messages,
    insert_user_message_idempotent,
    update_assistant_message,
)
from app.db.repos.memory import get_pinned_facts
from app.db.repos.scheduler import get_user_profile, list_upcoming_reminders
from app.db.repos.usage import get_user_daily_tokens
from app.errors import APIError
from app.notifications.push import resolve_timezone
from app.scheduler.reminders import materialize_reminders_for_user

if TYPE_CHECKING:
    from app.state import AppServices

_STOP = {
    "stop", "cancel", "never mind", "nevermind", "nothing", "go away", "that's all", "thats all",
    "that is all", "goodbye", "bye", "ok bye", "no thanks", "no thank you",
}  # fmt: skip
# What Whisper writes for near-silence. Only trusted as speech right after the wake phrase.
_PHANTOM = {"", "you", "thank you", "thanks for watching", "thank you for watching", "bye", "uh"}
_SOUNDALIKE = {
    "travis", "charles", "darwin", "service", "services", "jar", "jars", "harvest", "john",
    "javed", "nervous", "jacket", "jasmine", "marvin", "arvind",
}  # fmt: skip
_NOTE = re.compile(
    r"\b(?:(?:take|make|start|record|save|write)\s+(?:down\s+)?(?:a|an|this|my|the)\s+"
    r"(?:quick\s+|voice\s+|new\s+)?(?:note|idea|memo)|note (?:this|something|it) down|"
    r"brain ?dump|(?:i(?:'ve| have)?(?: just)?(?: got| had)?|got|have) (?:an|this|a new|another)"
    r" idea)\b[\s:,.!-]*",
    re.I,
)
_HARD = re.compile(
    r"\b(?:plan|resched\w*|move|every|all my|clear|cancel|between|before|after|fit|swap)\b", re.I
)

VOICE_PROMPT = (
    "You are speaking aloud. Reply in one to three short, natural sentences with "
    "no markdown, lists, links, IDs, or emoji. Say times the way people do, such as half past "
    "four. Be calm, warm, and quick, with a light dry wit when it suits. After a change, say what "
    "you did in a few words. Speech recognition can mishear, so read names and numbers sensibly "
    "and ask one short question only if a wrong guess would matter. When a tool result says "
    "awaiting_user_confirmation, name the items and ask them to say yes to confirm."
)
LOCKED_PROMPT = (
    " The {device} is LOCKED, so the speaker may not be the owner. You can add reminders, tasks, "
    "events, notes, and health entries, start a focus session, and answer general questions. You "
    "cannot read out, change, or delete anything saved. For that, ask them to unlock the {device} "
    "and say it again. Never hint at what is saved."
)


# Long enough for both uploads to arrive, short enough that repeating yourself still works.
SAME_CALL_SECONDS = 8.0


class AppMinutes(BaseModel):
    app: str = Field(max_length=60)
    minutes: int = Field(ge=0, le=1440)


class DeviceState(BaseModel):
    """What the phone reports with each clip. Missing values mean the stricter choice."""

    device: Literal["phone", "computer"] = "phone"
    locked: bool = True
    wake: bool = False
    screen_min: int | None = Field(default=None, ge=0, le=1440)
    pickups: int | None = Field(default=None, ge=0, le=5000)
    apps: list[AppMinutes] = Field(default_factory=list, max_length=8)
    focus: str | None = Field(default=None, max_length=80)


class VoiceMemory:
    """Short-lived, in-memory context for one speaker's back-and-forth."""

    def __init__(self) -> None:
        self.turns: deque[tuple[float, bool, str, str]] = deque(maxlen=6)
        self.pending: tuple[float, list[str]] | None = None
        self.last_wake: tuple[float, str, str] | None = None

    def heard_elsewhere(self, device: str, text: str) -> bool:
        """A phone and a computer in one room both hear the phrase. Only the first one acts."""
        now, said = time.monotonic(), text.casefold()
        last = self.last_wake
        if (
            last is not None
            and last[1] != device
            and now - last[0] < SAME_CALL_SECONDS
            and SequenceMatcher(None, last[2], said).ratio() >= 0.55
        ):
            return True
        self.last_wake = (now, device, said)
        return False

    def history(self, *, locked: bool) -> list[dict[str, str]]:
        out: list[dict[str, str]] = []
        for at, was_locked, said, answered in self.turns:
            # A locked phone only recalls turns that were also spoken while it was locked.
            if time.monotonic() - at < 300 and (was_locked or not locked):
                out += [
                    {"role": "user", "content": said},
                    {"role": "assistant", "content": answered},
                ]
        return out


def strip_wake(text: str) -> tuple[str, bool]:
    """Return the request without the wake phrase, and whether it was really addressed to us."""
    words = text.strip().split()
    head = [re.sub(r"[^a-z]", "", w.lower()) for w in words[:6]]
    for i, word in enumerate(head):
        if len(word) >= 5 and SequenceMatcher(None, word, "jarvis").ratio() >= 0.75:
            return " ".join(words[i + 1 :]).lstrip(" ,.!?-"), True
    return text.strip(), not any(word in _SOUNDALIKE for word in head[:4])


def _reply(answer: str, *, listen: bool = False, **extra: Any) -> dict[str, Any]:
    return {"answer": answer, "listen": listen, **extra}


async def handle_turn(
    services: AppServices, user_id: UUID, transcript: str, device: DeviceState
) -> dict[str, Any]:
    text = transcript.strip()
    memory = services.voice_memory.setdefault(user_id, VoiceMemory())
    if device.wake:
        text, addressed = strip_wake(text)
        if not addressed or memory.heard_elsewhere(device.device, text):
            return _reply("")
        if not text:
            return _reply("Yes?", listen=True)
    plain = text.strip(" .!?,").casefold().replace("’", "'")
    if plain in _STOP or (not device.wake and plain in _PHANTOM):
        memory.pending = None
        return _reply("")

    async with services.get_user_lock(user_id):
        if memory.pending is not None:
            asked_at, action_ids = memory.pending
            memory.pending = None
            fresh = time.monotonic() - asked_at < 120
            if fresh and NO.match(plain):
                for action_id in action_ids:
                    await services.executor.reject_action(user_id, action_id)
                return _reply("Okay, I've left everything as it is.", listen=True)
            if fresh and YES.match(plain):
                if device.locked:
                    return _reply(f"Please unlock your {device.device} to confirm that.")
                failed = 0
                for action_id in action_ids:
                    try:
                        await services.executor.confirm_action(user_id, action_id)
                    except APIError:
                        failed += 1
                done = "Done." if not failed else "I couldn't finish all of it. Check the app."
                return _reply(
                    done, listen=True, changed=True, reminders=await _reminders(services, user_id)
                )

        note = _NOTE.search(text[:90])
        if note:
            rest = text[note.end() :].strip()
            return _reply("Go ahead, I'm listening.", mode="note", text=rest)

        return await _assistant_turn(services, user_id, text, device, memory)


async def _reminders(services: AppServices, user_id: UUID) -> list[dict[str, Any]]:
    """The full upcoming list, so the phone can set its alarms without opening the app."""
    await materialize_reminders_for_user(user_id, services.db)
    return await list_upcoming_reminders(user_id, services.db)


async def _assistant_turn(
    services: AppServices, user_id: UUID, text: str, device: DeviceState, memory: VoiceMemory
) -> dict[str, Any]:
    quota = services.settings.daily_token_limit
    if quota > 0 and await get_user_daily_tokens(user_id, services.db) >= quota:
        return _reply("I've used today's AI allowance. Your tasks and calendar still work.")

    profile = await get_user_profile(user_id, services.db)
    zone = str((profile or {}).get("timezone") or "Asia/Kolkata")
    try:
        tz = resolve_timezone(zone)
    except ValueError:
        zone, tz = "Asia/Kolkata", resolve_timezone("Asia/Kolkata")
    now = datetime.now(UTC).astimezone(tz)
    context = [today_line(now)]
    voice_rules = VOICE_PROMPT
    if device.locked:
        voice_rules += LOCKED_PROMPT.replace("{device}", device.device)
    system = [
        {"role": "system", "content": CORE_SYSTEM_PROMPT},
        {"role": "system", "content": voice_rules},
    ]
    spoken = memory.history(locked=device.locked)
    previous = next((m["content"] for m in reversed(spoken) if m["role"] == "user"), "")
    # Opening screens needs the app in front, which a spoken request can't count on.
    names = (select_tool_names(text, previous) | {"web_search"}) - {"app_control"}
    if device.locked:
        names &= LOCKED_TOOLS
        history = spoken
    else:
        facts = await get_pinned_facts(user_id, services.db, limit=8)
        known = [str(f["statement"]) for f in facts if f.get("statement")]
        if name := str((profile or {}).get("display_name") or "").split(" ")[0]:
            known.insert(0, f"The user's first name is {name}.")
        if known:
            system.append({"role": "system", "content": "Known facts:\n- " + "\n- ".join(known)})
        if device.screen_min is not None:
            apps = ", ".join(f"{a.app} {a.minutes} min" for a in device.apps[:5])
            context.append(
                f"{device.device.capitalize()} today, live: {device.screen_min} min screen time, "
                + (f"{device.pickups} pickups. " if device.pickups else "")
                + apps
            )
        context.append(
            await live_state(
                user_id,
                services.db,
                tz,
                now,
                app=AppState(
                    device=device.device, microphone=True, listening=device.wake or None,
                    focus=device.focus,
                ),  # fmt: skip
                full=False,
            )
        )
        rows = await get_recent_messages(user_id, services.db, limit=6)
        history = [
            {"role": str(r["role"]), "content": str(r["content"])[:600]}
            for r in rows
            if r.get("role") in ("user", "assistant") and str(r.get("content") or "").strip()
        ]

    _, user_row = await insert_user_message_idempotent(
        user_id,
        services.db,
        client_msg_id=uuid4(),
        content=text[:4000],
        persona="assistant",
    )
    message = "<context>\n" + "\n".join(context) + f"\n</context>\n\n{text}"
    row = await create_assistant_message(
        user_id, services.db, persona="assistant", tier="mid", model="voice"
    )
    message_id = str(row["id"])
    cards: list[dict[str, Any]] = []
    try:
        raw, cards, usage = await services.executor.run_tool_loop(
            user_id,
            messages=[*system, *history, {"role": "user", "content": message}],
            tier="max" if _HARD.search(text) else "mid",
            toolset="all",
            tool_names=frozenset(names),
            tainted=False,
            groq=services.groq,
            reasoning_effort="low",
            message_id=message_id,
            source_text=text,
            private=device.locked,
            timezone=zone,
            without=frozenset({"app_control"}),
        )
    except APIError:
        await update_assistant_message(
            user_id, services.db, message_id, content="Voice reply failed.", status="failed"
        )
        raise
    answer = _speakable(raw) or "Done."
    await update_assistant_message(
        user_id,
        services.db,
        message_id,
        content=answer,
        status="complete",
        tokens_in=usage.get("tokens_in"),
        tokens_out=usage.get("tokens_out"),
        cards=[c for c in cards if c.get("type") not in ("device", "undo")] or None,
    )
    memory.turns.append((time.monotonic(), device.locked, text, answer))
    proposed = [str(c["action_id"]) for c in cards if c.get("status") == "proposed"]
    if proposed:
        memory.pending = (time.monotonic(), proposed)
    changed = any(c.get("status") == "applied" or c.get("type") == "undo" for c in cards)
    result = _reply(answer, listen=True, changed=changed)
    commands = [
        {"command": c["command"], **c["args"]} for c in cards if c.get("type") == "device"
    ]
    if commands:
        result["commands"] = commands
    if changed:
        result["reminders"] = await _reminders(services, user_id)
    return result


def _speakable(text: str) -> str:
    clean = sanitize_assistant_output(text)
    clean = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", clean)
    clean = re.sub(r"https?://\S+", "", clean)
    clean = re.sub(r"[*_`#>|]+", "", clean)
    clean = " ".join(clean.split())
    if len(clean) <= 900:
        return clean
    cut = clean[:900]
    return cut[: max(cut.rfind(". "), cut.rfind("? "), 200) + 1]
