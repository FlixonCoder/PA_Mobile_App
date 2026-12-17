"""Phase 0 Spike S-2 (P0-7): Probe Groq model IDs, parameters, and rate-limit headers.

Reads GROQ_KEY_1..5 from backend/.env (or process env) and models from backend/app/llm/models.yaml.
Never prints API keys; refers to keys strictly by label (k1..k5).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

import httpx
import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
ENV_PATH = REPO_ROOT / "backend" / ".env"
MODELS_PATH = REPO_ROOT / "backend" / "app" / "llm" / "models.yaml"
GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models"


def _load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, val = stripped.split("=", 1)
        os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


def _list_models(client: httpx.Client, key_label: str, api_key: str) -> int:
    resp = client.get(
        GROQ_MODELS_URL,
        headers={"Authorization": f"Bearer {api_key}"},
    )
    if resp.status_code != 200:
        print(f"[{key_label}] GET /models failed ({resp.status_code}): {resp.text[:200]}", file=sys.stderr)
        return 1
    data = resp.json().get("data") or []
    ids = sorted(str(item.get("id")) for item in data if item.get("id"))
    print(f"Available models for {key_label} ({len(ids)}):")
    for model_id in ids:
        print(f"  - {model_id}")
    return 0


def _probe_model(
    client: httpx.Client,
    api_key: str,
    model: str,
    extra: dict[str, Any],
) -> tuple[int, dict[str, str], str]:
    payload: dict[str, Any] = {
        "model": model,
        "messages": [{"role": "user", "content": 'Reply with JSON: {"ok": true}'}],
        "max_completion_tokens": 32,
        **extra,
    }
    resp = client.post(
        GROQ_CHAT_URL,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json=payload,
    )
    rl_headers = {
        k: v
        for k, v in resp.headers.items()
        if k.lower().startswith("x-ratelimit-") or k.lower() == "retry-after"
    }
    note = ""
    if resp.status_code != 200:
        try:
            err = resp.json().get("error", {})
            note = str(err.get("message", ""))[:120]
        except Exception:
            note = resp.text[:120]
    return resp.status_code, rl_headers, note


def _probe_json_schema(client: httpx.Client, api_key: str, model: str) -> tuple[int, bool]:
    payload: dict[str, Any] = {
        "model": model,
        "messages": [{"role": "user", "content": "Return ok=true."}],
        "max_completion_tokens": 48,
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "ping",
                "strict": True,
                "schema": {
                    "type": "object",
                    "properties": {"ok": {"type": "boolean"}},
                    "required": ["ok"],
                    "additionalProperties": False,
                },
            },
        },
    }
    resp = client.post(
        GROQ_CHAT_URL,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json=payload,
    )
    if resp.status_code != 200:
        return resp.status_code, False
    try:
        content = resp.json()["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        return 200, isinstance(parsed, dict) and parsed.get("ok") is True
    except Exception:
        return resp.status_code, False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Probe Groq models and rate-limit headers.")
    parser.add_argument(
        "--list-models",
        action="store_true",
        help="List all model IDs accessible to k1 and exit.",
    )
    args = parser.parse_args(argv)

    _load_env_file(ENV_PATH)
    keys = [(f"k{i}", os.environ.get(f"GROQ_KEY_{i}", "").strip()) for i in range(1, 6)]
    configured = [(label, key) for label, key in keys if key]
    if not configured:
        print("No GROQ_KEY_1..5 found in backend/.env or environment.", file=sys.stderr)
        return 2

    with httpx.Client(timeout=20.0) as client:
        if args.list_models:
            label, key = configured[0]
            return _list_models(client, label, key)

        cfg = yaml.safe_load(MODELS_PATH.read_text(encoding="utf-8"))
        models: list[str] = list((cfg.get("limits") or {}).keys())

        for idx, (label, key) in enumerate(configured):
            for model in models:
                extra: dict[str, Any] = {}
                if "gpt-oss" in model:
                    extra["reasoning_effort"] = "low"
                status, headers, note = _probe_model(client, key, model, extra)
                schema_ok = None
                if idx == 0 and status == 200:
                    _, schema_ok = _probe_json_schema(client, key, model)
                print(
                    json.dumps(
                        {
                            "key": label,
                            "model": model,
                            "status": status,
                            "json_schema_ok": schema_ok,
                            "headers": headers,
                            "note": note,
                        }
                    )
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
