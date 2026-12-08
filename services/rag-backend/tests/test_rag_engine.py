"""以进程内 Qdrant 和模拟 Fabric Gateway 检查问答编排。"""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.schemas import RagCompareRequest, RagQueryRequest
from app.attack.chunk_store import Chunk
from app.config import RuntimeMode, Settings
from app.main import create_app
from app.retrieval.llm_client import NO_CONTEXT_ANSWER
from app.retrieval.rag_engine import RagEngine, open_rag_engine
from app.verifier.fabric_client import FabricClient, open_fabric_client


def test_compare_replaces_rejected_top_hit_and_preserves_request_order() -> None:
    candidate = Chunk.build(
        doc_id="course", version=1, chunk_index=0, text="课程报告截止日期：周一。"
    )
    accepted = Chunk.build(
        doc_id="notice", version=1, chunk_index=0, text="课程报告截止日期在本周五。"
    )
    requests = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Org-Id"] == "org2"
        if request.url.path.endswith("/health"):
            return httpx.Response(200, json={"status": "ok", "mode": "mock"})
        payload = json.loads(request.content)
        requests.append(payload)
        if request.url.path.endswith("/alerts"):
            assert payload["doc_id"] == candidate.doc_id
            return httpx.Response(201, json={"tx_id": "alert"})
        results = []
        for item in payload["items"]:
            good = item["chunk_id"] == accepted.chunk_id
            results.append(
                {
                    "chunk_id": item["chunk_id"],
                    "reason": "OK" if good else "HASH_MISMATCH",
                    "valid": good,
                    "expected_hash": accepted.text_hash,
                    "doc_status": "APPROVED",
                    "is_latest_version": True,
                    "proof": {
                        "tx_id": "original",
                        "block_number": 7,
                        "author_org": "Org1MSP",
                        "approvers": ["Org2MSP", "Org3MSP"],
                        "merkle_root": "b" * 64,
                        "version": 1,
                    }
                    if good
                    else None,
                }
            )
        return httpx.Response(200, json={"results": results})

    async def run() -> None:
        settings = Settings(_env_file=None, fabric_gateway_url="http://fabric.test")
        async with open_rag_engine(settings, transport=httpx.MockTransport(respond)) as engine:
            await engine.vector_store.upsert([candidate, accepted])
            compare = await engine.compare(
                RagCompareRequest(
                    query=candidate.text,
                    top_k=1,
                    modes=["basic_blockchain", "trusted", "traditional"],
                ),
                org_id="org2",
            )
            basic, trusted, traditional = compare.results
            assert [result.mode for result in compare.results] == [
                "basic_blockchain",
                "trusted",
                "traditional",
            ]
            assert basic.answer == traditional.answer == candidate.text
            assert basic.used_chunks[0].verified
            assert basic.used_chunks[0].proof is None
            assert not traditional.used_chunks[0].verified
            assert traditional.latency_ms.verification == 0.0
            assert trusted.answer == accepted.text
            assert trusted.used_chunks[0].chunk_id == accepted.chunk_id
            assert trusted.used_chunks[0].verified
            assert trusted.used_chunks[0].proof is not None
            assert trusted.blocked_chunks[0].alert_tx_id == "alert"
            assert {result.latency_ms.retrieval for result in compare.results} == {
                trusted.latency_ms.retrieval
            }

            await engine.vector_store.delete_chunk(accepted.chunk_id)
            result = await engine.query(
                RagQueryRequest(query=candidate.text, top_k=1), org_id="org2"
            )
            assert result.answer == NO_CONTEXT_ANSWER
            assert result.used_chunks == []
            assert result.latency_ms.generation == 0.0
            assert len(result.blocked_chunks) == 1

        batches = [
            (payload["mode"], len(payload["items"])) for payload in requests if "items" in payload
        ]
        assert sorted(batches) == [("basic_blockchain", 1), ("trusted", 1), ("trusted", 2)]

    asyncio.run(run())


def test_empty_collection_stays_offline() -> None:
    def unexpected_gateway_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"空检索结果不需要调用 Gateway: {request.url}")

    async def run() -> None:
        settings = Settings(_env_file=None)
        async with open_rag_engine(
            settings, transport=httpx.MockTransport(unexpected_gateway_call)
        ) as engine:
            result = await engine.query(RagQueryRequest(query="未入库的问题"))
            assert result.answer == NO_CONTEXT_ANSWER
            assert result.blocked_chunks == result.used_chunks == []

    asyncio.run(run())


@pytest.mark.parametrize("runtime", ["mock", "live"])
def test_rag_input_validation_is_shared(runtime: str) -> None:
    with TestClient(create_app(Settings(_env_file=None, fabric_mode=runtime))) as client:
        blanks = client.post("/api/v1/rag/query", json={"query": " \t "})
        assert blanks.status_code == 422
        assert blanks.json()["error"]["fields"][0]["field"] == "query"
        repeated = client.post(
            "/api/v1/rag/compare", json={"query": "课程报告", "modes": ["trusted", "trusted"]}
        )
        assert repeated.status_code == 422
        assert repeated.json()["error"]["fields"][0]["field"] == "modes"


