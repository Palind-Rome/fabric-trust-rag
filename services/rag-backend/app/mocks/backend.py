"""Assemble the complete in-memory backend used by ``mock`` mode.

``mock`` mode is a first-class runtime mode of this project (see ``AGENTS.md``
「双模兼容原则」): it lets the frontend, the experiment scripts and CI run the
whole upload → endorse → poison → verify → audit loop with zero containers and
zero API keys. Every number it produces is labelled ``data_source=mock``.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.api.schemas import AlertRecord, OverviewStats
from app.attack.chunk_store import Chunk, ChunkStore, InMemoryChunkStore, seed_demo_chunks
from app.crypto.merkle import build_merkle_tree
from app.mocks.documents import MockDocumentService, MockKeyring
from app.mocks.ledger import MockLedger
from app.mocks.rag import MockRagEngine, MockVerifier


class MockAlertReader:
    """Reads tamper alerts recorded on the mock ledger."""

    def __init__(self, ledger: MockLedger) -> None:
        self._ledger = ledger

    async def list_alerts(self) -> tuple[list[AlertRecord], int]:
        alerts = self._ledger.list_alerts()
        records = [
            AlertRecord(
                alert_id=alert.alert_id,
                doc_id=alert.doc_id,
                version=alert.version,
                chunk_index=alert.chunk_index,
                reason=alert.reason,
                expected_hash=alert.expected_hash,
                observed_hash=alert.observed_hash,
                detected_by_org=alert.detected_by_org,
                query_hash=alert.query_hash,
                timestamp=alert.timestamp,
                tx_id=alert.tx_id,
            )
            for alert in alerts
        ]
        return records, len(records)


class MockOverviewStatsProvider:
    """Computes overview counters from the mock ledger and chunk store."""

    def __init__(self, ledger: MockLedger, store: ChunkStore) -> None:
        self._ledger = ledger
        self._store = store

    async def snapshot(self) -> OverviewStats:
        chunks = await self._store.list_chunks()
        tampered = sum(
            1
            for chunk in chunks
            if not self._ledger.verify_chunk(
                chunk_id=chunk.chunk_id,
                doc_id=chunk.doc_id,
                version=chunk.version,
                chunk_index=chunk.chunk_index,
                observed_hash=chunk.text_hash,
            ).valid
        )
        return OverviewStats(
            block_height=self._ledger.block_height,
            documents=self._ledger.document_counts(),
            chunk_total=len(chunks),
            tampered_chunks=tampered,
            alerts_total=len(self._ledger.list_alerts()),
            degraded=False,
        )


@dataclass(frozen=True)
class MockBackend:
    """Fully wired in-memory backend used by ``mock`` mode."""

    ledger: MockLedger
    chunk_store: ChunkStore
    document_service: MockDocumentService
    rag_engine: MockRagEngine
    overview_stats_provider: MockOverviewStatsProvider
    alert_reader: MockAlertReader


def _seed_ledger(ledger: MockLedger, keyring: MockKeyring, chunks: list[Chunk]) -> None:
    """Register and endorse the demo corpus so it is verifiable out of the box."""
    grouped: dict[tuple[str, int], list[Chunk]] = {}
    for chunk in chunks:
        grouped.setdefault((chunk.doc_id, chunk.version), []).append(chunk)

    for (doc_id, version), items in sorted(grouped.items()):
        items.sort(key=lambda chunk: chunk.chunk_index)
        chunk_hashes = [chunk.text_hash for chunk in items]
        merkle_root = build_merkle_tree(chunk_hashes).root
        ledger.register_document(
            doc_id=doc_id,
            version=version,
            title=items[0].title,
            domain=items[0].domain,
            author_org="org1",
            author_signature=keyring.sign("org1", doc_id, version, merkle_root),
            merkle_root=merkle_root,
            chunk_hashes=chunk_hashes,
            required_approvals=2,
        )
        ledger.approve(doc_id, version, "org2", "内容符合联盟知识规范")
        ledger.approve(doc_id, version, "org3", "复核通过")


def build_mock_backend() -> MockBackend:
    """Build a seeded, fully functional in-memory backend."""
    ledger = MockLedger()
    keyring = MockKeyring()
    chunks = seed_demo_chunks()
    chunk_store = InMemoryChunkStore(chunks)
    _seed_ledger(ledger, keyring, chunks)

    verifier = MockVerifier(ledger)
    return MockBackend(
        ledger=ledger,
        chunk_store=chunk_store,
        document_service=MockDocumentService(ledger, chunk_store, keyring),
        rag_engine=MockRagEngine(chunk_store, verifier),
        overview_stats_provider=MockOverviewStatsProvider(ledger, chunk_store),
        alert_reader=MockAlertReader(ledger),
    )
