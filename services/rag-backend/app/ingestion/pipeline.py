"""Unified multi-organization knowledge ingestion pipeline."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, NoReturn

import httpx

from app.api.errors import (
    BadRequestError,
    ConflictError,
    DependencyUnavailableError,
    ForbiddenError,
    NotFoundError,
)
from app.api.schemas import DocumentCreateRequest, DocumentCreateResponse, DocumentStatus
from app.attack.chunk_store import Chunk
from app.config import ORGANIZATIONS, OrgId
from app.crypto.hashing import sha256_hex
from app.crypto.merkle import build_merkle_tree
from app.crypto.signing import (
    Algorithm,
    OrgKeyPair,
    OrgKeyRegistry,
    PrivateKeyType,
    generate_keypair,
    load_private_key,
    load_public_key,
    normalize_org_id,
    sign_document,
)
from app.ingestion.chunker import ChunkingConfig, chunk_document
from app.ingestion.ipfs_client import IPFSClient
from app.retrieval.vector_store import VectorStore


class OrgKeyStore:
    """In-memory and directory-backed store of organization signing keypairs."""

    def __init__(self) -> None:
        self._keypairs: dict[str, OrgKeyPair] = {}

    def register_keypair(self, keypair: OrgKeyPair) -> str:
        """Register an organization keypair and return its canonical org ID."""
        canonical = normalize_org_id(keypair.org_id)
        self._keypairs[canonical] = keypair
        return canonical

    def get_keypair(self, org_id: str) -> OrgKeyPair:
        """Return the registered :class:`OrgKeyPair` for ``org_id``."""
        canonical = normalize_org_id(org_id)
        if canonical not in self._keypairs:
            raise KeyError(f"no signing keypair registered for org {org_id!r}")
        return self._keypairs[canonical]

    def get_private_key(self, org_id: str) -> PrivateKeyType:
        """Load and return the private key object for ``org_id``."""
        return load_private_key(self.get_keypair(org_id).private_key_pem)

    def to_public_registry(self) -> OrgKeyRegistry:
        """Build an :class:`OrgKeyRegistry` containing all registered public keys."""
        registry = OrgKeyRegistry()
        for org_id, keypair in self._keypairs.items():
            registry.register(org_id, keypair.public_key_pem)
        return registry

    @classmethod
    def generate_default(cls, algorithm: Algorithm = "ed25519") -> OrgKeyStore:
        """Generate fresh keypairs for all configured consortium organizations."""
        store = cls()
        for org_id in ORGANIZATIONS:
            store.register_keypair(generate_keypair(org_id, algorithm=algorithm))
        return store

    @classmethod
    def from_directory(cls, directory: Path) -> OrgKeyStore:
        """Load matching ``*.key.pem`` and ``*.pub.pem`` pairs from ``directory``."""
        target_dir = Path(directory)
        if not target_dir.is_dir():
            raise ValueError(f"key directory does not exist: {target_dir}")

        store = cls()
        for priv_path in sorted(target_dir.glob("*.key.pem")):
            org_name = priv_path.name[: -len(".key.pem")]
            pub_path = target_dir / f"{org_name}.pub.pem"
            if not pub_path.is_file():
                raise ValueError(f"missing matching public key for {priv_path.name}")
            priv_pem = priv_path.read_bytes()
            pub_pem = pub_path.read_bytes()
            priv_obj = load_private_key(priv_pem)
            load_public_key(pub_pem)
            alg: Algorithm = (
                "ed25519"
                if priv_obj.__class__.__name__.startswith("Ed25519")
                else "ecdsa-p256"
            )
            store.register_keypair(
                OrgKeyPair(
                    org_id=normalize_org_id(org_name),
                    algorithm=alg,
                    private_key_pem=priv_pem,
                    public_key_pem=pub_pem,
                )
            )
        return store


class FabricGatewayIngestionClient:
    """HTTP client for Fabric Gateway document registration and history queries."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        base_url: str,
        timeout_seconds: float = 10.0,
    ) -> None:
        self._client = client
        self._base_url = f"{base_url.rstrip('/')}/api/fabric"
        self._timeout = timeout_seconds

    @staticmethod
    def _extract_error_message(response: httpx.Response) -> str:
        try:
            body = response.json()
        except ValueError:
            return response.text.strip() or f"Fabric Gateway 返回状态码 {response.status_code}"
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, dict) and isinstance(err.get("message"), str):
                return err["message"]
        return f"Fabric Gateway 返回状态码 {response.status_code}"

    def _raise_gateway_error(self, response: httpx.Response) -> NoReturn:
        message = self._extract_error_message(response)
        if response.status_code == 400:
            raise BadRequestError(message, component="fabric_gateway")
        if response.status_code == 403:
            raise ForbiddenError(message, component="fabric_gateway")
        if response.status_code == 404:
            raise NotFoundError(message, component="fabric_gateway")
        if response.status_code == 409:
            raise ConflictError(message, component="fabric_gateway")
        raise DependencyUnavailableError(message, component="fabric_gateway")

    async def get_next_version(self, doc_id: str, *, org_id: OrgId) -> int:
        """Query document history on Gateway and compute the next monotonic version."""
        try:
            response = await self._client.get(
                f"{self._base_url}/documents/{doc_id}/history",
                headers={"X-Org-Id": org_id},
                timeout=self._timeout,
            )
        except httpx.HTTPError as exc:
            raise DependencyUnavailableError(
                "Fabric Gateway 查询文档版本历史失败",
                component="fabric_gateway",
            ) from exc

        if response.status_code == 404:
            return 1
        if response.status_code >= 400:
            self._raise_gateway_error(response)

        try:
            data = response.json()
        except ValueError as exc:
            raise DependencyUnavailableError(
                "Fabric Gateway 版本历史响应不是有效 JSON",
                component="fabric_gateway",
            ) from exc

        versions = data.get("versions") if isinstance(data, dict) else None
        if not isinstance(versions, list):
            raise DependencyUnavailableError(
                "Fabric Gateway 版本历史响应缺少 versions 字段",
                component="fabric_gateway",
            )
        max_version = max((int(item["version"]) for item in versions), default=0)
        return max_version + 1

    async def register_document(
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
        ipfs_cid: str | None,
        required_approvals: int,
    ) -> dict[str, Any]:
        """Register a signed knowledge document record on Fabric Gateway."""
        payload: dict[str, Any] = {
            "doc_id": doc_id,
            "version": version,
            "title": title,
            "domain": domain,
            "author_org": ORGANIZATIONS[author_org].msp_id,
            "author_signature": author_signature,
            "merkle_root": merkle_root,
            "chunk_hashes": chunk_hashes,
            "required_approvals": required_approvals,
        }
        if ipfs_cid is not None:
            payload["ipfs_cid"] = ipfs_cid

        try:
            response = await self._client.post(
                f"{self._base_url}/documents",
                json=payload,
                headers={"X-Org-Id": author_org},
                timeout=self._timeout,
            )
        except httpx.HTTPError as exc:
            raise DependencyUnavailableError(
                "Fabric Gateway 文档登记请求失败",
                component="fabric_gateway",
            ) from exc

        if response.status_code >= 400:
            self._raise_gateway_error(response)

        try:
            data = response.json()
        except ValueError as exc:
            raise DependencyUnavailableError(
                "Fabric Gateway 登记响应不是有效 JSON",
                component="fabric_gateway",
            ) from exc

        required_fields = (
            "doc_id",
            "version",
            "status",
            "merkle_root",
            "chunk_hashes",
            "chunk_count",
            "tx_id",
            "block_number",
            "created_at",
        )
        if not isinstance(data, dict) or any(field not in data for field in required_fields):
            raise DependencyUnavailableError(
                "Fabric Gateway 登记响应缺少必需字段",
                component="fabric_gateway",
            )
        return data

    async def get_document(
        self,
        doc_id: str,
        *,
        org_id: OrgId,
        version: int | None = None,
    ) -> dict[str, Any]:
        """Fetch one document version record from Fabric Gateway."""
        params = {"version": version} if version is not None else None
        try:
            response = await self._client.get(
                f"{self._base_url}/documents/{doc_id}",
                params=params,
                headers={"X-Org-Id": org_id},
                timeout=self._timeout,
            )
        except httpx.HTTPError as exc:
            raise DependencyUnavailableError(
                "Fabric Gateway 查询文档失败",
                component="fabric_gateway",
            ) from exc

        if response.status_code >= 400:
            self._raise_gateway_error(response)
        try:
            data = response.json()
        except ValueError as exc:
            raise DependencyUnavailableError(
                "Fabric Gateway 文档响应不是有效 JSON",
                component="fabric_gateway",
            ) from exc
        if not isinstance(data, dict):
            raise DependencyUnavailableError(
                "Fabric Gateway 文档响应格式无效",
                component="fabric_gateway",
            )
        return data


