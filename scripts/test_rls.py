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

    # 5. Phase 1 planner tables isolation (projects, project_blocks, tasks, events)
    created_ids: dict[str, str] = {}
    try:
        st, proj_rows = _request(
            "POST",
            f"{base_url}/rest/v1/projects",
            headers={**headers_a, "Prefer": "return=representation"},
            body={"user_id": user_a, "title": "RLS Test Project"},
        )
        if st in (200, 201) and isinstance(proj_rows, list) and proj_rows:
            proj_id = proj_rows[0]["id"]
            created_ids["projects"] = proj_id

            st, blk_rows = _request(
                "POST",
                f"{base_url}/rest/v1/project_blocks",
                headers={**headers_a, "Prefer": "return=representation"},
                body={
                    "user_id": user_a,
                    "project_id": proj_id,
                    "position": "V",
                    "type": "text",
                    "content": {"text": "Secret note"},
                },
            )
            assert st in (200, 201) and blk_rows, f"A block insert failed: {st} {blk_rows}"
            created_ids["project_blocks"] = blk_rows[0]["id"]

            st, task_rows = _request(
                "POST",
                f"{base_url}/rest/v1/tasks",
                headers={**headers_a, "Prefer": "return=representation"},
                body={"user_id": user_a, "project_id": proj_id, "title": "RLS Test Task"},
            )
            assert st in (200, 201) and task_rows, f"A task insert failed: {st} {task_rows}"
            created_ids["tasks"] = task_rows[0]["id"]

            st, evt_rows = _request(
                "POST",
                f"{base_url}/rest/v1/events",
                headers={**headers_a, "Prefer": "return=representation"},
                body={
                    "user_id": user_a,
                    "project_id": proj_id,
                    "title": "RLS Test Event",
                    "start_at": "2026-12-20T10:00:00Z",
                    "end_at": "2026-12-20T11:00:00Z",
                },
            )
            assert st in (200, 201) and evt_rows, f"A event insert failed: {st} {evt_rows}"
            created_ids["events"] = evt_rows[0]["id"]

            # User B cannot read, update, or delete any of User A's planner rows
            for table, row_id in created_ids.items():
                st_r, rows_b = _request(
                    "GET",
                    f"{base_url}/rest/v1/{table}?id=eq.{row_id}",
                    headers=headers_b,
                )
                assert st_r == 200 and rows_b == [], f"RLS read leak on {table}: {rows_b}"

                st_d, del_b = _request(
                    "DELETE",
                    f"{base_url}/rest/v1/{table}?id=eq.{row_id}",
                    headers={**headers_b, "Prefer": "return=representation"},
                )
                assert st_d in (200, 204, 403, 404) and not del_b, (
                    f"RLS delete leak on {table}: {st_d} {del_b}"
                )

            # User B cannot attach a block to User A's project
            st_x, _ = _request(
                "POST",
                f"{base_url}/rest/v1/project_blocks",
                headers={**headers_b, "Prefer": "return=representation"},
                body={
                    "user_id": user_b,
                    "project_id": proj_id,
                    "position": "W",
                    "type": "text",
                    "content": {"text": "Injected block"},
                },
            )
            assert st_x in (401, 403, 409), f"Cross-user project_block insert allowed: {st_x}"
        elif st == 404:
            print("Note: Phase 1 tables (0002) not applied yet; skipped planner RLS checks.")
        else:
            raise AssertionError(f"Unexpected projects insert status: {st} {proj_rows}")
    finally:
        for table in ("events", "tasks", "project_blocks", "projects"):
            row_id = created_ids.get(table)
            if row_id:
                _request("DELETE", f"{base_url}/rest/v1/{table}?id=eq.{row_id}", headers=headers_a)

    # 6. Phase 4 Gmail tables (gmail_accounts is backend-only; email_digests is select-own)
    st_ga, ga_rows = _request(
        "GET",
        f"{base_url}/rest/v1/gmail_accounts?select=user_id",
        headers=headers_a,
    )
    if st_ga == 200:
        assert ga_rows == [], f"RLS leak! Authenticated user saw gmail_accounts: {ga_rows}"
    elif st_ga != 404:
        assert st_ga in (401, 403), f"Unexpected gmail_accounts status: {st_ga}"

    st_ed, _ = _request(
        "POST",
        f"{base_url}/rest/v1/email_digests",
        headers={**headers_a, "Prefer": "return=representation"},
        body={
            "user_id": user_a,
            "gmail_message_id": "test-msg",
            "received_at": "2026-12-16T00:00:00Z",
            "importance": "low",
            "summary": "Should be denied",
        },
    )
    if st_ed != 404:
        assert st_ed in (401, 403), f"Client insert into email_digests should be denied: {st_ed}"

    # 7. Phase 5 News tables (news_sources is user CRUD isolated; news_items is select-own)
    st_ns, ns_rows = _request(
        "POST",
        f"{base_url}/rest/v1/news_sources",
        headers={**headers_a, "Prefer": "return=representation"},
        body={
            "user_id": user_a,
            "name": "RLS Test Source",
            "url": "https://example.com/news",
        },
    )
    if st_ns in (200, 201) and isinstance(ns_rows, list) and ns_rows:
        ns_id = ns_rows[0]["id"]
        try:
            st_ns_b, ns_rows_b = _request(
                "GET",
                f"{base_url}/rest/v1/news_sources?id=eq.{ns_id}",
                headers=headers_b,
            )
            assert st_ns_b == 200 and ns_rows_b == [], (
                f"RLS leak on news_sources: {ns_rows_b}"
            )
        finally:
            _request(
                "DELETE",
                f"{base_url}/rest/v1/news_sources?id=eq.{ns_id}",
                headers=headers_a,
            )
    elif st_ns != 404:
        raise AssertionError(f"Unexpected news_sources insert status: {st_ns}")

    st_ni, _ = _request(
        "POST",
        f"{base_url}/rest/v1/news_items",
        headers={**headers_a, "Prefer": "return=representation"},
        body={
            "user_id": user_a,
            "url": "https://example.com/item-1",
            "canonical_url": "https://example.com/item-1",
            "title": "Should be denied",
            "content_hash": "abc",
        },
    )
    if st_ni != 404:
        assert st_ni in (401, 403), f"Client insert into news_items should be denied: {st_ni}"

    # 8. Phase 6 Briefings & job_runs (job_runs is backend-only; briefings is select-own)
    st_jr, jr_rows = _request(
        "GET",
        f"{base_url}/rest/v1/job_runs?select=id",
        headers=headers_a,
    )
    if st_jr == 200:
        assert jr_rows == [], f"RLS leak! Authenticated user saw job_runs: {jr_rows}"
    elif st_jr != 404:
        assert st_jr in (401, 403), f"Unexpected job_runs status: {st_jr}"

    st_br, _ = _request(
        "POST",
        f"{base_url}/rest/v1/briefings",
        headers={**headers_a, "Prefer": "return=representation"},
        body={
            "user_id": user_a,
            "kind": "morning",
            "slot_date": "2026-12-17",
            "content_md": "Should be denied",
        },
    )
    if st_br != 404:
        assert st_br in (401, 403), f"Client insert into briefings should be denied: {st_br}"

    print("RLS check passed: cross-user isolation and role escalation guard verified.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
