"""Supabase JWT verification and internal tick secret verification (P0-3, HARD-13)."""

from __future__ import annotations

import hmac
import time
from typing import Annotated
from uuid import UUID

import httpx
import jwt
from fastapi import Depends, Header
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError, PyJWK, PyJWKSet
from pydantic import BaseModel

from app.config import Settings, get_settings
from app.errors import APIError
from app.logging_config import hash_user_id, user_hash_ctx

_bearer_scheme = HTTPBearer(auto_error=False)
_ALLOWED_ASYMMETRIC_ALGS = ("RS256", "ES256")
_JWKS_CACHE_TTL_SECONDS = 300.0
_jwks_cache: dict[str, tuple[float, PyJWKSet]] = {}


class AuthenticatedUser(BaseModel):
    """Verified identity extracted from a Supabase JWT."""

    user_id: UUID
    role: str = "authenticated"
    email: str | None = None


class JWTVerifier:
    """Verifies Supabase JWTs via JWKS (RS256/ES256) or legacy HS256 secret."""

    def __init__(self, settings: Settings) -> None:
        self._jwks_url = settings.effective_jwks_url
        self._jwt_secret = (
            settings.supabase_jwt_secret.get_secret_value()
            if settings.supabase_jwt_secret is not None
            else ""
        )

    def _get_jwk_set(self, *, force_refresh: bool = False) -> PyJWKSet:
        if not self._jwks_url:
            raise APIError(401, "UNAUTHORIZED", "JWKS verification is not configured")
        now = time.monotonic()
        cached = _jwks_cache.get(self._jwks_url)
        if not force_refresh and cached is not None and now - cached[0] < _JWKS_CACHE_TTL_SECONDS:
            return cached[1]
        resp = httpx.get(self._jwks_url, timeout=10.0)
        resp.raise_for_status()
        jwk_set = PyJWKSet.from_dict(resp.json())
        _jwks_cache[self._jwks_url] = (now, jwk_set)
        return jwk_set

    def _get_signing_key(self, kid: str | None) -> PyJWK:
        jwk_set = self._get_jwk_set(force_refresh=False)
        key = self._match_key(jwk_set, kid)
        if key is None:
            jwk_set = self._get_jwk_set(force_refresh=True)
            key = self._match_key(jwk_set, kid)
        if key is None:
            raise APIError(401, "UNAUTHORIZED", "Matching signing key not found")
        return key

    @staticmethod
    def _match_key(jwk_set: PyJWKSet, kid: str | None) -> PyJWK | None:
        if kid is not None:
            for item in jwk_set.keys:
                if item.key_id == kid:
                    return item
            return None
        return jwk_set.keys[0] if len(jwk_set.keys) == 1 else None

    def verify(self, token: str) -> AuthenticatedUser:
        """Decode and validate a Supabase access JWT."""
        if not token or token.count(".") != 2:
            raise APIError(401, "UNAUTHORIZED", "Invalid or missing token")

        try:
            header = jwt.get_unverified_header(token)
        except InvalidTokenError as exc:
            raise APIError(401, "UNAUTHORIZED", "Invalid token header") from exc

        alg = header.get("alg")
        if not isinstance(alg, str) or alg.lower() == "none":
            raise APIError(401, "UNAUTHORIZED", "Unsupported token algorithm")

        try:
            if alg == "HS256":
                if not self._jwt_secret:
                    raise APIError(401, "UNAUTHORIZED", "HS256 verification is not configured")
                payload = jwt.decode(
                    token,
                    self._jwt_secret,
                    algorithms=["HS256"],
                    audience="authenticated",
                    options={"require": ["exp", "sub", "aud"]},
                )
            elif alg in _ALLOWED_ASYMMETRIC_ALGS:
                kid = header.get("kid")
                signing_key = self._get_signing_key(kid if isinstance(kid, str) else None)
                payload = jwt.decode(
                    token,
                    signing_key.key,
                    algorithms=list(_ALLOWED_ASYMMETRIC_ALGS),
                    audience="authenticated",
                    options={"require": ["exp", "sub", "aud"]},
                )
            else:
                raise APIError(401, "UNAUTHORIZED", "Unsupported token algorithm")
        except APIError:
            raise
        except Exception as exc:
            raise APIError(401, "UNAUTHORIZED", "Invalid or expired token") from exc

        sub = payload.get("sub")
        if not isinstance(sub, str):
            raise APIError(401, "UNAUTHORIZED", "Token subject missing")
        try:
            user_id = UUID(sub)
        except ValueError as exc:
            raise APIError(401, "UNAUTHORIZED", "Invalid token subject") from exc

        role = payload.get("role")
        email = payload.get("email")
        return AuthenticatedUser(
            user_id=user_id,
            role=role if isinstance(role, str) else "authenticated",
            email=email if isinstance(email, str) else None,
        )


def get_jwt_verifier(settings: Annotated[Settings, Depends(get_settings)]) -> JWTVerifier:
    """FastAPI dependency providing a JWTVerifier."""
    return JWTVerifier(settings)


def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer_scheme)],
    verifier: Annotated[JWTVerifier, Depends(get_jwt_verifier)],
) -> AuthenticatedUser:
    """Validate Bearer JWT and return the authenticated user."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise APIError(401, "UNAUTHORIZED", "Missing bearer token")
    user = verifier.verify(credentials.credentials)
    user_hash_ctx.set(hash_user_id(str(user.user_id)))
    return user


def verify_tick_secret(
    settings: Annotated[Settings, Depends(get_settings)],
    x_tick_secret: Annotated[str | None, Header(alias="x-tick-secret")] = None,
) -> None:
    """Verify x-tick-secret header for /internal/* endpoints."""
    expected = settings.tick_secret.get_secret_value() if settings.tick_secret else ""
    if not expected or not x_tick_secret:
        raise APIError(401, "UNAUTHORIZED", "Invalid internal tick secret")
    if not hmac.compare_digest(x_tick_secret.encode("utf-8"), expected.encode("utf-8")):
        raise APIError(401, "UNAUTHORIZED", "Invalid internal tick secret")
