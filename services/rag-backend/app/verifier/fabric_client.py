"""Fabric Gateway 批量验真与告警的 HTTP 契约客户端。"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any, TypeVar

import httpx
from pydantic import BaseModel, BeforeValidator, Field, ValidationError

from app.api.errors import DependencyUnavailableError
from app.api.schemas import AlertRecord, DocumentStatus, RagMode, VerifyReason
from app.config import ORGANIZATIONS, OrgId, RuntimeMode, Settings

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
        expected_mode: RuntimeMode | None = None,
    ) -> None:
        self._client = client
        self._base_url = f"{base_url.rstrip('/')}/api/fabric"
        self._timeout = timeout_seconds
        self._expected_mode = "live" if require_live else expected_mode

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

    async def check_mode(self, *, org_id: OrgId, mode: RuntimeMode) -> None:
        health = await self._request("GET", "/health", org_id=org_id, response_type=GatewayHealth)
        if health.mode != mode:
            raise gateway_unavailable(f"预期 Fabric Gateway 为 {mode}，实际为 {health.mode}")
        if health.status != "ok":
            raise gateway_unavailable("当前 Fabric Gateway 健康检查未通过")

    async def check_live(self, *, org_id: OrgId) -> None:
        await self.check_mode(org_id=org_id, mode="live")

    async def list_alerts(self, *, org_id: OrgId) -> tuple[list[AlertRecord], int]:
        if self._expected_mode is not None:
            await self.check_mode(org_id=org_id, mode=self._expected_mode)
        response = await self._request(
            "GET", "/alerts", org_id=org_id, response_type=GatewayAlertPage
        )
        return list(response.items), response.total

    async def verify_batch(
        self, items: list[VerifyItem], *, mode: RagMode, org_id: OrgId
    ) -> dict[str, GatewayVerdict]:
        if self._expected_mode is not None:
            await self.check_mode(org_id=org_id, mode=self._expected_mode)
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


class FabricAlertReader:
    """通过问答使用的 Gateway 提供现有审计路由的读取接口。"""

    def __init__(self, fabric: FabricClient, *, org_id: OrgId) -> None:
        self._fabric = fabric
        self._org_id = org_id

    async def list_alerts(self) -> tuple[list[AlertRecord], int]:
        return await self._fabric.list_alerts(org_id=self._org_id)


@asynccontextmanager
async def open_fabric_client(
    settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None
) -> AsyncIterator[FabricClient]:
    async with httpx.AsyncClient(transport=transport) as client:
        yield FabricClient(
            client,
            base_url=settings.fabric_gateway_url,
            timeout_seconds=settings.fabric_timeout_seconds,
            expected_mode=settings.fabric_mode,
        )
