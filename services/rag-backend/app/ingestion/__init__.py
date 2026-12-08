"""Document ingestion and deterministic chunking utilities."""

from app.ingestion.chunker import (
    ChunkingConfig,
    DocumentChunk,
    chunk_document,
)

__all__ = [
    "ChunkingConfig",
    "DocumentChunk",
    "chunk_document",
]
