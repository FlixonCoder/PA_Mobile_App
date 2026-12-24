"""Deterministic message router (LLM-02, PERS-05, Arch §6.2).

A small model used to sort messages first. When it guessed "no tools", the assistant could only
talk about a change and never make it, so every real request now gets tools.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.agents.personas import PERSONA_DEFAULT_EFFORT, PersonaName, ReasoningEffort
from app.llm.registry import TierName

IntentName = Literal[
    "smalltalk",
    "personal_query",
    "plan_schedule",
    "manage_items",
    "mail",
    "news",
    "web_search",
    "advice_reflect",
    "other",
]
ComplexityLevel = Literal["low", "med", "high"]
ToolsetName = Literal[
    "none", "planner", "info", "all", "task", "event", "mail", "news", "search", "priorities"
]

# Focused commands bypass classification and only expose tools needed for that request.
_SHORTCUTS: dict[str, tuple[IntentName, ToolsetName, str]] = {
    "task": ("manage_items", "task", "Create a task for this request: "),
    "event": ("manage_items", "event", "Schedule this event. Check for overlaps first: "),
    "mail": ("mail", "mail", "Check my email digests for: "),
    "news": ("news", "news", "Get my news digest for: "),
    "search": ("web_search", "search", "Search the web and cite sources for: "),
    "priorities": (
        "plan_schedule", "priorities",
        "Check my projects and deadlines. Suggest the next priority and explain why. ",
    ),
}

_GREETING_RE = re.compile(
    r"^(?:(?:hi|hello|hey)(?:\s+there)?|yo|sup|good\s+(?:morning|afternoon|evening|night)|"
    r"thanks?|thank\s+you|thx|ok|okay|cool|got\s+it|nice|great|bye|gn|gm)[!.\s]*$",
    re.IGNORECASE,
)
_PERSONA_OVERRIDE_RE = re.compile(
    r"^@(assistant|mentor|critic|motivator)\b[\s:,-]*(.*)$",
    re.IGNORECASE | re.DOTALL,
)
_SLASH_RE = re.compile(r"^/([a-z]+)(?:\s+(.*))?$", re.IGNORECASE | re.DOTALL)
_DAILY_QUESTIONS = {
    "what's on my plate today": "/today",
    "what's on my calendar today": "/today",
    "what's next": "/today",
    "show me my day": "/today",
    "what does my day look like": "/today",
    "what's my schedule today": "/today",
    "when am i free for an hour tomorrow": "/free",
    "find me an hour tomorrow": "/free",
    "find free 1-hour slots tomorrow": "/free",
    "give me my morning briefing": "/brief morning",
    "give me my evening briefing": "/brief evening",
    "give me my weekly review": "/brief weekly",
    "summarize my recent important mail": "/mail recent important mail",
    "which project should i focus on next": "/priorities",
}
_THINK_HARD_RE = re.compile(r"\bthink\s+hard\b", re.IGNORECASE)
# Questions the planner can't answer but old conversations might.
_RECALL_RE = re.compile(
    r"\b(?:remember|recall|told you|i said|we (?:talked|discussed|decided|spoke)|last time|"
    r"earlier|before|previously|you know about|who is|who's|my (?:goals?|preferences?|habits?|"
    r"favou?rite|plan for)|what do i (?:like|want|think))\b",
    re.I,
)
_PLAN_RE = re.compile(
    r"\b(?:plan|organi[sz]e|prioriti[sz]e|resched\w*|rearrange|strategy|compare|review|brief|"
    r"every|all my|each)\b",
    re.I,
)


@dataclass
class RoutePlan:
    handler: Literal["slash", "llm"]
    tier: TierName
    intent: IntentName
    complexity: ComplexityLevel
    needs_retrieval: bool
    toolset: ToolsetName
    reasoning_effort: ReasoningEffort
    effective_persona: PersonaName
    cleaned_content: str
    slash_command: str | None = None
    slash_args: str = ""
    persona_overridden: bool = False


def extract_persona_override(
    content: str,
    default_persona: PersonaName,
) -> tuple[PersonaName, str, bool]:
    match = _PERSONA_OVERRIDE_RE.match(content.strip())
    if not match:
        return default_persona, content.strip(), False
    chosen = match.group(1).lower()
    remainder = match.group(2).strip() or content.strip()
    if chosen in ("assistant", "mentor", "critic", "motivator"):
        return chosen, remainder, True  # type: ignore[return-value]
    return default_persona, content.strip(), False


class MessageRouter:
    """Sends greetings to the small model, commands to their handler, and the rest to tools."""

    async def route(
        self,
        content: str,
        *,
        active_persona: PersonaName = "assistant",
        user_id: UUID | None = None,
    ) -> RoutePlan:
        stripped = content.strip()

        spoken = re.sub(r"^(?:hey[, ]+)?(?:tabs|jarvis)[,!:. ]+", "", stripped, flags=re.I).strip()
        question = spoken.lower().rstrip("?.! ").replace("’", "'").replace("what is ", "what's ")
        stripped = _DAILY_QUESTIONS.get(question, stripped)
        if spoken.lower().startswith("remind me to "):
            stripped = "/task " + spoken
        elif spoken.lower().startswith("search the web for "):
            stripped = "/search " + spoken[len("search the web for "):]
        slash_match = _SLASH_RE.match(stripped)
        if slash_match:
            cmd = slash_match.group(1).lower()
            args = (slash_match.group(2) or "").strip()
            if cmd in _SHORTCUTS and (args or cmd in {"mail", "news", "priorities"}):
                shortcut_intent, scope, instruction = _SHORTCUTS[cmd]
                return RoutePlan(
                    handler="llm",
                    tier="mid",
                    intent=shortcut_intent,
                    complexity="med",
                    needs_retrieval=False,
                    toolset=scope,
                    reasoning_effort="low",
                    effective_persona=active_persona,
                    cleaned_content=instruction + (args or "recent items"),
                )
            return RoutePlan(
                handler="slash",
                tier="fast",
                intent="other",
                complexity="low",
                needs_retrieval=False,
                toolset="none",
                reasoning_effort="low",
                effective_persona=active_persona,
                cleaned_content=stripped,
                slash_command=cmd,
                slash_args=args,
            )

        effective_persona, cleaned, overridden = extract_persona_override(
            stripped, active_persona
        )
        effort: ReasoningEffort = (
            "high" if _THINK_HARD_RE.search(cleaned) else PERSONA_DEFAULT_EFFORT[effective_persona]
        )

        # Rule 1: short greetings / thanks / acks -> fast tier, no retrieval, no tools
        if len(cleaned) <= 48 and _GREETING_RE.match(cleaned):
            return RoutePlan(
                handler="llm",
                tier="fast",
                intent="smalltalk",
                complexity="low",
                needs_retrieval=False,
                toolset="none",
                reasoning_effort="low",
                effective_persona=effective_persona,
                cleaned_content=cleaned,
                persona_overridden=overridden,
            )

        planning = bool(_PLAN_RE.search(cleaned)) or len(cleaned) > 280
        # The larger model picks tools far more reliably, and one good turn costs less than three
        # bad ones. The key pool falls back to smaller models when it is busy.
        tier: TierName = "max"
        if not planning and effort != "high":
            effort = "low"

        return RoutePlan(
            handler="llm",
            tier=tier,
            intent="plan_schedule" if planning else "manage_items",
            complexity="high" if planning else "med",
            needs_retrieval=bool(_RECALL_RE.search(cleaned)),
            toolset="all",
            reasoning_effort=effort,
            effective_persona=effective_persona,
            cleaned_content=cleaned,
            persona_overridden=overridden,
        )
