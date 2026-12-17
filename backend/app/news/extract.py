"""Article content extraction, canonical URL resolution, and title dedup (NEWS-04)."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import trafilatura
from selectolax.lexbor import LexborHTMLParser as HTMLParser

_TRACKING_PARAM_PREFIXES = ("utm_", "mc_", "ga_")
_TRACKING_PARAM_EXACT = frozenset({"fbclid", "gclid", "igshid", "ref", "source"})


@dataclass(frozen=True)
class ExtractedArticle:
    url: str
    canonical_url: str
    title: str
    published_at: str | None
    text: str
    content_hash: str


def canonicalize_url(url: str) -> str:
    """Strip tracking params/fragments and normalize scheme/host/path for deduplication."""
    parsed = urlparse(url.strip())
    kept_params = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if not k.lower().startswith(_TRACKING_PARAM_PREFIXES)
        and k.lower() not in _TRACKING_PARAM_EXACT
    ]
    path = parsed.path or "/"
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/")
    return urlunparse(
        (
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            path,
            "",
            urlencode(kept_params),
            "",
        )
    )


def title_similarity(a: str, b: str) -> float:
    """Symmetric token Jaccard similarity for cross-source story deduplication."""
    ta = {tok for tok in re.findall(r"[a-z0-9]+", a.lower()) if len(tok) >= 3 or tok.isdigit()}
    tb = {tok for tok in re.findall(r"[a-z0-9]+", b.lower()) if len(tok) >= 3 or tok.isdigit()}
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def _selectolax_fallback(
    html_text: str,
    *,
    article_selector: str | None = None,
    title_selector: str | None = None,
    date_selector: str | None = None,
) -> tuple[str, str, str | None, str | None]:
    tree = HTMLParser(html_text)
    canonical: str | None = None
    can_node = tree.css_first('link[rel="canonical"]')
    if can_node is not None and can_node.attributes.get("href"):
        canonical = str(can_node.attributes["href"]).strip()

    title = ""
    if title_selector:
        t_node = tree.css_first(title_selector)
        if t_node is not None:
            title = " ".join((t_node.text() or "").split())
    if not title:
        og = tree.css_first('meta[property="og:title"]')
        if og is not None and og.attributes.get("content"):
            title = str(og.attributes["content"]).strip()
    if not title:
        h1 = tree.css_first("h1")
        if h1 is not None:
            title = " ".join((h1.text() or "").split())
    if not title:
        t_tag = tree.css_first("title")
        if t_tag is not None:
            title = " ".join((t_tag.text() or "").split())

    pub_date: str | None = None
    if date_selector:
        d_node = tree.css_first(date_selector)
        if d_node is not None:
            pub_date = (
                d_node.attributes.get("datetime") or " ".join((d_node.text() or "").split()) or None
            )
    if not pub_date:
        meta_dt = tree.css_first(
            'meta[property="article:published_time"], meta[name="pubdate"], time[datetime]'
        )
        if meta_dt is not None:
            pub_date = str(
                meta_dt.attributes.get("content") or meta_dt.attributes.get("datetime") or ""
            ).strip() or None

    body_text = ""
    if article_selector:
        a_node = tree.css_first(article_selector)
        if a_node is not None:
            body_text = "\n".join(
                " ".join((p.text() or "").split())
                for p in a_node.css("p, li")
                if (p.text() or "").strip()
            ) or " ".join((a_node.text() or "").split())

    if not body_text:
        container = tree.css_first("article") or tree.css_first("main") or tree.body
        if container is not None:
            paras = [
                " ".join((p.text() or "").split())
                for p in container.css("p")
                if len(" ".join((p.text() or "").split())) >= 30
            ]
            body_text = "\n".join(paras) if paras else " ".join((container.text() or "").split())

    return title, body_text.strip(), pub_date, canonical


def extract_article(
    url: str,
    html_text: str,
    *,
    article_selector: str | None = None,
    title_selector: str | None = None,
    date_selector: str | None = None,
    fallback_title: str = "",
) -> ExtractedArticle | None:
    """Extract article title, text, canonical URL, and date via trafilatura + selectolax."""
    sel_title, sel_body, sel_date, sel_canonical = _selectolax_fallback(
        html_text,
        article_selector=article_selector,
        title_selector=title_selector,
        date_selector=date_selector,
    )

    doc: Any = None
    if not article_selector:
        try:
            doc = trafilatura.bare_extraction(html_text, url=url, include_comments=False)
        except Exception:
            doc = None

    traf_text = ""
    traf_title = ""
    traf_date: str | None = None
    traf_url: str | None = None
    if doc is not None:
        if isinstance(doc, dict):
            traf_text = str(doc.get("text") or "").strip()
            traf_title = str(doc.get("title") or "").strip()
            traf_date = str(doc.get("date") or "").strip() or None
            traf_url = str(doc.get("url") or "").strip() or None
        else:
            traf_text = str(getattr(doc, "text", None) or "").strip()
            traf_title = str(getattr(doc, "title", None) or "").strip()
            traf_date = str(getattr(doc, "date", None) or "").strip() or None
            traf_url = str(getattr(doc, "url", None) or "").strip() or None

    final_text = traf_text if len(traf_text) >= 120 else (sel_body or traf_text)
    if len(final_text.strip()) < 60:
        return None

    final_title = (sel_title or traf_title or fallback_title).strip()
    if not final_title:
        return None

    chosen_url = sel_canonical or traf_url or url
    canon = canonicalize_url(chosen_url if chosen_url.startswith("http") else url)
    content_hash = hashlib.sha256(f"{final_title}\n{final_text[:2000]}".encode()).hexdigest()

    return ExtractedArticle(
        url=url,
        canonical_url=canon,
        title=final_title[:260],
        published_at=sel_date or traf_date,
        text=final_text[:4000],
        content_hash=content_hash,
    )
