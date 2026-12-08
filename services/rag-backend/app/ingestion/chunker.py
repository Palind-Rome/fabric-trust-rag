"""Deterministic document chunking for text, Markdown, and JSON documents."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

from app.crypto.hashing import hash_text, normalize_text

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_FORMAT_ALIASES = {
    "text": "text",
    "txt": "text",
    "markdown": "markdown",
    "md": "markdown",
    "json": "json",
}


@dataclass(frozen=True)
class ChunkingConfig:
    """Configuration for deterministic sliding-window chunking."""

    chunk_size: int = 500
    chunk_overlap: int = 80

    def __post_init__(self) -> None:
        if not isinstance(self.chunk_size, int):
            raise TypeError("chunk_size must be an integer > 0")
        if not isinstance(self.chunk_overlap, int):
            raise TypeError("chunk_overlap must be an integer >= 0")
        if isinstance(self.chunk_size, bool) or isinstance(self.chunk_overlap, bool):
            raise TypeError("chunk_size and chunk_overlap must not be booleans")
        if self.chunk_size <= 0:
            raise ValueError("chunk_size must be > 0")
        if self.chunk_overlap < 0 or self.chunk_overlap >= self.chunk_size:
            raise ValueError("chunk_overlap must satisfy 0 <= chunk_overlap < chunk_size")


@dataclass(frozen=True)
class DocumentChunk:
    """Single deterministic chunk produced from a normalized document."""

    chunk_index: int
    text: str
    text_hash: str
    char_start: int
    char_end: int
    section: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


def _split_sliding_window(
    text: str,
    base_offset: int,
    config: ChunkingConfig,
) -> list[tuple[str, int, int]]:
    """Split a single text block using fixed size and overlap."""
    if len(text) <= config.chunk_size:
        stripped = text.strip()
        if not stripped:
            return []
        lead_ws = len(text) - len(text.lstrip())
        trail_ws = len(text) - len(text.rstrip())
        return [(stripped, base_offset + lead_ws, base_offset + len(text) - trail_ws)]

    step = config.chunk_size - config.chunk_overlap
    windows: list[tuple[str, int, int]] = []
    start = 0
    text_len = len(text)

    while start < text_len:
        end = min(start + config.chunk_size, text_len)
        slice_raw = text[start:end]
        stripped = slice_raw.strip()
        if stripped:
            lead_ws = len(slice_raw) - len(slice_raw.lstrip())
            trail_ws = len(slice_raw) - len(slice_raw.rstrip())
            windows.append(
                (stripped, base_offset + start + lead_ws, base_offset + end - trail_ws)
            )
        if end == text_len:
            break
        start += step

    return windows


def _pack_paragraphs(
    block: str,
    base_offset: int,
    config: ChunkingConfig,
) -> list[tuple[str, int, int]]:
    """Pack paragraphs deterministically up to ``chunk_size`` with overlap."""
    results: list[tuple[str, int, int]] = []
    paragraphs: list[tuple[str, int, int]] = []
    for match in re.finditer(r"(?:[^\n]|\n(?!\n))+", block):
        raw_para = match.group(0)
        stripped = raw_para.strip()
        if not stripped:
            continue
        lead_ws = len(raw_para) - len(raw_para.lstrip())
        trail_ws = len(raw_para) - len(raw_para.rstrip())
        p_start = base_offset + match.start() + lead_ws
        p_end = base_offset + match.end() - trail_ws
        paragraphs.append((stripped, p_start, p_end))

    if not paragraphs:
        return []

    current_parts: list[str] = []
    current_start = paragraphs[0][1]
    current_end = paragraphs[0][2]

    def flush_current() -> None:
        nonlocal current_parts
        if current_parts:
            joined = "\n\n".join(current_parts)
            results.append((joined, current_start, current_end))
            current_parts = []

    for para_text, p_start, p_end in paragraphs:
        if len(para_text) > config.chunk_size:
            flush_current()
            results.extend(_split_sliding_window(para_text, p_start, config))
            current_start = p_end
            current_end = p_end
            continue

        candidate_len = (
            len(para_text)
            if not current_parts
            else sum(len(p) for p in current_parts) + 2 * len(current_parts) + len(para_text)
        )
        if candidate_len <= config.chunk_size:
            if not current_parts:
                current_start = p_start
            current_parts.append(para_text)
            current_end = p_end
        else:
            flush_current()
            current_parts = [para_text]
            current_start = p_start
            current_end = p_end

    flush_current()
    return results


def _extract_markdown_sections(normalized: str) -> list[tuple[str | None, str, int]]:
    """Split normalized Markdown into ``(section, block_text, start_offset)`` tuples."""
    lines = normalized.splitlines(keepends=True)
    sections: list[tuple[str | None, str, int]] = []
    current_section: str | None = None
    buf: list[str] = []
    buf_start = 0
    offset = 0

    for line in lines:
        heading_match = _HEADING_RE.match(line.rstrip("\n"))
        if heading_match:
            block_raw = "".join(buf)
            if block_raw.strip():
                sections.append((current_section, block_raw, buf_start))
            current_section = heading_match.group(2).strip()
            buf = [line]
            buf_start = offset
        else:
            if not buf:
                buf_start = offset
            buf.append(line)
        offset += len(line)

    if buf:
        block_raw = "".join(buf)
        if block_raw.strip():
            sections.append((current_section, block_raw, buf_start))

    return sections


def _canonicalize_json(content: str) -> str:
    """Parse JSON and serialize deterministically with sorted keys."""
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError as exc:
        raise ValueError(f"invalid JSON document: {exc}") from exc

    canonical = json.dumps(parsed, ensure_ascii=False, sort_keys=True, indent=2)
    return normalize_text(canonical)


def chunk_document(
    content: str,
    fmt: str = "text",
    *,
    config: ChunkingConfig | None = None,
) -> list[DocumentChunk]:
    """Deterministically split a document into normalized, hashed chunks.

    Supported formats: ``text`` (or ``txt``), ``markdown`` (or ``md``), ``json``.
    """
    if not isinstance(content, str):
        raise TypeError("content must be a str")
    if not isinstance(fmt, str):
        raise TypeError("fmt must be a str")

    canonical_fmt = _FORMAT_ALIASES.get(fmt.strip().lower())
    if canonical_fmt is None:
        raise ValueError(f"unsupported document format: {fmt!r}")

    cfg = config if config is not None else ChunkingConfig()

    if canonical_fmt == "json":
        canonical_text = _canonicalize_json(content)
        spans = [
            (None, chunk_text, start, end)
            for chunk_text, start, end in _split_sliding_window(canonical_text, 0, cfg)
        ]
    elif canonical_fmt == "markdown":
        canonical_text = normalize_text(content)
        if not canonical_text:
            raise ValueError("document content must not be empty")
        spans = []
        for section, block_text, block_offset in _extract_markdown_sections(canonical_text):
            for chunk_text, start, end in _pack_paragraphs(block_text, block_offset, cfg):
                spans.append((section, chunk_text, start, end))
    else:
        canonical_text = normalize_text(content)
        if not canonical_text:
            raise ValueError("document content must not be empty")
        spans = [
            (None, chunk_text, start, end)
            for chunk_text, start, end in _pack_paragraphs(canonical_text, 0, cfg)
        ]

    if not spans:
        raise ValueError("document produced no non-empty chunks")

    chunks: list[DocumentChunk] = []
    for idx, (section, chunk_text, char_start, char_end) in enumerate(spans):
        normalized_chunk = normalize_text(chunk_text)
        chunks.append(
            DocumentChunk(
                chunk_index=idx,
                text=normalized_chunk,
                text_hash=hash_text(normalized_chunk),
                char_start=char_start,
                char_end=char_end,
                section=section,
                metadata={"format": canonical_fmt},
            )
        )
    return chunks
