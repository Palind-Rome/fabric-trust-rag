"""Cryptographic hashing and Merkle tree verification utilities."""

from app.crypto.hashing import (
    format_chunk_id,
    hash_chunks,
    hash_text,
    normalize_text,
    sha256_hex,
)
from app.crypto.merkle import (
    MerkleProofStep,
    MerkleTree,
    build_merkle_tree,
    compute_merkle_root,
    get_proof,
    verify_proof,
)

__all__ = [
    "MerkleProofStep",
    "MerkleTree",
    "build_merkle_tree",
    "compute_merkle_root",
    "format_chunk_id",
    "get_proof",
    "hash_chunks",
    "hash_text",
    "normalize_text",
    "sha256_hex",
    "verify_proof",
]
