"""Pydantic schemas mirroring ``docs/api-contract.md`` section 3.

The schemas are the single source of truth for the RAG backend JSON protocol and
are shared by the API routes, the tests and (through OpenAPI) the web frontend.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

from app.config import OrgId, QdrantMode, RuntimeMode

DocumentStatus = Literal["PENDING", "APPROVED", "REJECTED", "REVOKED"]
VerifyReason = Literal[
    "OK",
    "HASH_MISMATCH",
    "UNREGISTERED",
    "NOT_APPROVED",
    "REVOKED_OR_STALE",
    "CHUNK_INDEX_OUT_OF_RANGE",
]
RagMode = Literal["traditional", "basic_blockchain", "trusted"]
AttackType = Literal["tamper_text", "unapproved_inject", "stale_version", "targeted_poison"]
ComponentState = Literal["ok", "mock", "unavailable", "disabled", "degraded"]
HealthState = Literal["ok", "degraded"]


class ContractModel(BaseModel):
    """Base model shared by every contract payload."""

    model_config = ConfigDict(populate_by_name=True)


class StrictRequestModel(ContractModel):
    """Request body model that rejects unknown fields (fail fast)."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")


# --------------------------------------------------------------------------- #
# Errors
# --------------------------------------------------------------------------- #
class FieldError(ContractModel):
    """One invalid request field reported by the validation handler."""

    field: str
    message: str


class ErrorDetail(ContractModel):
    """Machine readable error descriptor."""

    code: str
    message: str
    component: str | None = None
    required_issue: str | None = None
    fields: list[FieldError] | None = None
    detail: dict[str, Any] | None = None


class ErrorResponse(ContractModel):
    """Uniform error envelope returned by every endpoint."""

    error: ErrorDetail


# --------------------------------------------------------------------------- #
# 3.1 Health & consortium overview
# --------------------------------------------------------------------------- #
class ComponentHealth(ContractModel):
    """Health of a single downstream dependency."""

    status: ComponentState
    detail: str | None = None


class HealthResponse(ContractModel):
    """``GET /api/v1/health`` payload."""

    status: HealthState
    service: str
    version: str
    mode: RuntimeMode
    components: dict[str, ComponentHealth]
    timestamp: datetime


class OrganizationSummary(ContractModel):
    """One organization of the consortium."""

    org_id: OrgId
    msp_id: str
    display_name: str
    roles: list[str]


class DocumentCounts(ContractModel):
    """Knowledge document counters grouped by lifecycle status."""

    total: int = 0
    approved: int = 0
    pending: int = 0
    rejected: int = 0
    revoked: int = 0


class OverviewStats(ContractModel):
    """Raw counters backing ``GET /api/v1/overview``."""

    block_height: int = 0
    documents: DocumentCounts = Field(default_factory=DocumentCounts)
    chunk_total: int = 0
    tampered_chunks: int = 0
    alerts_total: int = 0
    degraded: bool = True


class OverviewResponse(ContractModel):
    """``GET /api/v1/overview`` payload."""

    block_height: int
    active_orgs: int
    organizations: list[OrganizationSummary]
    documents: DocumentCounts
    chunk_total: int
    tampered_chunks: int
    alerts_total: int
    data_source: RuntimeMode
    degraded: bool
    updated_at: datetime


# --------------------------------------------------------------------------- #
# 3.2 Knowledge ingestion & governance
# --------------------------------------------------------------------------- #
class DocumentCreateRequest(StrictRequestModel):
    """``POST /api/v1/documents`` request body."""

    title: str = Field(min_length=1, max_length=200)
    domain: str = Field(min_length=1, max_length=50)
    content: str = Field(min_length=1)
    org_id: OrgId
    doc_id: str | None = Field(default=None, min_length=1, max_length=128)
    format: Literal["text", "markdown", "json"] = "text"
    required_approvals: int = Field(default=2, ge=1, le=3)


class DocumentCreateResponse(ContractModel):
    """``POST /api/v1/documents`` response body."""

    doc_id: str
    version: int
    status: DocumentStatus
    merkle_root: str
    chunk_count: int
    chunk_hashes: list[str]
    ipfs_cid: str | None = None
    tx_id: str
    block_number: int
    created_at: datetime


