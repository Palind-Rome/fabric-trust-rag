"""Unit tests for deterministic chunking, SHA-256 hashing, and Merkle trees."""

from __future__ import annotations

import hashlib

import pytest

from app.crypto.hashing import (
    format_chunk_id,
    hash_chunks,
    hash_text,
    normalize_text,
    sha256_hex,
)
from app.crypto.merkle import (
    MerkleProofStep,
    build_merkle_tree,
    compute_merkle_root,
    get_proof,
    verify_proof,
)
from app.ingestion.chunker import ChunkingConfig, chunk_document


class TestNormalizationAndHashing:
    def test_normalize_text_nfc_and_newlines(self) -> None:
        # "e\u0301" (NFD) vs "\u00e9" (NFC)
        nfd = "  Cafe\u0301\r\nLine 2\rLine 3  "
        nfc = "Café\nLine 2\nLine 3"
        assert normalize_text(nfd) == nfc
        assert hash_text(nfd) == hash_text(nfc)

    def test_normalize_rejects_non_str(self) -> None:
        with pytest.raises(TypeError):
            normalize_text(b"bytes")  # type: ignore[arg-type]

    def test_sha256_hex_str_and_bytes(self) -> None:
        expected = hashlib.sha256(b"hello").hexdigest()
        assert sha256_hex("hello") == expected
        assert sha256_hex(b"hello") == expected

    def test_hash_chunks_normalizes_each_item(self) -> None:
        digests = hash_chunks([" a\r\nb ", "a\nb"])
        assert len(digests) == 2
        assert digests[0] == digests[1]

    def test_format_chunk_id_valid_and_invalid(self) -> None:
        assert format_chunk_id("med-guideline-001", 1, 0) == "med-guideline-001#v1#0"
        assert format_chunk_id(" doc-2 ", 3, 12) == "doc-2#v3#12"

        with pytest.raises(ValueError):
            format_chunk_id("   ", 1, 0)
        with pytest.raises(ValueError):
            format_chunk_id("doc", 0, 0)
        with pytest.raises(ValueError):
            format_chunk_id("doc", 1, -1)
        with pytest.raises(ValueError):
            format_chunk_id("doc", True, 0)  # type: ignore[arg-type]


class TestMerkleTree:
    @staticmethod
    def _leaves(count: int) -> list[str]:
        return [sha256_hex(f"leaf-{i}") for i in range(count)]

    def test_empty_leaves_rejected(self) -> None:
        with pytest.raises(ValueError):
            build_merkle_tree([])

    def test_invalid_leaf_hash_rejected(self) -> None:
        with pytest.raises(ValueError):
            build_merkle_tree(["not-a-hex-hash"])

    def test_single_leaf_tree(self) -> None:
        leaf = sha256_hex("only-leaf")
        tree = build_merkle_tree([leaf])
        assert tree.root == leaf
        proof = get_proof(tree, 0)
        assert proof == []
        assert verify_proof(leaf, proof, tree.root) is True

    @pytest.mark.parametrize("count", [2, 3, 4, 5, 7, 8])
    def test_proof_generation_and_verification_all_leaves(self, count: int) -> None:
        leaves = self._leaves(count)
        tree = build_merkle_tree(leaves)
        assert tree.root == compute_merkle_root(leaves)

        for idx, leaf in enumerate(leaves):
            proof = get_proof(tree, idx)
            assert verify_proof(leaf, proof, tree.root) is True
            # Also verify serialized dict proof compatibility
            dict_proof = [step.to_dict() for step in proof]
            assert verify_proof(leaf, dict_proof, tree.root) is True

    def test_odd_leaf_duplicates_last_node(self) -> None:
        leaves = self._leaves(3)
        tree = build_merkle_tree(leaves)
        h01 = hashlib.sha256(bytes.fromhex(leaves[0]) + bytes.fromhex(leaves[1])).hexdigest()
        h22 = hashlib.sha256(bytes.fromhex(leaves[2]) + bytes.fromhex(leaves[2])).hexdigest()
        expected_root = hashlib.sha256(bytes.fromhex(h01) + bytes.fromhex(h22)).hexdigest()
        assert tree.root == expected_root

    def test_tampered_leaf_or_proof_or_root_fails(self) -> None:
        leaves = self._leaves(4)
        tree = build_merkle_tree(leaves)
        proof = get_proof(tree, 1)

        tampered_leaf = sha256_hex("tampered")
        assert verify_proof(tampered_leaf, proof, tree.root) is False

        tampered_root = sha256_hex("wrong-root")
        assert verify_proof(leaves[1], proof, tampered_root) is False

        tampered_proof = [
            MerkleProofStep(position=proof[0].position, hash=sha256_hex("bad-sibling")),
            *proof[1:],
        ]
        assert verify_proof(leaves[1], tampered_proof, tree.root) is False

        assert verify_proof("bad-hex", proof, tree.root) is False
        assert verify_proof(leaves[1], [{"position": "up", "hash": leaves[0]}], tree.root) is False

    def test_get_proof_out_of_range(self) -> None:
        tree = build_merkle_tree(self._leaves(2))
        with pytest.raises(IndexError):
            get_proof(tree, -1)
        with pytest.raises(IndexError):
            get_proof(tree, 2)


