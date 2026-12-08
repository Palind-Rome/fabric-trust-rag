"""使用模拟网关响应验证验真、结构化凭证与告警。"""

import asyncio
import json
from dataclasses import replace

import httpx
import pytest

from app.api.errors import DependencyUnavailableError
from app.attack.chunk_store import Chunk
from app.crypto.hashing import hash_text
from app.retrieval.vector_store import SearchHit
from app.verifier.fabric_client import FabricClient
from app.verifier.middleware import VerificationMiddleware


def test_trusted_accepts_authentic_chunks_and_audits_rejections() -> None:
    texts = ["课程说明", "课程报告", "课程评分", "课程安排", "课程大纲"]
    chunks = [
        Chunk.build(doc_id=f"course-{index}", version=2, chunk_index=0, text=text)
        for index, text in enumerate(texts)
    ]
    chunks[1] = replace(chunks[1], text_hash="0" * 64)
    reasons = ["OK", "HASH_MISMATCH", "UNREGISTERED", "NOT_APPROVED", "REVOKED_OR_STALE"]
    alerts = []

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        assert request.headers["X-Org-Id"] == "org3"
        if request.url.path == "/api/fabric/alerts":
            alerts.append(payload)
            return httpx.Response(201, json={"tx_id": f"alert-{len(alerts)}"})
        assert request.url.path == "/api/fabric/verify/batch"
        assert payload["mode"] == "trusted"
        assert [item["observed_hash"] for item in payload["items"]] == [
            hash_text(text) for text in texts
        ]
        results = [
            {
                "chunk_id": item["chunk_id"],
                "reason": reason,
                "valid": reason == "OK",
                "expected_hash": "" if reason == "UNREGISTERED" else item["observed_hash"],
            }
            for item, reason in zip(payload["items"], reasons, strict=True)
        ]
        results[0].update(
            doc_status="APPROVED",
            is_latest_version=True,
            proof={
                "tx_id": "registered",
                "block_number": 5,
                "author_org": "Org1MSP",
                "approvers": ["Org2MSP", "Org3MSP"],
                "merkle_root": "b" * 64,
                "version": 2,
            },
        )
        results[1].update(
            valid=True,
            reason="OK",
            doc_status="APPROVED",
            is_latest_version=True,
            expected_hash="a" * 64,
        )
        results[2]["doc_status"] = ""
        return httpx.Response(200, json={"results": results[::-1]})

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            verifier = VerificationMiddleware(
                FabricClient(client, base_url="http://fabric.test", timeout_seconds=5)
            )
            result = await verifier.verify(
                [SearchHit(chunk, 0.8) for chunk in chunks],
                mode="trusted",
                question="课程信息",
                org_id="org3",
            )
        assert len(result.verified_chunks) == 1
        proof = result.verified_chunks[0].proof
        assert proof is not None
        assert proof.chunk_hash == hash_text(texts[0])
        assert proof.author_org == "org1"
        assert proof.approvers == ["org2", "org3"]
        assert [chunk.reason for chunk in result.blocked_chunks] == reasons[1:]
        assert [chunk.alert_tx_id for chunk in result.blocked_chunks] == [
            "alert-1",
            "alert-2",
            "alert-3",
            "alert-4",
        ]
        assert result.blocked_chunks[1].expected_hash is None
        assert [alert["reason"] for alert in alerts] == reasons[1:]
        assert alerts[1]["expected_hash"] == ""
        assert all(alert["detected_by_org"] == "Org3MSP" for alert in alerts)
        assert all(alert["query_hash"] == hash_text("课程信息") for alert in alerts)
        assert result.verify_latency_ms > 0

    asyncio.run(run())


@pytest.mark.parametrize("fault", ["missing", "duplicate", "invalid_proof", "audit_unavailable"])
def test_trusted_fails_closed_on_invalid_gateway_data(fault: str) -> None:
    chunk = Chunk.build(doc_id="course", version=1, chunk_index=0, text="课程说明")

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/alerts"):
            assert fault == "audit_unavailable"
            return httpx.Response(503)
        verified = {
            "chunk_id": chunk.chunk_id,
            "valid": fault == "invalid_proof",
            "reason": "OK" if fault == "invalid_proof" else "UNREGISTERED",
            "expected_hash": chunk.text_hash,
            "doc_status": "APPROVED",
            "is_latest_version": True,
        }
        if fault == "missing":
            return httpx.Response(200, json={"results": []})
        if fault == "duplicate":
            return httpx.Response(200, json={"results": [verified, verified]})
        return httpx.Response(200, json={"results": [verified]})

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            verifier = VerificationMiddleware(
                FabricClient(client, base_url="http://fabric.test", timeout_seconds=5)
            )
            with pytest.raises(DependencyUnavailableError) as error:
                await verifier.verify(
                    [SearchHit(chunk, 0.8)], mode="trusted", question="课程信息", org_id="org1"
                )
            assert error.value.component == "fabric_gateway"

    asyncio.run(run())
