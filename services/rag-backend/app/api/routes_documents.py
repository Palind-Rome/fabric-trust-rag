"""Knowledge ingestion and governance endpoints (API contract §3.2)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query, status

from app.api.deps import DocumentServiceDep, OptionalOrgIdDep, SettingsDep
from app.api.errors import BadRequestError
from app.api.schemas import (
    DocumentActionResponse,
    DocumentApproveRequest,
    DocumentCreateRequest,
    DocumentCreateResponse,
    DocumentHistoryResponse,
    DocumentListResponse,
    DocumentRejectRequest,
    DocumentRevokeRequest,
    DocumentStatus,
)
from app.config import OrgId

router = APIRouter(prefix="/documents", tags=["多机构知识治理"])

DocIdPath = Annotated[str, Path(min_length=1, max_length=128, description="知识文档唯一标识")]


def _check_org_consistency(header_org: OrgId | None, body_org: OrgId | None) -> None:
    """Reject requests whose body and ``X-Org-Id`` header disagree."""
    if header_org is not None and body_org is not None and header_org != body_org:
        raise BadRequestError(
            "请求体 org_id 与 X-Org-Id 请求头不一致",
            component="api",
            detail={"org_id": body_org, "x_org_id": header_org},
        )


def _resolve_actor(
    header_org: OrgId | None, body_org: OrgId | None, default_org: OrgId
) -> OrgId:
    """Pick the acting organization from body, header, or the configured default."""
    _check_org_consistency(header_org, body_org)
    return body_org or header_org or default_org


@router.post(
    "",
    response_model=DocumentCreateResponse,
    status_code=status.HTTP_201_CREATED,
    summary="上传知识文档并登记上链",
    description=(
        "上传知识文本/Markdown/JSON，由入库管线完成规范化切片、SHA-256、Merkle 根与机构签名，"
        "写入向量库后调用 Fabric Gateway 登记为 PENDING，等待多机构背书。"
    ),
)
async def register_document(
    payload: DocumentCreateRequest,
    header_org: OptionalOrgIdDep,
    service: DocumentServiceDep,
) -> DocumentCreateResponse:
    _check_org_consistency(header_org, payload.org_id)
    return await service.register(payload, payload.org_id)


@router.get(
    "",
    response_model=DocumentListResponse,
    summary="按状态与领域查询知识文档",
    description="支持 `?status=APPROVED&domain=medical` 过滤，按创建时间倒序分页返回。",
)
async def list_documents(
    settings: SettingsDep,
    service: DocumentServiceDep,
    status_filter: Annotated[
        DocumentStatus | None, Query(alias="status", description="按文档状态过滤")
    ] = None,
    domain: Annotated[str | None, Query(min_length=1, max_length=50)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> DocumentListResponse:
    items, total = await service.list_documents(
        status=status_filter, domain=domain, limit=limit, offset=offset
    )
    return DocumentListResponse(
        items=items,
        total=total,
        data_source=settings.fabric_mode,
    )


@router.get(
    "/{doc_id}/history",
    response_model=DocumentHistoryResponse,
    summary="查询文档版本与状态变更历史",
    description="返回该文档全部版本记录，用于前端版本演进时间线与哈希核验。",
)
async def get_document_history(
    doc_id: DocIdPath,
    service: DocumentServiceDep,
) -> DocumentHistoryResponse:
    return await service.get_history(doc_id)


@router.post(
    "/{doc_id}/approve",
    response_model=DocumentActionResponse,
    summary="多机构背书批准",
    description="审核机构对指定版本投票；达到 required_approvals 后链上状态自动变为 APPROVED。",
)
async def approve_document(
    doc_id: DocIdPath,
    payload: DocumentApproveRequest,
    header_org: OptionalOrgIdDep,
    settings: SettingsDep,
    service: DocumentServiceDep,
) -> DocumentActionResponse:
    actor = _resolve_actor(header_org, payload.org_id, settings.default_org_id)
    return await service.approve(doc_id, payload, actor)


@router.post(
    "/{doc_id}/reject",
    response_model=DocumentActionResponse,
    summary="驳回知识文档版本",
    description="审核机构驳回指定版本，驳回理由随交易一并上链存证。",
)
async def reject_document(
    doc_id: DocIdPath,
    payload: DocumentRejectRequest,
    header_org: OptionalOrgIdDep,
    settings: SettingsDep,
    service: DocumentServiceDep,
) -> DocumentActionResponse:
    actor = _resolve_actor(header_org, payload.org_id, settings.default_org_id)
    return await service.reject(doc_id, payload, actor)


@router.post(
    "/{doc_id}/revoke",
    response_model=DocumentActionResponse,
    summary="吊销知识文档版本",
    description="监管审计机构吊销存在问题的历史版本，吊销后检索期验真将拒绝该版本切片。",
)
async def revoke_document(
    doc_id: DocIdPath,
    payload: DocumentRevokeRequest,
    header_org: OptionalOrgIdDep,
    settings: SettingsDep,
    service: DocumentServiceDep,
) -> DocumentActionResponse:
    actor = _resolve_actor(header_org, payload.org_id, settings.default_org_id)
    return await service.revoke(doc_id, payload, actor)
