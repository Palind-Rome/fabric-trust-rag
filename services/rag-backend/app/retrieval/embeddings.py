"""文本向量适配与可复现的离线向量。"""

import re
from collections.abc import Iterator
from typing import Protocol

import httpx
from pydantic import BaseModel, Field, FiniteFloat

from app.api.errors import DependencyUnavailableError
from app.config import Settings
from app.crypto.hashing import normalize_text, sha256_hex
from app.retrieval.openai_compat import PROVIDERS, OpenAIEndpoint

_CJK = re.compile(r"[\u3400-\u9fff]+")
_TOKENS = re.compile(r"[\u3400-\u9fff]+|[^\W\u3400-\u9fff]+")
MOCK_DIMENSIONS = 256


class Embedder(Protocol):
    async def embed(self, texts: list[str]) -> list[list[float]]: ...


def _features(text: str) -> Iterator[str]:
    for token in _TOKENS.findall(normalize_text(text).casefold()):
        if _CJK.fullmatch(token):
            yield from token
            yield from (token[index : index + 2] for index in range(len(token) - 1))
        else:
            yield token


class MockEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float]]:
        vectors = []
        for text in texts:
            vector = [0.0] * MOCK_DIMENSIONS
            for token in _features(text):
                digest = int(sha256_hex(token)[:8], 16)
                vector[digest % MOCK_DIMENSIONS] += 1.0
            vectors.append(vector)
        return vectors


class EmbeddingRow(BaseModel):
    index: int = Field(ge=0)
    embedding: list[FiniteFloat] = Field(min_length=1)


class EmbeddingResponse(BaseModel):
    data: list[EmbeddingRow]


class ApiEmbedder:
    def __init__(self, endpoint: OpenAIEndpoint, model: str) -> None:
        self._endpoint = endpoint
        self._model = model

    async def embed(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        response = await self._endpoint.post(
            "embeddings", {"model": self._model, "input": texts}, EmbeddingResponse
        )
        rows = sorted(response.data, key=lambda row: row.index)
        if [row.index for row in rows] != list(range(len(texts))) or len(
            {len(row.embedding) for row in rows}
        ) != 1:
            raise DependencyUnavailableError("向量服务返回了无效的批次", component="embedding")
        return [row.embedding for row in rows]


def build_embedder(settings: Settings, client: httpx.AsyncClient) -> Embedder:
    if settings.embedding_provider == "mock":
        return MockEmbedder()
    if settings.embedding_provider not in PROVIDERS:
        raise ValueError(f"不支持的 EMBEDDING_PROVIDER: {settings.embedding_provider}")
    if settings.embedding_provider == "local" and not settings.embedding_api_base:
        raise ValueError("EMBEDDING_PROVIDER=local 时必须显式设置 EMBEDDING_API_BASE")
    base_url = settings.embedding_api_base or settings.llm_api_base
    api_key = settings.embedding_api_key
    if not api_key and base_url == settings.llm_api_base:
        api_key = settings.llm_api_key
    return ApiEmbedder(
        OpenAIEndpoint(
            client,
            base_url=base_url,
            api_key=api_key,
            component="embedding",
        ),
        settings.embedding_model,
    )
