"""FastAPI application factory, security middleware, and error handlers (P0-3, HARD-08, HARD-17)."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app import __version__
from app.api.routers import (
    account,
    actions,
    auth_check,
    briefing,
    chat,
    gmail,
    health,
    internal,
    memory,
    news,
    reminders,
    search,
    sync,
    usage,
    voice,
    wellness,
)
from app.config import Settings, get_settings
from app.errors import APIError
from app.logging_config import configure_logging, request_id_ctx, user_hash_ctx
from app.state import AppServices

logger = logging.getLogger(__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create and configure the Tabs FastAPI application."""
    resolved_settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(fastapi_app: FastAPI) -> AsyncIterator[None]:
        configure_logging(resolved_settings.log_level)
        if getattr(fastapi_app.state, "services", None) is None:
            fastapi_app.state.services = AppServices(resolved_settings)
        fastapi_app.state.services.start_background_loop()
        logger.info(
            "Tabs backend started (env=%s, version=%s)",
            resolved_settings.env,
            __version__,
        )
        yield
        services = getattr(fastapi_app.state, "services", None)
        if isinstance(services, AppServices):
            await services.close()
        logger.info("Tabs backend shutting down")

    app = FastAPI(
        title="Tabs Backend",
        version=__version__,
        lifespan=lifespan,
        docs_url=None if resolved_settings.env == "prod" else "/docs",
        redoc_url=None,
    )

    if settings is not None:
        app.dependency_overrides[get_settings] = lambda: settings

    @app.middleware("http")
    async def security_and_request_middleware(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        req_id = request.headers.get("x-request-id") or str(uuid4())
        req_token = request_id_ctx.set(req_id)
        user_token = user_hash_ctx.set("-")

        try:
            # Voice has a separate streaming limit, enforced after authentication.
            if (
                request.url.path
                in (
                    chat.VOICE_PATH,
                    voice.HANDS_FREE_PATH,
                    voice.TRANSCRIBE_PATH,
                    wellness.PHOTO_PATH,
                )
                and request.method == "POST"
            ):
                return _security_headers(await call_next(request), req_id)
            # A long spoken note is plain text but larger than an ordinary message.
            max_bytes = (
                120_000
                if request.url.path in (voice.NOTE_PATH, wellness.APP_NOTE_PATH)
                else resolved_settings.max_request_bytes
            )
            content_length = request.headers.get("content-length")
            if content_length is not None:
                try:
                    if int(content_length) > max_bytes:
                        return _security_headers(
                            JSONResponse(
                                status_code=413,
                                content={
                                    "error": {
                                        "code": "PAYLOAD_TOO_LARGE",
                                        "message": "Request body exceeds maximum allowed size",
                                    }
                                },
                            ),
                            req_id,
                        )
                except ValueError:
                    return _security_headers(
                        JSONResponse(
                            status_code=400,
                            content={
                                "error": {
                                    "code": "INVALID_REQUEST",
                                    "message": "Invalid Content-Length header",
                                }
                            },
                        ),
                        req_id,
                    )

            body = await request.body()
            if len(body) > max_bytes:
                return _security_headers(
                    JSONResponse(
                        status_code=413,
                        content={
                            "error": {
                                "code": "PAYLOAD_TOO_LARGE",
                                "message": "Request body exceeds maximum allowed size",
                            }
                        },
                    ),
                    req_id,
                )

            response = await call_next(request)
            return _security_headers(response, req_id)
        finally:
            request_id_ctx.reset(req_token)
            user_hash_ctx.reset(user_token)

    @app.exception_handler(APIError)
    async def api_error_handler(_request: Request, exc: APIError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content=exc.to_payload())

    @app.exception_handler(HTTPException)
    async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
        code = "UNAUTHORIZED" if exc.status_code == 401 else "HTTP_ERROR"
        message = exc.detail if isinstance(exc.detail, str) else "Request failed"
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": code, "message": message}},
        )

    cors_origins = list(resolved_settings.allowed_cors_origins)
    if resolved_settings.env == "dev":
        for dev_origin in ("http://localhost:8081", "http://127.0.0.1:8081"):
            if dev_origin not in cors_origins:
                cors_origins.append(dev_origin)
    if cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cors_origins,
            allow_credentials=False,
            allow_methods=["GET", "POST", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
        )

    app.include_router(health.router)
    app.include_router(account.router)
    app.include_router(auth_check.router)
    app.include_router(chat.router)
    app.include_router(actions.router)
    app.include_router(briefing.router)
    app.include_router(gmail.router)
    app.include_router(memory.router)
    app.include_router(news.router)
    app.include_router(reminders.router)
    app.include_router(search.router)
    app.include_router(sync.router)
    app.include_router(usage.router)
    app.include_router(voice.router)
    app.include_router(wellness.router)
    app.include_router(internal.router)
    return app


def _security_headers(response: Response, request_id: str) -> Response:
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    return response


app = create_app()
