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

    async def select(
        self,
        table: str,
        *,
        params: dict[str, str],
    ) -> list[dict[str, Any]]:
        resp = await self._client.get(
            f"{self._base_url}/rest/v1/{table}",
            headers=self._headers(),
            params=params,
        )
        if resp.status_code >= 400:
            raise APIError(502, "DB_ERROR", f"Supabase select failed ({resp.status_code})")
        data = resp.json()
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
        resp = await self._client.post(
            f"{self._base_url}/rest/v1/{table}",
            headers=self._headers(prefer=",".join(prefer_parts)),
            params=params,
            json=payload,
        )
        if resp.status_code >= 400:
            raise APIError(502, "DB_ERROR", f"Supabase insert failed ({resp.status_code})")
        data = resp.json()
        return data if isinstance(data, list) else []

    async def update(
        self,
        table: str,
        *,
        params: dict[str, str],
        payload: dict[str, Any],
    ) -> list[dict[str, Any]]:
        resp = await self._client.patch(
            f"{self._base_url}/rest/v1/{table}",
            headers=self._headers(prefer="return=representation"),
            params=params,
            json=payload,
        )
        if resp.status_code >= 400:
            raise APIError(502, "DB_ERROR", f"Supabase update failed ({resp.status_code})")
        data = resp.json()
        return data if isinstance(data, list) else []

    async def delete(
        self,
        table: str,
        *,
        params: dict[str, str],
    ) -> list[dict[str, Any]]:
        resp = await self._client.delete(
            f"{self._base_url}/rest/v1/{table}",
            headers=self._headers(prefer="return=representation"),
            params=params,
        )
        if resp.status_code >= 400:
            raise APIError(502, "DB_ERROR", f"Supabase delete failed ({resp.status_code})")
        data = resp.json()
        return data if isinstance(data, list) else []

    async def rpc(
        self,
        fn_name: str,
        payload: dict[str, Any],
    ) -> Any:
        resp = await self._client.post(
            f"{self._base_url}/rest/v1/rpc/{fn_name}",
            headers=self._headers(),
            json=payload,
        )
        if resp.status_code >= 400:
            raise APIError(502, "DB_ERROR", f"Supabase rpc {fn_name} failed ({resp.status_code})")
        return resp.json()
