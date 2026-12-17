"""SSRF-hardened async HTTP client, robots.txt cache, and per-domain rate limiter."""

from __future__ import annotations

import asyncio
import ipaddress
import socket
import time
import urllib.robotparser
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urljoin, urlparse

import httpx

USER_AGENT = "PilotAssistant/1.0 (+https://pilot.local)"
DEFAULT_ALLOWED_TYPES = frozenset(
    {
        "text/html",
        "application/xhtml+xml",
        "application/json",
        "text/plain",
        "application/xml",
        "text/xml",
        "application/rss+xml",
        "application/atom+xml",
    }
)
_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")
_BLOCKED_HOST_SUFFIXES = (".local", ".internal", ".localhost", ".lan", ".home")

DnsResolver = Callable[[str, int], Awaitable[list[str]]]


class SSRFBlockedError(Exception):
    """Raised when a URL targets a forbidden scheme or private/internal network."""


class FetchTooLargeError(Exception):
    """Raised when response exceeds the configured byte limit."""


class FetchContentTypeError(Exception):
    """Raised when Content-Type is not in the allowlist."""


class FetchError(Exception):
    """Raised for transport, timeout, redirect, or HTTP error statuses."""


@dataclass(frozen=True)
class SafeFetchResponse:
    url: str
    status_code: int
    content_type: str
    body: bytes
    text: str
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False


def is_ip_blocked(ip_str: str) -> bool:
    """Return True if IP falls inside any loopback, private, link-local, metadata, or reserved."""
    try:
        ip_obj = ipaddress.ip_address(ip_str.split("%", 1)[0])
    except ValueError:
        return True

    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        ip_obj = ip_obj.ipv4_mapped

    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return True

    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.is_site_local:
        return True

    if isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CGNAT_NET:
        return True

    return False


async def _system_dns_resolve(host: str, port: int) -> list[str]:
    def _lookup() -> list[str]:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        ips: list[str] = []
        for info in infos:
            addr = info[4][0]
            if isinstance(addr, str) and addr not in ips:
                ips.append(addr)
        return ips

    return await asyncio.to_thread(_lookup)


async def validate_url_and_resolve(
    url: str,
    *,
    resolver: DnsResolver | None = None,
) -> tuple[str, str, int]:
    """Validate URL scheme/host and ensure every resolved IP is public routable."""
    parsed = urlparse(url.strip())
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise SSRFBlockedError(f"Blocked URL scheme: {scheme or 'none'}")
    if parsed.username or parsed.password:
        raise SSRFBlockedError("Credentials in URL are not allowed")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise SSRFBlockedError("URL missing hostname")
    if host == "localhost" or host.endswith(_BLOCKED_HOST_SUFFIXES):
        raise SSRFBlockedError(f"Blocked internal hostname: {host}")

    port = parsed.port or (443 if scheme == "https" else 80)

    # Direct IP literal check
    try:
        ipaddress.ip_address(host)
        is_literal = True
    except ValueError:
        is_literal = False

    if is_literal:
        if is_ip_blocked(host):
            raise SSRFBlockedError(f"Blocked IP literal target: {host}")
        return parsed.geturl(), host, port

    lookup_fn = resolver or _system_dns_resolve
    try:
        ips = await lookup_fn(host, port)
    except OSError as exc:
        raise FetchError(f"DNS lookup failed for {host}") from exc

    if not ips:
        raise FetchError(f"DNS returned no addresses for {host}")

    for ip in ips:
        if is_ip_blocked(ip):
            raise SSRFBlockedError(f"Host {host} resolved to blocked IP")

    return parsed.geturl(), host, port


