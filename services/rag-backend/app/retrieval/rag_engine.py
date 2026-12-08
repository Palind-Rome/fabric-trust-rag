"""同一检索输入的三种问答策略与运行时装配。"""

import asyncio
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from time import perf_counter

import httpx

from app.api.schemas import (
    LatencyBreakdown,
    RagCompareRequest,
    RagCompareResponse,
    RagMode,
    RagQueryRequest,
    RagQueryResponse,
)
from app.config import OrgId, Settings
from app.retrieval.embeddings import build_embedder
from app.retrieval.llm_client import NO_CONTEXT_ANSWER, AnswerGenerator, build_answer_generator
from app.retrieval.vector_store import SearchHit, VectorStore
from app.verifier.fabric_client import FabricClient
from app.verifier.middleware import VerificationMiddleware

_OVERSAMPLING = 3


class RagEngine:
    def __init__(
        self,
        vector_store: VectorStore,
        verifier: VerificationMiddleware,
        generator: AnswerGenerator,
        *,
        default_org_id: OrgId = "org1",
    ) -> None:
        self.vector_store = vector_store
        self._verifier = verifier
        self._generator = generator
        self._default_org_id = default_org_id

    async def query(
        self, request: RagQueryRequest, *, org_id: OrgId | None = None
    ) -> RagQueryResponse:
        started_at = perf_counter()
        question = request.query
        hits = await self.vector_store.search(
            question,
            limit=request.top_k * _OVERSAMPLING if request.mode == "trusted" else request.top_k,
        )
        return await self._answer(
            question,
            request.mode,
            request.top_k,
            hits,
            started_at,
            (perf_counter() - started_at) * 1000,
            org_id or self._default_org_id,
        )

    async def compare(
        self, request: RagCompareRequest, *, org_id: OrgId | None = None
    ) -> RagCompareResponse:
        started_at = perf_counter()
        question = request.query
        limit = request.top_k * _OVERSAMPLING if "trusted" in request.modes else request.top_k
        hits = await self.vector_store.search(question, limit=limit)
        retrieval_ms = (perf_counter() - started_at) * 1000
        outcomes = await asyncio.gather(
            *(
                self._answer(
                    question,
                    mode,
                    request.top_k,
                    hits,
                    started_at,
                    retrieval_ms,
                    org_id or self._default_org_id,
                )
                for mode in request.modes
            ),
            return_exceptions=True,
        )
        results = []
        for outcome in outcomes:
            if isinstance(outcome, BaseException):
                raise outcome
            results.append(outcome)
        return RagCompareResponse(query=question, results=results)

    async def _answer(
        self,
        question: str,
        mode: RagMode,
        top_k: int,
        hits: Sequence[SearchHit],
        started_at: float,
        retrieval_ms: float,
        org_id: OrgId,
    ) -> RagQueryResponse:
        candidates = hits if mode == "trusted" else hits[:top_k]
        verification = await self._verifier.verify(
            candidates, mode=mode, question=question, org_id=org_id
        )
        used = verification.verified_chunks[:top_k]
        answer = NO_CONTEXT_ANSWER
        generation_ms = 0.0
        if used:
            generation_started_at = perf_counter()
            answer = await self._generator.generate(question, [chunk.text for chunk in used])
            generation_ms = (perf_counter() - generation_started_at) * 1000
        return RagQueryResponse(
            mode=mode,
            query=question,
            answer=answer,
            latency_ms=LatencyBreakdown(
                retrieval=retrieval_ms,
                verification=verification.verify_latency_ms,
                generation=generation_ms,
                total=(perf_counter() - started_at) * 1000,
            ),
            used_chunks=used,
            blocked_chunks=verification.blocked_chunks,
        )


@asynccontextmanager
async def open_rag_engine(
    settings: Settings,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    fabric: FabricClient | None = None,
) -> AsyncIterator[RagEngine]:
    """在服务生命周期内共享 HTTP/Qdrant 客户端并负责关闭。"""
    async with httpx.AsyncClient(timeout=30.0, transport=transport) as client:
        embedder = build_embedder(settings, client)
        generator = build_answer_generator(settings, client)
        gateway = fabric or FabricClient(
            client,
            base_url=settings.fabric_gateway_url,
            timeout_seconds=settings.fabric_timeout_seconds,
            expected_mode=settings.fabric_mode,
        )
        vector_store = VectorStore.from_settings(settings, embedder)
        try:
            yield RagEngine(
                vector_store,
                VerificationMiddleware(gateway),
                generator,
                default_org_id=settings.default_org_id,
            )
        finally:
            await vector_store.close()
