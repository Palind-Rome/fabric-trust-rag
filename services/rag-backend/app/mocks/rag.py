"""Offline retrieval, verification and three-mode RAG engine (``mock`` mode).

Replaces the real vector store (#16), retrieval-time verification middleware
(#17) and three-mode RAG engine (#18) in ``mock`` mode:

* retrieval uses deterministic Chinese character n-gram scoring instead of
  embeddings, so no model download is required;
* ``trusted`` oversamples candidates, verifies each one against the ledger,
  blocks any invalid chunk, records an on-chain alert and backfills with clean
  chunks — the exact strategy described in ``docs/architecture.md`` §3.3;
* generation is a deterministic extractive "mock LLM", so CI never needs an API
  key and the poisoned vs. trusted contrast is reproducible.
"""

from __future__ import annotations

from dataclasses import dataclass
from time import perf_counter

from app.api.schemas import (
    BlockedChunk,
    LatencyBreakdown,
    RagCompareRequest,
    RagCompareResponse,
    RagMode,
    RagQueryRequest,
    RagQueryResponse,
    TrustProof,
    UsedChunk,
)
from app.attack.chunk_store import Chunk, ChunkStore
from app.config import OrgId
from app.crypto.hashing import hash_text
from app.mocks.ledger import MockLedger

#: How many candidates to recall per requested top-k before verification.
DEFAULT_OVERSAMPLE_FACTOR = 3


@dataclass(frozen=True)
class ScoredChunk:
    """One retrieved chunk with its deterministic relevance score."""

    chunk: Chunk
    score: float


@dataclass(frozen=True)
class VerificationOutcome:
    """Chunks accepted into the prompt and chunks rejected by verification."""

    used: list[UsedChunk]
    blocked: list[BlockedChunk]


def tokenize(text: str) -> set[str]:
    """Tokenize text into character unigrams and bigrams (Chinese friendly)."""
    cleaned = "".join(text.lower().split())
    if not cleaned:
        return set()
    tokens = {cleaned[index : index + 2] for index in range(len(cleaned) - 1)}
    tokens.update(cleaned)
    return tokens


def relevance(query_tokens: set[str], chunk_tokens: set[str]) -> float:
    """Deterministic lexical relevance in ``[0, 1]``."""
    if not query_tokens:
        return 0.0
    return len(query_tokens & chunk_tokens) / len(query_tokens)


class MockVerifier:
    """Ledger-backed verification with per-mode interception policy."""

    def __init__(self, ledger: MockLedger, *, detected_by_org: OrgId = "org3") -> None:
        self._ledger = ledger
        self._detected_by_org = detected_by_org

    async def filter(
        self,
        candidates: list[ScoredChunk],
        *,
        mode: RagMode,
        query_hash: str | None,
    ) -> VerificationOutcome:
        """Apply the interception policy of ``mode`` to the candidate chunks."""
        used: list[UsedChunk] = []
        blocked: list[BlockedChunk] = []

        for item in candidates:
            chunk = item.chunk
            result = self._ledger.verify_chunk(
                chunk_id=chunk.chunk_id,
                doc_id=chunk.doc_id,
                version=chunk.version,
                chunk_index=chunk.chunk_index,
                observed_hash=chunk.text_hash,
            )

            if mode == "traditional":
                used.append(self._used_chunk(chunk, item.score, verified=False, proof=None))
                continue

            if mode == "basic_blockchain":
                # Only checks that the chunk exists on chain; never intercepts.
                used.append(
                    self._used_chunk(chunk, item.score, verified=result.on_chain, proof=None)
                )
                continue

            if result.valid:
                used.append(
                    self._used_chunk(chunk, item.score, verified=True, proof=result.proof)
                )
                continue

            alert = self._ledger.record_alert(
                doc_id=chunk.doc_id,
                version=chunk.version,
                chunk_index=chunk.chunk_index,
                reason=result.reason,
                expected_hash=result.expected_hash or "",
                observed_hash=chunk.text_hash,
                detected_by_org=self._detected_by_org,
                query_hash=query_hash,
            )
            blocked.append(
                BlockedChunk(
                    chunk_id=chunk.chunk_id,
                    doc_id=chunk.doc_id,
                    text_preview=" ".join(chunk.text.split())[:120],
                    score=round(item.score, 4),
                    reason=result.reason,
                    expected_hash=result.expected_hash,
                    observed_hash=chunk.text_hash,
                    alert_tx_id=alert.tx_id,
                )
            )

        return VerificationOutcome(used=used, blocked=blocked)

    @staticmethod
    def _used_chunk(
        chunk: Chunk,
        score: float,
        *,
        verified: bool,
        proof: TrustProof | None,
    ) -> UsedChunk:
        return UsedChunk(
            chunk_id=chunk.chunk_id,
            doc_id=chunk.doc_id,
            title=chunk.title,
            text=chunk.text,
            score=round(score, 4),
            verified=verified,
            proof=proof,
        )


