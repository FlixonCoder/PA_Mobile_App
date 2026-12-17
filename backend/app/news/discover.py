"""Article link discovery: JSON-LD/app-state first, DOM heuristics second, selectors third."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urljoin, urlparse

from pydantic import BaseModel
from selectolax.lexbor import LexborHTMLParser as HTMLParser

_UTILITY_SEGMENTS = frozenset(
    {
        "tag",
        "tags",
        "category",
        "categories",
        "author",
        "authors",
        "about",
        "contact",
        "privacy",
        "terms",
        "login",
        "signin",
        "signup",
        "register",
        "subscribe",
        "search",
        "advertise",
        "cookies",
        "policy",
        "help",
        "faq",
        "video",
        "videos",
        "podcast",
        "podcasts",
    }
)
_DATE_PATH_RE = re.compile(r"/(?:19|20)\d{2}/")
_SLUG_WORDS_RE = re.compile(r"[a-z0-9]+-[a-z0-9]+-[a-z0-9]+", re.I)
_JS_SHELL_HINT_RE = re.compile(
    r"(?:enable javascript|__NEXT_DATA__|id=\"root\"|id=\"app\"|id=\"__next\")", re.I
)


class AdapterConfig(BaseModel):
    strategy: Literal["auto", "json", "dom", "selector"] = "auto"
    link_selector: str | None = None
    title_selector: str | None = None
    date_selector: str | None = None
    article_selector: str | None = None
    needs_js: bool = False


@dataclass(frozen=True)
class DiscoveredLink:
    url: str
    title: str
    published_at: str | None = None


def _is_candidate_article_url(base_host: str, raw_url: str) -> str | None:
    clean = raw_url.strip()
    if not clean or clean.startswith(("#", "javascript:", "mailto:", "tel:")):
        return None
    parsed = urlparse(clean)
    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    if not host:
        return None
    # Reject obvious utility pages
    parts = [p.lower() for p in parsed.path.split("/") if p]
    if not parts:
        return None
    if parts[0] in _UTILITY_SEGMENTS and len(parts) <= 2:
        return None
    if any(
        clean.lower().endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".gif", ".pdf", ".css")
    ):
        return None
    return clean


def _walk_json_for_articles(
    node: Any,
    base_url: str,
    out: list[DiscoveredLink],
    seen: set[str],
) -> None:
    if isinstance(node, list):
        for item in node:
            _walk_json_for_articles(item, base_url, out, seen)
        return
    if not isinstance(node, dict):
        return

    item_type = node.get("@type")
    type_str = (
        " ".join(str(x) for x in item_type)
        if isinstance(item_type, list)
        else str(item_type or "")
    )
    raw_url = node.get("url") or node.get("@id") or node.get("href") or node.get("link")
    raw_title = node.get("headline") or node.get("name") or node.get("title")
    raw_date = node.get("datePublished") or node.get("publishedAt") or node.get("pubDate")

    looks_like_article = any(
        k in type_str for k in ("Article", "NewsArticle", "BlogPosting", "ListItem")
    ) or (
        isinstance(raw_url, str)
        and isinstance(raw_title, str)
        and len(raw_title.strip()) >= 18
    )
    if looks_like_article and isinstance(raw_url, str) and isinstance(raw_title, str):
        abs_url = urljoin(base_url, raw_url.strip())
        valid = _is_candidate_article_url(urlparse(base_url).hostname or "", abs_url)
        clean_title = " ".join(raw_title.split())
        if valid and len(clean_title) >= 12 and valid not in seen:
            seen.add(valid)
            out.append(
                DiscoveredLink(
                    url=valid,
                    title=clean_title[:240],
                    published_at=str(raw_date).strip() if raw_date else None,
                )
            )

    for key, val in node.items():
        if key in ("publisher", "author", "image", "logo"):
            continue
        if isinstance(val, dict | list):
            _walk_json_for_articles(val, base_url, out, seen)


def _discover_from_embedded_json(base_url: str, tree: HTMLParser) -> list[DiscoveredLink]:
    found: list[DiscoveredLink] = []
    seen: set[str] = set()

    for script in tree.css('script[type="application/ld+json"], script#__NEXT_DATA__'):
        raw_text = (script.text() or "").strip()
        if not raw_text:
            continue
        try:
            parsed = json.loads(raw_text)
        except json.JSONDecodeError:
            continue
        _walk_json_for_articles(parsed, base_url, found, seen)

    return found


def _discover_from_selector(
    base_url: str,
    tree: HTMLParser,
    selector: str,
) -> list[DiscoveredLink]:
    base_host = (urlparse(base_url).hostname or "").lower()
    found: list[DiscoveredLink] = []
    seen: set[str] = set()
    for node in tree.css(selector):
        anchor = node if node.tag == "a" else node.css_first("a[href]")
        if anchor is None:
            continue
        href = anchor.attributes.get("href")
        if not href:
            continue
        abs_url = urljoin(base_url, href.strip())
        valid = _is_candidate_article_url(base_host, abs_url)
        if not valid or valid in seen:
            continue
        title = " ".join((anchor.text() or node.text() or "").split())
        if len(title) < 10:
            title = valid
        seen.add(valid)
        found.append(DiscoveredLink(url=valid, title=title[:240]))
    return found


def _discover_from_dom_heuristics(base_url: str, tree: HTMLParser) -> list[DiscoveredLink]:
    base_host = (urlparse(base_url).hostname or "").lower()
    scored: list[tuple[int, DiscoveredLink]] = []
    seen: set[str] = set()

    # Work on a cloned tree or filter out chrome ancestors manually
    for anchor in tree.css("a[href]"):
        href = anchor.attributes.get("href")
        if not href:
            continue
        abs_url = urljoin(base_url, href.strip())
        valid = _is_candidate_article_url(base_host, abs_url)
        if not valid or valid in seen:
            continue

        title = " ".join((anchor.text() or "").split())
        if len(title) < 18 or len(title.split()) < 3:
            continue

        # Walk up ancestors to check chrome vs content containers
        in_chrome = False
        score = 0
        parent = anchor.parent
        depth = 0
        while parent is not None and depth < 8:
            tag = (parent.tag or "").lower()
            cls_id = (
                f"{parent.attributes.get('class', '')} {parent.attributes.get('id', '')}"
            ).lower()
            if tag in ("nav", "footer", "aside") or any(
                bad in cls_id for bad in ("navbar", "footer", "sidebar", "cookie", "breadcrumb")
            ):
                in_chrome = True
                break
            if tag in ("article", "main"):
                score += 3
            if tag in ("h1", "h2", "h3", "h4"):
                score += 3
            if tag == "header" and depth > 1:
                in_chrome = True
                break
            parent = parent.parent
            depth += 1

        if in_chrome:
            continue

        parsed = urlparse(valid)
        if parsed.hostname and parsed.hostname.lower().endswith(base_host):
            score += 1
        if _DATE_PATH_RE.search(parsed.path):
            score += 3
        if _SLUG_WORDS_RE.search(parsed.path):
            score += 2
        if len(title) >= 35:
            score += 2

        if score < 2:
            continue

        seen.add(valid)
        scored.append((score, DiscoveredLink(url=valid, title=title[:240])))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _s, item in scored]


def discover_links(
    base_url: str,
    html_text: str,
    adapter: AdapterConfig | None = None,
    *,
    max_links: int = 20,
) -> tuple[list[DiscoveredLink], str, bool]:
    """Discover article links in priority order: selector override, JSON blobs, DOM heuristics."""
    cfg = adapter or AdapterConfig()
    tree = HTMLParser(html_text)

    if cfg.link_selector and cfg.strategy in ("auto", "selector"):
        sel_links = _discover_from_selector(base_url, tree, cfg.link_selector)
        if sel_links:
            return sel_links[:max_links], "selector", False

    if cfg.strategy in ("auto", "json"):
        json_links = _discover_from_embedded_json(base_url, tree)
        if len(json_links) >= 2 or (cfg.strategy == "json" and json_links):
            return json_links[:max_links], "json", False

    if cfg.strategy in ("auto", "dom"):
        dom_links = _discover_from_dom_heuristics(base_url, tree)
        if dom_links:
            return dom_links[:max_links], "dom", False

    body_node = tree.body
    visible_len = len(" ".join((body_node.text() if body_node else "").split()))
    likely_js = visible_len < 300 and bool(_JS_SHELL_HINT_RE.search(html_text))
    return [], "none", likely_js
