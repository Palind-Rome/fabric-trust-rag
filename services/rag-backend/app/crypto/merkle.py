"""Binary SHA-256 Merkle tree construction, proof generation, and verification."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

_HEX_DIGITS = frozenset("0123456789abcdefABCDEF")


def _validate_sha256_hex(value: Any, label: str = "hash") -> str:
    if not isinstance(value, str):
        raise TypeError(f"{label} must be a 64-character hex string")
    if len(value) != 64 or any(ch not in _HEX_DIGITS for ch in value):
        raise ValueError(f"{label} must be a valid 64-character SHA-256 hex string")
    return value.lower()


def _hash_pair(left_hex: str, right_hex: str) -> str:
    combined = bytes.fromhex(left_hex) + bytes.fromhex(right_hex)
    return hashlib.sha256(combined).hexdigest()


@dataclass(frozen=True)
class MerkleProofStep:
    """Single sibling step in a binary Merkle inclusion proof."""

    position: Literal["left", "right"]
    hash: str

    def __post_init__(self) -> None:
        if self.position not in ("left", "right"):
            raise ValueError("position must be 'left' or 'right'")
        normalized = _validate_sha256_hex(self.hash, label="proof step hash")
        object.__setattr__(self, "hash", normalized)

    def to_dict(self) -> dict[str, str]:
        """Serialize proof step to a JSON-compatible dictionary."""
        return {"position": self.position, "hash": self.hash}

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> MerkleProofStep:
        """Deserialize proof step from a mapping."""
        if not isinstance(data, Mapping):
            raise TypeError("proof step mapping expected")
        position = data.get("position")
        digest = data.get("hash")
        if position not in ("left", "right"):
            raise ValueError("position must be 'left' or 'right'")
        return cls(position=position, hash=_validate_sha256_hex(digest, label="proof step hash"))


@dataclass(frozen=True)
class MerkleTree:
    """Immutable binary Merkle tree with all levels from leaves to root."""

    leaves: tuple[str, ...]
    levels: tuple[tuple[str, ...], ...]
    root: str


def build_merkle_tree(leaf_hashes: Sequence[str]) -> MerkleTree:
    """Build a binary SHA-256 Merkle tree from leaf SHA-256 hex digests.

    When a level has an odd number of nodes (greater than 1), the last node
    is duplicated to form pairs. For a single leaf, the root equals that leaf.
    """
    if not leaf_hashes:
        raise ValueError("leaf_hashes must not be empty")

    current = tuple(_validate_sha256_hex(item, label="leaf hash") for item in leaf_hashes)
    levels: list[tuple[str, ...]] = [current]

    while len(current) > 1:
        working = list(current)
        if len(working) % 2 == 1:
            working.append(working[-1])
        next_level = tuple(
            _hash_pair(working[idx], working[idx + 1])
            for idx in range(0, len(working), 2)
        )
        levels.append(next_level)
        current = next_level

    return MerkleTree(
        leaves=levels[0],
        levels=tuple(levels),
        root=current[0],
    )


def compute_merkle_root(leaf_hashes: Sequence[str]) -> str:
    """Compute the binary Merkle root for a non-empty sequence of SHA-256 hex digests."""
    return build_merkle_tree(leaf_hashes).root


def get_proof(tree: MerkleTree, index: int) -> list[MerkleProofStep]:
    """Return the Merkle inclusion proof for the leaf at ``index``."""
    if isinstance(index, bool) or not isinstance(index, int):
        raise TypeError("index must be an integer")
    if index < 0 or index >= len(tree.leaves):
        raise IndexError(f"leaf index {index} out of range for {len(tree.leaves)} leaves")

    if len(tree.leaves) == 1:
        return []

    proof: list[MerkleProofStep] = []
    idx = index
    for level in tree.levels[:-1]:
        working = list(level)
        if len(working) % 2 == 1:
            working.append(working[-1])
        if idx % 2 == 1:
            proof.append(MerkleProofStep(position="left", hash=working[idx - 1]))
        else:
            proof.append(MerkleProofStep(position="right", hash=working[idx + 1]))
        idx //= 2

    return proof


def verify_proof(
    leaf_hash: str,
    proof: Sequence[MerkleProofStep | Mapping[str, str]],
    expected_root: str,
) -> bool:
    """Verify a Merkle inclusion proof against ``expected_root``.

    Returns ``False`` on any format error or hash mismatch.
    """
    try:
        current = _validate_sha256_hex(leaf_hash, label="leaf_hash")
        target = _validate_sha256_hex(expected_root, label="expected_root")
    except (TypeError, ValueError):
        return False

    for raw_step in proof:
        if isinstance(raw_step, MerkleProofStep):
            step = raw_step
        elif isinstance(raw_step, Mapping):
            try:
                step = MerkleProofStep.from_dict(raw_step)
            except (TypeError, ValueError):
                return False
        else:
            return False

        if step.position == "left":
            current = _hash_pair(step.hash, current)
        else:
            current = _hash_pair(current, step.hash)

    return current == target
