"""Three-mode RAG question answering endpoints (API contract §3.4)."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import RagEngineDep
from app.api.schemas import (
    RagCompareRequest,
    RagCompareResponse,
    RagQueryRequest,
    RagQueryResponse,
)

router = APIRouter(prefix="/rag", tags=["三模式 RAG 问答"])


@router.post(
    "/query",
    response_model=RagQueryResponse,
    summary="单模式 RAG 问答",
    description=(
        "按 `mode` 执行一次问答：`traditional` 直接取 Top-K 拼装上下文；"
        "`basic_blockchain` 仅校验切片是否已上链但不拦截；"
        "`trusted` 过采样召回后逐片链上验真，拦截被篡改/未审核/过期切片、"
        "自动上链告警并回退补齐干净上下文，同时附带可追溯链上凭证。"
    ),
)
async def rag_query(payload: RagQueryRequest, engine: RagEngineDep) -> RagQueryResponse:
    return await engine.query(payload)


@router.post(
    "/compare",
    response_model=RagCompareResponse,
    summary="三模式同屏对比问答",
    description=(
        "对同一问题依次执行 `traditional` / `basic_blockchain` / `trusted`，"
        "一次返回全部结果，直接驱动前端同屏对比大屏。"
    ),
)
async def rag_compare(payload: RagCompareRequest, engine: RagEngineDep) -> RagCompareResponse:
    return await engine.compare(payload)
