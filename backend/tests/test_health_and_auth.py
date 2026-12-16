"""Unit tests for /health, JWT verification, log redaction, and secret scanning (P0-1, P0-3)."""

from __future__ import annotations

import base64
import json
import sys
import time
from pathlib import Path
from uuid import uuid4

import httpx
import jwt
import pytest
import respx
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app import __version__
from app.config import Settings
from app.logging_config import redact_sensitive
from app.main import create_app

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.check_secrets import scan_file, scan_text  # noqa: E402


def _b64url_uint(val: int) -> str:
    raw = val.to_bytes((val.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _make_hs256_token(
    secret: str,
    *,
    sub: str,
    aud: str = "authenticated",
    exp_offset: int = 3600,
    role: str = "authenticated",
) -> str:
    now = int(time.time())
    payload = {
        "sub": sub,
        "aud": aud,
        "role": role,
        "iat": now,
        "exp": now + exp_offset,
    }
    return jwt.encode(payload, secret, algorithm="HS256")


def test_health_endpoint_and_security_headers() -> None:
    app = create_app(Settings(env="test"))
    client = TestClient(app)

    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "version": __version__}
    assert resp.headers["X-Content-Type-Options"] == "nosniff"
    assert resp.headers["X-Frame-Options"] == "DENY"
    assert resp.headers["Referrer-Policy"] == "no-referrer"
    assert resp.headers["Cache-Control"] == "no-store"
    assert resp.headers["X-Request-ID"]


def test_me_requires_bearer_token() -> None:
    app = create_app(
        Settings(env="test", supabase_jwt_secret=SecretStr("test-secret-key-32-chars!!"))
    )
    client = TestClient(app)

    resp = client.get("/v1/me")
    assert resp.status_code == 401
    body = resp.json()
    assert body["error"]["code"] == "UNAUTHORIZED"


@pytest.mark.parametrize(
    "bad_token",
    [
        "not-a-jwt",
        "a.b.c",
        _make_hs256_token("wrong-secret-key-32-characters!", sub=str(uuid4())),
        _make_hs256_token("test-secret-key-32-chars!!", sub=str(uuid4()), exp_offset=-60),
        _make_hs256_token("test-secret-key-32-chars!!", sub=str(uuid4()), aud="anon"),
        _make_hs256_token("test-secret-key-32-chars!!", sub="not-a-uuid"),
        (
            base64.urlsafe_b64encode(b'{"alg":"none","typ":"JWT"}').rstrip(b"=").decode()
            + "."
            + base64.urlsafe_b64encode(
                json.dumps(
                    {"sub": str(uuid4()), "aud": "authenticated", "exp": 9999999999}
                ).encode()
            )
            .rstrip(b"=")
            .decode()
            + "."
        ),
    ],
)
def test_me_rejects_invalid_tokens(bad_token: str) -> None:
    app = create_app(
        Settings(env="test", supabase_jwt_secret=SecretStr("test-secret-key-32-chars!!"))
    )
    client = TestClient(app)

    resp = client.get("/v1/me", headers={"Authorization": f"Bearer {bad_token}"})
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "UNAUTHORIZED"


def test_me_accepts_valid_hs256_token() -> None:
    uid = str(uuid4())
    secret = "test-secret-key-32-chars!!"
    token = _make_hs256_token(secret, sub=uid)
    app = create_app(Settings(env="test", supabase_jwt_secret=SecretStr(secret)))
    client = TestClient(app)

    resp = client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    assert resp.json() == {"user_id": uid, "role": "authenticated"}


def test_me_accepts_valid_rs256_jwks_token() -> None:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_numbers = private_key.public_key().public_numbers()
    pem_private = private_key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption())
    _ = private_key.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo)

    kid = "pilot-test-kid-1"
    jwks_url = "https://example.supabase.co/auth/v1/.well-known/jwks.json"
    jwks_payload = {
        "keys": [
            {
                "kty": "RSA",
                "use": "sig",
                "alg": "RS256",
                "kid": kid,
                "n": _b64url_uint(public_numbers.n),
                "e": _b64url_uint(public_numbers.e),
            }
        ]
    }

    uid = str(uuid4())
    now = int(time.time())
    token = jwt.encode(
        {
            "sub": uid,
            "aud": "authenticated",
            "role": "authenticated",
            "iat": now,
            "exp": now + 3600,
        },
        pem_private,
        algorithm="RS256",
        headers={"kid": kid},
    )

    with respx.mock(assert_all_called=True) as mock:
        mock.get(jwks_url).mock(return_value=httpx.Response(200, json=jwks_payload))
        app = create_app(Settings(env="test", supabase_jwks_url=jwks_url))
        client = TestClient(app)
        resp = client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})

    assert resp.status_code == 200
    assert resp.json() == {"user_id": uid, "role": "authenticated"}


def test_payload_size_limit_returns_413() -> None:
    app = create_app(Settings(env="test", max_request_bytes=64))
    client = TestClient(app)

    resp = client.post("/health", content=b"x" * 128)
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_redact_sensitive_scrubs_secrets() -> None:
    fake_key = "gsk_" + "AbCdEf1234567890XyZ"
    raw = (
        f"Failed call with {fake_key} "
        "Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb for alice@example.com"
    )
    cleaned = redact_sensitive(raw)
    assert "gsk_" not in cleaned
    assert "eyJ" not in cleaned
    assert "alice@example.com" not in cleaned
    assert "[REDACTED_GROQ_KEY]" in cleaned
    assert "Bearer [REDACTED_TOKEN]" in cleaned
    assert "[REDACTED_EMAIL]" in cleaned


@pytest.mark.security
def test_secret_scanner_detects_secrets_and_allows_clean(tmp_path: Path) -> None:
    bad_file = tmp_path / "leak.txt"
    fake_groq = "gsk_" + "FakeSecretKey12345678901234"
    bad_file.write_text(f"GROQ_KEY_1={fake_groq}\n", encoding="utf-8")
    errors = scan_file(bad_file, "leak.txt")
    assert errors

    env_file = tmp_path / ".env"
    env_file.write_text("ENV=dev\n", encoding="utf-8")
    assert scan_file(env_file, ".env")

    clean = scan_text("backend/.env.example", "GROQ_KEY_1=\nENV=dev\n")
    assert clean == []
