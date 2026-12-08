"""Offline knowledge ingestion and governance service backing ``mock`` mode.

It wires the deterministic chunker, SHA-256 / Merkle utilities and Ed25519
signing that already exist in ``app/crypto`` and ``app/ingestion`` to the mock
ledger, so the full upload → endorse → verify loop runs without Qdrant or
Fabric. The real pipeline (#15) and gateway client (#10) replace it in ``live``
mode through the same :class:`app.api.deps.DocumentService` protocol.
"""

from __future__ import annotations

from app.api.schemas import (
    DocumentActionResponse,
    DocumentApproveRequest,
    DocumentCreateRequest,
    DocumentCreateResponse,
    DocumentHistoryResponse,
    DocumentRecord,
    DocumentRejectRequest,
    DocumentRevokeRequest,
    DocumentStatus,
    DocumentSummary,
)
from app.attack.chunk_store import Chunk, ChunkStore
from app.config import ORGANIZATIONS, OrgId
from app.crypto.hashing import sha256_hex
from app.crypto.merkle import build_merkle_tree
from app.crypto.signing import OrgKeyPair, generate_keypair, sign_document
from app.ingestion.chunker import chunk_document
from app.mocks.ledger import LedgerDocument, MockLedger


class MockKeyring:
    """In-memory Ed25519 keypairs for the three consortium organizations."""

    def __init__(self) -> None:
        self._keys: dict[OrgId, OrgKeyPair] = {
            org_id: generate_keypair(org_id, algorithm="ed25519")
            for org_id in ORGANIZATIONS
        }

    def sign(self, org_id: OrgId, doc_id: str, version: int, merkle_root: str) -> str:
        """Sign the canonical ``doc_id:version:merkle_root`` attestation."""
        return sign_document(doc_id, version, merkle_root, self._keys[org_id].private_key_pem)


def to_record(document: LedgerDocument) -> DocumentRecord:
    """Convert a ledger document into the API knowledge record."""
    return DocumentRecord(
        doc_id=document.doc_id,
        version=document.version,
        title=document.title,
        domain=document.domain,
        author_org=document.author_org,
        author_msp_id=document.author_msp_id,
        author_signature=document.author_signature,
        merkle_root=document.merkle_root,
        chunk_hashes=list(document.chunk_hashes),
        chunk_count=document.chunk_count,
        ipfs_cid=document.ipfs_cid,
        status=document.status,
        required_approvals=document.required_approvals,
        approvals=list(document.approvals),
        rejections=list(document.rejections),
        tx_id=document.tx_id,
        block_number=document.block_number,
        created_at=document.created_at,
        updated_at=document.updated_at,
    )


def to_summary(document: LedgerDocument) -> DocumentSummary:
    """Convert a ledger document into the compact list representation."""
    return DocumentSummary(
        doc_id=document.doc_id,
        version=document.version,
        title=document.title,
        domain=document.domain,
        author_org=document.author_org,
        status=document.status,
        chunk_count=document.chunk_count,
        required_approvals=document.required_approvals,
        approval_count=len(document.approvals),
        created_at=document.created_at,
        updated_at=document.updated_at,
    )


class MockDocumentService:
    """Deterministic offline implementation of the knowledge governance API."""

    def __init__(
        self,
        ledger: MockLedger,
        store: ChunkStore,
        keyring: MockKeyring | None = None,
    ) -> None:
        self._ledger = ledger
        self._store = store
        self._keyring = keyring if keyring is not None else MockKeyring()

    async def register(
        self, payload: DocumentCreateRequest, org_id: OrgId
    ) -> DocumentCreateResponse:
        doc_id = payload.doc_id or self._generate_doc_id(payload)
        version = max(self._ledger.list_versions(doc_id), default=0) + 1

        chunks = chunk_document(payload.content, payload.format)
        chunk_hashes = [chunk.text_hash for chunk in chunks]
        merkle_root = build_merkle_tree(chunk_hashes).root
        signature = self._keyring.sign(org_id, doc_id, version, merkle_root)

        for chunk in chunks:
            await self._store.insert_chunk(
                Chunk.build(
                    doc_id=doc_id,
                    version=version,
                    chunk_index=chunk.chunk_index,
                    text=chunk.text,
                    title=payload.title,
                    domain=payload.domain,
                    # Authoritative status lives on the ledger; the store copy is
                    # informational only and is refreshed on approval.
                    doc_status="PENDING",
                    on_chain=True,
                )
            )

        document = self._ledger.register_document(
            doc_id=doc_id,
            version=version,
            title=payload.title,
            domain=payload.domain,
            author_org=org_id,
            author_signature=signature,
            merkle_root=merkle_root,
            chunk_hashes=chunk_hashes,
            required_approvals=payload.required_approvals,
        )
        return DocumentCreateResponse(
            doc_id=document.doc_id,
            version=document.version,
            status=document.status,
            merkle_root=document.merkle_root,
            chunk_count=document.chunk_count,
            chunk_hashes=list(document.chunk_hashes),
            ipfs_cid=document.ipfs_cid,
            tx_id=document.tx_id,
            block_number=document.block_number,
            created_at=document.created_at,
        )

    async def list_documents(
        self,
        *,
        status: DocumentStatus | None = None,
        domain: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[DocumentSummary], int]:
        documents, total = self._ledger.list_documents(
            status=status, domain=domain, limit=limit, offset=offset
        )
        return [to_summary(document) for document in documents], total

    async def get_history(self, doc_id: str) -> DocumentHistoryResponse:
        history = self._ledger.get_history(doc_id)
        return DocumentHistoryResponse(
            doc_id=doc_id, versions=[to_record(document) for document in history]
        )

    async def approve(
        self, doc_id: str, payload: DocumentApproveRequest, org_id: OrgId
    ) -> DocumentActionResponse:
        document = self._ledger.approve(doc_id, payload.version, org_id, payload.comment)
        return self._action_response(document)

    async def reject(
        self, doc_id: str, payload: DocumentRejectRequest, org_id: OrgId
    ) -> DocumentActionResponse:
        document = self._ledger.reject(doc_id, payload.version, org_id, payload.reason)
        return self._action_response(document)

    async def revoke(
        self, doc_id: str, payload: DocumentRevokeRequest, org_id: OrgId
    ) -> DocumentActionResponse:
        document = self._ledger.revoke(doc_id, payload.version, org_id, payload.reason)
        return self._action_response(document)

    # ------------------------------------------------------------------ #
    # Helpers
    # ------------------------------------------------------------------ #
    @staticmethod
    def _generate_doc_id(payload: DocumentCreateRequest) -> str:
        digest = sha256_hex(f"{payload.title}|{payload.content}")[:12]
        return f"doc-{digest}"

    @staticmethod
    def _action_response(document: LedgerDocument) -> DocumentActionResponse:
        return DocumentActionResponse(
            document=to_record(document),
            tx_id=document.tx_id,
            block_number=document.block_number,
        )