class VoteRecord(ContractModel):
    """One approval, rejection or revocation vote recorded on chain."""

    org_id: OrgId
    msp_id: str
    comment: str | None = None
    reason: str | None = None
    timestamp: datetime


class DocumentRecord(ContractModel):
    """Full knowledge record as stored on chain."""

    doc_id: str
    version: int
    title: str
    domain: str
    author_org: OrgId
    author_msp_id: str
    author_signature: str
    merkle_root: str
    chunk_hashes: list[str]
    chunk_count: int
    ipfs_cid: str | None = None
    status: DocumentStatus
    required_approvals: int
    approvals: list[VoteRecord] = Field(default_factory=list)
    rejections: list[VoteRecord] = Field(default_factory=list)
    tx_id: str
    block_number: int
    created_at: datetime
    updated_at: datetime


class DocumentSummary(ContractModel):
    """Compact knowledge record used by list endpoints."""

    doc_id: str
    version: int
    title: str
    domain: str
    author_org: OrgId
    status: DocumentStatus
    chunk_count: int
    required_approvals: int
    approval_count: int
    created_at: datetime
    updated_at: datetime


class DocumentListResponse(ContractModel):
    """``GET /api/v1/documents`` payload."""

    items: list[DocumentSummary]
    total: int
    data_source: RuntimeMode


class DocumentHistoryResponse(ContractModel):
    """``GET /api/v1/documents/{doc_id}/history`` payload."""

    doc_id: str
    versions: list[DocumentRecord]


class DocumentActionRequest(StrictRequestModel):
    """Shared body for approve / reject / revoke actions."""

    version: int = Field(ge=1)
    org_id: OrgId | None = None
    comment: str | None = Field(default=None, max_length=500)
    reason: str | None = Field(default=None, max_length=500)


class DocumentApproveRequest(DocumentActionRequest):
    """``POST /api/v1/documents/{doc_id}/approve`` request body."""


class DocumentRejectRequest(DocumentActionRequest):
    """``POST /api/v1/documents/{doc_id}/reject`` request body."""


class DocumentRevokeRequest(DocumentActionRequest):
    """``POST /api/v1/documents/{doc_id}/revoke`` request body."""


class DocumentActionResponse(ContractModel):
    """Response of approve / reject / revoke: updated record plus tx metadata."""

    document: DocumentRecord
    tx_id: str
    block_number: int


# --------------------------------------------------------------------------- #
# 3.3 Poisoning attack simulation
# --------------------------------------------------------------------------- #
class AttackSimulateRequest(StrictRequestModel):
    """``POST /api/v1/attacks/simulate`` request body."""

    attack_type: AttackType
    poison_ratio: float = Field(ge=0.0, le=1.0)
    target_doc_id: str | None = None
    target_query: str | None = None
    malicious_claim: str | None = None


class ChunkDiff(ContractModel):
    """Before/after snapshot of one poisoned chunk.

    ``original_*`` is ``None`` for chunks that the attack inserted from scratch
    (unapproved injection, stale re-injection, targeted poisoning), because such
    chunks have no on-chain original to diff against.
    """

    chunk_id: str
    doc_id: str
    version: int
    chunk_index: int
    original_text: str | None = None
    poisoned_text: str
    original_hash: str | None = None
    poisoned_hash: str


class AttackSimulateResponse(ContractModel):
    """``POST /api/v1/attacks/simulate`` response body."""

    attack_type: AttackType
    poison_ratio: float
    poisoned_chunk_count: int
    total_chunk_count: int
    diffs: list[ChunkDiff]
    data_source: RuntimeMode
    applied_at: datetime


class PoisonedChunkSummary(ContractModel):
    """One currently poisoned chunk."""

    chunk_id: str
    doc_id: str
    version: int
    chunk_index: int
    attack_type: AttackType
    original_hash: str | None = None
    poisoned_hash: str


class AttackStatusResponse(ContractModel):
    """``GET /api/v1/attacks/status`` payload."""

    poisoned_chunk_count: int
    total_chunk_count: int
    poison_ratio: float
    poisoned_chunks: list[PoisonedChunkSummary]
    attack_types: list[AttackType]
    data_source: RuntimeMode


