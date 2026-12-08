"""FastAPI dependencies and the injectable service seams of the RAG backend.

Downstream capabilities (ingestion pipeline, Fabric ledger governance, vector
store) are introduced by later issues. Until they land, the application wires
fail-fast placeholders so that the HTTP contract is already complete and no
route ever fabricates data.
"""

from __future__ import annotations

from typing import Annotated, NoReturn, Protocol

from fastapi import Depends, Header, Request

from app.api.errors import DependencyUnavailableError
from app.api.schemas import (
    AttackResetResponse,
    AttackSimulateRequest,
    AttackSimulateResponse,
    AttackStatusResponse,
    DocumentActionResponse,
    DocumentApproveRequest,
    DocumentCreateRequest,
    DocumentCreateResponse,
    DocumentHistoryResponse,
    DocumentRejectRequest,
    DocumentRevokeRequest,
    DocumentStatus,
    DocumentSummary,
    OverviewStats,
)
from app.config import OrgId, Settings, get_settings


def get_app_settings(request: Request) -> Settings:
    """Return the settings bound to the running application instance."""
    settings = getattr(request.app.state, "settings", None)
    if isinstance(settings, Settings):
        return settings
    return get_settings()


SettingsDep = Annotated[Settings, Depends(get_app_settings)]


def get_optional_org_id(
    x_org_id: Annotated[OrgId | None, Header(alias="X-Org-Id")] = None,
) -> OrgId | None:
    """Read the optional ``X-Org-Id`` header carrying the acting organization."""
    return x_org_id


OptionalOrgIdDep = Annotated[OrgId | None, Depends(get_optional_org_id)]


def get_org_id(
    settings: SettingsDep,
    x_org_id: Annotated[OrgId | None, Header(alias="X-Org-Id")] = None,
) -> OrgId:
    """Resolve the acting organization, falling back to ``DEFAULT_ORG_ID``."""
    return x_org_id or settings.default_org_id


OrgIdDep = Annotated[OrgId, Depends(get_org_id)]


class DocumentService(Protocol):
    """Knowledge ingestion and on-chain governance operations."""

    async def register(
        self, payload: DocumentCreateRequest, org_id: OrgId
    ) -> DocumentCreateResponse: ...

    async def list_documents(
        self,
        *,
        status: DocumentStatus | None = None,
        domain: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[DocumentSummary], int]: ...

    async def get_history(self, doc_id: str) -> DocumentHistoryResponse: ...

    async def approve(
        self, doc_id: str, payload: DocumentApproveRequest, org_id: OrgId
    ) -> DocumentActionResponse: ...

    async def reject(
        self, doc_id: str, payload: DocumentRejectRequest, org_id: OrgId
    ) -> DocumentActionResponse: ...

    async def revoke(
        self, doc_id: str, payload: DocumentRevokeRequest, org_id: OrgId
    ) -> DocumentActionResponse: ...


class OverviewStatsProvider(Protocol):
    """Supplies the aggregated counters rendered by ``/api/v1/overview``."""

    async def snapshot(self) -> OverviewStats: ...


class AttackSimulatorProtocol(Protocol):
    """Applies and reverts poisoning attacks against the vector store."""

    async def simulate(self, payload: AttackSimulateRequest) -> AttackSimulateResponse: ...

    async def status(self) -> AttackStatusResponse: ...

    async def reset(self) -> AttackResetResponse: ...


class UnavailableDocumentService:
    """Placeholder that fails fast until the knowledge pipeline is wired up."""

    def __init__(self, *, reason: str, required_issue: str) -> None:
        self._reason = reason
        self._required_issue = required_issue

    def _fail(self) -> NoReturn:
        raise DependencyUnavailableError(
            self._reason,
            component="knowledge-pipeline",
            required_issue=self._required_issue,
        )

    async def register(
        self, payload: DocumentCreateRequest, org_id: OrgId
    ) -> DocumentCreateResponse:
        self._fail()

    async def list_documents(
        self,
        *,
        status: DocumentStatus | None = None,
        domain: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[DocumentSummary], int]:
        self._fail()

    async def get_history(self, doc_id: str) -> DocumentHistoryResponse:
        self._fail()

    async def approve(
        self, doc_id: str, payload: DocumentApproveRequest, org_id: OrgId
    ) -> DocumentActionResponse:
        self._fail()

    async def reject(
        self, doc_id: str, payload: DocumentRejectRequest, org_id: OrgId
    ) -> DocumentActionResponse:
        self._fail()

    async def revoke(
        self, doc_id: str, payload: DocumentRevokeRequest, org_id: OrgId
    ) -> DocumentActionResponse:
        self._fail()


class NullOverviewStatsProvider:
    """Returns zeroed counters and marks the overview as degraded."""

    async def snapshot(self) -> OverviewStats:
        return OverviewStats(degraded=True)


def get_document_service(request: Request) -> DocumentService:
    """Return the knowledge service bound to the application state."""
    service = getattr(request.app.state, "document_service", None)
    if service is None:
        raise RuntimeError("document_service is not configured on the application state")
    return service


def get_overview_stats_provider(request: Request) -> OverviewStatsProvider:
    """Return the overview statistics provider bound to the application state."""
    provider = getattr(request.app.state, "overview_stats_provider", None)
    if provider is None:
        raise RuntimeError("overview_stats_provider is not configured on the application state")
    return provider


def get_attack_simulator(request: Request) -> AttackSimulatorProtocol:
    """Return the poisoning attack simulator bound to the application state."""
    simulator = getattr(request.app.state, "attack_simulator", None)
    if simulator is None:
        raise RuntimeError("attack_simulator is not configured on the application state")
    return simulator


DocumentServiceDep = Annotated[DocumentService, Depends(get_document_service)]
OverviewStatsDep = Annotated[OverviewStatsProvider, Depends(get_overview_stats_provider)]
AttackSimulatorDep = Annotated[AttackSimulatorProtocol, Depends(get_attack_simulator)]
