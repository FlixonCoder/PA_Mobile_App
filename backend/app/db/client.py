"""Async Supabase PostgREST client using the backend service-role key (HARD-13).

All queries must go through repository functions that enforce user_id filtering.
"""

from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings
from app.errors import APIError


class SupabaseRestClient:
    """Thin async PostgREST wrapper over Supabase REST API."""

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self._base_url = settings.supabase_url.rstrip("/")
        self._service_key = (
            settings.supabase_service_role_key.get_secret_value()
            if settings.supabase_service_role_key is not None
            else ""
        )
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=15.0)

    @property
    def is_configured(self) -> bool:
        return bool(self._base_url and self._service_key)

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    def _headers(self, prefer: str | None = None) -> dict[str, str]:
        if not self.is_configured:
            raise APIError(500, "CONFIG_ERROR", "Supabase service credentials not configured")
        headers = {
            "apikey": self._service_key,
            "Authorization": f"Bearer {self._service_key}",
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    async def _send(self, method: str, path: str, what: str, **kwargs: Any) -> Any:
        """One request. A dropped or slow connection becomes an APIError like any other failure."""
        reading = method == "GET"
        for attempt in (1, 2):
            try:
                resp = await self._client.request(
                    method, f"{self._base_url}/rest/v1/{path}", **kwargs
                )
                if resp.status_code >= 400:
                    raise APIError(502, "DB_ERROR", f"Supabase {what} failed ({resp.status_code})")
                return resp.json() if resp.content else None
            except (httpx.HTTPError, ValueError) as exc:
                # Only reads are safe to repeat: a write may have landed before the line dropped.
                if reading and attempt == 1 and not isinstance(exc, httpx.TimeoutException):
                    continue
                raise APIError(
                    504,
                    "DB_UNREACHABLE",
                    "Your saved data didn't load in time. Try again in a moment."
                    if reading or path.startswith("rpc/")
                    else "The database didn't confirm that save, so it may or may not have "
                    "gone through. Check before trying again.",
                ) from exc
        raise AssertionError("unreachable")

    async def select(
        self,
        table: str,
        *,
        params: dict[str, str],
    ) -> list[dict[str, Any]]:
        data = await self._send(
            "GET",
            table,
            "select",
            headers=self._headers(),
            params=params,
        )
        return data if isinstance(data, list) else []

    async def insert(
        self,
        table: str,
        payload: dict[str, Any],
        *,
        on_conflict: str | None = None,
        ignore_duplicates: bool = False,
    ) -> list[dict[str, Any]]:
        prefer_parts = ["return=representation"]
        if on_conflict:
            mode = "ignore-duplicates" if ignore_duplicates else "merge-duplicates"
            prefer_parts.append(f"resolution={mode}")
        params = {"on_conflict": on_conflict} if on_conflict else None
        data = await self._send(
            "POST",
            table,
            "insert",
            headers=self._headers(prefer=",".join(prefer_parts)),
            params=params,
            json=payload,
        )
        return data if isinstance(data, list) else []

    async def update(
        self,
        table: str,
        *,
        params: dict[str, str],
        payload: dict[str, Any],
    ) -> list[dict[str, Any]]:
        data = await self._send(
            "PATCH",
            table,
            "update",
            headers=self._headers(prefer="return=representation"),
            params=params,
            json=payload,
        )
        return data if isinstance(data, list) else []

    async def delete(
        self,
        table: str,
        *,
        params: dict[str, str],
    ) -> list[dict[str, Any]]:
        data = await self._send(
            "DELETE",
            table,
            "delete",
            headers=self._headers(prefer="return=representation"),
            params=params,
        )
        return data if isinstance(data, list) else []

    async def rpc(
        self,
        fn_name: str,
        payload: dict[str, Any],
    ) -> Any:
        return await self._send(
            "POST",
            f"rpc/{fn_name}",
            f"rpc {fn_name}",
            headers=self._headers(),
            json=payload,
        )