class MockRagEngine:
    """Three-mode RAG engine with oversampled recall and clean backfill."""

    def __init__(
        self,
        store: ChunkStore,
        verifier: MockVerifier,
        *,
        oversample_factor: int = DEFAULT_OVERSAMPLE_FACTOR,
    ) -> None:
        self._store = store
        self._verifier = verifier
        self._oversample_factor = oversample_factor

    async def query(self, payload: RagQueryRequest) -> RagQueryResponse:
        """Answer one question in a single mode."""
        started = perf_counter()
        chunks = await self._store.list_chunks()
        recall_size = max(payload.top_k * self._oversample_factor, payload.top_k)
        candidates = self._rank(payload.query, chunks)[:recall_size]
        retrieval_ms = (perf_counter() - started) * 1000

        verify_started = perf_counter()
        outcome = await self._verifier.filter(
            candidates,
            mode=payload.mode,
            query_hash=hash_text(payload.query),
        )
        verification_ms = (perf_counter() - verify_started) * 1000

        generation_started = perf_counter()
        selected = outcome.used[: payload.top_k]
        answer = self._generate(selected, payload.mode)
        generation_ms = (perf_counter() - generation_started) * 1000

        return RagQueryResponse(
            mode=payload.mode,
            query=payload.query,
            answer=answer,
            latency_ms=LatencyBreakdown(
                retrieval=round(retrieval_ms, 3),
                verification=round(verification_ms, 3),
                generation=round(generation_ms, 3),
                total=round(retrieval_ms + verification_ms + generation_ms, 3),
            ),
            used_chunks=selected,
            blocked_chunks=outcome.blocked,
        )

    async def compare(self, payload: RagCompareRequest) -> RagCompareResponse:
        """Answer the same question in every requested mode."""
        results = [
            await self.query(
                RagQueryRequest(query=payload.query, mode=mode, top_k=payload.top_k)
            )
            for mode in payload.modes
        ]
        return RagCompareResponse(query=payload.query, results=results)

    # ------------------------------------------------------------------ #
    # Helpers
    # ------------------------------------------------------------------ #
    @staticmethod
    def _rank(query: str, chunks: list[Chunk]) -> list[ScoredChunk]:
        query_tokens = tokenize(query)
        scored = [
            ScoredChunk(chunk=chunk, score=relevance(query_tokens, tokenize(chunk.text)))
            for chunk in chunks
        ]
        scored.sort(key=lambda item: (-item.score, item.chunk.chunk_id))
        return scored

    @staticmethod
    def _generate(used: list[UsedChunk], mode: RagMode) -> str:
        if not used:
            return "知识库中未检索到可用切片，无法回答该问题。"
        label = "已验真" if mode == "trusted" else "检索"
        lines = [f"基于 {len(used)} 条{label}切片："]
        for index, chunk in enumerate(used, start=1):
            snippet = " ".join(chunk.text.split())[:160]
            lines.append(f"[{index}] {snippet}")
        return "\n".join(lines)
