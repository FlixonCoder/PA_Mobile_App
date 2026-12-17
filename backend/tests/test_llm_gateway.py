"""Unit tests for LLM registry, key pool, and raw httpx Groq client (P2-2, P2-3, P2-12)."""

from __future__ import annotations

import json
import logging
from pathlib import Path

import httpx
import pytest
import respx
from pydantic import SecretStr

from app.errors import APIError
from app.llm.client import GROQ_CHAT_URL, GroqClient
from app.llm.key_pool import KeyPool, PoolExhaustedError, parse_duration_seconds
from app.llm.registry import load_model_registry

MODELS_YAML = Path(__file__).resolve().parents[1] / "app" / "llm" / "models.yaml"


def _make_keys(count: int = 2) -> dict[str, SecretStr]:
    return {
        f"k{i}": SecretStr("fake-" + f"key-{i}-secret")
        for i in range(1, count + 1)
    }


def test_parse_duration_seconds() -> None:
    assert parse_duration_seconds("14m24s") == pytest.approx(864.0)
    assert parse_duration_seconds("840ms") == pytest.approx(0.84)
    assert parse_duration_seconds("1h2m3s") == pytest.approx(3723.0)
    assert parse_duration_seconds("6.5") == pytest.approx(6.5)
    assert parse_duration_seconds("") == 0.0


@pytest.mark.asyncio
async def test_key_pool_429_failover_without_user_error(caplog: pytest.LogCaptureFixture) -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(2)
    pool = KeyPool(keys, registry)
    client = GroqClient(pool, registry)

    caplog.set_level(logging.DEBUG)
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        auth = request.headers["Authorization"]
        calls.append(auth)
        if len(calls) == 1:
            return httpx.Response(
                429,
                headers={
                    "retry-after": "30",
                    "x-ratelimit-remaining-tokens": "0",
                    "x-ratelimit-reset-tokens": "30s",
                },
                json={"error": {"message": "Rate limit exceeded"}},
            )
        return httpx.Response(
            200,
            headers={
                "x-ratelimit-limit-tokens": "8000",
                "x-ratelimit-remaining-tokens": "7800",
                "x-ratelimit-reset-tokens": "2s",
                "x-ratelimit-limit-requests": "100",
                "x-ratelimit-remaining-requests": "99",
            },
            json={
                "choices": [{"message": {"content": "Recovered cleanly"}}],
                "usage": {"prompt_tokens": 50, "completion_tokens": 10},
            },
        )

    with respx.mock(assert_all_called=True) as mock:
        mock.post(GROQ_CHAT_URL).mock(side_effect=handler)
        result = await client.complete(
            tier="fast",
            messages=[{"role": "user", "content": "hi"}],
        )

    assert result.content == "Recovered cleanly"
    assert len(calls) == 2
    assert calls[0] != calls[1]
    # Verify no key material appears in logs or snapshot
    snap_json = json.dumps(pool.snapshot_status())
    for secret in keys.values():
        assert secret.get_secret_value() not in caplog.text
        assert secret.get_secret_value() not in snap_json
    await client.close()


@pytest.mark.asyncio
async def test_key_pool_401_opens_breaker_and_shifts_traffic() -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(2)
    pool = KeyPool(keys, registry)
    client = GroqClient(pool, registry)

    seen_auths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_auths.append(request.headers["Authorization"])
        if len(seen_auths) == 1:
            return httpx.Response(401, json={"error": {"message": "Invalid API key"}})
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "Second key works"}}],
                "usage": {"prompt_tokens": 20, "completion_tokens": 5},
            },
        )

    with respx.mock(assert_all_called=True) as mock:
        mock.post(GROQ_CHAT_URL).mock(side_effect=handler)
        res = await client.complete(tier="mid", messages=[{"role": "user", "content": "test"}])

    assert res.content == "Second key works"
    snap = {item["key_label"]: item for item in pool.snapshot_status()}
    rejected = [lbl for lbl, info in snap.items() if info["auth_rejected"]]
    assert len(rejected) == 1
    await client.close()


