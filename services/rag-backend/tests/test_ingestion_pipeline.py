"""End-to-end and unit tests for knowledge ingestion pipeline and IPFS archival."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.api.errors import BadRequestError, DependencyUnavailableError, ForbiddenError
from app.api.schemas import DocumentCreateRequest
from app.config import ORGANIZATIONS, Settings
from app.crypto.merkle import build_merkle_tree, compute_merkle_root, get_proof, verify_proof
from app.ingestion import (
    ChunkingConfig,
    FabricGatewayIngestionClient,
    IngestionPipeline,
    IPFSClient,
    OrgKeyStore,
)
from app.retrieval.embeddings import MockEmbedder
from app.retrieval.vector_store import InMemoryVectorStore


class InProcessFabricGateway:
    """Deterministic in-process Fabric Gateway mock transport matching Go contract."""

    def __init__(self, *, fail_next_register: int | None = None) -> None:
        self.documents: dict[tuple[str, int], dict[str, Any]] = {}
        self.block_height = 1
        self.fail_next_register = fail_next_register
        self.register_calls = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "GET" and path.endswith("/history"):
            doc_id = path.split("/")[-2]
            versions = [
                rec
                for (d_id, _), rec in sorted(self.documents.items())
                if d_id == doc_id
            ]
            if not versions:
                return httpx.Response(
                    404,
                    json={"error": {"code": "NOT_FOUND", "message": "not found"}},
                )
            return httpx.Response(200, json={"doc_id": doc_id, "versions": versions})

        if request.method == "POST" and path == "/api/fabric/documents":
            self.register_calls += 1
            if self.fail_next_register is not None:
                code = self.fail_next_register
                self.fail_next_register = None
                return httpx.Response(
                    code,
                    json={
                        "error": {
                            "code": "CONFLICT" if code == 409 else "UNAVAILABLE",
                            "message": "simulated gateway failure",
                        }
                    },
                )
            body = json.loads(request.content.decode("utf-8"))
            doc_id = body["doc_id"]
            version = int(body["version"])
            key = (doc_id, version)
            if key in self.documents:
                return httpx.Response(
                    409,
                    json={"error": {"code": "CONFLICT", "message": "already registered"}},
                )
            computed_root = compute_merkle_root(body["chunk_hashes"])
            if computed_root != body["merkle_root"]:
                return httpx.Response(
                    400,
                    json={"error": {"code": "INVALID_REQUEST", "message": "merkle mismatch"}},
                )
            self.block_height += 1
            now_iso = datetime.now(UTC).isoformat().replace("+00:00", "Z")
            record = {
                "doc_id": doc_id,
                "version": version,
                "title": body["title"],
                "domain": body["domain"],
                "author_org": body["author_org"],
                "author_msp_id": body["author_org"],
                "author_signature": body["author_signature"],
                "merkle_root": body["merkle_root"],
                "chunk_hashes": list(body["chunk_hashes"]),
                "chunk_count": len(body["chunk_hashes"]),
                "ipfs_cid": body.get("ipfs_cid"),
                "status": "PENDING",
                "required_approvals": body.get("required_approvals", 2),
                "approvals": [],
                "rejections": [],
                "tx_id": f"tx-{doc_id}-v{version}",
                "block_number": self.block_height,
                "created_at": now_iso,
                "updated_at": now_iso,
            }
            self.documents[key] = record
            return httpx.Response(201, json=record)

        if request.method == "GET" and path.startswith("/api/fabric/documents/"):
            doc_id = path.rsplit("/", 1)[-1]
            ver_param = request.url.params.get("version")
            if ver_param is not None:
                rec = self.documents.get((doc_id, int(ver_param)))
            else:
                matches = [
                    rec for (d_id, _), rec in sorted(self.documents.items()) if d_id == doc_id
                ]
                rec = matches[-1] if matches else None
            if rec is None:
                return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "404"}})
            return httpx.Response(200, json=rec)

        return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "unknown"}})


def _make_pipeline(
    gateway: InProcessFabricGateway,
    *,
    ipfs_client: IPFSClient | None = None,
    chunking_config: ChunkingConfig | None = None,
) -> tuple[IngestionPipeline, InMemoryVectorStore, OrgKeyStore, httpx.AsyncClient]:
    vector_store = InMemoryVectorStore(MockEmbedder(), collection="trust_rag_chunks")
    key_store = OrgKeyStore.generate_default(algorithm="ed25519")
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(gateway.handler))
    gw_client = FabricGatewayIngestionClient(http_client, base_url="http://fabric-gateway:8080")
    pipeline = IngestionPipeline(
        vector_store=vector_store,
        gateway_client=gw_client,
        key_store=key_store,
        ipfs_client=ipfs_client,
        chunking_config=chunking_config,
    )
    return pipeline, vector_store, key_store, http_client


class TestIPFSClient:
    def test_disabled_ipfs_returns_none_without_http(self) -> None:
        async def run() -> None:
            called = False

            def fail_if_called(request: httpx.Request) -> httpx.Response:
                nonlocal called
                called = True
                return httpx.Response(200, json={"Hash": "bafy123"})

            async with httpx.AsyncClient(transport=httpx.MockTransport(fail_if_called)) as client:
                ipfs = IPFSClient(enabled=False, client=client)
                assert await ipfs.upload_json({"hello": "world"}) is None
                assert await ipfs.is_available() is False
                assert called is False

        asyncio.run(run())

    def test_enabled_ipfs_uploads_and_handles_errors(self) -> None:
        with pytest.raises(ValueError):
            IPFSClient(enabled=True, api_url="  ")

        async def run() -> None:
            async with httpx.AsyncClient(
                transport=httpx.MockTransport(
                    lambda req: httpx.Response(200, json={"Hash": "bafybeigdyrzt5sfp7udm7hu76uh7y"})
                )
            ) as ok_client:
                ipfs = IPFSClient.from_settings(
                    Settings(ipfs_enabled=True, ipfs_api_url="http://kubo:5001"),
                    client=ok_client,
                )
                cid = await ipfs.upload_json({"doc_id": "d1"})
                assert cid == "bafybeigdyrzt5sfp7udm7hu76uh7y"
                assert await ipfs.is_available() is True

            async with httpx.AsyncClient(
                transport=httpx.MockTransport(lambda req: httpx.Response(500))
            ) as err_client:
                ipfs_err = IPFSClient(enabled=True, api_url="http://kubo:5001", client=err_client)
                with pytest.raises(DependencyUnavailableError) as exc_info:
                    await ipfs_err.upload_json({"doc_id": "d1"})
                assert exc_info.value.component == "ipfs"
                assert await ipfs_err.is_available() is False

            async with httpx.AsyncClient(
                transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"Name": "x"}))
            ) as bad_client:
                ipfs_bad = IPFSClient(enabled=True, api_url="http://kubo:5001", client=bad_client)
                with pytest.raises(DependencyUnavailableError):
                    await ipfs_bad.upload_json({"doc_id": "d1"})

        asyncio.run(run())


class TestIngestionPipelineE2E:
    @pytest.mark.parametrize(
        ("fmt", "content"),
        [
            ("text", "段落一：阿司匹林推荐剂量。\n\n段落二：氯吡格雷注意事项。"),
            ("markdown", "# 诊疗指南\n\n第一条内容。\n\n## 用药规范\n\n第二条内容。"),
            ("json", '{"rule": "dual-antiplatelet", "duration_months": 12}'),
        ],
    )
    def test_qdrant_and_fabric_hashes_match_end_to_end(
        self, fmt: str, content: str
    ) -> None:
        async def run() -> None:
            gateway = InProcessFabricGateway()
            pipeline, vector_store, key_store, http_client = _make_pipeline(
                gateway,
                ipfs_client=IPFSClient(enabled=False),
                chunking_config=ChunkingConfig(chunk_size=32, chunk_overlap=8),
            )
            try:
                req = DocumentCreateRequest(
                    doc_id=f"doc-{fmt}-001",
                    title="急性冠脉综合征临床诊疗指南",
                    domain="medical",
                    content=content,
                    format=fmt,  # type: ignore[arg-type]
                    org_id="org1",
                    required_approvals=2,
                )
                result = await pipeline.ingest(req)

                assert result.ipfs_cid is None
                assert result.status == "PENDING"
                assert result.version == 1
                assert result.chunk_count == len(result.chunk_hashes) >= 1

                qdrant_chunks = await vector_store.list_chunks(doc_id=req.doc_id)
                assert [c.chunk_index for c in qdrant_chunks] == list(range(len(qdrant_chunks)))
                assert [c.text_hash for c in qdrant_chunks] == list(result.chunk_hashes)
                assert all(c.doc_status == "PENDING" and c.on_chain for c in qdrant_chunks)
                assert all(c.title == req.title and c.domain == req.domain for c in qdrant_chunks)

                on_chain = gateway.documents[(req.doc_id or "", 1)]
                assert on_chain["chunk_hashes"] == [c.text_hash for c in qdrant_chunks]
                assert on_chain["merkle_root"] == compute_merkle_root(
                    [c.text_hash for c in qdrant_chunks]
                )
                assert on_chain["merkle_root"] == result.merkle_root
                assert on_chain["author_org"] == ORGANIZATIONS["org1"].msp_id

                tree = build_merkle_tree([c.text_hash for c in qdrant_chunks])
                for chunk in qdrant_chunks:
                    proof = get_proof(tree, chunk.chunk_index)
                    assert verify_proof(chunk.text_hash, proof, on_chain["merkle_root"]) is True

                registry = key_store.to_public_registry()
                assert registry.verify_document_for_org(
                    "org1",
                    on_chain["doc_id"],
                    on_chain["version"],
                    on_chain["merkle_root"],
                    on_chain["author_signature"],
                )
            finally:
                await http_client.aclose()
                await vector_store.close()

        asyncio.run(run())

    def test_ingestion_with_ipfs_enabled_and_version_increment(self) -> None:
        async def run() -> None:
            gateway = InProcessFabricGateway()
            captured_uploads: list[bytes] = []

            def ipfs_handler(request: httpx.Request) -> httpx.Response:
                captured_uploads.append(request.content)
                return httpx.Response(200, json={"Hash": f"bafy-cid-{len(captured_uploads)}"})

            async with httpx.AsyncClient(transport=httpx.MockTransport(ipfs_handler)) as ipfs_http:
                ipfs = IPFSClient(enabled=True, api_url="http://ipfs:5001", client=ipfs_http)
                pipeline, vector_store, _, http_client = _make_pipeline(gateway, ipfs_client=ipfs)
                try:
                    req_v1 = DocumentCreateRequest(
                        doc_id="med-001",
                        title="诊疗规范",
                        domain="medical",
                        content="第一版正文内容。",
                        org_id="org2",
                    )
                    res_v1 = await pipeline.register(req_v1, "org2")
                    assert res_v1.version == 1
                    assert res_v1.ipfs_cid == "bafy-cid-1"
                    assert gateway.documents[("med-001", 1)]["ipfs_cid"] == "bafy-cid-1"

                    req_v2 = DocumentCreateRequest(
                        doc_id="med-001",
                        title="诊疗规范（修订）",
                        domain="medical",
                        content="第二版修订正文内容。",
                        org_id="org2",
                    )
                    res_v2 = await pipeline.register(req_v2, "org2")
                    assert res_v2.version == 2
                    assert res_v2.ipfs_cid == "bafy-cid-2"
                    assert gateway.documents[("med-001", 2)]["ipfs_cid"] == "bafy-cid-2"

                    all_chunks = await vector_store.list_chunks(doc_id="med-001")
                    assert [c.chunk_id for c in all_chunks] == ["med-001#v1#0", "med-001#v2#0"]
                finally:
                    await http_client.aclose()
                    await vector_store.close()

        asyncio.run(run())

    def test_rbac_validation_and_gateway_failure_rollback(self) -> None:
        async def run() -> None:
            gateway = InProcessFabricGateway(fail_next_register=503)
            pipeline, vector_store, _, http_client = _make_pipeline(gateway)
            try:
                auditor_req = DocumentCreateRequest(
                    doc_id="forbidden-doc",
                    title="审计报告",
                    domain="finance",
                    content="不允许审计机构直接上传知识。",
                    org_id="org3",
                )
                with pytest.raises(ForbiddenError):
                    await pipeline.ingest(auditor_req)
                assert await vector_store.list_chunks(doc_id="forbidden-doc") == []
                assert gateway.register_calls == 0

                valid_req = DocumentCreateRequest(
                    doc_id="rollback-doc",
                    title="可回滚文档",
                    domain="medical",
                    content="第一段。\n\n第二段。",
                    org_id="org1",
                )
                with pytest.raises(BadRequestError):
                    await pipeline.ingest(valid_req, org_id="org2")

                with pytest.raises(DependencyUnavailableError):
                    await pipeline.ingest(valid_req)
                assert await vector_store.list_chunks(doc_id="rollback-doc") == []
            finally:
                await http_client.aclose()
                await vector_store.close()

        asyncio.run(run())

    def test_ipfs_failure_blocks_qdrant_and_gateway_writes(self) -> None:
        async def run() -> None:
            gateway = InProcessFabricGateway()
            async with httpx.AsyncClient(
                transport=httpx.MockTransport(lambda req: httpx.Response(503))
            ) as ipfs_http:
                ipfs = IPFSClient(enabled=True, api_url="http://ipfs:5001", client=ipfs_http)
                pipeline, vector_store, _, http_client = _make_pipeline(gateway, ipfs_client=ipfs)
                try:
                    req = DocumentCreateRequest(
                        doc_id="ipfs-fail-doc",
                        title="IPFS 异常测试",
                        domain="medical",
                        content="原文内容。",
                        org_id="org1",
                    )
                    with pytest.raises(DependencyUnavailableError):
                        await pipeline.ingest(req)
                    assert await vector_store.list_chunks(doc_id="ipfs-fail-doc") == []
                    assert gateway.register_calls == 0
                finally:
                    await http_client.aclose()
                    await vector_store.close()

        asyncio.run(run())

    def test_org_key_store_directory_roundtrip(self, tmp_path: Path) -> None:
        store = OrgKeyStore.generate_default(algorithm="ecdsa-p256")
        for org_id in ORGANIZATIONS:
            store.get_keypair(org_id).save(tmp_path)

        reloaded = OrgKeyStore.from_directory(tmp_path)
        assert reloaded.to_public_registry().has_org("Org1MSP")
        assert reloaded.to_public_registry().has_org("org2")
        assert reloaded.get_keypair("org1").algorithm == "ecdsa-p256"
