"""验证离线向量检索和兼容模型 HTTP 客户端。"""

import asyncio
import json
from dataclasses import replace

import httpx
import pytest

from app.api.errors import DependencyUnavailableError
from app.attack.chunk_store import Chunk, ChunkStore
from app.config import Settings
from app.crypto.hashing import hash_text
from app.main import create_app
from app.retrieval.embeddings import MOCK_DIMENSIONS, MockEmbedder, build_embedder
from app.retrieval.llm_client import build_answer_generator
from app.retrieval.vector_store import InMemoryVectorStore, VectorStore


def test_qdrant_memory_supports_search_update_filter_and_delete() -> None:
    async def run() -> None:
        embedder = MockEmbedder()
        store = VectorStore.from_settings(Settings(_env_file=None), embedder)
        first = Chunk.build(doc_id="course", version=1, chunk_index=0, text="课程报告的提交日期")
        second = Chunk.build(doc_id="library", version=1, chunk_index=0, text="图书馆预约指南")
        try:
            assert await store.search("课程报告", limit=2) == []
            await store.upsert([second, first])
            hits = await store.search("课程报告提交日期", limit=2)
            assert [hit.chunk for hit in hits] == [first, second]
            assert await store.list_chunks(doc_id="course") == [first]

            changed = replace(first, text="更新后的课程报告提交日期")
            await store.upsert([changed])
            assert await store.get_chunk(first.chunk_id) == replace(
                changed, text_hash=hash_text(changed.text)
            )
            await store.upsert([first])
            assert await store.get_chunk(first.chunk_id) == first

            await store.delete_chunk(first.chunk_id)
            assert await store.get_chunk(first.chunk_id) is None
            assert await store.list_chunks() == [second]
        finally:
            await store.close()

    asyncio.run(run())


def test_mock_embedding_stable_for_normalized_chinese_and_english() -> None:
    async def run() -> None:
        embedder = MockEmbedder()
        vectors = await embedder.embed([" Fabric\r\n课程 ", "fabric\n课程", "图书馆"])
        assert len(vectors[0]) == MOCK_DIMENSIONS
        assert vectors[0] == vectors[1] != vectors[2]
        assert sum(vectors[0]) > 0

    asyncio.run(run())


def test_openai_clients_support_distinct_endpoints_and_batch_order() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        if request.url.path == "/v1/embeddings":
            assert request.url.host == "embedding.test"
            assert request.headers.get("authorization") is None
            assert payload == {"model": "embedding-model", "input": ["课程", "图书馆"]}
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"index": 1, "embedding": [0, 1]},
                        {"index": 0, "embedding": [1, 0]},
                    ]
                },
            )
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer test-only"
        assert payload["model"] == "chat-model"
        assert json.loads(payload["messages"][1]["content"]) == {
            "question": "问什么？",
            "context": ["课程资料"],
        }
        return httpx.Response(200, json={"choices": [{"message": {"content": "课程答案"}}]})

    async def run() -> None:
        settings = Settings(
            _env_file=None,
            embedding_provider="local",
            embedding_api_base="http://embedding.test/v1",
            embedding_model="embedding-model",
            llm_provider="qwen",
            llm_api_base="https://chat.test/v1",
            llm_api_key="test-only",
            llm_model="chat-model",
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            embedder = build_embedder(settings, client)
            assert await embedder.embed(["课程", "图书馆"]) == [[1.0, 0.0], [0.0, 1.0]]
            generator = build_answer_generator(settings, client)
            assert await generator.generate("问什么？", ["课程资料"]) == "课程答案"

    asyncio.run(run())


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503),
        httpx.Response(200, json={"data": [{"index": 1, "embedding": [1]}]}),
    ],
)
def test_embedding_reports_invalid_response(response: httpx.Response) -> None:
    async def run() -> None:
        settings = Settings(_env_file=None, embedding_provider="openai")
        transport = httpx.MockTransport(lambda _: response)
        async with httpx.AsyncClient(transport=transport) as client:
            with pytest.raises(DependencyUnavailableError, match="向量服务|模型服务"):
                await build_embedder(settings, client).embed(["课程"])

    asyncio.run(run())


def test_isolated_qdrant_store_matches_chunk_store_contract() -> None:
    async def run() -> None:
        backend = InMemoryVectorStore(MockEmbedder(), collection="isolated-course")
        store: ChunkStore = backend
        first = Chunk.build(doc_id="course", version=1, chunk_index=0, text="课程报告通知")
        second = Chunk.build(doc_id="library", version=1, chunk_index=0, text="图书馆目录")
        try:
            inserts = await asyncio.gather(
                store.insert_chunk(first), store.insert_chunk(first), return_exceptions=True
            )
            assert sum(outcome is None for outcome in inserts) == 1
            assert sum(isinstance(outcome, ValueError) for outcome in inserts) == 1
            await store.insert_chunk(second)
            assert await store.list_chunks(doc_id="course") == [first]

            changed = await store.overwrite_text(first.chunk_id, "最新课程报告通知")
            assert changed.chunk_id == first.chunk_id
            assert changed.text_hash == hash_text("最新课程报告通知")
            assert await store.get_chunk(first.chunk_id) == changed
            assert (await backend.search(changed.text, limit=1))[0].chunk == changed

            restored = await store.overwrite_text(first.chunk_id, first.text)
            assert restored == first

            mock_app = create_app(Settings(_env_file=None), attack_store=store)
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=mock_app), base_url="http://demo.test"
            ) as client:
                status = await client.get("/api/v1/attacks/status")
                assert status.status_code == 200
                assert status.json()["total_chunk_count"] == 2
                assert status.json()["data_source"] == "mock"

            await store.delete_chunk(first.chunk_id)
            await store.delete_chunk(first.chunk_id)
            assert await store.get_chunk(first.chunk_id) is None
            with pytest.raises(KeyError):
                await store.overwrite_text(first.chunk_id, "不存在的文档通知")
        finally:
            await backend.close()

    asyncio.run(run())


def test_local_embedding_requires_an_explicit_endpoint() -> None:
    async def run() -> None:
        settings = Settings(_env_file=None, embedding_provider="local")
        async with httpx.AsyncClient() as client:
            with pytest.raises(ValueError, match="EMBEDDING_API_BASE"):
                build_embedder(settings, client)

    asyncio.run(run())
