"""Raw httpx Groq client with streaming SSE, header tracking, and degrade retries (LLM-03/05/06)."""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import httpx

from app.errors import APIError
from app.llm.budget import TokenEstimator, shrink_messages_for_retry
from app.llm.key_pool import KeyPool, Lane, PoolExhaustedError
from app.llm.registry import ModelRegistry, TierName

logger = logging.getLogger(__name__)
GROQ_AUDIO_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"


@dataclass
class UsageEvent:
    user_id: UUID | None
    purpose: str
    lane: Lane
    tier: TierName
    model: str
    key_label: str
    tokens_in: int | None
    tokens_out: int | None
    cached_tokens: int | None
    latency_ms: int
    status: str
    error_code: str | None = None


@dataclass
class CompletionResult:
    content: str
    model: str
    tier: TierName
    key_label: str
    tokens_in: int
    tokens_out: int
    cached_tokens: int
    degraded: bool
    tool_calls: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class StreamChunk:
    delta: str = ""
    done: bool = False
    model: str = ""
    tier: TierName = "fast"
    key_label: str = ""
    degraded: bool = False
    tokens_in: int | None = None
    tokens_out: int | None = None
    cached_tokens: int | None = None


UsageCallback = Callable[[UsageEvent], Awaitable[None]]


class MissingToolError(APIError):
    """The model asked for a real tool that this request did not include."""

    def __init__(self, tool: str) -> None:
        super().__init__(502, "TOOL_NOT_LOADED", f"Tool {tool} was not loaded")
        self.tool = tool


_HEARD_HINT = "Hey Jarvis, remind me at 5 pm. Two rotis, dal, 250 ml water."


def _missing_tool(resp: httpx.Response) -> str | None:
    try:
        text = str(resp.json()["error"]["message"])
    except (ValueError, KeyError, TypeError):
        return None
    found = re.search(r"attempted to call tool ['\"]?([\w.]+)['\"]? which was not in", text)
    return found.group(1).split(".")[-1] if found else None


def _extract_groq_error_info(resp: httpx.Response) -> tuple[str, str]:
    """Extract sanitized Groq error code and type without logging prompt content."""
    try:
        data = resp.json()
        err = data.get("error") if isinstance(data, dict) else None
        if isinstance(err, dict):
            return str(err.get("code") or ""), str(err.get("type") or "")
    except Exception:
        logger.debug("Unable to parse Groq error response JSON")
    return "", ""