@dataclass(frozen=True)
class IngestionResult:
    """Complete output of a single end-to-end knowledge ingestion run."""

    doc_id: str
    version: int
    title: str
    domain: str
    author_org: OrgId
    author_signature: str
    status: DocumentStatus
    merkle_root: str
    chunk_count: int
    chunk_hashes: tuple[str, ...]
    chunks: tuple[Chunk, ...]
    ipfs_cid: str | None
    tx_id: str
    block_number: int
    created_at: datetime

    def to_create_response(self) -> DocumentCreateResponse:
        """Convert to the REST API ``DocumentCreateResponse`` model."""
        return DocumentCreateResponse(
            doc_id=self.doc_id,
            version=self.version,
            status=self.status,
            merkle_root=self.merkle_root,
            chunk_count=self.chunk_count,
            chunk_hashes=list(self.chunk_hashes),
            ipfs_cid=self.ipfs_cid,
            tx_id=self.tx_id,
            block_number=self.block_number,
            created_at=self.created_at,
        )


class IngestionPipeline:
    """Orchestrates chunking, Merkle hashing, signing, IPFS archival, Qdrant, and Fabric."""

    def __init__(
        self,
        *,
        vector_store: VectorStore,
        gateway_client: FabricGatewayIngestionClient,
        key_store: OrgKeyStore,
        ipfs_client: IPFSClient | None = None,
        chunking_config: ChunkingConfig | None = None,
    ) -> None:
        self._vector_store = vector_store
        self._gateway_client = gateway_client
        self._key_store = key_store
        self._ipfs_client = ipfs_client
        self._chunking_config = chunking_config

    @staticmethod
    def _resolve_actor_org(request: DocumentCreateRequest, org_id: OrgId | None) -> OrgId:
        if org_id is not None and org_id != request.org_id:
            raise BadRequestError(
                "请求参数 org_id 与操作机构不一致",
                component="ingestion",
                detail={"request_org_id": request.org_id, "actor_org_id": org_id},
            )
        actor = org_id or request.org_id
        org_info = ORGANIZATIONS.get(actor)
        if org_info is None:
            raise BadRequestError(f"未知联盟机构: {actor}", component="ingestion")
        if "contributor" not in org_info.roles:
            raise ForbiddenError(
                f"机构 {org_info.msp_id} 缺少 contributor 权限，无法上传知识文档",
                component="ingestion",
            )
        return actor

    @staticmethod
    def _resolve_doc_id(request: DocumentCreateRequest) -> str:
        if request.doc_id is not None:
            cleaned = request.doc_id.strip()
            if not cleaned:
                raise BadRequestError("doc_id 不能为空", component="ingestion")
            return cleaned
        digest = sha256_hex(f"{request.title}|{request.content}")[:12]
        return f"doc-{digest}"

    async def _rollback_vector_store(self, chunks: list[Chunk]) -> None:
        for chunk in chunks:
            await self._vector_store.delete_chunk(chunk.chunk_id)

    async def ingest(
        self,
        request: DocumentCreateRequest,
        *,
        org_id: OrgId | None = None,
        version: int | None = None,
    ) -> IngestionResult:
        """Run the full ingestion pipeline and return the verified :class:`IngestionResult`."""
        actor_org = self._resolve_actor_org(request, org_id)
        doc_id = self._resolve_doc_id(request)

        if version is None:
            resolved_version = await self._gateway_client.get_next_version(
                doc_id, org_id=actor_org
            )
        else:
            if isinstance(version, bool) or not isinstance(version, int) or version < 1:
                raise BadRequestError("version 必须是大于等于 1 的整数", component="ingestion")
            resolved_version = version

        try:
            doc_chunks = chunk_document(
                request.content,
                request.format,
                config=self._chunking_config,
            )
        except (TypeError, ValueError) as exc:
            raise BadRequestError(f"文档切片失败: {exc}", component="ingestion") from exc

        chunks = [
            Chunk.build(
                doc_id=doc_id,
                version=resolved_version,
                chunk_index=dc.chunk_index,
                text=dc.text,
                title=request.title,
                domain=request.domain,
                doc_status="PENDING",
                on_chain=True,
            )
            for dc in doc_chunks
        ]
        chunk_hashes = [chunk.text_hash for chunk in chunks]
        merkle_root = build_merkle_tree(chunk_hashes).root

        private_key = self._key_store.get_private_key(actor_org)
        author_signature = sign_document(doc_id, resolved_version, merkle_root, private_key)

        ipfs_cid: str | None = None
        if self._ipfs_client is not None and self._ipfs_client.enabled:
            archival_payload = {
                "doc_id": doc_id,
                "version": resolved_version,
                "title": request.title,
                "domain": request.domain,
                "format": request.format,
                "author_org": actor_org,
                "author_msp_id": ORGANIZATIONS[actor_org].msp_id,
                "merkle_root": merkle_root,
                "chunk_hashes": chunk_hashes,
                "content": request.content,
            }
            ipfs_cid = await self._ipfs_client.upload_json(
                archival_payload,
                filename=f"{doc_id}-v{resolved_version}.json",
            )

        await self._vector_store.upsert(chunks)
        try:
            on_chain = await self._gateway_client.register_document(
                doc_id=doc_id,
                version=resolved_version,
                title=request.title,
                domain=request.domain,
                author_org=actor_org,
                author_signature=author_signature,
                merkle_root=merkle_root,
                chunk_hashes=chunk_hashes,
                ipfs_cid=ipfs_cid,
                required_approvals=request.required_approvals,
            )
        except Exception:
            await self._rollback_vector_store(chunks)
            raise

        if on_chain["merkle_root"] != merkle_root or list(on_chain["chunk_hashes"]) != chunk_hashes:
            await self._rollback_vector_store(chunks)
            raise DependencyUnavailableError(
                "Fabric Gateway 返回的哈希摘要与本地计算不一致",
                component="fabric_gateway",
            )

        raw_created_at = str(on_chain["created_at"])
        created_at = datetime.fromisoformat(raw_created_at.replace("Z", "+00:00"))
        return IngestionResult(
            doc_id=str(on_chain["doc_id"]),
            version=int(on_chain["version"]),
            title=request.title,
            domain=request.domain,
            author_org=actor_org,
            author_signature=author_signature,
            status=on_chain["status"],
            merkle_root=merkle_root,
            chunk_count=len(chunks),
            chunk_hashes=tuple(chunk_hashes),
            chunks=tuple(chunks),
            ipfs_cid=on_chain.get("ipfs_cid"),
            tx_id=str(on_chain["tx_id"]),
            block_number=int(on_chain["block_number"]),
            created_at=created_at,
        )

    async def register(
        self,
        payload: DocumentCreateRequest,
        org_id: OrgId,
    ) -> DocumentCreateResponse:
        """Execute ingestion and return :class:`DocumentCreateResponse`."""
        result = await self.ingest(payload, org_id=org_id)
        return result.to_create_response()