@pytest.mark.asyncio
async def test_413_shrinks_context_before_retry() -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(1)
    pool = KeyPool(keys, registry)
    client = GroqClient(pool, registry)

    payload_lengths: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        payload_lengths.append(len(body["messages"]))
        if len(payload_lengths) == 1:
            return httpx.Response(413, json={"error": {"message": "Request too large"}})
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "Shrunk OK"}}],
                "usage": {"prompt_tokens": 30, "completion_tokens": 4},
            },
        )

    msgs = [
        {"role": "system", "content": "Core prompt"},
        {"role": "user", "content": "old 1"},
        {"role": "assistant", "content": "old 2"},
        {"role": "user", "content": "old 3"},
        {"role": "assistant", "content": "old 4"},
        {"role": "user", "content": "latest question"},
    ]

    with respx.mock(assert_all_called=True) as mock:
        mock.post(GROQ_CHAT_URL).mock(side_effect=handler)
        res = await client.complete(tier="mid", messages=msgs)

    assert res.content == "Shrunk OK"
    assert len(payload_lengths) == 2
    assert payload_lengths[1] < payload_lengths[0]
    await client.close()


@pytest.mark.asyncio
async def test_5xx_retries_and_opens_breaker_after_five_failures() -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(1)
    pool = KeyPool(keys, registry)

    for i in range(5):
        await pool.record_server_error("k1", "openai/gpt-oss-20b", f"HTTP 503 #{i}")

    with pytest.raises(PoolExhaustedError):
        await pool.acquire(["openai/gpt-oss-20b"], 500, lane="interactive")


@pytest.mark.asyncio
async def test_background_lane_respects_interactive_reserve() -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(1)
    pool = KeyPool(keys, registry)
    # 30% of 8000 = 2400 reserved for interactive -> 6000 needed exceeds 8000 - 2400 = 5600
    with pytest.raises(PoolExhaustedError):
        await pool.acquire(["openai/gpt-oss-20b"], 6000, lane="background")

    lease = await pool.acquire(["openai/gpt-oss-20b"], 6000, lane="interactive")
    assert lease.key_label == "k1"
    await pool.release(lease)


@pytest.mark.asyncio
async def test_streaming_chat_parses_sse_and_ignores_reasoning() -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(1)
    pool = KeyPool(keys, registry)
    client = GroqClient(pool, registry)

    sse_body = (
        'data: {"choices":[{"delta":{"reasoning":"internal thought"}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n'
        'data: {"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":6,'
        '"prompt_tokens_details":{"cached_tokens":16}}}\n\n'
        "data: [DONE]\n\n"
    )

    with respx.mock(assert_all_called=True) as mock:
        mock.post(GROQ_CHAT_URL).mock(
            return_value=httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=sse_body.encode("utf-8"),
            )
        )
        chunks = [
            c
            async for c in client.stream_chat(
                tier="fast",
                messages=[{"role": "user", "content": "hi"}],
            )
        ]

    text = "".join(c.delta for c in chunks if not c.done)
    assert text == "Hello world!"
    done_chunk = chunks[-1]
    assert done_chunk.done is True
    assert done_chunk.tokens_in == 40
    assert done_chunk.tokens_out == 6
    assert done_chunk.cached_tokens == 16
    await client.close()


@pytest.mark.asyncio
async def test_all_keys_exhausted_raises_quota_exhausted() -> None:
    registry = load_model_registry(MODELS_YAML)
    keys = _make_keys(1)
    pool = KeyPool(keys, registry)
    client = GroqClient(pool, registry)

    with respx.mock() as mock:
        mock.post(GROQ_CHAT_URL).mock(
            return_value=httpx.Response(
                429,
                headers={"retry-after": "20"},
                json={"error": {"message": "Exhausted"}},
            )
        )
        with pytest.raises(APIError) as exc_info:
            await client.complete(tier="fast", messages=[{"role": "user", "content": "hi"}])

    assert exc_info.value.code == "QUOTA_EXHAUSTED"
    assert exc_info.value.retry_after is not None
    await client.close()
