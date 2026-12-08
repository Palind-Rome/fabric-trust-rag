"""Health and consortium overview endpoints (API contract §3.1)."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Request

from app.api.deps import OverviewStatsDep, SettingsDep
from app.api.errors import DependencyUnavailableError
from app.api.schemas import (
    ComponentHealth,
    HealthResponse,
    OrganizationSummary,
    OverviewResponse,
)
from app.config import ORGANIZATIONS, Settings
from app.retrieval.rag_engine import RagEngine
from app.verifier.fabric_client import FabricClient

router = APIRouter(tags=["系统与联盟总览"])

#: Component states that do not degrade the overall service health.
_HEALTHY_STATES = frozenset({"ok", "mock", "disabled"})


async def _component_health(
    settings: Settings, engine: object, fabric_client: FabricClient | None
) -> dict[str, ComponentHealth]:
    """Resolve the health of every downstream dependency from the settings."""
    if settings.qdrant_mode == "memory":
        qdrant = ComponentHealth(
            status="mock",
            detail="当前使用内存存储配置",
        )
    elif isinstance(engine, RagEngine) and await engine.vector_store.is_available():
        qdrant = ComponentHealth(status="ok")
    else:
        qdrant = ComponentHealth(status="unavailable", detail="远程 Qdrant 暂不可用")

    if settings.fabric_mode == "mock" and settings.qdrant_mode == "memory":
        fabric = ComponentHealth(
            status="mock",
            detail="mock 账本模式，未连接真实 Hyperledger Fabric 网络",
        )
    elif fabric_client is None:
        fabric = ComponentHealth(status="unavailable", detail="Fabric Gateway 客户端尚未启动")
    else:
        try:
            await fabric_client.check_mode(
                org_id=settings.default_org_id, mode=settings.fabric_mode
            )
        except DependencyUnavailableError as exc:
            fabric = ComponentHealth(status="unavailable", detail=exc.message)
        else:
            fabric = ComponentHealth(status="ok" if settings.fabric_mode == "live" else "mock")

    if settings.ipfs_enabled:
        ipfs = ComponentHealth(
            status="unavailable",
            detail=f"IPFS 存证客户端尚未接入（{settings.ipfs_api_url}，#15）",
        )
    else:
        ipfs = ComponentHealth(status="disabled", detail="IPFS 原文存证未启用")

    return {"qdrant": qdrant, "fabric_gateway": fabric, "ipfs": ipfs}


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="后端与依赖组件健康检查",
    description=(
        "返回 RAG 后端自身以及 Qdrant、Fabric Gateway、IPFS 三个下游组件的状态。"
        "任何组件不可用时整体状态降级为 degraded，但接口本身仍返回 200。"
    ),
)
async def health(settings: SettingsDep, request: Request) -> HealthResponse:
    components = await _component_health(
        settings, request.app.state.rag_engine, request.app.state.fabric_client
    )
    degraded = any(component.status not in _HEALTHY_STATES for component in components.values())
    return HealthResponse(
        status="degraded" if degraded else "ok",
        service=settings.app_name,
        version=settings.app_version,
        mode=settings.fabric_mode,
        components=components,
        timestamp=datetime.now(UTC),
    )


@router.get(
    "/overview",
    response_model=OverviewResponse,
    summary="联盟运行总览统计",
    description=(
        "返回区块高度、活跃机构数、知识文档计数、切片总数、被篡改切片数与历史拦截告警总数。"
        "`data_source` 显式标注统计来源，未接入真实账本时为 `mock`，"
        "绝不把仿真数据伪装成 live 结果。"
    ),
)
async def overview(settings: SettingsDep, stats_provider: OverviewStatsDep) -> OverviewResponse:
    snapshot = await stats_provider.snapshot()
    organizations = [
        OrganizationSummary(
            org_id=org.org_id,
            msp_id=org.msp_id,
            display_name=org.display_name,
            roles=list(org.roles),
        )
        for org in ORGANIZATIONS.values()
    ]
    return OverviewResponse(
        block_height=snapshot.block_height,
        active_orgs=len(organizations),
        organizations=organizations,
        documents=snapshot.documents,
        chunk_total=snapshot.chunk_total,
        tampered_chunks=snapshot.tampered_chunks,
        alerts_total=snapshot.alerts_total,
        data_source=settings.fabric_mode,
        degraded=snapshot.degraded,
        updated_at=datetime.now(UTC),
    )
