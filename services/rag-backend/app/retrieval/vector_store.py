"""使用统一接口读写远程或进程内 Qdrant。"""

from __future__ import annotations

from asyncio import Lock
from collections.abc import Sequence
from dataclasses import asdict, dataclass, replace
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from qdrant_client import AsyncQdrantClient, models
from qdrant_client.http.exceptions import ApiException, UnexpectedResponse

from app.api.errors import DependencyUnavailableError
from app.attack.chunk_store import Chunk
from app.config import Settings
from app.crypto.hashing import format_chunk_id, hash_text
from app.retrieval.embeddings import Embedder


@dataclass(frozen=True)
class SearchHit:
    chunk: Chunk
    score: float


def _point_id(chunk_id: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"fabric-trust-rag/chunks/{chunk_id}"))


def _decode(payload: dict[str, Any] | None) -> Chunk:
    try:
        chunk = Chunk(**(payload or {}))
        if chunk.chunk_id != format_chunk_id(chunk.doc_id, chunk.version, chunk.chunk_index):
            raise ValueError("切片 ID 与元数据不一致")
    except (TypeError, ValueError) as exc:
        raise DependencyUnavailableError("切片存储返回了无效数据", component="qdrant") from exc
    return chunk


class VectorStore:
    def __init__(
        self,
        client: AsyncQdrantClient,
        embedder: Embedder,
        *,
        collection: str,
        create_metadata_indexes: bool = False,
    ) -> None:
        self._client = client
        self._embedder = embedder
        self._collection = collection
        self._initialization_lock = Lock()
        self._initialized = False
        self._create_metadata_indexes = create_metadata_indexes

    @staticmethod
    def from_settings(settings: Settings, embedder: Embedder) -> VectorStore:
        if settings.qdrant_mode == "memory":
            return InMemoryVectorStore(embedder, collection=settings.qdrant_collection)
        client = AsyncQdrantClient(
            url=settings.qdrant_url, api_key=settings.qdrant_api_key, timeout=10
        )
        return VectorStore(
            client, embedder, collection=settings.qdrant_collection, create_metadata_indexes=True
        )

    async def close(self) -> None:
        await self._client.close()

    async def is_available(self) -> bool:
        try:
            await self._client.get_collections()
        except ApiException:
            return False
        return True

    async def _initialize(self, dimensions: int) -> None:
        if self._initialized:
            return
        async with self._initialization_lock:
            if self._initialized:
                return
            collection = self._collection
            if not await self._client.collection_exists(collection):
                try:
                    await self._client.create_collection(
                        collection,
                        vectors_config=models.VectorParams(
                            size=dimensions, distance=models.Distance.COSINE
                        ),
                    )
                except UnexpectedResponse as exc:
                    if exc.status_code not in {400, 409} or not (
                        await self._client.collection_exists(collection)
                    ):
                        raise
            # 进程内模式直接通过 payload 过滤，远程服务维护可复用的字段索引。
            if self._create_metadata_indexes:
                for field in ("doc_id", "domain", "doc_status"):
                    await self._client.create_payload_index(
                        collection, field, field_schema=models.PayloadSchemaType.KEYWORD, wait=True
                    )
            self._initialized = True

    async def upsert(self, chunks: Sequence[Chunk]) -> None:
        if not chunks:
            return
        for chunk in chunks:
            if chunk.chunk_id != format_chunk_id(chunk.doc_id, chunk.version, chunk.chunk_index):
                raise ValueError(f"切片 ID 与元数据不一致: {chunk.chunk_id}")
        vectors = await self._embedder.embed([chunk.text for chunk in chunks])
        if len(vectors) != len(chunks) or len({len(vector) for vector in vectors}) != 1:
            raise ValueError("切片与向量的数量或维度不一致")
        dimensions = len(vectors[0])
        if not dimensions:
            raise ValueError("切片向量不能为空")
        await self._initialize(dimensions)
        await self._client.upsert(
            self._collection,
            points=[
                models.PointStruct(
                    id=_point_id(chunk.chunk_id),
                    vector=vector,
                    payload=asdict(replace(chunk, text_hash=hash_text(chunk.text))),
                )
                for chunk, vector in zip(chunks, vectors, strict=True)
            ],
            wait=True,
        )

    async def search(self, question: str, *, limit: int) -> list[SearchHit]:
        if limit < 1:
            raise ValueError("检索条数必须大于零")
        try:
            if not await self._client.collection_exists(self._collection):
                return []
            (vector,) = await self._embedder.embed([question])
            response = await self._client.query_points(
                self._collection, query=vector, limit=limit, with_payload=True
            )
        except ApiException as exc:
            raise DependencyUnavailableError("Qdrant 检索不可用", component="qdrant") from exc
        return [SearchHit(_decode(point.payload), point.score) for point in response.points]

    async def get_chunk(self, chunk_id: str) -> Chunk | None:
        if not await self._client.collection_exists(self._collection):
            return None
        points = await self._client.retrieve(
            self._collection, ids=[_point_id(chunk_id)], with_payload=True
        )
        return _decode(points[0].payload) if points else None

    async def list_chunks(self, *, doc_id: str | None = None) -> list[Chunk]:
        if not await self._client.collection_exists(self._collection):
            return []
        doc_filter = None
        if doc_id is not None:
            doc_filter = models.Filter(
                must=[models.FieldCondition(key="doc_id", match=models.MatchValue(value=doc_id))]
            )
        chunks: list[Chunk] = []
        offset = None
        while True:
            page, offset = await self._client.scroll(
                self._collection, scroll_filter=doc_filter, offset=offset, with_payload=True
            )
            chunks.extend(_decode(point.payload) for point in page)
            if offset is None:
                return sorted(chunks, key=lambda chunk: chunk.chunk_id)

    async def delete_chunk(self, chunk_id: str) -> None:
        if await self._client.collection_exists(self._collection):
            await self._client.delete(
                self._collection, points_selector=[_point_id(chunk_id)], wait=True
            )


class InMemoryVectorStore(VectorStore):
    """为隔离的演示数据和测试实现 ChunkStore 协议。"""

    def __init__(self, embedder: Embedder, *, collection: str) -> None:
        super().__init__(AsyncQdrantClient(location=":memory:"), embedder, collection=collection)
        self._write_lock = Lock()

    async def insert_chunk(self, chunk: Chunk) -> None:
        async with self._write_lock:
            if await self.get_chunk(chunk.chunk_id) is not None:
                raise ValueError(f"切片已存在: {chunk.chunk_id}")
            await super().upsert([chunk])

    async def overwrite_text(self, chunk_id: str, text: str) -> Chunk:
        async with self._write_lock:
            chunk = await self.get_chunk(chunk_id)
            if chunk is None:
                raise KeyError(chunk_id)
            updated = replace(chunk, text=text, text_hash=hash_text(text))
            await super().upsert([updated])
            return updated

    async def upsert(self, chunks: Sequence[Chunk]) -> None:
        async with self._write_lock:
            await super().upsert(chunks)

    async def delete_chunk(self, chunk_id: str) -> None:
        async with self._write_lock:
            await super().delete_chunk(chunk_id)
