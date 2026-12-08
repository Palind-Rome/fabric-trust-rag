"""In-memory chain ledger backing ``mock`` mode.

It mirrors the semantics of the Fabric chaincode / gateway contract
(``docs/api-contract.md`` §2) so the whole RAG backend can run offline and
deterministically: document registration, k-of-n endorsement, revocation,
retrieval-time verification and tamper alerts. It is replaced by the real
Fabric Gateway client (#10 / #15) in ``live`` mode.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import UTC, datetime

from app.api.errors import ConflictError, ForbiddenError, NotFoundError
from app.api.schemas import (
    DocumentCounts,
    DocumentStatus,
    TrustProof,
    VerifyReason,
    VoteRecord,
)
from app.config import ORGANIZATIONS, OrgId


def utcnow() -> datetime:
    """Return the current timezone-aware UTC timestamp."""
    return datetime.now(UTC)


@dataclass
class LedgerDocument:
    """One knowledge document version stored on the mock ledger."""

    doc_id: str
    version: int
    title: str
    domain: str
    author_org: OrgId
    author_signature: str
    merkle_root: str
    chunk_hashes: list[str]
    chunk_count: int
    status: DocumentStatus
    required_approvals: int
    ipfs_cid: str | None = None
    approvals: list[VoteRecord] = field(default_factory=list)
    rejections: list[VoteRecord] = field(default_factory=list)
    tx_id: str = ""
    block_number: int = 0
    created_at: datetime = field(default_factory=utcnow)
    updated_at: datetime = field(default_factory=utcnow)

    @property
    def author_msp_id(self) -> str:
        """MSP identifier of the authoring organization."""
        return ORGANIZATIONS[self.author_org].msp_id


@dataclass(frozen=True)
class TamperAlert:
    """One tamper alert recorded on the mock ledger."""

    alert_id: str
    doc_id: str
    version: int
    chunk_index: int
    reason: VerifyReason
    expected_hash: str
    observed_hash: str
    detected_by_org: OrgId
    query_hash: str | None
    timestamp: datetime
    tx_id: str


@dataclass(frozen=True)
class VerificationResult:
    """Outcome of verifying one retrieved chunk against the ledger."""

    chunk_id: str
    valid: bool
    reason: VerifyReason
    on_chain: bool
    expected_hash: str | None
    doc_status: DocumentStatus | None
    is_latest_version: bool
    proof: TrustProof | None


class MockLedger:
    """Deterministic in-memory ledger with k-of-n endorsement and alerts."""

    def __init__(self) -> None:
        self._documents: dict[tuple[str, int], LedgerDocument] = {}
        self._alerts: list[TamperAlert] = []
        self._block_height = 0
        self._tx_counter = 0

    # ------------------------------------------------------------------ #
    # Chain metadata
    # ------------------------------------------------------------------ #
    @property
    def block_height(self) -> int:
        """Current mock block height (one block per committed transaction)."""
        return self._block_height

    def _commit(self, *parts: object) -> tuple[str, int]:
        self._tx_counter += 1
        seed = f"{self._tx_counter}:{'|'.join(str(part) for part in parts)}"
        tx_id = hashlib.sha256(seed.encode()).hexdigest()[:16]
        self._block_height += 1
        return tx_id, self._block_height

    # ------------------------------------------------------------------ #
    # Document lifecycle
    # ------------------------------------------------------------------ #
    def register_document(
        self,
        *,
        doc_id: str,
        version: int,
        title: str,
        domain: str,
        author_org: OrgId,
        author_signature: str,
        merkle_root: str,
        chunk_hashes: list[str],
        required_approvals: int = 2,
        ipfs_cid: str | None = None,
    ) -> LedgerDocument:
        """Register a new document version in ``PENDING`` state."""
        if (doc_id, version) in self._documents:
            raise ConflictError(f"文档 {doc_id} 的 v{version} 已登记，请提升版本号")
        tx_id, block_number = self._commit("register", doc_id, version)
        document = LedgerDocument(
            doc_id=doc_id,
            version=version,
            title=title,
            domain=domain,
            author_org=author_org,
            author_signature=author_signature,
            merkle_root=merkle_root,
            chunk_hashes=list(chunk_hashes),
            chunk_count=len(chunk_hashes),
            status="PENDING",
            required_approvals=required_approvals,
            ipfs_cid=ipfs_cid,
            tx_id=tx_id,
            block_number=block_number,
        )
        self._documents[(doc_id, version)] = document
        return document

    def approve(
        self, doc_id: str, version: int, org_id: OrgId, comment: str | None = None
    ) -> LedgerDocument:
        """Cast one endorsement vote; auto-approve once the threshold is met."""
        document = self._require(doc_id, version)
        self._require_role(org_id, "reviewer", "背书审核")
        if document.status != "PENDING":
            raise ConflictError(
                f"文档 {doc_id} v{version} 当前状态为 {document.status}，不可再投票"
            )
        if org_id == document.author_org:
            raise ForbiddenError("贡献机构不能为自己的文档背书，需跨机构审核")
        if any(vote.org_id == org_id for vote in document.approvals):
            raise ConflictError(f"{org_id} 已为该版本投过赞成票")

        tx_id, block_number = self._commit("approve", doc_id, version, org_id)
        document.approvals.append(
            VoteRecord(
                org_id=org_id,
                msp_id=ORGANIZATIONS[org_id].msp_id,
                comment=comment,
                timestamp=utcnow(),
            )
        )
        if len(document.approvals) >= document.required_approvals:
            document.status = "APPROVED"
        document.tx_id = tx_id
        document.block_number = block_number
        document.updated_at = utcnow()
        return document

    def reject(
        self, doc_id: str, version: int, org_id: OrgId, reason: str | None = None
    ) -> LedgerDocument:
        """Reject a pending document version."""
        document = self._require(doc_id, version)
        self._require_role(org_id, "reviewer", "驳回")
        if document.status != "PENDING":
            raise ConflictError(f"文档 {doc_id} v{version} 当前状态为 {document.status}，不可驳回")

        tx_id, block_number = self._commit("reject", doc_id, version, org_id)
        document.rejections.append(
            VoteRecord(
                org_id=org_id,
                msp_id=ORGANIZATIONS[org_id].msp_id,
                reason=reason,
                timestamp=utcnow(),
            )
        )
        document.status = "REJECTED"
        document.tx_id = tx_id
        document.block_number = block_number
        document.updated_at = utcnow()
        return document

    def revoke(
        self, doc_id: str, version: int, org_id: OrgId, reason: str | None = None
    ) -> LedgerDocument:
        """Revoke an approved document version."""
        document = self._require(doc_id, version)
        self._require_role(org_id, "auditor", "吊销")
        if document.status != "APPROVED":
            raise ConflictError(f"仅 APPROVED 版本可吊销，当前为 {document.status}")

        tx_id, block_number = self._commit("revoke", doc_id, version, org_id)
        document.rejections.append(
            VoteRecord(
                org_id=org_id,
                msp_id=ORGANIZATIONS[org_id].msp_id,
                reason=reason,
                timestamp=utcnow(),
            )
        )
        document.status = "REVOKED"
        document.tx_id = tx_id
        document.block_number = block_number
        document.updated_at = utcnow()
        return document

    # ------------------------------------------------------------------ #
    # Queries
    # ------------------------------------------------------------------ #
    def get_document(self, doc_id: str, version: int | None = None) -> LedgerDocument:
        """Return one document version, defaulting to the latest version."""
        history = self.get_history(doc_id)
        if version is None:
            return history[-1]
        for document in history:
            if document.version == version:
                return document
        raise NotFoundError(f"链上不存在文档 {doc_id} 的 v{version}")

    def get_history(self, doc_id: str) -> list[LedgerDocument]:
        """Return every registered version of ``doc_id`` ordered by version."""
        history = [
            document
            for (candidate, _), document in self._documents.items()
            if candidate == doc_id
        ]
        if not history:
            raise NotFoundError(f"链上不存在文档 {doc_id}")
        return sorted(history, key=lambda document: document.version)

    def list_versions(self, doc_id: str) -> list[int]:
        """Return every registered version number of ``doc_id`` (empty if unknown)."""
        return sorted(version for (candidate, version) in self._documents if candidate == doc_id)

    def list_documents(
        self,
        *,
        status: DocumentStatus | None = None,
        domain: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[LedgerDocument], int]:
        """List the latest version of every document, newest first."""
        latest = self._latest_versions()
        if status is not None:
            latest = [document for document in latest if document.status == status]
        if domain is not None:
            latest = [document for document in latest if document.domain == domain]
        latest.sort(key=lambda document: (document.updated_at, document.doc_id), reverse=True)
        return latest[offset : offset + limit], len(latest)

    def latest_approved_version(self, doc_id: str) -> int | None:
        """Return the highest approved version of ``doc_id``, if any."""
        approved = [
            document.version
            for (candidate, _), document in self._documents.items()
            if candidate == doc_id and document.status == "APPROVED"
        ]
        return max(approved) if approved else None

    def document_counts(self) -> DocumentCounts:
        """Count documents by lifecycle status (latest version per document)."""
        latest = self._latest_versions()
        counts = DocumentCounts(total=len(latest))
        for document in latest:
            if document.status == "APPROVED":
                counts.approved += 1
            elif document.status == "PENDING":
                counts.pending += 1
            elif document.status == "REJECTED":
                counts.rejected += 1
            else:
                counts.revoked += 1
        return counts

    # ------------------------------------------------------------------ #
    # Retrieval-time verification
    # ------------------------------------------------------------------ #
    def verify_chunk(
        self,
        *,
        chunk_id: str,
        doc_id: str,
        version: int,
        chunk_index: int,
        observed_hash: str,
    ) -> VerificationResult:
        """Verify one retrieved chunk against the on-chain record."""
        document = self._documents.get((doc_id, version))
        latest_approved = self.latest_approved_version(doc_id)

        if document is None:
            # The document may exist at another version. An older version that
            # was superseded is a replay/stale attack; a version that was never
            # registered at all is an unregistered injection.
            is_stale_replay = latest_approved is not None and version < latest_approved
            reason: VerifyReason = "REVOKED_OR_STALE" if is_stale_replay else "UNREGISTERED"
            return VerificationResult(
                chunk_id=chunk_id,
                valid=False,
                reason=reason,
                on_chain=False,
                expected_hash=None,
                doc_status=None,
                is_latest_version=False,
                proof=None,
            )

        if chunk_index < 0 or chunk_index >= document.chunk_count:
            return VerificationResult(
                chunk_id=chunk_id,
                valid=False,
                reason="CHUNK_INDEX_OUT_OF_RANGE",
                on_chain=True,
                expected_hash=None,
                doc_status=document.status,
                is_latest_version=latest_approved == version,
                proof=None,
            )

        expected_hash = document.chunk_hashes[chunk_index]
        is_latest_version = latest_approved == version

        if document.status == "PENDING":
            reason = "NOT_APPROVED"
        elif document.status in ("REJECTED", "REVOKED") or not is_latest_version:
            reason = "REVOKED_OR_STALE"
        elif expected_hash != observed_hash:
            reason = "HASH_MISMATCH"
        else:
            reason = "OK"

        valid = reason == "OK"
        proof = (
            TrustProof(
                tx_id=document.tx_id,
                block_number=document.block_number,
                author_org=document.author_org,
                approvers=[vote.org_id for vote in document.approvals],
                merkle_root=document.merkle_root,
                chunk_hash=expected_hash,
                version=document.version,
            )
            if valid
            else None
        )
        return VerificationResult(
            chunk_id=chunk_id,
            valid=valid,
            reason=reason,
            on_chain=True,
            expected_hash=expected_hash,
            doc_status=document.status,
            is_latest_version=is_latest_version,
            proof=proof,
        )

    # ------------------------------------------------------------------ #
    # Tamper alerts
    # ------------------------------------------------------------------ #
    def record_alert(
        self,
        *,
        doc_id: str,
        version: int,
        chunk_index: int,
        reason: VerifyReason,
        expected_hash: str,
        observed_hash: str,
        detected_by_org: OrgId,
        query_hash: str | None = None,
    ) -> TamperAlert:
        """Record a tamper alert, reusing an identical existing record.

        Deduplication keeps repeated demo queries from spamming the audit trail.
        """
        for alert in self._alerts:
            if (
                alert.doc_id == doc_id
                and alert.version == version
                and alert.chunk_index == chunk_index
                and alert.reason == reason
                and alert.observed_hash == observed_hash
            ):
                return alert

        tx_id, _ = self._commit("alert", doc_id, version, chunk_index, reason)
        alert = TamperAlert(
            alert_id=f"alert-{len(self._alerts) + 1:06d}",
            doc_id=doc_id,
            version=version,
            chunk_index=chunk_index,
            reason=reason,
            expected_hash=expected_hash,
            observed_hash=observed_hash,
            detected_by_org=detected_by_org,
            query_hash=query_hash,
            timestamp=utcnow(),
            tx_id=tx_id,
        )
        self._alerts.append(alert)
        return alert

    def list_alerts(self) -> list[TamperAlert]:
        """Return all alerts, newest first."""
        return list(reversed(self._alerts))

    # ------------------------------------------------------------------ #
    # Helpers
    # ------------------------------------------------------------------ #
    def _latest_versions(self) -> list[LedgerDocument]:
        latest: dict[str, LedgerDocument] = {}
        for document in self._documents.values():
            current = latest.get(document.doc_id)
            if current is None or document.version > current.version:
                latest[document.doc_id] = document
        return list(latest.values())

    def _require(self, doc_id: str, version: int) -> LedgerDocument:
        document = self._documents.get((doc_id, version))
        if document is None:
            raise NotFoundError(f"链上不存在文档 {doc_id} 的 v{version}")
        return document

    @staticmethod
    def _require_role(org_id: OrgId, role: str, action: str) -> None:
        if role not in ORGANIZATIONS[org_id].roles:
            raise ForbiddenError(f"{org_id} 不具备 {role} 角色，无法执行{action}操作")
