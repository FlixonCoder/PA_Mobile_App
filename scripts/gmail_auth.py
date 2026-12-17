"""One-time local Desktop OAuth script for Pilot Gmail read-only integration (P4-2, MAIL-01).

Run inside backend/.venv on the owner's laptop:
  cd backend
  python ..\scripts\gmail_auth.py

Requires:
  - backend/credentials.json (Google Desktop-app OAuth client JSON, git-ignored)
  - backend/.env with SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TOKEN_ENC_KEY, OWNER_USER_ID

Security:
  - Requests ONLY https://www.googleapis.com/auth/gmail.readonly
  - Encrypts refresh_token with Fernet (TOKEN_ENC_KEY) before writing gmail_accounts
  - NEVER prints refresh tokens, access tokens, or OAuth authorization codes
"""

from __future__ import annotations

import base64
import hashlib
import html
import http.server
import json
import os
import secrets
import sys
import threading
import urllib.parse
import webbrowser
from pathlib import Path

import httpx

GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_OAUTH_ENDPOINT = "https://oauth2.googleapis.com/token"
GMAIL_PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile"


def _load_env_file(path: Path) -> dict[str, str]:
    vals: dict[str, str] = {}
    if not path.exists():
        return vals
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        vals[k.strip()] = v.strip().strip("'\"")
    return vals


def _load_desktop_client(creds_path: Path) -> tuple[str, str]:
    if not creds_path.exists():
        raise FileNotFoundError(
            f"Missing {creds_path}. Download your Desktop-app OAuth JSON from Google Cloud Console."
        )
    data = json.loads(creds_path.read_text(encoding="utf-8"))
    section = data.get("installed") or data.get("web") or {}
    client_id = str(section.get("client_id") or "").strip()
    client_secret = str(section.get("client_secret") or "").strip()
    if not client_id or not client_secret:
        raise ValueError("credentials.json missing client_id or client_secret")
    return client_id, client_secret


def _make_pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return verifier, challenge


def _capture_oauth_code(auth_url: str, expected_state: str, port: int = 0) -> tuple[str, str]:
    result: dict[str, str] = {}
    done = threading.Event()

    class _CallbackHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            state = (qs.get("state") or [""])[0]
            if state != expected_state:
                result["error"] = "OAuth state mismatch"
                body = "<h1>Pilot OAuth Failed</h1><p>State mismatch. Close this tab.</p>"
            elif "error" in qs:
                result["error"] = str(qs["error"][0])
                safe_err = html.escape(result["error"])
                body = f"<h1>Pilot OAuth Cancelled</h1><p>{safe_err}</p>"
            else:
                result["code"] = (qs.get("code") or [""])[0]
                body = "<h1>Pilot Gmail Connected</h1><p>You may close this browser tab.</p>"

            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body.encode("utf-8"))
            done.set()

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    server = http.server.HTTPServer(("127.0.0.1", port), _CallbackHandler)
    actual_port = server.server_address[1]
    redirect_uri = f"http://127.0.0.1:{actual_port}/callback"
    full_url = f"{auth_url}&redirect_uri={urllib.parse.quote(redirect_uri, safe='')}"

    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        print(f"Opening Google consent screen on http://127.0.0.1:{actual_port} ...")
        opened = webbrowser.open(full_url)
        if not opened:
            print("Open this URL manually in your browser:\n" + full_url)
        if not done.wait(timeout=180):
            raise TimeoutError("Timed out waiting for OAuth callback (180s)")
    finally:
        server.shutdown()
        server.server_close()

    if "error" in result:
        raise RuntimeError(f"Google OAuth failed: {result['error']}")
    code = result.get("code", "")
    if not code:
        raise RuntimeError("No authorization code received")
    return code, redirect_uri


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    backend_dir = root / "backend"
    sys.path.insert(0, str(backend_dir))

    from app.gmail.crypto import encrypt_refresh_token

    env_vals = _load_env_file(backend_dir / ".env")
    supabase_url = (
        os.environ.get("SUPABASE_URL") or env_vals.get("SUPABASE_URL") or ""
    ).rstrip("/")
    service_key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or env_vals.get("SUPABASE_SERVICE_ROLE_KEY")
        or ""
    ).strip()
    token_enc_key = (
        os.environ.get("TOKEN_ENC_KEY") or env_vals.get("TOKEN_ENC_KEY") or ""
    ).strip()
    owner_user_id = (
        os.environ.get("OWNER_USER_ID") or env_vals.get("OWNER_USER_ID") or ""
    ).strip()

    if not all([supabase_url, service_key, token_enc_key, owner_user_id]):
        print(
            "Missing required config in backend/.env: "
            "SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TOKEN_ENC_KEY, OWNER_USER_ID",
            file=sys.stderr,
        )
        return 2

    client_id, client_secret = _load_desktop_client(backend_dir / "credentials.json")
    verifier, challenge = _make_pkce_pair()
    state = secrets.token_urlsafe(24)

    query = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "response_type": "code",
            "scope": GMAIL_READONLY_SCOPE,
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    code, redirect_uri = _capture_oauth_code(f"{GOOGLE_AUTH_URL}?{query}", state)

    with httpx.Client(timeout=20.0) as client:
        token_resp = client.post(
            GOOGLE_OAUTH_ENDPOINT,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "code": code,
                "code_verifier": verifier,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        if token_resp.status_code != 200:
            print(f"Token exchange failed with HTTP {token_resp.status_code}", file=sys.stderr)
            return 1
        token_json = token_resp.json()
        access_token = str(token_json.get("access_token") or "")
        refresh_token = str(token_json.get("refresh_token") or "")
        granted_scopes = str(token_json.get("scope") or GMAIL_READONLY_SCOPE).split()
        if not access_token or not refresh_token:
            print("Google response did not include a refresh_token.", file=sys.stderr)
            return 1

        profile_resp = client.get(
            GMAIL_PROFILE_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if profile_resp.status_code != 200:
            print(
                f"Failed to read Gmail profile (HTTP {profile_resp.status_code})",
                file=sys.stderr,
            )
            return 1
        profile = profile_resp.json()
        email_addr = str(profile.get("emailAddress") or "")
        history_id = str(profile.get("historyId") or "") or None

        encrypted_refresh = encrypt_refresh_token(refresh_token, token_enc_key)

        supa_resp = client.post(
            f"{supabase_url}/rest/v1/gmail_accounts?on_conflict=user_id",
            headers={
                "apikey": service_key,
                "Authorization": f"Bearer {service_key}",
                "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates,return=representation",
            },
            json={
                "user_id": owner_user_id,
                "email": email_addr,
                "refresh_token_enc": encrypted_refresh,
                "scopes": granted_scopes,
                "history_id": history_id,
                "status": "active",
                "last_error": None,
            },
        )
        if supa_resp.status_code not in (200, 201):
            print(
                f"Failed to store gmail_accounts row (HTTP {supa_resp.status_code})",
                file=sys.stderr,
            )
            return 1

    print(f"Success: stored encrypted gmail_accounts row for {email_addr} (scope=gmail.readonly).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