class AttackResetResponse(ContractModel):
    """``POST /api/v1/attacks/reset`` payload."""

    restored_chunk_count: int
    remaining_poisoned_count: int
    restored_at: datetime


# --------------------------------------------------------------------------- #
# 3.4 Three-mode RAG question answering
# --------------------------------------------------------------------------- #
def _trim_question(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError("问题不能为空")
    return stripped


RagQuestion = Annotated[
    str, Field(min_length=1, max_length=2000, pattern=r"\S"), AfterValidator(_trim_question)
]


class RagQueryRequest(StrictRequestModel):
    """``POST /api/v1/rag/query`` request body."""

    query: RagQuestion
    mode: RagMode = "trusted"
    top_k: int = Field(default=5, ge=1, le=50)


class RagCompareRequest(StrictRequestModel):
    """``POST /api/v1/rag/compare`` request body."""

    query: RagQuestion
    modes: list[RagMode] = Field(
        default_factory=lambda: ["traditional", "basic_blockchain", "trusted"],
        min_length=1,
        max_length=3,
        json_schema_extra={"uniqueItems": True},
    )
    top_k: int = Field(default=5, ge=1, le=50)

    @field_validator("modes")
    @classmethod
    def _unique_modes(cls, modes: list[RagMode]) -> list[RagMode]:
        if len(set(modes)) != len(modes):
            raise ValueError("对比模式不能重复")
        return modes


class TrustProof(ContractModel):
    """On-chain provenance attached to one accepted chunk."""

    tx_id: str
    block_number: int
    author_org: OrgId
    approvers: list[OrgId]
    merkle_root: str
    chunk_hash: str
    version: int


class UsedChunk(ContractModel):
    """A chunk that survived verification and entered the prompt."""

    chunk_id: str
    doc_id: str
    title: str
    text: str
    score: float
    verified: bool
    proof: TrustProof | None = None


class BlockedChunk(ContractModel):
    """A chunk rejected by the verification middleware."""

    chunk_id: str
    doc_id: str
    text_preview: str
    score: float
    reason: VerifyReason
    expected_hash: str | None = None
    observed_hash: str | None = None
    alert_tx_id: str | None = None


class LatencyBreakdown(ContractModel):
    """End-to-end latency split in milliseconds."""

    retrieval: float
    verification: float
    generation: float
    total: float


class RagQueryResponse(ContractModel):
    """``POST /api/v1/rag/query`` response body."""

    mode: RagMode
    query: str
    answer: str
    latency_ms: LatencyBreakdown
    used_chunks: list[UsedChunk]
    blocked_chunks: list[BlockedChunk]


class RagCompareResponse(ContractModel):
    """``POST /api/v1/rag/compare`` payload: one result per requested mode."""

    query: str
    results: list[RagQueryResponse]


# --------------------------------------------------------------------------- #
# 3.5 Audit alerts & experiment metrics
# --------------------------------------------------------------------------- #
class AlertRecord(ContractModel):
    """One tamper alert stored on chain."""

    alert_id: str
    doc_id: str
    version: int
    chunk_index: int
    reason: VerifyReason
    expected_hash: str
    observed_hash: str
    detected_by_org: OrgId
    query_hash: str | None = None
    timestamp: datetime
    tx_id: str


class AlertListResponse(ContractModel):
    """``GET /api/v1/alerts`` payload."""

    items: list[AlertRecord]
    total: int
    data_source: RuntimeMode


class ExperimentMetricsResponse(ContractModel):
    """``GET /api/v1/metrics/experiments`` payload."""

    available: bool
    source_path: str | None = None
    generated_at: datetime | None = None
    metrics: dict[str, Any] = Field(default_factory=dict)


# --------------------------------------------------------------------------- #
# Internal helpers
# --------------------------------------------------------------------------- #
class RuntimeComponentModes(ContractModel):
    """Resolved operating modes of the downstream components."""

    fabric: RuntimeMode
    qdrant: QdrantMode
    ipfs: bool
