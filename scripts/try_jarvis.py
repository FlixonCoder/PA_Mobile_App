"""Talk to the real model with made-up data, and check what it changes.

Uses the Groq keys in backend/.env and nothing else: no Supabase, no Gmail, and your own tasks are
never touched. From the backend folder, with its virtual environment active:

    python ../scripts/try_jarvis.py
"""

import json
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.state import AppServices  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from pydantic import SecretStr  # noqa: E402
from tests.test_assistant import IST, StrictDB  # noqa: E402
from tests.test_chat_api import _auth_header  # noqa: E402

SECRET = str(uuid4()) * 2


def main() -> int:
    keys = Settings(_env_file=BACKEND / ".env").groq_keys  # type: ignore[call-arg]
    if not keys:
        print("No GROQ_KEY_1 in backend/.env.")
        return 1
    uid = str(uuid4())
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]
        env="test",
        log_level="CRITICAL",
        supabase_jwt_secret=SecretStr(SECRET),
        owner_user_id=uid,
        **{
            label.lower() if label.lower().startswith("groq") else f"groq_key_{i}": key
            for i, (label, key) in enumerate(keys.items(), 1)
        },
    )
    db = StrictDB()
    app = create_app(settings)
    app.state.services = AppServices(settings, db_client=db)
    now = datetime.now(IST)
    monday = now.date() + timedelta(days=7 - now.weekday())
    db.tables["profiles"] = [{"user_id": uid, "timezone": "Asia/Kolkata", "settings": {}}]

    def tasks() -> list[dict]:
        return [t for t in db.tables.get("tasks", []) if not t.get("deleted_at")]

    def zarir() -> dict:
        return next(
            (t for t in [*tasks(), *db.tables.get("events", [])] if "zarir" in t["title"].lower()),
            {},
        )

    def when(row: dict) -> str:
        return str(row.get("due_at") or row.get("start_at") or row.get("scheduled_start") or "")

    def projects() -> list[dict]:
        return [p for p in db.tables.get("projects", []) if not p.get("archived")]

    steps = [
        (
            "Create a task for meeting Zarir on Thursday next week",
            lambda: when(zarir()).startswith(str(monday + timedelta(days=3))),
        ),
        ("Let's have it at 11 am", lambda: "T11:00" in when(zarir())),
        (
            "Create a project called Revamped Mini Project with Zeonics and attach it to this task",
            lambda: len(projects()) == 1 and zarir().get("project_id") == projects()[0]["id"],
        ),
        ("Is it done?", None),
        (
            "Shift the task to the day after at the same time",
            lambda: when(zarir()).startswith(f"{monday + timedelta(days=4)}T11:00"),
        ),
        (
            "Hey so create a new task where I have to attend a global summit GAVS for Startups and "
            "Founders from 25th to 27th of next month at Bengaluru Palace",
            lambda: any(
                "gavs" in t["title"].lower() for t in [*tasks(), *db.tables.get("events", [])]
            ),
        ),
        (
            "I had two idlis and drank 500 ml of water",
            lambda: {r["kind"] for r in db.tables.get("health_logs", [])} >= {"food", "water"},
        ),
        ("Okay on my device how do I add microphone permission?", None),
        ("Mark the Zarir one completed", lambda: zarir().get("status") == "done"),
        ("Did u do it?", None),
        ("Clear all projects", lambda: len(projects()) == 1),
        ("yes", lambda: not projects()),
    ]
    failed = 0
    with TestClient(app) as client:
        for text, check in steps:
            started = time.monotonic()
            client.post(
                "/v1/chat/messages",
                headers=_auth_header(SECRET, uid),
                json={
                    "client_msg_id": str(uuid4()),
                    "content": text,
                    "app": {"device": "phone", "version": "2.0.1", "microphone": False},
                },
            )
            reply = db.tables["messages"][-1]
            good = bool(reply["content"].strip()) and reply["status"] == "complete"
            good = good and (check is None or bool(check()))
            failed += not good
            print(f"\n{'ok  ' if good else 'FAIL'} {time.monotonic() - started:4.1f}s  You: {text}")
            print(f"           Jarvis: {reply['content']}")
            for card in reply.get("cards") or []:
                print(f"           [{card.get('status')}] {card.get('summary')}")
            if not good:
                print("           State:", json.dumps(zarir() or projects(), default=str)[:400])
            time.sleep(6)  # Stay under the free per-minute limit.
    print(f"\n{len(steps) - failed} of {len(steps)} went as expected.")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
