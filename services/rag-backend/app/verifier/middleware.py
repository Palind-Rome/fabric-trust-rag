"""在模型读取检索结果前核对链上记录，保留通过的上下文和拦截证据。"""

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from time import perf_counter

from app.api.schemas import BlockedChunk, RagMode, TrustProof, UsedChunk, VerifyReason
from app.config import OrgId
from app.crypto.hashing import hash_text
from app.retrieval.vector_store import SearchHit
from app.verifier.fabric_client import (
    FabricClient,
    GatewayVerdict,
    VerifyItem,
    gateway_unavailable,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class VerificationResult:
    verified_chunks: list[UsedChunk]
    blocked_chunks: list[BlockedChunk]
    verify_latency_ms: float


def _used(hit: SearchHit, *, verified: bool = False, proof: TrustProof | None = None) -> UsedChunk:
    chunk = hit.chunk
    return UsedChunk(
        chunk_id=chunk.chunk_id,
        doc_id=chunk.doc_id,
        title=chunk.title,
        text=chunk.text,
        score=hit.score,
        verified=verified,
        proof=proof,
    )


def _rejection_reason(item: VerifyItem, verdict: GatewayVerdict) -> VerifyReason | None:
    if verdict.valid != (verdict.reason == "OK"):
        raise gateway_unavailable("验真结果的状态与原因不一致")
    if not verdict.valid:
        return verdict.reason
    if (
        verdict.doc_status is None
        or verdict.is_latest_version is None
        or verdict.expected_hash is None
    ):
        raise gateway_unavailable("验真结果缺少审核状态、版本状态或链上哈希")
    if verdict.doc_status == "REVOKED" or not verdict.is_latest_version:
        return "REVOKED_OR_STALE"
    if verdict.doc_status != "APPROVED":
        return "NOT_APPROVED"
    if verdict.expected_hash != item.observed_hash:
        return "HASH_MISMATCH"
    return None


def _trust_proof(item: VerifyItem, verdict: GatewayVerdict) -> TrustProof:
    proof = verdict.proof
    if proof is None or proof.version != item.version or not proof.approvers:
        raise gateway_unavailable("链上凭证缺失，或其版本、审核记录不完整")
    if proof.chunk_hash is not None and proof.chunk_hash != item.observed_hash:
        raise gateway_unavailable("凭证中的切片哈希与验真输入不一致")
    return TrustProof(**proof.model_dump(exclude={"chunk_hash"}), chunk_hash=item.observed_hash)


class VerificationMiddleware:
    def __init__(self, fabric: FabricClient) -> None:
        self._fabric = fabric

    async def verify(
        self, hits: Sequence[SearchHit], *, mode: RagMode, question: str, org_id: OrgId
    ) -> VerificationResult:
        if not hits or mode == "traditional":
            return VerificationResult([_used(hit) for hit in hits], [], 0.0)

        started_at = perf_counter()
        items = [
            VerifyItem(
                chunk_id=hit.chunk.chunk_id,
                doc_id=hit.chunk.doc_id,
                version=hit.chunk.version,
                chunk_index=hit.chunk.chunk_index,
                observed_hash=hash_text(hit.chunk.text),
            )
            for hit in hits
        ]
        verdicts = await self._fabric.verify_batch(items, mode=mode, org_id=org_id)
        if mode == "basic_blockchain":
            registered = {
                chunk_id
                for chunk_id, verdict in verdicts.items()
                if verdict.expected_hash is not None
            }
            logger.info("基础存证模式查到 %s 个未登记切片", len(hits) - len(registered))
            return VerificationResult(
                [_used(hit, verified=hit.chunk.chunk_id in registered) for hit in hits],
                [],
                (perf_counter() - started_at) * 1000,
            )

        accepted: list[UsedChunk] = []
        rejections: list[tuple[SearchHit, VerifyItem, GatewayVerdict, VerifyReason]] = []
        for hit, item in zip(hits, items, strict=True):
            verdict = verdicts[item.chunk_id]
            reason = _rejection_reason(item, verdict)
            if reason is None:
                accepted.append(_used(hit, verified=True, proof=_trust_proof(item, verdict)))
            else:
                rejections.append((hit, item, verdict, reason))

        blocked: list[BlockedChunk] = []
        query_hash = hash_text(question)
        for hit, item, verdict, reason in rejections:
            alert_tx_id = await self._fabric.record_alert(
                item,
                reason=reason,
                expected_hash=verdict.expected_hash,
                query_hash=query_hash,
                org_id=org_id,
            )
            blocked.append(
                BlockedChunk(
                    chunk_id=item.chunk_id,
                    doc_id=item.doc_id,
                    text_preview=hit.chunk.text[:160],
                    score=hit.score,
                    reason=reason,
                    expected_hash=verdict.expected_hash,
                    observed_hash=item.observed_hash,
                    alert_tx_id=alert_tx_id,
                )
            )
        return VerificationResult(accepted, blocked, (perf_counter() - started_at) * 1000)
