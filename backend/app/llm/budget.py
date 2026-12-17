"""Token estimation, EMA calibration, and budgeted context packing (LLM-05, Arch §6.4)."""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any


@dataclass
class TokenEstimator:
    """Estimates prompt tokens and learns an EMA correction factor per model."""

    calibration: dict[str, float] = field(default_factory=dict)
    alpha: float = 0.25

    def estimate_text(self, text: str, model: str | None = None) -> int:
        if not text:
            return 0
        raw = math.ceil(len(text) / 3.5 * 1.1)
        factor = self.calibration.get(model, 1.0) if model else 1.0
        return max(1, math.ceil(raw * factor))

    def estimate_messages(
        self,
        messages: Sequence[dict[str, Any]],
        model: str | None = None,
    ) -> int:
        total = 0
        for msg in messages:
            content = msg.get("content")
            text = content if isinstance(content, str) else ""
            total += 6 + self.estimate_text(text, model=model)
        return total

    def calibrate(self, model: str, estimated_tokens: int, actual_tokens: int) -> None:
        if estimated_tokens <= 0 or actual_tokens <= 0:
            return
        ratio = max(0.5, min(2.0, actual_tokens / estimated_tokens))
        prev = self.calibration.get(model, 1.0)
        self.calibration[model] = round((1.0 - self.alpha) * prev + self.alpha * ratio, 4)


def pack_context(
    *,
    core_prompt: str,
    persona_prompt: str,
    pinned_facts: list[str],
    rolling_summary: str,
    history: list[dict[str, str]],
    user_message: str,
    max_input_tokens: int,
    estimator: TokenEstimator,
    model: str | None = None,
    retrieved_chunks: list[str] | None = None,
    live_data: str = "",
) -> tuple[list[dict[str, str]], int]:
    """Assemble cache-friendly prompt blocks and trim lowest-priority blocks if over budget.

    Trim order (Arch §6.4):
      1. retrieved_chunks (lowest-priority / tail first)
      2. older history messages
      3. rolling_summary truncation
      4. live_data compression
      5. trailing pinned_facts beyond top 5 (core prompt and top 5 pinned facts are never trimmed)
    """
    chunks = list(retrieved_chunks or [])
    hist = list(history)
    summary = rolling_summary.strip()
    live = live_data.strip()
    facts = list(pinned_facts[:10])

    def build() -> list[dict[str, str]]:
        msgs: list[dict[str, str]] = [
            {"role": "system", "content": core_prompt},
            {"role": "system", "content": persona_prompt},
        ]
        state_parts: list[str] = []
        if facts:
            state_parts.append("Pinned facts:\n" + "\n".join(f"- {f}" for f in facts))
        if summary:
            state_parts.append(f"Rolling summary:\n{summary}")
        if state_parts:
            msgs.append({"role": "system", "content": "\n\n".join(state_parts)})

        msgs.extend(hist)

        user_parts: list[str] = []
        if live:
            user_parts.append(f"[Live context]\n{live}")
        if chunks:
            user_parts.append("[Retrieved context]\n" + "\n".join(chunks))
        user_parts.append(user_message)
        msgs.append({"role": "user", "content": "\n\n".join(user_parts)})
        return msgs

    messages = build()
    est = estimator.estimate_messages(messages, model=model)

    while est > max_input_tokens and chunks:
        chunks.pop()
        messages = build()
        est = estimator.estimate_messages(messages, model=model)

    while est > max_input_tokens and hist:
        hist.pop(0)
        messages = build()
        est = estimator.estimate_messages(messages, model=model)

    if est > max_input_tokens and summary:
        summary = summary[: max(0, len(summary) // 2)]
        messages = build()
        est = estimator.estimate_messages(messages, model=model)
        if est > max_input_tokens:
            summary = ""
            messages = build()
            est = estimator.estimate_messages(messages, model=model)

    if est > max_input_tokens and live:
        live = ""
        messages = build()
        est = estimator.estimate_messages(messages, model=model)

    while est > max_input_tokens and len(facts) > 5:
        facts.pop()
        messages = build()
        est = estimator.estimate_messages(messages, model=model)

    return messages, est


def shrink_messages_for_retry(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Drop the oldest half of non-system history messages before retrying after a 413."""
    if len(messages) <= 2:
        return messages
    system_msgs = [m for m in messages[:-1] if m.get("role") == "system"]
    history_msgs = [m for m in messages[:-1] if m.get("role") != "system"]
    last_user = messages[-1]

    if history_msgs:
        keep_from = max(1, len(history_msgs) // 2)
        trimmed_history = history_msgs[keep_from:]
        return [*system_msgs, *trimmed_history, last_user]

    # If no history left, truncate final user message content as last resort
    content = last_user.get("content", "")
    if len(content) > 400:
        return [*system_msgs, {"role": last_user["role"], "content": content[len(content) // 2 :]}]
    return messages