def _flatten_tool_history(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Strip tool_calls/tool messages into plain assistant/user text for no-tool fallback."""
    flattened: list[dict[str, Any]] = []
    for msg in messages:
        role = str(msg.get("role") or "user")
        if role == "tool":
            content = str(msg.get("content") or "").strip()
            if content:
                flattened.append({"role": "assistant", "content": f"Tool output: {content}"})
            continue
        if role == "assistant" and msg.get("tool_calls"):
            text = str(msg.get("content") or "").strip()
            if text:
                flattened.append({"role": "assistant", "content": text})
            continue
        flattened.append({"role": role, "content": str(msg.get("content") or "")})
    return flattened


class GroqClient:
    """Async Groq OpenAI-compatible HTTP client backed by KeyPool."""

    def __init__(
        self,
        key_pool: KeyPool,
        registry: ModelRegistry,
        estimator: TokenEstimator | None = None,
        *,
        http_client: httpx.AsyncClient | None = None,
        usage_callback: UsageCallback | None = None,
    ) -> None:
        self._pool = key_pool
        self._registry = registry
        self._estimator = estimator or TokenEstimator()
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(timeout=45.0)
        self._usage_callback = usage_callback

    @property
    def estimator(self) -> TokenEstimator:
        return self._estimator

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _emit_usage(self, event: UsageEvent) -> None:
        if self._usage_callback is None:
            return
        try:
            await self._usage_callback(event)
        except Exception:
            logger.warning(
                "Failed to record usage event (tier=%s, key=%s)",
                event.tier,
                event.key_label,
            )

    async def transcribe(
        self, user_id: UUID, audio: bytes, extension: str, *, hint: bool = True
    ) -> str:
        """Transcribe a short voice draft. Never include audio or provider text in errors.

        `hint` False leaves out the example words. Whisper can repeat them back for noise, which
        would pass off a rustle as "Hey Jarvis".
        """
        model = self._registry.transcription_model
        try:
            lease = await self._pool.acquire([model], est_tokens=1)
        except PoolExhaustedError as exc:
            raise APIError(
                503, "VOICE_BUSY", "Voice is busy. Try typing instead.", exc.retry_after
            ) from None
        started = time.monotonic()
        label = lease.key_label
        success = False
        unavailable = APIError(502, "VOICE_UNAVAILABLE", "Couldn't transcribe. Try again or type.")
        try:
            resp = await self._client.post(
                GROQ_AUDIO_URL,
                headers={"Authorization": f"Bearer {lease.api_key}"},
                files={"file": (f"voice.{extension}", audio)},
                # A short vocabulary hint, not an instruction. Keeps names from being misheard.
                data={
                    "model": model,
                    "response_format": "json",
                    "temperature": "0",
                    **({"prompt": _HEARD_HINT} if hint else {}),
                },
                timeout=30,
            )
            headers = dict(resp.headers)
            if resp.status_code == 429:
                await self._pool.record_429(label, model, headers.get("retry-after"), headers)
                raise APIError(429, "VOICE_LIMIT", "Voice limit reached. Try typing instead.")
            if resp.status_code in (401, 403):
                await self._pool.record_auth_failure(label, resp.status_code)
                raise unavailable
            if resp.is_server_error:
                await self._pool.record_server_error(label, model, "Transcription unavailable")
                raise unavailable
            await self._pool.update_from_headers(label, model, headers)
            if not resp.is_success:
                raise APIError(422, "VOICE_INVALID", "Try recording again in a quiet place.")
            data = resp.json()
            text = data.get("text") if isinstance(data, dict) else None
            if not isinstance(text, str) or not text.strip():
                raise APIError(422, "VOICE_EMPTY", "I couldn't hear you. Try again.")
            if len(text.strip()) > 4000:
                raise APIError(422, "VOICE_LONG", "Try a shorter message.")
            success = True
            return text.strip()
        except (httpx.HTTPError, ValueError):
            raise unavailable from None
        finally:
            await self._pool.release(lease, success=success)
            await self._emit_usage(UsageEvent(
                user_id=user_id, purpose="transcription", lane="interactive", tier="fast",
                model=model, key_label=label, tokens_in=None, tokens_out=None, cached_tokens=None,
                latency_ms=int((time.monotonic() - started) * 1000),
                status="ok" if success else "error",
            ))

    def _build_payload(
        self,
        *,
        model: str,
        tier: TierName,
        messages: list[dict[str, Any]],
        stream: bool,
        max_output: int,
        reasoning_effort: str | None = None,
        response_format: dict[str, Any] | None = None,
        tools: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        tier_cfg = self._registry.get_tier(tier)
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_completion_tokens": max_output,
            "stream": stream,
        }
        if stream:
            payload["stream_options"] = {"include_usage": True}

        params = dict(tier_cfg.params)
        if reasoning_effort is not None and "gpt-oss" in model:
            params["reasoning_effort"] = reasoning_effort
        elif "gpt-oss" not in model:
            params.pop("reasoning_effort", None)

        for k, v in params.items():
            payload[k] = v

        if response_format is not None:
            payload["response_format"] = response_format
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
        return payload

    async def complete(
        self,
        *,
        tier: TierName,
        messages: list[dict[str, Any]],
        lane: Lane = "interactive",
        purpose: str = "chat",
        user_id: UUID | None = None,
        max_output: int | None = None,
        reasoning_effort: str | None = None,
        response_format: dict[str, Any] | None = None,
        tools: list[dict[str, Any]] | None = None,
        raise_missing_tool: bool = False,
        room: int | None = None,
    ) -> CompletionResult:
        tier_cfg = self._registry.get_tier(tier)
        chain = list(tier_cfg.model_chain)
        cap_out = max_output if max_output is not None else tier_cfg.max_output
        if room is not None:
            cap_out = min(cap_out, room)
        working_messages = list(messages)
        active_tools = tools
        excluded_keys: set[str] = set()
        shrunk_once = False
        tools_stripped = False
        tool_retried = False
        server_retried = False

        for _attempt in range(6):
            est_in = self._estimator.estimate_messages(working_messages, model=tier_cfg.primary)
            if active_tools:
                # Tool schemas count against the provider's token limit like any other input.
                est_in += self._estimator.estimate_text(json.dumps(active_tools))
            try:
                lease = await self._pool.acquire(
                    chain,
                    est_in + cap_out,
                    lane=lane,
                    excluded_keys=excluded_keys,
                )
            except PoolExhaustedError as exc:
                raise APIError(
                    429,
                    "QUOTA_EXHAUSTED",
                    f"Rate limit reached across all keys. Try again in {exc.retry_after}s.",
                    retry_after=exc.retry_after,
                ) from exc

            t0 = time.monotonic()
            success = False
            try:
                payload = self._build_payload(
                    model=lease.model,
                    tier=tier,
                    messages=working_messages,
                    stream=False,
                    max_output=cap_out,
                    reasoning_effort=reasoning_effort,
                    response_format=response_format,
                    tools=active_tools,
                )
                resp = await self._client.post(
                    GROQ_CHAT_URL,
                    headers={
                        "Authorization": f"Bearer {lease.api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
                latency_ms = int((time.monotonic() - t0) * 1000)

                if resp.status_code == 200:
                    await self._pool.update_from_headers(
                        lease.key_label, lease.model, dict(resp.headers)
                    )
                    try:
                        body = resp.json()
                        msg_obj = dict(body["choices"][0]["message"])
                    except (ValueError, KeyError, IndexError, TypeError) as exc:
                        if not server_retried:
                            server_retried = True
                            continue
                        raise APIError(
                            502, "LLM_UPSTREAM_ERROR", "The AI sent back a broken reply. Try again."
                        ) from exc
                    content = str(msg_obj.get("content") or "")
                    raw_tool_calls = msg_obj.get("tool_calls") or []
                    tool_calls = raw_tool_calls if isinstance(raw_tool_calls, list) else []
                    usage = body.get("usage") or {}
                    tok_in = int(usage.get("prompt_tokens") or est_in)
                    tok_out = int(usage.get("completion_tokens") or 0)
                    details = usage.get("prompt_tokens_details") or {}
                    cached = int(details.get("cached_tokens") or 0)
                    self._estimator.calibrate(lease.model, est_in, tok_in)
                    success = True
                    await self._emit_usage(
                        UsageEvent(
                            user_id=user_id,
                            purpose=purpose,
                            lane=lane,
                            tier=tier,
                            model=lease.model,
                            key_label=lease.key_label,
                            tokens_in=tok_in,
                            tokens_out=tok_out,
                            cached_tokens=cached,
                            latency_ms=latency_ms,
                            status="ok",
                        )
                    )
                    return CompletionResult(
                        content=content,
                        model=lease.model,
                        tier=tier,
                        key_label=lease.key_label,
                        tokens_in=tok_in,
                        tokens_out=tok_out,
                        cached_tokens=cached,
                        degraded=lease.degraded,
                        tool_calls=tool_calls,
                    )

                if resp.status_code == 429:
                    await self._pool.record_429(
                        lease.key_label,
                        lease.model,
                        resp.headers.get("retry-after"),
                        dict(resp.headers),
                    )
                    excluded_keys.add(lease.key_label)
                    await self._emit_usage(
                        UsageEvent(
                            user_id=user_id,
                            purpose=purpose,
                            lane=lane,
                            tier=tier,
                            model=lease.model,
                            key_label=lease.key_label,
                            tokens_in=est_in,
                            tokens_out=0,
                            cached_tokens=0,
                            latency_ms=latency_ms,
                            status="error",
                            error_code="429",
                        )
                    )
                    continue

                if resp.status_code in (401, 403):
                    await self._pool.record_auth_failure(lease.key_label, resp.status_code)
                    excluded_keys.add(lease.key_label)
                    logger.warning(
                        "Groq key %s rejected with HTTP %s",
                        lease.key_label,
                        resp.status_code,
                    )
                    await self._emit_usage(
                        UsageEvent(
                            user_id=user_id,
                            purpose=purpose,
                            lane=lane,
                            tier=tier,
                            model=lease.model,
                            key_label=lease.key_label,
                            tokens_in=est_in,
                            tokens_out=0,
                            cached_tokens=0,
                            latency_ms=latency_ms,
                            status="error",
                            error_code=str(resp.status_code),
                        )
                    )
                    continue

                if resp.status_code == 413 and not shrunk_once:
                    shrunk_once = True
                    working_messages = shrink_messages_for_retry(working_messages)
                    await self._emit_usage(
                        UsageEvent(
                            user_id=user_id,
                            purpose=purpose,
                            lane=lane,
                            tier=tier,
                            model=lease.model,
                            key_label=lease.key_label,
                            tokens_in=est_in,
                            tokens_out=0,
                            cached_tokens=0,
                            latency_ms=latency_ms,
                            status="error",
                            error_code="413",
                        )
                    )
                    continue

                if resp.status_code == 400:
                    err_code, err_type = _extract_groq_error_info(resp)
                    logger.warning(
                        "Groq 400 Bad Request (tier=%s, model=%s, code=%s, type=%s, tools=%s)",
                        tier,
                        lease.model,
                        err_code,
                        err_type,
                        bool(active_tools),
                    )
                    await self._emit_usage(
                        UsageEvent(
                            user_id=user_id,
                            purpose=purpose,
                            lane=lane,
                            tier=tier,
                            model=lease.model,
                            key_label=lease.key_label,
                            tokens_in=est_in,
                            tokens_out=0,
                            cached_tokens=0,
                            latency_ms=latency_ms,
                            status="error",
                            error_code=err_code or "400",
                        )
                    )
                    missing = _missing_tool(resp) if active_tools and raise_missing_tool else None
                    if missing:
                        raise MissingToolError(missing)
                    if active_tools and err_code == "tool_use_failed" and tool_retried:
                        # Twice wrong from this model. Let the next one try, still with tools.
                        if len(chain) > 1:
                            chain = chain[1:]
                            continue
                    if active_tools and err_code == "tool_use_failed" and not tool_retried:
                        # The model wrote a malformed call. Asking again usually works, while
                        # dropping the tools would leave an assistant that can only talk.
                        tool_retried = True
                        continue
                    if active_tools and not tools_stripped:
                        tools_stripped = True
                        active_tools = None
                        working_messages = _flatten_tool_history(working_messages)
                        continue
                    raise APIError(
                        502,
                        "LLM_UPSTREAM_ERROR",
                        f"Upstream request rejected ({err_code or '400'})",
                    )

                if resp.status_code >= 500 and not server_retried:
                    server_retried = True
                    await self._pool.record_server_error(
                        lease.key_label, lease.model, f"HTTP {resp.status_code}"
                    )
                    excluded_keys.add(lease.key_label)
                    continue

                await self._pool.record_server_error(
                    lease.key_label, lease.model, f"HTTP {resp.status_code}"
                )
                raise APIError(502, "LLM_UPSTREAM_ERROR", f"Upstream error ({resp.status_code})")

            except (httpx.TimeoutException, httpx.TransportError) as exc:
                await self._pool.record_server_error(
                    lease.key_label, lease.model, type(exc).__name__
                )
                excluded_keys.add(lease.key_label)
                if not server_retried:
                    server_retried = True
                    continue
                raise APIError(504, "LLM_TIMEOUT", "Upstream LLM request timed out") from exc
            finally:
                await self._pool.release(lease, success=success)

        raise APIError(429, "QUOTA_EXHAUSTED", "All Groq retry attempts exhausted", retry_after=15)

    async def stream_chat(
        self,
        *,
        tier: TierName,
        messages: list[dict[str, str]],
        lane: Lane = "interactive",
        purpose: str = "chat",
        user_id: UUID | None = None,
        max_output: int | None = None,
        reasoning_effort: str | None = None,
    ) -> AsyncIterator[StreamChunk]:
        tier_cfg = self._registry.get_tier(tier)
        cap_out = max_output if max_output is not None else tier_cfg.max_output
        working_messages = list(messages)
        excluded_keys: set[str] = set()
        shrunk_once = False
        server_retried = False

        for _attempt in range(4):
            est_in = self._estimator.estimate_messages(working_messages, model=tier_cfg.primary)
            try:
                lease = await self._pool.acquire(
                    tier_cfg.model_chain,
                    est_in + cap_out,
                    lane=lane,
                    excluded_keys=excluded_keys,
                )
            except PoolExhaustedError as exc:
                raise APIError(
                    429,
                    "QUOTA_EXHAUSTED",
                    f"Rate limit reached across all keys. Try again in {exc.retry_after}s.",
                    retry_after=exc.retry_after,
                ) from exc

            t0 = time.monotonic()
            success = False
            retry_loop = False
            try:
                payload = self._build_payload(
                    model=lease.model,
                    tier=tier,
                    messages=working_messages,
                    stream=True,
                    max_output=cap_out,
                    reasoning_effort=reasoning_effort,
                )
                async with self._client.stream(
                    "POST",
                    GROQ_CHAT_URL,
                    headers={
                        "Authorization": f"Bearer {lease.api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                ) as resp:
                    if resp.status_code == 429:
                        await resp.aread()
                        await self._pool.record_429(
                            lease.key_label,
                            lease.model,
                            resp.headers.get("retry-after"),
                            dict(resp.headers),
                        )
                        excluded_keys.add(lease.key_label)
                        retry_loop = True
                    elif resp.status_code in (401, 403):
                        await resp.aread()
                        await self._pool.record_auth_failure(lease.key_label, resp.status_code)
                        excluded_keys.add(lease.key_label)
                        logger.warning(
                            "Groq key %s rejected with HTTP %s", lease.key_label, resp.status_code
                        )
                        retry_loop = True
                    elif resp.status_code == 413 and not shrunk_once:
                        await resp.aread()
                        shrunk_once = True
                        working_messages = shrink_messages_for_retry(working_messages)
                        retry_loop = True
                    elif resp.status_code >= 500 and not server_retried:
                        await resp.aread()
                        server_retried = True
                        await self._pool.record_server_error(
                            lease.key_label, lease.model, f"HTTP {resp.status_code}"
                        )
                        excluded_keys.add(lease.key_label)
                        retry_loop = True
                    elif resp.status_code == 400:
                        await resp.aread()
                        err_code, err_type = _extract_groq_error_info(resp)
                        logger.warning(
                            "Groq stream 400 (tier=%s, model=%s, code=%s, type=%s)",
                            tier,
                            lease.model,
                            err_code,
                            err_type,
                        )
                        raise APIError(
                            502,
                            "LLM_UPSTREAM_ERROR",
                            f"Upstream request rejected ({err_code or '400'})",
                        )
                    elif resp.status_code != 200:
                        await resp.aread()
                        await self._pool.record_server_error(
                            lease.key_label, lease.model, f"HTTP {resp.status_code}"
                        )
                        raise APIError(
                            502, "LLM_UPSTREAM_ERROR", f"Upstream error ({resp.status_code})"
                        )
                    else:
                        await self._pool.update_from_headers(
                            lease.key_label, lease.model, dict(resp.headers)
                        )
                        tok_in: int | None = None
                        tok_out: int | None = None
                        cached: int | None = None

                        async for line in resp.aiter_lines():
                            if not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if not data_str:
                                continue
                            if data_str == "[DONE]":
                                break
                            try:
                                event_json = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue

                            usage_obj = event_json.get("usage")
                            if isinstance(usage_obj, dict):
                                if usage_obj.get("prompt_tokens") is not None:
                                    tok_in = int(usage_obj["prompt_tokens"])
                                if usage_obj.get("completion_tokens") is not None:
                                    tok_out = int(usage_obj["completion_tokens"])
                                details = usage_obj.get("prompt_tokens_details")
                                if (
                                    isinstance(details, dict)
                                    and details.get("cached_tokens") is not None
                                ):
                                    cached = int(details["cached_tokens"])

                            choices = event_json.get("choices") or []
                            if choices:
                                delta_obj = choices[0].get("delta") or {}
                                text_delta = delta_obj.get("content")
                                if isinstance(text_delta, str) and text_delta:
                                    yield StreamChunk(
                                        delta=text_delta,
                                        done=False,
                                        model=lease.model,
                                        tier=tier,
                                        key_label=lease.key_label,
                                        degraded=lease.degraded,
                                    )

                        if tok_in is not None:
                            self._estimator.calibrate(lease.model, est_in, tok_in)
                        success = True
                        await self._emit_usage(
                            UsageEvent(
                                user_id=user_id,
                                purpose=purpose,
                                lane=lane,
                                tier=tier,
                                model=lease.model,
                                key_label=lease.key_label,
                                tokens_in=tok_in if tok_in is not None else est_in,
                                tokens_out=tok_out,
                                cached_tokens=cached,
                                latency_ms=int((time.monotonic() - t0) * 1000),
                                status="ok",
                            )
                        )
                        yield StreamChunk(
                            delta="",
                            done=True,
                            model=lease.model,
                            tier=tier,
                            key_label=lease.key_label,
                            degraded=lease.degraded,
                            tokens_in=tok_in if tok_in is not None else est_in,
                            tokens_out=tok_out,
                            cached_tokens=cached,
                        )
                        return

                if retry_loop:
                    continue

            except (httpx.TimeoutException, httpx.TransportError) as exc:
                await self._pool.record_server_error(
                    lease.key_label, lease.model, type(exc).__name__
                )
                excluded_keys.add(lease.key_label)
                if not server_retried:
                    server_retried = True
                    continue
                raise APIError(504, "LLM_TIMEOUT", "Upstream LLM stream timed out") from exc
            finally:
                await self._pool.release(lease, success=success)

        raise APIError(429, "QUOTA_EXHAUSTED", "All Groq retry attempts exhausted", retry_after=15)
