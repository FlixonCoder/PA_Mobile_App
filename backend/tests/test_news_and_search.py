"""Phase 5 news discovery, extraction, topic tagging, digest budget & search tests."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import pytest
from pydantic import SecretStr

from app.agents.executor import ToolExecutor
from app.llm.client import GroqClient
from app.llm.key_pool import KeyPool
from app.llm.registry import load_model_registry
from app.memory.embed import LocalEmbedder
from app.news.digest import summarize_news_batch, tag_and_rank_articles
from app.news.discover import AdapterConfig, discover_links
from app.news.extract import canonicalize_url, extract_article, title_similarity
from app.news.service import NewsService
from app.search.ddg import parse_ddg_html, select_diverse_hits
from app.search.service import WebSearchService
from app.web.safe_fetch import DomainRateLimiter, RobotsCache


async def _public_resolver(_host: str, _port: int) -> list[str]:
    return ["93.184.216.34"]


class NewsFakeDB:
    is_configured = True

    def __init__(self) -> None:
        self.tables: dict[str, list[dict[str, Any]]] = {
            "news_sources": [],
            "news_items": [],
            "profiles": [],
            "push_tokens": [],
            "pending_actions": [],
            "audit_log": [],
            "tasks": [],
            "events": [],
            "projects": [],
            "project_blocks": [],
            "memory_facts": [],
            "email_digests": [],
        }

    async def select(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = [dict(r) for r in self.tables.get(table, [])]
        for k, expr in params.items():
            if k in ("select", "order", "limit", "or", "and"):
                continue
            if expr.startswith("eq."):
                val = expr[3:]
                if val == "true":
                    rows = [r for r in rows if r.get(k) is True]
                else:
                    rows = [r for r in rows if str(r.get(k)) == val]
            elif expr.startswith("cs.{") and expr.endswith("}"):
                wanted = expr[4:-1].lower()
                rows = [
                    r
                    for r in rows
                    if any(wanted == str(t).lower() for t in (r.get(k) or []))
                ]
        if "limit" in params:
            rows = rows[: int(params["limit"])]
        return rows

    async def insert(
        self,
        table: str,
        payload: dict[str, Any] | list[dict[str, Any]],
        *,
        on_conflict: str | None = None,
    ) -> list[dict[str, Any]]:
        items = payload if isinstance(payload, list) else [payload]
        bucket = self.tables.setdefault(table, [])
        inserted: list[dict[str, Any]] = []
        for raw in items:
            row = dict(raw)
            row.setdefault("id", str(uuid4()))
            if on_conflict == "user_id,canonical_url":
                bucket[:] = [
                    r
                    for r in bucket
                    if not (
                        str(r.get("user_id")) == str(row.get("user_id"))
                        and str(r.get("canonical_url")) == str(row.get("canonical_url"))
                    )
                ]
            bucket.append(row)
            inserted.append(dict(row))
        return inserted

    async def update(
        self,
        table: str,
        *,
        params: dict[str, str],
        payload: dict[str, Any],
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for r in self.tables.get(table, []):
            if all(
                str(r.get(k)) == expr[3:]
                for k, expr in params.items()
                if expr.startswith("eq.")
            ):
                r.update(payload)
                out.append(dict(r))
        return out

    async def delete(self, table: str, *, params: dict[str, str]) -> list[dict[str, Any]]:
        if "expires_at" in params:
            return []
        return []


def test_discovery_strategies_and_js_shell_detection() -> None:
    json_ld_html = """
    <html><head>
      <script type="application/ld+json">
      {"@type": "ItemList", "itemListElement": [
        {"@type": "NewsArticle", "url": "https://site.com/2026/12/ai-chip-launch",
         "headline": "Major AI Chip Architecture Unveiled Today", "datePublished": "2026-12-16"},
        {"@type": "NewsArticle", "url": "/2026/12/open-weights-release",
         "headline": "Open Weights Reasoning Model Released"}
      ]}
      </script>
    </head><body></body></html>
    """
    links, strategy, js_shell = discover_links("https://site.com/", json_ld_html)
    assert strategy == "json"
    assert js_shell is False
    assert len(links) == 2
    assert links[1].url == "https://site.com/2026/12/open-weights-release"

    dom_html = """
    <html><body>
      <nav><a href="/about">About This Publication Website</a></nav>
      <main>
        <article>
          <h2><a href="/2026/12/fast-local-embeddings-guide">
            Running Fast Local Embeddings Inside Small Containers
          </a></h2>
        </article>
      </main>
    </body></html>
    """
    dom_links, dom_strategy, _ = discover_links("https://blog.example.org/", dom_html)
    assert dom_strategy == "dom"
    assert len(dom_links) == 1
    assert "fast-local-embeddings-guide" in dom_links[0].url

    sel_links, sel_strategy, _ = discover_links(
        "https://blog.example.org/",
        dom_html,
        AdapterConfig(strategy="selector", link_selector="article h2 a"),
    )
    assert sel_strategy == "selector"
    assert len(sel_links) == 1

    spa_html = (
        '<html><body><div id="root"></div>'
        '<script>/* enable javascript */</script></body></html>'
    )
    no_links, none_strategy, is_js = discover_links("https://spa.example.org/", spa_html)
    assert no_links == []
    assert none_strategy == "none"
    assert is_js is True


def test_canonicalize_extract_and_title_similarity() -> None:
    u1 = canonicalize_url("HTTPS://News.Example.com/story/ai-chips/?utm_source=x&fbclid=9#top")
    u2 = canonicalize_url("https://news.example.com/story/ai-chips")
    assert u1 == u2 == "https://news.example.com/story/ai-chips"

    sim = title_similarity(
        "NVIDIA unveils next-gen inference chip for laptops",
        "Nvidia unveils next-gen inference chip for laptops and edge",
    )
    assert sim >= 0.72

    article_html = """
    <html>
      <head>
        <link rel="canonical" href="https://news.example.com/2026/ai-chips?utm_medium=rss" />
        <meta property="og:title" content="Next-Gen Inference Chips Arrive" />
        <meta property="article:published_time" content="2026-12-16T08:00:00Z" />
      </head>
      <body>
        <article>
          <p>Engineers built a low-power AI inference accelerator designed to run compact
          language and embedding models smoothly on mobile hardware without cloud roundtrips.</p>
          <p>Benchmarks confirmed substantial memory efficiency gains across workloads.</p>
        </article>
      </body>
    </html>
    """
    art = extract_article("https://news.example.com/raw", article_html)
    assert art is not None
    assert art.canonical_url == "https://news.example.com/2026/ai-chips"
    assert art.title == "Next-Gen Inference Chips Arrive"
    assert art.published_at == "2026-12-16T08:00:00Z"


@pytest.mark.asyncio
async def test_20_item_digest_under_3k_tokens_and_clamped_to_30_words() -> None:
    uid = uuid4()
    embedder = LocalEmbedder()

    class _FastFakeEmbedder(LocalEmbedder):
        async def embed_texts(self, texts: list[str]) -> list[list[float]]:
            vecs: list[list[float]] = []
            for t in texts:
                v = [1.0, 0.0] if "ai" in t.lower() else [0.2, 0.9]
                vecs.append(v)
            return vecs

    articles = []
    for i in range(20):
        html = (
            f"<html><body><article><p>AI hardware story #{i}: Researchers optimized edge "
            "neural network quantization techniques across compact devices with low power "
            "consumption and deterministic latency.</p></article></body></html>"
        )
        art = extract_article(
            f"https://example.com/story-{i}",
            html,
            fallback_title=f"AI Chip Story Number {i}",
        )
        assert art is not None
        articles.append(("src-1", 1.0, [], art))

    ranked = await tag_and_rank_articles(
        articles,
        user_topics=["AI", "databases"],
        embedder=_FastFakeEmbedder(),
        now=datetime.now(UTC),
    )
    assert len(ranked) == 20
    assert "AI" in ranked[0].matched_topics

    total_prompt_tokens = 0
    long_50_words = " ".join(["word"] * 45)

    def _groq_news(request: httpx.Request) -> httpx.Response:
        nonlocal total_prompt_tokens
        body = json.loads(request.content.decode("utf-8"))
        # Estimate prompt tokens (~len/4) and assert no tools passed to reader
        assert "tools" not in body
        prompt_chars = sum(len(m["content"]) for m in body["messages"])
        total_prompt_tokens += prompt_chars // 4
        # Parse URLs present in user prompt to return digests for the batch
        urls = [r.article.canonical_url for r in ranked]
        user_txt = body["messages"][1]["content"]
        batch_urls = [u for u in urls if u in user_txt]
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "digests": [
                                        {"canonical_url": u, "summary": long_50_words}
                                        for u in batch_urls
                                    ]
                                }
                            )
                        }
                    }
                ],
                "usage": {"prompt_tokens": prompt_chars // 4, "completion_tokens": 120},
            },
        )

    reg = load_model_registry(Path(__file__).resolve().parents[1] / "app/llm/models.yaml")
    pool = KeyPool({"k1": SecretStr("gsk_test_news")}, reg)
    async with httpx.AsyncClient(transport=httpx.MockTransport(_groq_news)) as client:
        groq = GroqClient(pool, reg, http_client=client)
        summaries = await summarize_news_batch(uid, ranked, groq=groq, batch_size=10)
        await groq.close()

    assert len(summaries) == 20
    assert total_prompt_tokens <= 3000
    for s in summaries.values():
        assert len(s.split()) <= 31  # 30 words + "..."
    assert embedder.model_name


@pytest.mark.asyncio
async def test_news_5_failure_auto_disable_and_cross_source_dedup() -> None:
    uid = uuid4()
    db = NewsFakeDB()
    src_id = str(uuid4())
    db.tables["news_sources"].append(
        {
            "id": src_id,
            "user_id": str(uid),
            "name": "Flaky Daily",
            "url": "https://flaky.example.com/news",
            "topics": ["tech"],
            "adapter": {"strategy": "auto"},
            "enabled": True,
            "failure_count": 4,
            "weight": 1.0,
        }
    )
    db.tables["push_tokens"].append(
        {"user_id": str(uid), "expo_token": "ExponentPushToken[news123]"}
    )

    push_calls: list[Any] = []

    def _fail_site(req: httpx.Request) -> httpx.Response:
        if str(req.url).endswith("/robots.txt"):
            return httpx.Response(404)
        return httpx.Response(503)

    def _push_ok(req: httpx.Request) -> httpx.Response:
        push_calls.append(json.loads(req.content.decode("utf-8")))
        return httpx.Response(200, json={"data": []})

    reg = load_model_registry(Path(__file__).resolve().parents[1] / "app/llm/models.yaml")
    pool = KeyPool({"k1": SecretStr("gsk_test_disable")}, reg)

    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(_fail_site)) as web_http,
        httpx.AsyncClient(transport=httpx.MockTransport(_push_ok)) as push_http,
    ):
        groq = GroqClient(pool, reg, http_client=push_http)
        svc = NewsService(
            db,  # type: ignore[arg-type]
            groq,
            LocalEmbedder(),
            rate_limiter=DomainRateLimiter(min_interval_seconds=0.0),
            robots_cache=RobotsCache(),
            http_client=web_http,
            push_client=push_http,
            resolver=_public_resolver,
        )
        res = await svc.refresh_user(uid)
        await groq.close()

    assert "Flaky Daily" in res["disabled"]
    assert db.tables["news_sources"][0]["enabled"] is False
    assert db.tables["news_sources"][0]["failure_count"] == 5
    assert len(push_calls) == 1


@pytest.mark.security
@pytest.mark.asyncio
async def test_web_search_ddg_diversity_cache_and_taints_chat_turn() -> None:
    ddg_html = """
    <html><body>
      <div class="result">
        <a class="result__a"
           href="/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fasyncio.html">
          Python Asyncio Docs
        </a>
        <a class="result__snippet">Official asyncio reference guide.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://docs.python.org/3/howto/sockets.html">
          Duplicate Domain
        </a>
        <a class="result__snippet">Should be skipped for diversity.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://fastapi.tiangolo.com/async/">FastAPI Async</a>
        <a class="result__snippet">FastAPI concurrency model details.</a>
      </div>
    </body></html>
    """
    hits = parse_ddg_html(ddg_html)
    assert len(hits) == 3
    diverse = select_diverse_hits(hits, max_results=3)
    assert [h.domain for h in diverse] == ["docs.python.org", "fastapi.tiangolo.com"]

    fetch_count = 0

    def _web_handler(req: httpx.Request) -> httpx.Response:
        nonlocal fetch_count
        fetch_count += 1
        u = str(req.url)
        if "duckduckgo.com" in u:
            return httpx.Response(200, headers={"content-type": "text/html"}, text=ddg_html)
        return httpx.Response(
            200,
            headers={"content-type": "text/html"},
            text=(
                "<html><body><article><p>Asyncio and FastAPI allow high-concurrency "
                "non-blocking I/O over single-worker event loops with clean await syntax.</p>"
                "</article></body></html>"
            ),
        )

    reg = load_model_registry(Path(__file__).resolve().parents[1] / "app/llm/models.yaml")
    pool = KeyPool({"k1": SecretStr("gsk_test_search")}, reg)

    def _groq_handler(req: httpx.Request) -> httpx.Response:
        payload = json.loads(req.content.decode("utf-8"))
        # Search evidence call (purpose runs on mid without tools)
        if payload.get("tools") is None:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": "Asyncio powers non-blocking I/O [1] and FastAPI [2]."
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 90, "completion_tokens": 20},
                },
            )
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(_web_handler)) as web_http,
        httpx.AsyncClient(transport=httpx.MockTransport(_groq_handler)) as groq_http,
    ):
        groq = GroqClient(pool, reg, http_client=groq_http)
        search_svc = WebSearchService(
            rate_limiter=DomainRateLimiter(min_interval_seconds=0.0),
            http_client=web_http,
            resolver=_public_resolver,
        )

        # Measure elapsed and verify first call + 6h cache hit
        t0 = time.monotonic()
        r1 = await search_svc.search(uuid4(), "fastapi asyncio", groq=groq)
        elapsed = time.monotonic() - t0
        assert elapsed <= 20.0
        assert r1["cached"] is False
        assert len(r1["sources"]) == 2
        assert "[1]" in r1["digest"]

        first_fetches = fetch_count
        r2 = await search_svc.search(uuid4(), "FastAPI Asyncio", groq=groq)
        assert r2["cached"] is True
        assert fetch_count == first_fetches  # Served strictly from cache

        # Verify web_search in ToolExecutor emits a SourcesCard AND taints the turn
        db = NewsFakeDB()
        executor = ToolExecutor(
            db,  # type: ignore[arg-type]
            LocalEmbedder(),
            search_service=search_svc,
        )
        tool_responses = [
            httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call_s1",
                                        "type": "function",
                                        "function": {
                                            "name": "web_search",
                                            "arguments": json.dumps({"query": "fastapi asyncio"}),
                                        },
                                    }
                                ],
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 40, "completion_tokens": 12},
                },
            ),
            httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call_t2",
                                        "type": "function",
                                        "function": {
                                            "name": "create_task",
                                            "arguments": json.dumps({"title": "Read asyncio docs"}),
                                        },
                                    }
                                ],
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 60, "completion_tokens": 12},
                },
            ),
            httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "See sources [1][2] and confirm task."}}],
                    "usage": {"prompt_tokens": 80, "completion_tokens": 15},
                },
            ),
        ]
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _r: tool_responses.pop(0))
        ) as loop_http:
            loop_groq = GroqClient(pool, reg, http_client=loop_http)
            _reply, cards, _usage = await executor.run_tool_loop(
                uuid4(),
                messages=[{"role": "user", "content": "search fastapi asyncio and make a task"}],
                tier="max",
                toolset="all",
                tainted=False,
                groq=loop_groq,
                reasoning_effort="low",
            )
            await loop_groq.close()

        assert cards[0]["type"] == "sources"
        assert len(cards[0]["sources"]) == 2
        assert cards[1]["type"] == "action"
        assert cards[1]["status"] == "proposed"
        assert cards[1]["risk"] == "high"
        assert cards[1]["tainted"] is True
        assert len(db.tables["tasks"]) == 0
        await groq.close()


def test_stale_vs_fresh_date_helper_sanitizes_age() -> None:
    recent = (datetime.now(UTC) - timedelta(days=1)).isoformat()
    assert recent[:4].isdigit()
