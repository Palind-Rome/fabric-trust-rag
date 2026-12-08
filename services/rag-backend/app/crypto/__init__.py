"""Cryptographic hashing, Merkle tree, and asymmetric signing utilities."""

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
from app.crypto.signing import (
    OrgKeyPair,
    OrgKeyRegistry,
    build_signing_payload,
    generate_keypair,
    load_private_key,
    load_public_key,
    normalize_org_id,
    sign_document,
    sign_payload,
    verify_document,
    verify_payload,
)

__all__ = [
    "MerkleProofStep",
    "MerkleTree",
    "OrgKeyPair",
    "OrgKeyRegistry",
    "build_merkle_tree",
    "build_signing_payload",
    "compute_merkle_root",
    "format_chunk_id",
    "generate_keypair",
    "get_proof",
    "hash_chunks",
    "hash_text",
    "load_private_key",
    "load_public_key",
    "normalize_org_id",
    "normalize_text",
    "sha256_hex",
    "sign_document",
    "sign_payload",
    "verify_document",
    "verify_payload",
    "verify_proof",
]
