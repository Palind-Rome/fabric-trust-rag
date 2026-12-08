"""API tests for the FastAPI skeleton: health, overview, governance and errors."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api.schemas import (
    DocumentActionResponse,
    DocumentApproveRequest,
    DocumentCounts,
    DocumentCreateRequest,
    DocumentCreateResponse,
    DocumentHistoryResponse,
    DocumentRecord,
    DocumentRejectRequest,
    DocumentRevokeRequest,
    DocumentStatus,
    DocumentSummary,
    OverviewStats,
)
from app.config import ORGANIZATIONS, Settings
from app.main import create_app

VALID_DOCUMENT_PAYLOAD: dict[str, Any] = {
    "title": "急性冠脉综合征临床诊疗指南（2025版）",
    "domain": "medical",
    "content": "阿司匹林负荷剂量为 150-300mg。",
    "org_id": "org1",
}


def make_settings(**overrides: Any) -> Settings:
    """Build isolated settings that never read the repository ``.env`` file."""
    return Settings(_env_file=None, **overrides)


@pytest.fixture()
def client() -> Iterator[TestClient]:
    with TestClient(create_app(make_settings())) as test_client:
        yield test_client


def make_record(doc_id: str = "med-001") -> DocumentRecord:
    """Build a fully populated knowledge record fixture."""
    now = datetime.now(UTC)
    return DocumentRecord(
        doc_id=doc_id,
        version=1,
        title="急性冠脉综合征临床诊疗指南（2025版）",
        domain="medical",
        author_org="org1",
        author_msp_id="Org1MSP",
        author_signature="c2lnbmF0dXJl",
        merkle_root="a" * 64,
        chunk_hashes=["b" * 64, "c" * 64],
        chunk_count=2,
        status="APPROVED",
        required_approvals=2,
        tx_id="tx-1",
        block_number=1,
        created_at=now,
        updated_at=now,
    )


class FixedStatsProvider:
    """Overview provider returning deterministic counters."""

    async def snapshot(self) -> OverviewStats:
        return OverviewStats(
            block_height=42,
            documents=DocumentCounts(total=7, approved=5, pending=2),
            chunk_total=120,
            tampered_chunks=3,
            alerts_total=4,
            degraded=False,
        )


class FakeDocumentService:
    """In-memory document service used to prove the route wiring."""

    def __init__(self) -> None:
        self.created: list[tuple[DocumentCreateRequest, str]] = []
        self.actions: list[tuple[str, str, str]] = []
        self.list_calls: list[dict[str, Any]] = []

    async def register(
        self, payload: DocumentCreateRequest, org_id: str
    ) -> DocumentCreateResponse:
        self.created.append((payload, org_id))
        return DocumentCreateResponse(
            doc_id=payload.doc_id or "generated-doc-1",
            version=1,
            status="PENDING",
            merkle_root="a" * 64,
            chunk_count=2,
            chunk_hashes=["b" * 64, "c" * 64],
            tx_id="tx-register",
            block_number=1,
            created_at=datetime.now(UTC),
        )

    async def list_documents(
        self,
        *,
        status: DocumentStatus | None = None,
        domain: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[DocumentSummary], int]:
        self.list_calls.append(
            {"status": status, "domain": domain, "limit": limit, "offset": offset}
        )
        record = make_record()
        summary = DocumentSummary(
            doc_id=record.doc_id,
            version=record.version,
            title=record.title,
            domain=record.domain,
            author_org=record.author_org,
            status=record.status,
            chunk_count=record.chunk_count,
            required_approvals=record.required_approvals,
            approval_count=2,
            created_at=record.created_at,
            updated_at=record.updated_at,
        )
        return [summary], 1

    async def get_history(self, doc_id: str) -> DocumentHistoryResponse:
        return DocumentHistoryResponse(doc_id=doc_id, versions=[make_record(doc_id)])

    async def approve(
        self, doc_id: str, payload: DocumentApproveRequest, org_id: str
    ) -> DocumentActionResponse:
        self.actions.append(("approve", doc_id, org_id))
        return DocumentActionResponse(
            document=make_record(doc_id), tx_id="tx-approve", block_number=2
        )

    async def reject(
        self, doc_id: str, payload: DocumentRejectRequest, org_id: str
    ) -> DocumentActionResponse:
        self.actions.append(("reject", doc_id, org_id))
        return DocumentActionResponse(
            document=make_record(doc_id), tx_id="tx-reject", block_number=3
        )

    async def revoke(
        self, doc_id: str, payload: DocumentRevokeRequest, org_id: str
    ) -> DocumentActionResponse:
        self.actions.append(("revoke", doc_id, org_id))
        return DocumentActionResponse(
            document=make_record(doc_id), tx_id="tx-revoke", block_number=4
        )


# --------------------------------------------------------------------------- #
# Settings & health
# --------------------------------------------------------------------------- #
def test_settings_reject_live_mode_without_gateway_url() -> None:
    with pytest.raises(ValidationError):
        make_settings(fabric_mode="live", fabric_gateway_url="   ")


def test_settings_reject_remote_qdrant_without_url() -> None:
    with pytest.raises(ValidationError):
        make_settings(qdrant_mode="remote", qdrant_url="")


def test_settings_parse_cors_origins() -> None:
    assert make_settings(cors_origins="http://a.test, http://b.test").cors_origin_list == [
        "http://a.test",
        "http://b.test",
    ]
    assert make_settings(cors_origins='["http://c.test"]').cors_origin_list == ["http://c.test"]
    assert make_settings(cors_origins="").cors_origin_list == []


def test_health_reports_mock_components(client: TestClient) -> None:
    response = client.get("/api/v1/health")
    assert response.status_code == 200

    body = response.json()
    assert body["status"] == "ok"
    assert body["mode"] == "mock"
    assert body["service"]
    assert body["version"]
    assert set(body["components"]) == {"qdrant", "fabric_gateway", "ipfs"}
    assert body["components"]["qdrant"]["status"] == "mock"
    assert body["components"]["fabric_gateway"]["status"] == "mock"
    assert body["components"]["ipfs"]["status"] == "disabled"
    assert datetime.fromisoformat(body["timestamp"].replace("Z", "+00:00")).tzinfo is not None


def test_health_degrades_when_live_dependencies_are_unavailable() -> None:
    app = create_app(make_settings(fabric_mode="live", qdrant_mode="remote", ipfs_enabled=True))
    with TestClient(app) as test_client:
        body = test_client.get("/api/v1/health").json()

    assert body["status"] == "degraded"
    assert body["mode"] == "live"
    assert body["components"]["fabric_gateway"]["status"] == "unavailable"
    assert body["components"]["qdrant"]["status"] == "unavailable"
    assert body["components"]["ipfs"]["status"] == "unavailable"


# --------------------------------------------------------------------------- #
# Overview
# --------------------------------------------------------------------------- #
def test_overview_uses_mock_backend_counters(client: TestClient) -> None:
    response = client.get("/api/v1/overview")
    assert response.status_code == 200

    body = response.json()
    assert body["active_orgs"] == len(ORGANIZATIONS) == 3
    assert [org["org_id"] for org in body["organizations"]] == ["org1", "org2", "org3"]
    assert [org["msp_id"] for org in body["organizations"]] == ["Org1MSP", "Org2MSP", "Org3MSP"]
    assert body["block_height"] > 0
    assert body["documents"]["total"] >= 2
    assert body["chunk_total"] >= 12
    assert body["tampered_chunks"] == 0
    assert body["data_source"] == "mock"
    assert body["degraded"] is False


def test_overview_is_degraded_in_live_mode() -> None:
    app = create_app(make_settings(fabric_mode="live"))
    with TestClient(app) as test_client:
        body = test_client.get("/api/v1/overview").json()

    assert body["block_height"] == 0
    assert body["documents"] == {
        "total": 0,
        "approved": 0,
        "pending": 0,
        "rejected": 0,
        "revoked": 0,
    }
    assert body["data_source"] == "live"
    assert body["degraded"] is True


def test_overview_uses_injected_stats_provider() -> None:
    app = create_app(make_settings(), overview_stats_provider=FixedStatsProvider())
    with TestClient(app) as test_client:
        body = test_client.get("/api/v1/overview").json()

    assert body["block_height"] == 42
    assert body["documents"]["approved"] == 5
    assert body["documents"]["pending"] == 2
    assert body["chunk_total"] == 120
    assert body["tampered_chunks"] == 3
    assert body["alerts_total"] == 4
    assert body["degraded"] is False


# --------------------------------------------------------------------------- #
# CORS & OpenAPI
# --------------------------------------------------------------------------- #
def test_cors_allows_frontend_origin(client: TestClient) -> None:
    response = client.get("/api/v1/health", headers={"Origin": "http://localhost:5173"})
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_openapi_exposes_all_governance_routes(client: TestClient) -> None:
    schema = client.get("/openapi.json").json()
    paths = set(schema["paths"])
    assert {
        "/api/v1/health",
        "/api/v1/overview",
        "/api/v1/documents",
        "/api/v1/documents/{doc_id}/history",
        "/api/v1/documents/{doc_id}/approve",
        "/api/v1/documents/{doc_id}/reject",
        "/api/v1/documents/{doc_id}/revoke",
    } <= paths

    for path, operations in schema["paths"].items():
        for method, operation in operations.items():
            assert operation.get("summary"), f"{method.upper()} {path} 缺少接口摘要"


# --------------------------------------------------------------------------- #
# Knowledge governance
# --------------------------------------------------------------------------- #
def test_document_routes_fail_fast_in_live_mode() -> None:
    app = create_app(make_settings(fabric_mode="live"))
    with TestClient(app) as client:
        created = client.post("/api/v1/documents", json=VALID_DOCUMENT_PAYLOAD)
        assert created.status_code == 503
        error = created.json()["error"]
        assert error["code"] == "DEPENDENCY_UNAVAILABLE"
        assert error["component"] == "knowledge-pipeline"
        assert error["required_issue"]

        listing = client.get("/api/v1/documents")
        assert listing.status_code == 503
        assert client.get("/api/v1/documents/med-001/history").status_code == 503

        for action, payload in (
            ("approve", {"version": 1, "org_id": "org2"}),
            ("reject", {"version": 1, "org_id": "org3", "reason": "引用数据过期"}),
            ("revoke", {"version": 1, "org_id": "org3", "reason": "发现错误条目"}),
        ):
            response = client.post(f"/api/v1/documents/med-001/{action}", json=payload)
            assert response.status_code == 503, action
            assert response.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"


def test_documents_can_be_served_by_injected_service() -> None:
    service = FakeDocumentService()
    app = create_app(make_settings(), document_service=service)

    with TestClient(app) as test_client:
        created = test_client.post("/api/v1/documents", json=VALID_DOCUMENT_PAYLOAD)
        assert created.status_code == 201
        assert created.json()["doc_id"] == "generated-doc-1"
        assert created.json()["status"] == "PENDING"
        assert service.created[0][1] == "org1"

        listing = test_client.get("/api/v1/documents?status=APPROVED&domain=medical&limit=5")
        assert listing.status_code == 200
        assert listing.json()["total"] == 1
        assert listing.json()["data_source"] == "mock"
        assert service.list_calls[-1] == {
            "status": "APPROVED",
            "domain": "medical",
            "limit": 5,
            "offset": 0,
        }

        history = test_client.get("/api/v1/documents/med-001/history")
        assert history.status_code == 200
        assert history.json()["doc_id"] == "med-001"

        approved = test_client.post(
            "/api/v1/documents/med-001/approve",
            json={"version": 1, "comment": "内容符合临床规范"},
            headers={"X-Org-Id": "org2"},
        )
        assert approved.status_code == 200
        assert approved.json()["tx_id"] == "tx-approve"
        assert service.actions[-1] == ("approve", "med-001", "org2")

        rejected = test_client.post(
            "/api/v1/documents/med-001/reject",
            json={"version": 1, "org_id": "org3", "reason": "引用数据过期"},
        )
        assert rejected.status_code == 200
        assert service.actions[-1] == ("reject", "med-001", "org3")


def test_create_rejects_mismatched_org_header(client: TestClient) -> None:
    response = client.post(
        "/api/v1/documents",
        json=VALID_DOCUMENT_PAYLOAD,
        headers={"X-Org-Id": "org3"},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_REQUEST"


def test_invalid_org_header_is_rejected(client: TestClient) -> None:
    response = client.post(
        "/api/v1/documents/med-001/approve",
        json={"version": 1},
        headers={"X-Org-Id": "org9"},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_REQUEST"


# --------------------------------------------------------------------------- #
# Uniform error envelope
# --------------------------------------------------------------------------- #
def test_validation_errors_use_uniform_envelope(client: TestClient) -> None:
    response = client.post("/api/v1/documents", json={"title": "只有标题"})
    assert response.status_code == 422

    error = response.json()["error"]
    assert error["code"] == "INVALID_REQUEST"
    fields = {item["field"] for item in error["fields"]}
    assert {"domain", "content", "org_id"} <= fields


def test_unknown_route_uses_uniform_envelope(client: TestClient) -> None:
    response = client.get("/api/v1/does-not-exist")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"


def test_unknown_field_is_rejected(client: TestClient) -> None:
    payload = {**VALID_DOCUMENT_PAYLOAD, "unexpected": True}
    response = client.post("/api/v1/documents", json=payload)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_REQUEST"
