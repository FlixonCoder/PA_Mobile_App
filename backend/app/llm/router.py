"""Rule + fast-tier classifier router (LLM-02, PERS-05, Arch §6.2)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from app.agents.personas import PERSONA_DEFAULT_EFFORT, PersonaName, ReasoningEffort
from app.llm.client import GroqClient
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
ToolsetName = Literal["none", "planner", "info", "all"]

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
_THINK_HARD_RE = re.compile(r"\bthink\s+hard\b", re.IGNORECASE)
_DASHBOARD_KEYWORD_RE = re.compile(
    r"\b(projects?|tasks?|todos?|to-?do|meetings?|calendars?|schedules?|events?|"
    r"dashboards?|settings?|timezones?|quiet\s+hours?|memory|facts?|news|mails?|emails?|"
    r"reminders?|notes?|briefings?|deadlines?|commitments?|link)\b",
    re.IGNORECASE,
)

_CLASSIFIER_SYSTEM = (
    "Classify the user message into compact JSON with keys: "
    '{"intent": "smalltalk|personal_query|plan_schedule|manage_items|mail|'
    'news|web_search|advice_reflect|other", '
    '"complexity": "low|med|high", "needs_retrieval": boolean, '
    '"toolset": "none|planner|info|all", "followup": boolean}. '
    'Use toolset "all" whenever the user mentions projects, tasks, calendar, '
    'meetings, dashboard data, settings, mail, news, or memory. Return JSON only.'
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


def select_tier_from_classification(
    *,
    intent: IntentName,
    complexity: ComplexityLevel,
    persona: PersonaName,
    toolset: ToolsetName,
) -> TierName:
    """Apply Architecture §6.2 tier routing rules."""
    if intent == "smalltalk":
        return "fast"
    if complexity == "high" or toolset == "all" or intent == "plan_schedule":
        return "max"
    if intent == "advice_reflect" and persona in ("mentor", "critic"):
        return "max"
    if persona == "motivator":
        return "mid"
    return "mid"


class MessageRouter:
    """Routes incoming user messages using rules first and fast-tier classification second."""

    def __init__(self, groq_client: GroqClient | None = None) -> None:
        self._groq = groq_client

    async def route(
        self,
        content: str,
        *,
        active_persona: PersonaName = "assistant",
        user_id: UUID | None = None,
    ) -> RoutePlan:
        stripped = content.strip()

        slash_match = _SLASH_RE.match(stripped)
        if slash_match:
            cmd = slash_match.group(1).lower()
            args = (slash_match.group(2) or "").strip()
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

        intent: IntentName = "other"
        complexity: ComplexityLevel = "med"
        needs_retrieval = False
        toolset: ToolsetName = "none"

        if self._groq is not None and self._groq._pool.key_labels:
            try:
                res = await self._groq.complete(
                    tier="fast",
                    messages=[
                        {"role": "system", "content": _CLASSIFIER_SYSTEM},
                        {"role": "user", "content": cleaned[:600]},
                    ],
                    lane="interactive",
                    purpose="router_classify",
                    user_id=user_id,
                    max_output=80,
                    reasoning_effort="low",
                    response_format={"type": "json_object"},
                )
                parsed = json.loads(res.content)
                if isinstance(parsed, dict):
                    raw_intent = parsed.get("intent")
                    if raw_intent in (
                        "smalltalk",
                        "personal_query",
                        "plan_schedule",
                        "manage_items",
                        "mail",
                        "news",
                        "web_search",
                        "advice_reflect",
                        "other",
                    ):
                        intent = raw_intent
                    raw_comp = parsed.get("complexity")
                    if raw_comp in ("low", "med", "high"):
                        complexity = raw_comp
                    needs_retrieval = bool(parsed.get("needs_retrieval", False))
                    raw_tools = parsed.get("toolset")
                    if raw_tools in ("none", "planner", "info", "all"):
                        toolset = raw_tools
                if intent == "mail":
                    needs_retrieval = True
                    if toolset == "none":
                        toolset = "info"
                elif intent == "news":
                    needs_retrieval = True
                    if toolset == "none":
                        toolset = "info"
                elif intent == "web_search":
                    if toolset == "none":
                        toolset = "info"
            except Exception:
                # Safe deterministic fallback if classifier fails
                intent = "advice_reflect" if effective_persona in ("mentor", "critic") else "other"

        tier = select_tier_from_classification(
            intent=intent,
            complexity=complexity,
            persona=effective_persona,
            toolset=toolset,
        )
        if toolset == "none" and _DASHBOARD_KEYWORD_RE.search(cleaned):
            toolset = "all"
            if tier == "fast":
                tier = "mid"
        if tier == "fast":
            effort = "low"

        return RoutePlan(
            handler="llm",
            tier=tier,
            intent=intent,
            complexity=complexity,
            needs_retrieval=needs_retrieval,
            toolset=toolset,
            reasoning_effort=effort,
            effective_persona=effective_persona,
            cleaned_content=cleaned,
            persona_overridden=overridden,
        )