async def safe_fetch(
    url: str,
    *,
    client: httpx.AsyncClient | None = None,
    timeout: float = 8.0,
    max_bytes: int = 2 * 1024 * 1024,
    allowed_types: frozenset[str] = DEFAULT_ALLOWED_TYPES,
    headers: dict[str, str] | None = None,
    resolver: DnsResolver | None = None,
    max_redirects: int = 3,
) -> SafeFetchResponse:
    """Fetch a public HTTP(S) resource with SSRF validation, cap <= max_bytes, <= 3 redirects."""
    owns_client = client is None
    active_client = client or httpx.AsyncClient(
        timeout=httpx.Timeout(timeout, connect=min(5.0, timeout)),
        follow_redirects=False,
    )

    req_headers: dict[str, str] = {"User-Agent": USER_AGENT}
    if headers:
        for k, v in headers.items():
            if k.lower() != "cookie":
                req_headers[k] = v

    current_url = url
    try:
        for hop in range(max_redirects + 1):
            current_url, _host, _port = await validate_url_and_resolve(
                current_url, resolver=resolver
            )
            async with active_client.stream(
                "GET",
                current_url,
                headers=req_headers,
                follow_redirects=False,
            ) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    loc = resp.headers.get("location")
                    if not loc:
                        raise FetchError("Redirect response missing Location header")
                    if hop >= max_redirects:
                        raise FetchError(f"Exceeded max redirects ({max_redirects})")
                    current_url = urljoin(current_url, loc)
                    continue

                if resp.status_code == 304:
                    return SafeFetchResponse(
                        url=current_url,
                        status_code=304,
                        content_type="",
                        body=b"",
                        text="",
                        etag=resp.headers.get("etag"),
                        last_modified=resp.headers.get("last-modified"),
                        not_modified=True,
                    )

                if resp.status_code >= 400:
                    raise FetchError(f"HTTP {resp.status_code} fetching {current_url}")

                raw_ctype = str(resp.headers.get("content-type") or "").split(";", 1)[0].strip()
                ctype = raw_ctype.lower()
                if ctype and ctype not in allowed_types:
                    raise FetchContentTypeError(f"Disallowed content-type: {ctype}")

                content_len_hdr = resp.headers.get("content-length")
                if content_len_hdr:
                    try:
                        if int(content_len_hdr) > max_bytes:
                            raise FetchTooLargeError(
                                f"Content-Length {content_len_hdr} exceeds {max_bytes}"
                            )
                    except ValueError:
                        pass

                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > max_bytes:
                        raise FetchTooLargeError(f"Response body exceeded {max_bytes} bytes")

                raw_bytes = bytes(buf)
                encoding = resp.encoding or "utf-8"
                text = raw_bytes.decode(encoding, errors="replace")
                return SafeFetchResponse(
                    url=current_url,
                    status_code=resp.status_code,
                    content_type=ctype or "text/html",
                    body=raw_bytes,
                    text=text,
                    etag=resp.headers.get("etag"),
                    last_modified=resp.headers.get("last-modified"),
                    not_modified=False,
                )

        raise FetchError("Redirect loop failed")
    finally:
        if owns_client:
            await active_client.aclose()


class DomainRateLimiter:
    """Enforces at least min_interval seconds between outbound requests per host."""

    def __init__(self, min_interval_seconds: float = 2.0) -> None:
        self._min_interval = min_interval_seconds
        self._lock = asyncio.Lock()
        self._last_hit: dict[str, float] = {}

    async def wait_for_slot(self, url: str) -> None:
        host = (urlparse(url).hostname or "").lower()
        if not host:
            return
        async with self._lock:
            now = time.monotonic()
            prev = self._last_hit.get(host)
            if prev is not None:
                elapsed = now - prev
                if elapsed < self._min_interval:
                    await asyncio.sleep(self._min_interval - elapsed)
            self._last_hit[host] = time.monotonic()


class RobotsCache:
    """Caches robots.txt per origin for 24h via safe_fetch (NEWS-02)."""

    def __init__(self, ttl_seconds: float = 86400.0) -> None:
        self._ttl = ttl_seconds
        self._cache: dict[str, tuple[float, urllib.robotparser.RobotFileParser]] = {}

    async def is_allowed(
        self,
        url: str,
        *,
        client: httpx.AsyncClient | None = None,
        resolver: DnsResolver | None = None,
    ) -> bool:
        parsed = urlparse(url)
        origin = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"
        now = time.monotonic()
        cached = self._cache.get(origin)
        if cached is not None and now - cached[0] < self._ttl:
            return cached[1].can_fetch(USER_AGENT, url)

        rp = urllib.robotparser.RobotFileParser()
        robots_url = f"{origin}/robots.txt"
        try:
            resp = await safe_fetch(
                robots_url,
                client=client,
                timeout=5.0,
                max_bytes=256 * 1024,
                resolver=resolver,
            )
            rp.parse(resp.text.splitlines())
        except SSRFBlockedError:
            raise
        except (FetchError, FetchTooLargeError, FetchContentTypeError):
            rp.parse([])

        self._cache[origin] = (now, rp)
        return rp.can_fetch(USER_AGENT, url)