class TestDeterministicChunker:
    def test_config_validation(self) -> None:
        with pytest.raises(ValueError):
            ChunkingConfig(chunk_size=0, chunk_overlap=0)
        with pytest.raises(ValueError):
            ChunkingConfig(chunk_size=100, chunk_overlap=-1)
        with pytest.raises(ValueError):
            ChunkingConfig(chunk_size=100, chunk_overlap=100)

    def test_text_chunking_determinism_and_crlf_equivalence(self) -> None:
        doc_lf = "Paragraph one.\n\nParagraph two with more words.\n\nParagraph three."
        doc_crlf = doc_lf.replace("\n", "\r\n")
        cfg = ChunkingConfig(chunk_size=35, chunk_overlap=10)

        chunks_a = chunk_document(doc_lf, "text", config=cfg)
        chunks_b = chunk_document(doc_crlf, "txt", config=cfg)

        assert len(chunks_a) >= 2
        assert [c.text for c in chunks_a] == [c.text for c in chunks_b]
        assert [c.text_hash for c in chunks_a] == [c.text_hash for c in chunks_b]
        assert [c.chunk_index for c in chunks_a] == list(range(len(chunks_a)))

    def test_markdown_preserves_sections(self) -> None:
        md = "# Intro\n\nWelcome text.\n\n## Details\n\nDetailed paragraph here."
        chunks = chunk_document(
            md, "markdown", config=ChunkingConfig(chunk_size=40, chunk_overlap=5)
        )
        sections = [c.section for c in chunks]
        assert "Intro" in sections
        assert "Details" in sections
        assert all(c.metadata == {"format": "markdown"} for c in chunks)

    def test_json_key_order_independent_determinism(self) -> None:
        json_a = '{"b": 2, "a": {"y": "hello", "x": "world"}}'
        json_b = '{"a": {"x": "world", "y": "hello"}, "b": 2}'
        config = ChunkingConfig(chunk_size=40, chunk_overlap=10)
        chunks_a = chunk_document(json_a, "json", config=config)
        chunks_b = chunk_document(json_b, "json", config=config)
        assert [c.text for c in chunks_a] == [c.text for c in chunks_b]
        assert [c.text_hash for c in chunks_a] == [c.text_hash for c in chunks_b]

    def test_empty_or_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            chunk_document("   \n\t ", "text")
        with pytest.raises(ValueError):
            chunk_document("{invalid json", "json")
        with pytest.raises(ValueError):
            chunk_document("hello", "pdf")

    def test_end_to_end_chunk_hash_and_merkle_proof(self) -> None:
        content = "Alpha section.\n\nBeta section.\n\nGamma section."
        chunks = chunk_document(
            content, "text", config=ChunkingConfig(chunk_size=20, chunk_overlap=5)
        )
        tree = build_merkle_tree([c.text_hash for c in chunks])
        for chunk in chunks:
            chunk_id = format_chunk_id("doc-001", 1, chunk.chunk_index)
            assert chunk_id.startswith("doc-001#v1#")
            proof = get_proof(tree, chunk.chunk_index)
            assert verify_proof(chunk.text_hash, proof, tree.root) is True
