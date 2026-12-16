"""Standardized API error types and response formatting (Arch §13)."""

from __future__ import annotations


class APIError(Exception):
    """Structured error rendered as {error: {code, message, retry_after?}}."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.retry_after = retry_after

    def to_payload(self) -> dict[str, dict[str, str | int]]:
        body: dict[str, str | int] = {"code": self.code, "message": self.message}
        if self.retry_after is not None:
            body["retry_after"] = self.retry_after
        return {"error": body}