@pytest.mark.parametrize("gateway_mode", ["live", "mock"])
@pytest.mark.parametrize("runtime_mode", ["live", "mock"])
def test_rag_can_read_back_alert_from_gateway_with_matching_mode(
    monkeypatch: pytest.MonkeyPatch, gateway_mode: RuntimeMode, runtime_mode: RuntimeMode
) -> None:
    clean = Chunk.build(doc_id="course", version=1, chunk_index=0, text="课程报告周五提交")
    pending = Chunk.build(doc_id="draft", version=1, chunk_index=0, text="课程报告草案待审核")
    alerts: list[dict[str, object]] = []

    def gateway(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Org-Id"] == "org2"
        prefix = "/api/fabric"
        if request.url.path == f"{prefix}/health":
            return httpx.Response(200, json={"status": "ok", "mode": gateway_mode})
        assert gateway_mode == runtime_mode, "模式不一致时只应调用健康检查"
        if request.url.path == f"{prefix}/alerts":
            if request.method == "POST":
                payload = json.loads(request.content)
                assert payload["reason"] == "NOT_APPROVED"
                alerts.append(
                    {
                        **payload,
                        "alert_id": "one-record",
                        "timestamp": "2026-12-08T08:00:00Z",
                        "tx_id": "audit-tx",
                    }
                )
                return httpx.Response(201, json={"tx_id": "audit-tx"})
            assert request.method == "GET"
            return httpx.Response(200, json={"items": alerts, "total": len(alerts)})

        assert request.method == "POST"
        assert request.url.path == f"{prefix}/verify/batch"
        request_items = json.loads(request.content)["items"]
        verdicts = []
        for item in request_items:
            if item["chunk_id"] == pending.chunk_id:
                verdicts.append(
                    {
                        "chunk_id": pending.chunk_id,
                        "reason": "NOT_APPROVED",
                        "valid": False,
                        "expected_hash": pending.text_hash,
                        "doc_status": "PENDING",
                    }
                )
            else:
                assert item["chunk_id"] == clean.chunk_id
                verdicts.append(
                    {
                        "chunk_id": clean.chunk_id,
                        "reason": "OK",
                        "valid": True,
                        "expected_hash": clean.text_hash,
                        "doc_status": "APPROVED",
                        "is_latest_version": True,
                        "proof": {
                            "tx_id": "register-tx",
                            "block_number": 5,
                            "author_org": "Org1MSP",
                            "approvers": ["Org2MSP", "Org3MSP"],
                            "merkle_root": "c" * 64,
                            "version": 1,
                        },
                    }
                )
        return httpx.Response(200, json={"results": verdicts})

    @asynccontextmanager
    async def fabric_for_test(settings: Settings) -> AsyncIterator[FabricClient]:
        async with open_fabric_client(settings, transport=httpx.MockTransport(gateway)) as fabric:
            yield fabric

    @asynccontextmanager
    async def engine_for_test(
        settings: Settings, *, fabric: FabricClient
    ) -> AsyncIterator[RagEngine]:
        assert settings.qdrant_mode == "remote"
        local_settings = settings.model_copy(update={"qdrant_mode": "memory"})
        async with open_rag_engine(local_settings, fabric=fabric) as engine:
            await engine.vector_store.upsert([clean, pending])
            yield engine

    monkeypatch.setattr("app.main.open_fabric_client", fabric_for_test)
    monkeypatch.setattr("app.main.open_rag_engine", engine_for_test)
    settings = Settings(
        _env_file=None, fabric_mode=runtime_mode, qdrant_mode="remote", default_org_id="org2"
    )
    with TestClient(create_app(settings)) as client:
        query = client.post("/api/v1/rag/query", json={"query": "  课程报告  "})
        readback = client.get("/api/v1/alerts")

        if gateway_mode != runtime_mode:
            assert query.status_code == readback.status_code == 503
            assert query.json()["error"]["component"] == "fabric_gateway"
            assert gateway_mode in readback.json()["error"]["message"]
            assert not alerts
            traditional = client.post(
                "/api/v1/rag/query", json={"query": "课程报告", "mode": "traditional"}
            )
            assert traditional.status_code == 200
            assert not traditional.json()["used_chunks"][0]["proof"]
            assert (
                client.get("/api/v1/health").json()["components"]["fabric_gateway"]["status"]
                == "unavailable"
            )
            return

        assert query.status_code == readback.status_code == 200
        result = query.json()
        assert result["query"] == "课程报告"
        assert result["answer"] == clean.text
        assert result["used_chunks"][0]["proof"]["tx_id"] == "register-tx"
        assert result["used_chunks"][0]["verified"] is True
        assert result["blocked_chunks"][0]["reason"] == "NOT_APPROVED"

        audit = readback.json()
        assert audit["data_source"] == runtime_mode
        assert audit["total"] == 1
        assert audit["items"][0]["tx_id"] == result["blocked_chunks"][0]["alert_tx_id"]
        assert audit["items"][0]["detected_by_org"] == "org2"

        comparison = client.post("/api/v1/rag/compare", json={"query": "课程报告"})
        assert comparison.status_code == 200
        assert [mode["mode"] for mode in comparison.json()["results"]] == [
            "traditional",
            "basic_blockchain",
            "trusted",
        ]
        assert comparison.json()["results"][-1]["blocked_chunks"][0]["alert_tx_id"] == "audit-tx"
        components = client.get("/api/v1/health").json()["components"]
        assert components["qdrant"]["status"] == "ok"
        assert components["fabric_gateway"]["status"] == (
            "mock" if runtime_mode == "mock" else "ok"
        )
