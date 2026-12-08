"""Deterministic text normalization, SHA-256 hashing, and chunk ID helpers."""

from __future__ import annotations

import hashlib
import unicodedata
from collections.abc import Sequence


def normalize_text(text: str) -> str:
    """Normalize text for deterministic hashing and chunking.

    Applies Unicode NFC normalization, converts CRLF/CR line endings to LF,
    and strips leading/trailing whitespace.
    """
    if not isinstance(text, str):
        raise TypeError("text must be a str")
    normalized = unicodedata.normalize("NFC", text)
    normalized = normalized.replace("\r\n", "\n").replace("\r", "\n")
    return normalized.strip()


def sha256_hex(data: str | bytes) -> str:
    """Compute lowercase hexadecimal SHA-256 digest for string or bytes."""
    if isinstance(data, str):
        raw = data.encode("utf-8")
    elif isinstance(data, bytes):
        raw = data
    else:
        raise TypeError("data must be str or bytes")
    return hashlib.sha256(raw).hexdigest()


def hash_text(text: str) -> str:
    """Normalize text and return its lowercase SHA-256 hex digest."""
    return sha256_hex(normalize_text(text))


def hash_chunks(chunks: Sequence[str]) -> list[str]:
    """Compute normalized SHA-256 hex digests for a sequence of chunk texts."""
    return [hash_text(chunk) for chunk in chunks]


def format_chunk_id(doc_id: str, version: int, chunk_index: int) -> str:
    """Format canonical chunk identifier: ``{doc_id}#v{version}#{chunk_index}``."""
    if not isinstance(doc_id, str):
        raise TypeError("doc_id must be a str")
    clean_doc_id = doc_id.strip()
    if not clean_doc_id or "\n" in clean_doc_id or "\r" in clean_doc_id:
        raise ValueError("doc_id must be a non-empty single-line string")
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise ValueError("version must be an integer >= 1")
    if isinstance(chunk_index, bool) or not isinstance(chunk_index, int) or chunk_index < 0:
        raise ValueError("chunk_index must be an integer >= 0")
    return f"{clean_doc_id}#v{version}#{chunk_index}"
