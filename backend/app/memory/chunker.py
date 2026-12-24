"""Deterministic domain chunkers with SHA-256 content hashes (MEM-06, Arch §7.2)."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ChunkDraft:
    source_type: str
    source_id: str
    chunk_no: int
    content: str
    content_hash: str
    importance: float
    occurred_at: str


def compute_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _truncate_tokens(text: str, max_tokens: int = 350) -> str:
    max_chars = int(max_tokens * 3.5)
    if len(text) <= max_chars:
        return text
    return text[: max_chars - 3].rstrip() + "..."


def chunk_chat_message(msg: dict[str, Any]) -> list[ChunkDraft]:
    content = str(msg.get("content") or "").strip()
    if not content:
        return []
    role = str(msg.get("role") or "user")
    persona = str(msg.get("persona") or "assistant")
    label = "User" if role == "user" else f"Assistant ({persona})"
    rendered = _truncate_tokens(f"{label}: {content}", max_tokens=350)
    return [
        ChunkDraft(
            source_type="chat",
            source_id=str(msg["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=3.0,
            occurred_at=str(msg.get("created_at") or ""),
        )
    ]


def chunk_task(task: dict[str, Any]) -> list[ChunkDraft]:
    if task.get("deleted_at") is not None:
        return []
    title = str(task.get("title") or "").strip()
    if not title:
        return []
    kind = str(task.get("kind") or "task")
    parts = [f"{kind.title()} [P{task.get('priority', 3)} · {task.get('status', 'todo')}]: {title}"]
    if kind == "commitment" and task.get("counterparty"):
        direction = (
            "owed to me by" if task.get("direction") == "owed_to_me" else "owed by me to"
        )
        parts.append(f"Commitment {direction} {task['counterparty']}")
    if task.get("due_at"):
        parts.append(f"Due: {task['due_at']}")
    if task.get("tags"):
        parts.append("Tags: " + ", ".join(str(t) for t in task["tags"]))
    if task.get("notes"):
        parts.append(f"Notes: {task['notes']}")

    rendered = _truncate_tokens("\n".join(parts), max_tokens=320)
    prio = int(task.get("priority") or 3)
    importance = float(max(1, min(5, 6 - prio)))
    return [
        ChunkDraft(
            source_type="task",
            source_id=str(task["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=importance,
            occurred_at=str(task.get("updated_at") or task.get("created_at") or ""),
        )
    ]


def chunk_event(event: dict[str, Any]) -> list[ChunkDraft]:
    if event.get("deleted_at") is not None:
        return []
    title = str(event.get("title") or "").strip()
    if not title:
        return []
    parts = [f"Event: {title}", f"When: {event.get('start_at')} to {event.get('end_at')}"]
    if event.get("location"):
        parts.append(f"Location: {event['location']}")
    if event.get("description"):
        parts.append(f"Details: {event['description']}")

    rendered = _truncate_tokens("\n".join(parts), max_tokens=320)
    return [
        ChunkDraft(
            source_type="event",
            source_id=str(event["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=3.5,
            occurred_at=str(event.get("start_at") or event.get("updated_at") or ""),
        )
    ]


def chunk_fact(fact: dict[str, Any]) -> list[ChunkDraft]:
    if fact.get("valid_to") is not None:
        return []
    statement = str(fact.get("statement") or "").strip()
    if not statement:
        return []
    cat = str(fact.get("category") or "other")
    rendered = _truncate_tokens(f"Fact ({cat}): {statement}", max_tokens=200)
    return [
        ChunkDraft(
            source_type="fact",
            source_id=str(fact["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=float(fact.get("importance") or 3),
            occurred_at=str(fact.get("updated_at") or fact.get("created_at") or ""),
        )
    ]


def chunk_project_blocks(
    project: dict[str, Any],
    blocks: list[dict[str, Any]],
) -> list[ChunkDraft]:
    """Build block-aware chunks (200-350 tokens, ~30-token overlap, heading prefix, Arch §7.2)."""
    if project.get("archived"):
        return []
    proj_title = str(project.get("title") or "Untitled")
    proj_id = str(project["id"])
    occurred = str(project.get("last_activity_at") or project.get("updated_at") or "")
    prio = int(project.get("priority") or 3)
    importance = float(max(2.0, min(5.0, 6 - prio)))

    header_line = (
        f"Project: {proj_title} (status={project.get('status', 'not_started')}, P{prio})"
    )
    if project.get("due_date"):
        header_line += f", due {project['due_date']}"

    lines: list[str] = []
    current_heading = ""
    for b in sorted(blocks, key=lambda x: str(x.get("position") or "")):
        b_type = str(b.get("type") or "text")
        content = b.get("content") or {}
        text = str(content.get("text") or "").strip()
        if b_type in ("h1", "h2", "h3") and text:
            current_heading = text
            lines.append(f"## {text}")
        elif b_type == "todo" and text:
            mark = "x" if content.get("checked") else " "
            prefix = f"[{current_heading}] " if current_heading else ""
            lines.append(f"{prefix}- [{mark}] {text}")
        elif b_type == "link" and (text or content.get("url")):
            lines.append(f"Link: {text} ({content.get('url', '')})")
        elif text:
            prefix = f"[{current_heading}] " if current_heading else ""
            lines.append(f"{prefix}{text}")

    if not lines:
        return [
            ChunkDraft(
                source_type="project",
                source_id=proj_id,
                chunk_no=0,
                content=header_line,
                content_hash=compute_hash(header_line),
                importance=importance,
                occurred_at=occurred,
            )
        ]

    max_chars = int(320 * 3.5)  # ~1120 chars
    overlap_chars = int(30 * 3.5)  # ~105 chars
    chunks: list[ChunkDraft] = []
    buf: list[str] = [header_line]
    buf_len = len(header_line)

    for line in lines:
        if buf_len + len(line) + 1 > max_chars and len(buf) > 1:
            joined = "\n".join(buf)
            chunks.append(
                ChunkDraft(
                    source_type="project",
                    source_id=proj_id,
                    chunk_no=len(chunks),
                    content=joined,
                    content_hash=compute_hash(joined),
                    importance=importance,
                    occurred_at=occurred,
                )
            )
            # Keep ~30-token tail overlap + project header
            tail_lines: list[str] = []
            tail_len = 0
            for prev in reversed(buf[1:]):
                if tail_len + len(prev) > overlap_chars:
                    break
                tail_lines.insert(0, prev)
                tail_len += len(prev) + 1
            buf = [header_line, *tail_lines, line]
            buf_len = sum(len(x) + 1 for x in buf)
        else:
            buf.append(line)
            buf_len += len(line) + 1

    if buf:
        joined = "\n".join(buf)
        chunks.append(
            ChunkDraft(
                source_type="project",
                source_id=proj_id,
                chunk_no=len(chunks),
                content=joined,
                content_hash=compute_hash(joined),
                importance=importance,
                occurred_at=occurred,
            )
        )
    return chunks


def chunk_email_digest(digest: dict[str, Any]) -> list[ChunkDraft]:
    """Index only sanitized email metadata and digest summary (never raw body, MAIL-07)."""
    summary = str(digest.get("summary") or "").strip()
    if not summary:
        return []
    sender = str(digest.get("from_name") or digest.get("from_addr") or "Unknown sender").strip()
    subject = str(digest.get("subject") or "(No subject)").strip()
    importance_label = str(digest.get("importance") or "normal")
    parts = [f"Email [{importance_label}] from {sender}: {subject}", f"Summary: {summary}"]
    action_items = digest.get("action_items") or []
    if isinstance(action_items, list) and action_items:
        parts.append("Actions: " + "; ".join(str(x) for x in action_items[:3]))
    deadlines = digest.get("deadlines") or []
    if isinstance(deadlines, list) and deadlines:
        parts.append("Deadlines: " + "; ".join(str(x) for x in deadlines[:3]))

    rendered = _truncate_tokens("\n".join(parts), max_tokens=260)
    imp_num = 4.5 if importance_label == "high" else (3.0 if importance_label == "normal" else 2.0)
    return [
        ChunkDraft(
            source_type="email",
            source_id=str(digest["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=imp_num,
            occurred_at=str(digest.get("received_at") or digest.get("created_at") or ""),
        )
    ]


def chunk_news_item(item: dict[str, Any]) -> list[ChunkDraft]:
    """Index stored news digest title, summary, topics, and URL (NEWS-04/05)."""
    title = str(item.get("title") or "").strip()
    summary = str(item.get("summary") or "").strip()
    if not title and not summary:
        return []
    topics = item.get("topics") or []
    topic_str = ", ".join(str(t) for t in topics[:4]) if isinstance(topics, list) and topics else ""
    parts = [f"News: {title}"]
    if summary:
        parts.append(f"Summary: {summary}")
    if topic_str:
        parts.append(f"Topics: {topic_str}")
    if item.get("url"):
        parts.append(f"URL: {item['url']}")

    rendered = _truncate_tokens("\n".join(parts), max_tokens=220)
    score = float(item.get("score") or 0.5)
    importance = round(max(1.5, min(4.5, 2.0 + score * 2.5)), 2)
    return [
        ChunkDraft(
            source_type="news",
            source_id=str(item["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=importance,
            occurred_at=str(item.get("published_at") or item.get("fetched_at") or ""),
        )
    ]


def chunk_briefing(briefing: dict[str, Any]) -> list[ChunkDraft]:
    """Index generated briefing summary for historical recall (BRF-01..03)."""
    content_md = str(briefing.get("content_md") or "").strip()
    if not content_md:
        return []
    kind = str(briefing.get("kind") or "morning")
    slot_date = str(briefing.get("slot_date") or "")
    rendered = _truncate_tokens(f"Briefing ({kind} · {slot_date}):\n{content_md}", max_tokens=320)
    return [
        ChunkDraft(
            source_type="briefing",
            source_id=str(briefing["id"]),
            chunk_no=0,
            content=rendered,
            content_hash=compute_hash(rendered),
            importance=3.2,
            occurred_at=str(briefing.get("created_at") or slot_date),
        )
    ]


def chunk_note(note: dict[str, Any]) -> list[ChunkDraft]:
    """Index a note's title, summary, and points so old ideas can be recalled (NOTE-04)."""
    if note.get("deleted_at"):
        return []
    points = note.get("points")
    lines = [str(note.get("summary") or "")]
    lines += [f"- {p}" for p in points] if isinstance(points, list) else []
    if not "".join(lines).strip():
        lines = [str(note.get("transcript") or "")]
    head = f"Note: {note.get('title') or 'Untitled'}"
    chunks: list[str] = []
    current = head
    for line in lines:
        if len(current) + len(line) > 1100 and current != head:
            chunks.append(current)
            current = head
        current += f"\n{line}"
    chunks.append(current)
    return [
        ChunkDraft(
            source_type="note",
            source_id=str(note["id"]),
            chunk_no=i,
            content=(text := _truncate_tokens(chunk)),
            content_hash=compute_hash(text),
            importance=3.6,
            occurred_at=str(note.get("created_at") or ""),
        )
        for i, chunk in enumerate(chunks[:12])
    ]
