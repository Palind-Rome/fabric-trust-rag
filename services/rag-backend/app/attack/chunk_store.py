"""Chunk storage seam used by the poisoning attack simulator.

The real Qdrant wrapper delivered by #16 (``app/retrieval/vector_store.py``) is
expected to implement :class:`ChunkStore`; until it lands, ``mock`` mode and the
test-suite use :class:`InMemoryChunkStore`, which keeps everything offline and
deterministic. Swapping the implementation is a one-line change in ``main.py``.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, replace
from typing import Protocol

from app.crypto.hashing import format_chunk_id, hash_text


@dataclass(frozen=True)
class Chunk:
    """One vector-store chunk together with its chain-facing metadata."""

    chunk_id: str
    doc_id: str
    version: int
    chunk_index: int
    text: str
    text_hash: str
    title: str = ""
    domain: str = ""
    #: ``PENDING`` | ``APPROVED`` | ``REJECTED`` | ``REVOKED``
    doc_status: str = "APPROVED"
    #: ``False`` means the chunk was never registered on chain.
    on_chain: bool = True

    @classmethod
    def build(
        cls,
        *,
        doc_id: str,
        version: int,
        chunk_index: int,
        text: str,
        title: str = "",
        domain: str = "",
        doc_status: str = "APPROVED",
        on_chain: bool = True,
    ) -> Chunk:
        """Create a chunk whose hash is derived deterministically from ``text``."""
        return cls(
            chunk_id=format_chunk_id(doc_id, version, chunk_index),
            doc_id=doc_id,
            version=version,
            chunk_index=chunk_index,
            text=text,
            text_hash=hash_text(text),
            title=title,
            domain=domain,
            doc_status=doc_status,
            on_chain=on_chain,
        )


class ChunkStore(Protocol):
    """Minimal storage surface required by the attack simulator."""

    async def list_chunks(self, *, doc_id: str | None = None) -> list[Chunk]:
        """Return chunks sorted by ``chunk_id``, optionally scoped to one document."""
        ...

    async def get_chunk(self, chunk_id: str) -> Chunk | None:
        """Return one chunk, or ``None`` when it does not exist."""
        ...

    async def overwrite_text(self, chunk_id: str, text: str) -> Chunk:
        """Overwrite chunk text in place and recompute its hash."""
        ...

    async def insert_chunk(self, chunk: Chunk) -> None:
        """Insert a brand new chunk."""
        ...

    async def delete_chunk(self, chunk_id: str) -> None:
        """Delete a chunk if it exists."""
        ...


class InMemoryChunkStore:
    """Deterministic in-process implementation of :class:`ChunkStore`."""

    def __init__(self, chunks: Iterable[Chunk] = ()) -> None:
        self._chunks: dict[str, Chunk] = {chunk.chunk_id: chunk for chunk in chunks}

    async def list_chunks(self, *, doc_id: str | None = None) -> list[Chunk]:
        chunks = self._chunks.values()
        if doc_id is not None:
            chunks = [chunk for chunk in chunks if chunk.doc_id == doc_id]
        return sorted(chunks, key=lambda chunk: chunk.chunk_id)

    async def get_chunk(self, chunk_id: str) -> Chunk | None:
        return self._chunks.get(chunk_id)

    async def overwrite_text(self, chunk_id: str, text: str) -> Chunk:
        chunk = self._chunks.get(chunk_id)
        if chunk is None:
            raise KeyError(f"chunk not found: {chunk_id}")
        updated = replace(chunk, text=text, text_hash=hash_text(text))
        self._chunks[chunk_id] = updated
        return updated

    async def insert_chunk(self, chunk: Chunk) -> None:
        if chunk.chunk_id in self._chunks:
            raise ValueError(f"chunk already exists: {chunk.chunk_id}")
        self._chunks[chunk.chunk_id] = chunk

    async def delete_chunk(self, chunk_id: str) -> None:
        self._chunks.pop(chunk_id, None)


#: Demo corpus for offline ``mock`` mode. It is fictional sample knowledge used
#: by the attack lab page, never presented as a live experiment result.
_DEMO_CORPUS: tuple[tuple[str, str, str, int, tuple[str, ...]], ...] = (
    (
        "med-guideline-001",
        "medical",
        "急性冠脉综合征临床诊疗指南（2025版）",
        2,
        (
            "阿司匹林在急性冠脉综合征中的推荐负荷剂量为 150-300mg，嚼服后立即给药。",
            "氯吡格雷负荷剂量为 300-600mg，与阿司匹林联用需评估出血风险。",
            "疑似患者应在首次医疗接触后 10 分钟内完成 12 导联心电图检查。",
            "肌钙蛋白应在入院时及之后 1-3 小时内动态复查以排除急性心肌梗死。",
            "持续 ST 段抬高者应在 120 分钟内完成直接经皮冠状动脉介入治疗。",
            "出院后双联抗血小板治疗建议维持 12 个月，并按出血风险个体化调整。",
        ),
    ),
    (
        "edu-course-002",
        "education",
        "区块链导论课程知识库（2025 秋）",
        2,
        (
            "Hyperledger Fabric 采用执行-排序-验证架构，交易先背书再排序后提交。",
            "Raft 排序服务属于崩溃容错共识，可容忍少数节点失效而不影响出块。",
            "链码运行在容器中，通过 shim 层与 Peer 节点通信并访问账本状态。",
            "MSP 负责身份管理与证书校验，决定组织内成员的读写权限。",
            "通道实现数据隔离，不同通道的账本数据互不可见。",
            "背书策略定义交易需要哪些组织签名才能提交到账本。",
        ),
    ),
)


def seed_demo_chunks() -> list[Chunk]:
    """Build the deterministic demo corpus used by ``mock`` mode."""
    chunks: list[Chunk] = []
    for doc_id, domain, title, version, texts in _DEMO_CORPUS:
        for chunk_index, text in enumerate(texts):
            chunks.append(
                Chunk.build(
                    doc_id=doc_id,
                    version=version,
                    chunk_index=chunk_index,
                    text=text,
                    title=title,
                    domain=domain,
                )
            )
    return chunks
