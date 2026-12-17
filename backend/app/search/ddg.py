"""Isolated DuckDuckGo HTML search adapter and domain-diversity selector (P5-10, SRCH-01)."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import parse_qs, unquote, urljoin, urlparse

from selectolax.lexbor import LexborHTMLParser as HTMLParser

# All DuckDuckGo HTML selectors live exclusively in this module for single-point maintenance.
DDG_HTML_URL = "https://html.duckduckgo.com/html/"
RESULT_CONTAINER_SELECTOR = "div.result, div.results_links, div.web-result"
TITLE_LINK_SELECTOR = "a.result__a, h2.result__title a, a.result__url"
SNIPPET_SELECTOR = "a.result__snippet, div.result__snippet"


@dataclass(frozen=True)
class SearchHit:
    title: str
    url: str
    domain: str
    snippet: str


def unwrap_ddg_url(raw_href: str) -> str:
    """Resolve DuckDuckGo /l/?uddg=... redirect links to direct destination URLs."""
    clean = raw_href.strip()
    if clean.startswith("//"):
        clean = "https:" + clean
    elif clean.startswith("/"):
        clean = urljoin("https://html.duckduckgo.com", clean)

    parsed = urlparse(clean)
    if "duckduckgo.com" in (parsed.hostname or "").lower() and parsed.path.startswith("/l/"):
        qs = parse_qs(parsed.query)
        uddg = qs.get("uddg")
        if uddg and uddg[0]:
            return unquote(uddg[0])
    return clean


def parse_ddg_html(html_text: str) -> list[SearchHit]:
    """Parse DuckDuckGo HTML search results page into structured hits."""
    tree = HTMLParser(html_text)
    hits: list[SearchHit] = []
    seen_urls: set[str] = set()

    containers = tree.css(RESULT_CONTAINER_SELECTOR)
    nodes = containers if containers else tree.css(TITLE_LINK_SELECTOR)

    for node in nodes:
        link_node = node if node.tag == "a" else node.css_first(TITLE_LINK_SELECTOR)
        if link_node is None:
            continue
        href = link_node.attributes.get("href")
        if not href:
            continue

        target_url = unwrap_ddg_url(href)
        parsed = urlparse(target_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            continue
        domain = parsed.hostname.lower().removeprefix("www.")
        if "duckduckgo.com" in domain:
            continue
        if target_url in seen_urls:
            continue

        title = " ".join((link_node.text() or "").split())
        if not title:
            title = domain

        snip_node = None if node.tag == "a" else node.css_first(SNIPPET_SELECTOR)
        snippet = " ".join((snip_node.text() or "").split()) if snip_node is not None else ""

        seen_urls.add(target_url)
        hits.append(
            SearchHit(
                title=title[:200],
                url=target_url,
                domain=domain,
                snippet=snippet[:300],
            )
        )
    return hits


def select_diverse_hits(hits: list[SearchHit], *, max_results: int = 3) -> list[SearchHit]:
    """Select up to max_results hits from distinct domains (Arch §10.3)."""
    chosen: list[SearchHit] = []
    used_domains: set[str] = set()

    for hit in hits:
        if hit.domain in used_domains:
            continue
        used_domains.add(hit.domain)
        chosen.append(hit)
        if len(chosen) >= max_results:
            break

    return chosen
