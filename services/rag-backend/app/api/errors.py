"""Application level exceptions and their uniform HTTP error codes.

Every error surfaced by the API is serialised as
``{"error": {"code": ..., "message": ..., ...}}`` so that the web frontend can
branch on ``code`` instead of parsing free text.
"""

from __future__ import annotations

from typing import Any


class AppError(Exception):
    """Base class for errors that map onto a structured HTTP response."""

    status_code: int = 500
    code: str = "INTERNAL_ERROR"

    def __init__(
        self,
        message: str,
        *,
        component: str | None = None,
        required_issue: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.component = component
        self.required_issue = required_issue
        self.detail = detail or {}

    def to_payload(self) -> dict[str, Any]:
        """Build the JSON body returned to the client."""
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.component is not None:
            payload["component"] = self.component
        if self.required_issue is not None:
            payload["required_issue"] = self.required_issue
        if self.detail:
            payload["detail"] = self.detail
        return {"error": payload}


class BadRequestError(AppError):
    """The request is syntactically valid but semantically rejected."""

    status_code = 400
    code = "INVALID_REQUEST"


class NotFoundError(AppError):
    """The addressed resource does not exist."""

    status_code = 404
    code = "NOT_FOUND"


class ConflictError(AppError):
    """The requested transition conflicts with the current state."""

    status_code = 409
    code = "CONFLICT"


class ForbiddenError(AppError):
    """The acting organization lacks the required role for this operation."""

    status_code = 403
    code = "FORBIDDEN"


class DependencyUnavailableError(AppError):
    """A required downstream component is not wired up yet or is unreachable.

    The error deliberately fails fast instead of fabricating mock data, so that
    demo and experiment results can never be mistaken for real ones.
    """

    status_code = 503
    code = "DEPENDENCY_UNAVAILABLE"


class DataIntegrityError(AppError):
    """A server-side data artefact (e.g. experiment summary) is corrupt."""

    status_code = 500
    code = "DATA_INTEGRITY_ERROR"
