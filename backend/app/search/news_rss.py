"""Google News RSS: free, keyless, and still there when DuckDuckGo blocks the server (SRCH-01)."""

from __future__ import annotations

import html
import re
from email.utils import parsedate_to_datetime
from urllib.parse import urlencode
from xml.etree import ElementTree

from app.search.ddg import SearchHit

_TAG = re.compile(r"<[^>]+>")


def rss_url(query: str) -> str:
    params = {"q": query, "hl": "en-IN", "gl": "IN", "ceid": "IN:en"}
    return f"https://news.google.com/rss/search?{urlencode(params)}"


def parse_news_rss(text: str, *, limit: int = 6) -> list[SearchHit]:
    """Headline, publisher, and date. The links go through Google, so pages aren't opened."""
    if "<!DOCTYPE" in text or "<!ENTITY" in text:
        return []  # A feed never needs these, and they are how an XML file attacks its reader.
    try:
        items = ElementTree.fromstring(text.encode()).findall("./channel/item")  # noqa: S314
    except ElementTree.ParseError:
        return []
    hits: list[SearchHit] = []
    for item in items[:limit]:
        title = html.unescape(item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        if not title or not link.startswith("https://"):
            continue
        source = (item.findtext("source") or "Google News").strip()
        try:
            day = f"{parsedate_to_datetime(item.findtext('pubDate') or ''):%Y-%m-%d}"
        except (TypeError, ValueError):
            day = "date unknown"
        words = " ".join(_TAG.sub(" ", html.unescape(item.findtext("description") or "")).split())
        hits.append(
            SearchHit(title=title, url=link, domain=source, snippet=f"{day}, {source}. {words}")
        )
    return hits
