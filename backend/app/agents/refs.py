"""Turn what the model calls an item ("7d15f794", "Meeting with Zarir") into its real ID.

Short IDs save tokens, and a title works too, so one wrong character in a 36-character ID no
longer makes a request fail.
"""

from __future__ import annotations

import re
from typing import Any
from uuid import UUID

from app.db.client import SupabaseRestClient
from app.db.repos.planner import list_events, list_projects, list_tasks
from app.errors import APIError

_FULL = re.compile(r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$", re.I)
KIND_OF = {"task_id": "task", "event_id": "event", "project_id": "project"}


def short(value: Any) -> str:
    text = str(value or "")
    return text[:8] if _FULL.match(text) else text


def _a(kind: str) -> str:
    return f"an {kind}" if kind == "event" else f"a {kind}"


def _plain(text: Any) -> str:
    return re.sub(r"[^\w]+", " ", str(text or "").casefold()).strip()


async def rows_of(
    user_id: UUID, db: SupabaseRestClient, kind: str, *, deleted: bool = False
) -> list[dict[str, Any]]:
    if kind == "task":
        return await list_tasks(user_id, db, include_deleted=deleted, limit=50)
    if kind == "event":
        return await list_events(user_id, db, limit=50)
    return await list_projects(user_id, db, include_archived=deleted, limit=50)


def _open_first(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    live = [
        r for r in rows if r.get("status") not in ("done", "dropped") and not r.get("deleted_at")
    ]
    return live or rows


def match(rows: list[dict[str, Any]], ref: str) -> list[dict[str, Any]]:
    """Exact ID, then the start of an ID, then the same title, then a title containing the words."""
    by_id = [r for r in rows if str(r.get("id")) == ref]
    if by_id:
        return by_id
    if re.fullmatch(r"[0-9a-f-]{6,36}", ref, re.I):
        found = [r for r in rows if str(r.get("id")).lower().startswith(ref.lower())]
        if found:
            return found
    want = _plain(ref)
    if len(want) < 2:
        return []
    same = [r for r in rows if _plain(r.get("title")) == want]
    if same:
        return _open_first(same)
    words = set(want.split())
    near = [r for r in rows if words <= set(_plain(r.get("title")).split())]
    return _open_first(near)


async def resolve(
    user_id: UUID, db: SupabaseRestClient, kind: str, ref: str, *, deleted: bool = False
) -> str:
    ref = ref.strip().strip("[]\"“”'")
    if _FULL.match(ref):
        return ref
    found = match(await rows_of(user_id, db, kind, deleted=deleted), ref)
    if len(found) == 1:
        return str(found[0]["id"])
    if found:
        options = "; ".join(
            f"{short(r['id'])} “{r.get('title')}”"
            + (
                f" {str(r.get('due_at') or r.get('start_at'))[:10]}"
                if r.get("due_at") or r.get("start_at")
                else ""
            )
            for r in found[:6]
        )
        raise APIError(
            409, "AMBIGUOUS", f"{len(found)} {kind}s match “{ref}”: {options}. Pick by ID."
        )
    for other in ("task", "event", "project"):
        if other == kind:
            continue
        elsewhere = match(await rows_of(user_id, db, other), ref)
        if elsewhere:
            row = elsewhere[0]
            raise APIError(
                404,
                "WRONG_KIND",
                f"“{row.get('title')}” is {_a(other)}, not {_a(kind)}. "
                f"Use the {other} tools with {other}_id {short(row['id'])}.",
            )
    raise APIError(404, "NOT_FOUND", f"No {kind} matches “{ref}”. Check LIVE STATE or list them.")
