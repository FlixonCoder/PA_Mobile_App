"""Fernet symmetric encryption helpers for Gmail refresh tokens (MAIL-01, HARD-07)."""

from __future__ import annotations

from cryptography.fernet import Fernet, InvalidToken

from app.errors import APIError


def _make_fernet(key: str) -> Fernet:
    clean = key.strip()
    if not clean:
        raise APIError(500, "GMAIL_NOT_CONFIGURED", "TOKEN_ENC_KEY is not configured")
    try:
        return Fernet(clean.encode("utf-8"))
    except (ValueError, TypeError) as exc:
        raise APIError(500, "GMAIL_NOT_CONFIGURED", "TOKEN_ENC_KEY is invalid Fernet key") from exc


def encrypt_refresh_token(plaintext_token: str, key: str) -> str:
    token = plaintext_token.strip()
    if not token:
        raise ValueError("Refresh token cannot be empty")
    return _make_fernet(key).encrypt(token.encode("utf-8")).decode("utf-8")


def decrypt_refresh_token(ciphertext: str, key: str) -> str:
    try:
        plain = _make_fernet(key).decrypt(ciphertext.strip().encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise APIError(
            500,
            "GMAIL_TOKEN_DECRYPT_FAILED",
            "Failed to decrypt Gmail refresh token; reconnect Gmail.",
        ) from exc
    if not plain:
        raise APIError(500, "GMAIL_TOKEN_DECRYPT_FAILED", "Decrypted Gmail refresh token is empty")
    return plain
