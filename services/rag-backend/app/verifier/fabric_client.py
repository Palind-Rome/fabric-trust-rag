"""Fabric Gateway 批量验真与告警的 HTTP 契约客户端。"""

from typing import Annotated, Any, TypeVar

import httpx
from pydantic import BaseModel, BeforeValidator, Field, ValidationError

from app.api.errors import DependencyUnavailableError
from app.api.schemas import AlertRecord, DocumentStatus, RagMode, VerifyReason
from app.config import ORGANIZATIONS, OrgId, RuntimeMode

Model = TypeVar("Model", bound=BaseModel)
_MSP_IDS = {org.msp_id: org_id for org_id, org in ORGANIZATIONS.items()}
_SHA256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


def _organization_id(value: object) -> object:
    return _MSP_IDS.get(value, value) if isinstance(value, str) else value


_GatewayOrg = Annotated[OrgId, BeforeValidator(_organization_id)]


class VerifyItem(BaseModel):
    chunk_id: str
    doc_id: str
    version: int
    chunk_index: int
    observed_hash: _SHA256


class GatewayProof(BaseModel):
    tx_id: str = Field(min_length=1)
    block_number: int = Field(ge=0)
    author_org: _GatewayOrg
    approvers: list[_GatewayOrg]
    merkle_root: _SHA256
    chunk_hash: _SHA256 | None = None
    version: int = Field(ge=1)


def _empty_to_none(value: object) -> object:
    return None if value == "" else value


class GatewayVerdict(BaseModel):
    chunk_id: str
    valid: bool
    reason: VerifyReason
    expected_hash: Annotated[_SHA256 | None, BeforeValidator(_empty_to_none)] = None
    doc_status: Annotated[DocumentStatus | None, BeforeValidator(_empty_to_none)] = None
    is_latest_version: bool | None = None
    proof: GatewayProof | None = None


class VerifyBatchResponse(BaseModel):
    results: list[GatewayVerdict]


class AlertReceipt(BaseModel):
    tx_id: str = Field(min_length=1)


class GatewayHealth(BaseModel):
    status: str
    mode: RuntimeMode


class GatewayAlertRecord(AlertRecord):
    detected_by_org: _GatewayOrg


class GatewayAlertPage(BaseModel):
    items: list[GatewayAlertRecord]
    total: int = Field(ge=0)


def gateway_unavailable(message: str) -> DependencyUnavailableError:
    return DependencyUnavailableError(message, component="fabric_gateway")


class FabricClient:
    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        base_url: str,
        timeout_seconds: float,
        require_live: bool = False,
    ) -> None:
        self._client = client
        self._base_url = f"{base_url.rstrip('/')}/api/fabric"
        self._timeout = timeout_seconds
        self._require_live = require_live

    async def _request(
        self,
        method: str,
        path: str,
        *,
        org_id: OrgId,
        response_type: type[Model],
        payload: dict[str, Any] | None = None,
    ) -> Model:
        try:
            response = await self._client.request(
                method,
                f"{self._base_url}{path}",
                json=payload,
                headers={"X-Org-Id": org_id},
                timeout=self._timeout,
            )
            response.raise_for_status()
            return response_type.model_validate_json(response.content)
        except (httpx.HTTPError, ValidationError) as exc:
            raise gateway_unavailable("Fabric Gateway 不可用或返回了无效响应") from exc

    async def check_live(self, *, org_id: OrgId) -> None:
        health = await self._request("GET", "/health", org_id=org_id, response_type=GatewayHealth)
        if health.mode != "live":
            raise gateway_unavailable("当前 Fabric Gateway 处于 mock 模式")
        if health.status != "ok":
            raise gateway_unavailable("当前 Fabric Gateway 健康检查未通过")

    async def list_alerts(self, *, org_id: OrgId) -> tuple[list[AlertRecord], int]:
        if self._require_live:
            await self.check_live(org_id=org_id)
        response = await self._request(
            "GET", "/alerts", org_id=org_id, response_type=GatewayAlertPage
        )
        return list(response.items), response.total

    async def verify_batch(
        self, items: list[VerifyItem], *, mode: RagMode, org_id: OrgId
    ) -> dict[str, GatewayVerdict]:
        if self._require_live:
            await self.check_live(org_id=org_id)
        response = await self._request(
            "POST",
            "/verify/batch",
            payload={"mode": mode, "items": [item.model_dump() for item in items]},
            org_id=org_id,
            response_type=VerifyBatchResponse,
        )
        verdicts = {result.chunk_id: result for result in response.results}
        if len(verdicts) != len(response.results) or verdicts.keys() != {
            item.chunk_id for item in items
        }:
            raise gateway_unavailable("验真结果缺失、重复或包含未请求的切片")
        return verdicts

    async def record_alert(
        self,
        item: VerifyItem,
        *,
        reason: VerifyReason,
        expected_hash: str | None,
        query_hash: str,
        org_id: OrgId,
    ) -> str:
        receipt = await self._request(
            "POST",
            "/alerts",
            payload={
                "doc_id": item.doc_id,
                "version": item.version,
                "chunk_index": item.chunk_index,
                "reason": reason,
                "expected_hash": expected_hash or "",
                "observed_hash": item.observed_hash,
                "detected_by_org": ORGANIZATIONS[org_id].msp_id,
                "query_hash": query_hash,
            },
            org_id=org_id,
            response_type=AlertReceipt,
        )
        return receipt.tx_id
