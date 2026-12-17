r"""Probe 5 diverse live news sites using safe_fetch + discover_links (P5-12, NEWS-03).

Run inside backend/.venv:
  python ..\scripts\probe_news_sources.py
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

SITES = [
    ("BBC News", "https://www.bbc.com/news"),
    ("Hacker News", "https://news.ycombinator.com/"),
    ("The Guardian Tech", "https://www.theguardian.com/uk/technology"),
    ("Lobsters", "https://lobste.rs/"),
    ("AP News", "https://apnews.com/"),
    ("TechCrunch", "https://techcrunch.com/"),
]


async def main() -> int:
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root / "backend"))

    from app.news.discover import discover_links
    from app.web.safe_fetch import safe_fetch

    for name, url in SITES:
        try:
            resp = await safe_fetch(url, timeout=10.0)
            links, strategy, likely_js = discover_links(resp.url, resp.text, max_links=10)
            sample = links[0].title[:60] if links else "-"
            print(
                f"{name:18s} | HTTP {resp.status_code} | strategy={strategy:8s} "
                f"| links={len(links):2d} | js_shell={likely_js} | sample={sample}"
            )
        except Exception as exc:
            print(f"{name:18s} | ERROR: {type(exc).__name__}: {exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
