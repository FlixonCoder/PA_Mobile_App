"""RLS verification script for User A vs User B isolation (P0-2, AUTH-05, HARD-13).

Required environment variables:
  SUPABASE_URL
  SUPABASE_ANON_KEY
  TEST_USER_A_EMAIL
  TEST_USER_A_PASSWORD
  TEST_USER_B_EMAIL
  TEST_USER_B_PASSWORD
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any


def _request(
    method: str,
    url: str,
    headers: dict[str, str],
    body: dict[str, Any] | None = None,
) -> tuple[int, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            parsed = raw
        return err.code, parsed


def sign_in(base_url: str, anon_key: str, email: str, password: str) -> tuple[str, str]:
    status, payload = _request(
        "POST",
        f"{base_url}/auth/v1/token?grant_type=password",
        headers={
            "apikey": anon_key,
            "Content-Type": "application/json",
        },
        body={"email": email, "password": password},
    )
    if status != 200 or not isinstance(payload, dict) or "access_token" not in payload:
        raise RuntimeError(f"Sign-in failed for {email} (status={status})")
    return str(payload["access_token"]), str(payload["user"]["id"])


def main() -> int:
    required = [
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "TEST_USER_A_EMAIL",
        "TEST_USER_A_PASSWORD",
        "TEST_USER_B_EMAIL",
        "TEST_USER_B_PASSWORD",
    ]
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        print(f"Missing env vars: {', '.join(missing)}", file=sys.stderr)
        return 2

    base_url = os.environ["SUPABASE_URL"].rstrip("/")
    anon_key = os.environ["SUPABASE_ANON_KEY"]

    token_a, user_a = sign_in(
        base_url, anon_key, os.environ["TEST_USER_A_EMAIL"], os.environ["TEST_USER_A_PASSWORD"]
    )
    token_b, user_b = sign_in(
        base_url, anon_key, os.environ["TEST_USER_B_EMAIL"], os.environ["TEST_USER_B_PASSWORD"]
    )

    if user_a == user_b:
        print("TEST_USER_A and TEST_USER_B must be distinct users.", file=sys.stderr)
        return 2

    headers_a = {
        "apikey": anon_key,
        "Authorization": f"Bearer {token_a}",
        "Content-Type": "application/json",
    }
    headers_b = {
        "apikey": anon_key,
        "Authorization": f"Bearer {token_b}",
        "Content-Type": "application/json",
    }

    # 1. User A can read own profile
    st, rows = _request(
        "GET",
        f"{base_url}/rest/v1/profiles?user_id=eq.{user_a}&select=user_id,role,display_name",
        headers=headers_a,
    )
    assert st == 200 and isinstance(rows, list) and len(rows) == 1, f"A own select failed: {st}"

    # 2. User B cannot read User A's profile
    st, rows_b = _request(
        "GET",
        f"{base_url}/rest/v1/profiles?user_id=eq.{user_a}&select=user_id",
        headers=headers_b,
    )
    assert st == 200 and rows_b == [], f"RLS leak! User B saw User A's profile: {rows_b}"

    # 3. User B cannot update User A's profile
    st, upd_b = _request(
        "PATCH",
        f"{base_url}/rest/v1/profiles?user_id=eq.{user_a}",
        headers={**headers_b, "Prefer": "return=representation"},
        body={"display_name": "Hacked"},
    )
    assert st in (200, 403, 404) and (not upd_b), f"RLS leak! User B updated User A: {st} {upd_b}"

    # 4. User A cannot escalate own role to owner
    st, esc = _request(
        "PATCH",
        f"{base_url}/rest/v1/profiles?user_id=eq.{user_a}",
        headers={**headers_a, "Prefer": "return=representation"},
        body={"role": "owner"},
    )
    if st in (200, 204):
        st_check, check_rows = _request(
            "GET",
            f"{base_url}/rest/v1/profiles?user_id=eq.{user_a}&select=role",
            headers=headers_a,
        )
        assert st_check == 200 and check_rows and check_rows[0]["role"] != "owner", (
            "Role escalation succeeded!"
        )

    print("RLS check passed: cross-user isolation and role escalation guard verified.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
