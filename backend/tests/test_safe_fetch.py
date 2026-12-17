"""SSRF, redirect, size cap, content-type, conditional GET, robots & rate-limit tests."""

from __future__ import annotations

import time

import httpx
import pytest

from app.web.safe_fetch import (
    DomainRateLimiter,
    FetchContentTypeError,
    FetchError,
    FetchTooLargeError,
    RobotsCache,
    SSRFBlockedError,
    is_ip_blocked,
    safe_fetch,
    validate_url_and_resolve,
)


async def _public_resolver(_host: str, _port: int) -> list[str]:
    return ["93.184.216.34"]


@pytest.mark.security
def test_ip_blocklist_covers_private_loopback_metadata_cgnat_and_v6_mapped() -> None:
    blocked = [
        "127.0.0.1",
        "10.0.0.5",
        "172.16.1.1",
        "192.168.1.10",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",  # noqa: S104
        "::1",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "not-an-ip",
    ]
    for ip in blocked:
        assert is_ip_blocked(ip) is True, f"Expected {ip} to be blocked"

    assert is_ip_blocked("93.184.216.34") is False
    assert is_ip_blocked("1.1.1.1") is False


@pytest.mark.security
@pytest.mark.asyncio
async def test_validate_url_rejects_schemes_userinfo_internal_hosts_and_dns_rebinding() -> None:
    for bad in (
        "file:///etc/passwd",
        "ftp://example.com/a",
        "gopher://127.0.0.1:70/",
        "https://user:pass@example.com/",
        "http://localhost:8000/admin",
        "http://metadata.internal/latest",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:8080/",
    ):
        with pytest.raises(SSRFBlockedError):
            await validate_url_and_resolve(bad, resolver=_public_resolver)

    async def _evil_resolver(_host: str, _port: int) -> list[str]:
        return ["93.184.216.34", "10.0.0.12"]

    with pytest.raises(SSRFBlockedError):
        await validate_url_and_resolve("https://rebind.example.com", resolver=_evil_resolver)


@pytest.mark.security
@pytest.mark.asyncio
async def test_safe_fetch_blocks_redirect_to_private_ip_and_max_redirects() -> None:
    def _redirect_private(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://169.254.169.254/latest"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(_redirect_private)) as client:
        with pytest.raises(SSRFBlockedError):
            await safe_fetch("https://example.com/start", client=client, resolver=_public_resolver)

    hops = 0

    def _redirect_loop(_req: httpx.Request) -> httpx.Response:
        nonlocal hops
        hops += 1
        return httpx.Response(302, headers={"location": f"https://example.com/hop/{hops}"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(_redirect_loop)) as client:
        with pytest.raises(FetchError):
            await safe_fetch(
                "https://example.com/start",
                client=client,
                resolver=_public_resolver,
                max_redirects=3,
            )


@pytest.mark.security
@pytest.mark.asyncio
async def test_safe_fetch_enforces_size_cap_content_type_and_304_conditional_get() -> None:
    def _oversize(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/html"}, content=b"x" * 2000)

    async with httpx.AsyncClient(transport=httpx.MockTransport(_oversize)) as client:
        with pytest.raises(FetchTooLargeError):
            await safe_fetch(
                "https://example.com/big",
                client=client,
                max_bytes=500,
                resolver=_public_resolver,
            )

    def _binary(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, headers={"content-type": "application/octet-stream"}, content=b"bin"
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(_binary)) as client:
        with pytest.raises(FetchContentTypeError):
            await safe_fetch("https://example.com/bin", client=client, resolver=_public_resolver)

    seen_headers: dict[str, str] = {}

    def _not_modified(req: httpx.Request) -> httpx.Response:
        seen_headers.update({k.lower(): v for k, v in req.headers.items()})
        return httpx.Response(304, headers={"etag": '"v2"'})

    async with httpx.AsyncClient(transport=httpx.MockTransport(_not_modified)) as client:
        res = await safe_fetch(
            "https://example.com/news",
            client=client,
            headers={"If-None-Match": '"v1"', "Cookie": "session=secret"},
            resolver=_public_resolver,
        )
    assert res.not_modified is True
    assert seen_headers.get("if-none-match") == '"v1"'
    assert "cookie" not in seen_headers


@pytest.mark.asyncio
async def test_robots_cache_and_domain_rate_limiter() -> None:
    calls = 0

    def _robots_handler(_req: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            200,
            headers={"content-type": "text/plain"},
            text="User-agent: *\nDisallow: /private/\nAllow: /public/\n",
        )

    cache = RobotsCache()
    async with httpx.AsyncClient(transport=httpx.MockTransport(_robots_handler)) as client:
        assert (
            await cache.is_allowed(
                "https://news.example.com/private/secret",
                client=client,
                resolver=_public_resolver,
            )
            is False
        )
        assert (
            await cache.is_allowed(
                "https://news.example.com/public/article",
                client=client,
                resolver=_public_resolver,
            )
            is True
        )
    assert calls == 1

    limiter = DomainRateLimiter(min_interval_seconds=0.12)
    t0 = time.monotonic()
    await limiter.wait_for_slot("https://news.example.com/1")
    await limiter.wait_for_slot("https://news.example.com/2")
    elapsed = time.monotonic() - t0
    assert elapsed >= 0.10
