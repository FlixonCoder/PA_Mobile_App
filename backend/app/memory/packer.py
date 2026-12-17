"""Context packer with randomized per-request nonce delimiters for untrusted data (HARD-02)."""

from __future__ import annotations

import json
import secrets
from dataclasses import dataclass
from typing import Any, Literal

UntrustedSource = Literal["email", "news", "web"]


@dataclass(frozen=True)
class UntrustedItem:
    source: UntrustedSource
    label: str
    payload: dict[str, Any]


def build_user_context_block(
    *,
    now_iso: str,
    timezone: str,
    retrieved_snippets: list[str],
    live_data: str = "",
    untrusted_items: list[UntrustedItem] | None = None,
    user_message: str,
) -> tuple[str, bool]:
    """Wrap volatile context + untrusted payloads using a fresh nonce; return (text, tainted)."""
    nonce = secrets.token_hex(4)
    untrusted = untrusted_items or []
    tainted = len(untrusted) > 0

    parts: list[str] = [f"now={now_iso} timezone={timezone}"]
    if live_data.strip():
        parts.append(f"Live data:\n{live_data.strip()}")
    if retrieved_snippets:
        parts.append("Retrieved memory:\n" + "\n".join(retrieved_snippets))

    for item in untrusted:
        safe_json = json.dumps(item.payload, ensure_ascii=True)
        # Strip any accidental closing tag matching our random nonce (defense in depth)
        safe_json = safe_json.replace("</untrusted", "[blocked-tag]")
        parts.append(
            f'<untrusted nonce="{nonce}" source="{item.source}" label="{item.label}">\n'
            f"{safe_json}\n"
            f"</untrusted>"
        )

    context_block = f'<context nonce="{nonce}">\n' + "\n\n".join(parts) + "\n</context>"
    return f"{context_block}\n\n{user_message}", tainted
