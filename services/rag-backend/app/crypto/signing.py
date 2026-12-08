"""Asymmetric digital signature (Ed25519 / ECDSA P-256) and org key registry."""

from __future__ import annotations

import base64
import binascii
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519

from app.crypto.merkle import _validate_sha256_hex

Algorithm = Literal["ed25519", "ecdsa-p256"]

PrivateKeyType = ed25519.Ed25519PrivateKey | ec.EllipticCurvePrivateKey
PublicKeyType = ed25519.Ed25519PublicKey | ec.EllipticCurvePublicKey

_ORG_ALIASES = {
    "org1": "org1",
    "org1msp": "org1",
    "org2": "org2",
    "org2msp": "org2",
    "org3": "org3",
    "org3msp": "org3",
}


def normalize_org_id(org_id: str) -> str:
    """Normalize organization / MSP identifier to canonical form (e.g. Org1MSP -> org1)."""
    if not isinstance(org_id, str):
        raise TypeError("org_id must be a str")
    cleaned = org_id.strip()
    if not cleaned or "\n" in cleaned or "\r" in cleaned:
        raise ValueError("org_id must be a non-empty single-line string")
    return _ORG_ALIASES.get(cleaned.lower(), cleaned)


def build_signing_payload(doc_id: str, version: int, merkle_root: str) -> bytes:
    """Build canonical UTF-8 payload ``{doc_id}:{version}:{merkle_root}``."""
    if not isinstance(doc_id, str):
        raise TypeError("doc_id must be a str")
    clean_doc_id = doc_id.strip()
    if not clean_doc_id or "\n" in clean_doc_id or "\r" in clean_doc_id:
        raise ValueError("doc_id must be a non-empty single-line string")
    if isinstance(version, bool) or not isinstance(version, int):
        raise TypeError("version must be an integer")
    if version < 1:
        raise ValueError("version must be >= 1")
    normalized_root = _validate_sha256_hex(merkle_root, label="merkle_root")
    return f"{clean_doc_id}:{version}:{normalized_root}".encode()


@dataclass(frozen=True)
class OrgKeyPair:
    """PEM-encoded asymmetric keypair bound to an organization."""

    org_id: str
    algorithm: Algorithm
    private_key_pem: bytes
    public_key_pem: bytes

    def save(self, directory: Path) -> tuple[Path, Path]:
        """Persist private key (0600) and public key (0644) to ``directory``."""
        target_dir = Path(directory)
        target_dir.mkdir(parents=True, exist_ok=True)
        canonical_org = normalize_org_id(self.org_id)
        private_path = target_dir / f"{canonical_org}.key.pem"
        public_path = target_dir / f"{canonical_org}.pub.pem"

        private_path.write_bytes(self.private_key_pem)
        os.chmod(private_path, 0o600)
        public_path.write_bytes(self.public_key_pem)
        os.chmod(public_path, 0o644)
        return private_path, public_path


def generate_keypair(org_id: str, algorithm: Algorithm = "ed25519") -> OrgKeyPair:
    """Generate an Ed25519 or ECDSA P-256 keypair for ``org_id``."""
    canonical_org = normalize_org_id(org_id)
    if algorithm == "ed25519":
        private_key: PrivateKeyType = ed25519.Ed25519PrivateKey.generate()
    elif algorithm == "ecdsa-p256":
        private_key = ec.generate_private_key(ec.SECP256R1())
    else:
        raise ValueError(f"unsupported signing algorithm: {algorithm!r}")

    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_pem = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return OrgKeyPair(
        org_id=canonical_org,
        algorithm=algorithm,
        private_key_pem=private_pem,
        public_key_pem=public_pem,
    )


def load_private_key(source: Path | bytes) -> PrivateKeyType:
    """Load an Ed25519 or ECDSA private key from PEM bytes or file path."""
    raw = Path(source).read_bytes() if isinstance(source, (Path, str)) else source
    if not isinstance(raw, bytes):
        raise TypeError("source must be Path or PEM bytes")
    key = serialization.load_pem_private_key(raw, password=None)
    if not isinstance(key, (ed25519.Ed25519PrivateKey, ec.EllipticCurvePrivateKey)):
        raise TypeError("unsupported private key type; expected Ed25519 or ECDSA")
    return key


def load_public_key(source: Path | bytes) -> PublicKeyType:
    """Load an Ed25519 or ECDSA public key from PEM bytes or file path."""
    raw = Path(source).read_bytes() if isinstance(source, (Path, str)) else source
    if not isinstance(raw, bytes):
        raise TypeError("source must be Path or PEM bytes")
    key = serialization.load_pem_public_key(raw)
    if not isinstance(key, (ed25519.Ed25519PublicKey, ec.EllipticCurvePublicKey)):
        raise TypeError("unsupported public key type; expected Ed25519 or ECDSA")
    return key


def _coerce_private_key(key_or_source: Path | bytes | PrivateKeyType) -> PrivateKeyType:
    if isinstance(key_or_source, (ed25519.Ed25519PrivateKey, ec.EllipticCurvePrivateKey)):
        return key_or_source
    return load_private_key(key_or_source)


def _coerce_public_key(key_or_source: Path | bytes | PublicKeyType) -> PublicKeyType:
    if isinstance(key_or_source, (ed25519.Ed25519PublicKey, ec.EllipticCurvePublicKey)):
        return key_or_source
    return load_public_key(key_or_source)


def sign_payload(
    payload: bytes,
    private_key: Path | bytes | PrivateKeyType,
) -> str:
    """Sign raw bytes using Ed25519 or ECDSA P-256 (SHA-256) and return base64."""
    if not isinstance(payload, bytes):
        raise TypeError("payload must be bytes")
    key = _coerce_private_key(private_key)
    if isinstance(key, ed25519.Ed25519PrivateKey):
        signature = key.sign(payload)
    else:
        signature = key.sign(payload, ec.ECDSA(hashes.SHA256()))
    return base64.b64encode(signature).decode("ascii")


def verify_payload(
    payload: bytes,
    signature_b64: str,
    public_key: Path | bytes | PublicKeyType,
) -> bool:
    """Verify a base64 signature over ``payload``. Returns ``False`` on any failure."""
    if not isinstance(payload, bytes) or not isinstance(signature_b64, str):
        return False
    try:
        signature = base64.b64decode(signature_b64, validate=True)
        key = _coerce_public_key(public_key)
        if isinstance(key, ed25519.Ed25519PublicKey):
            key.verify(signature, payload)
        else:
            key.verify(signature, payload, ec.ECDSA(hashes.SHA256()))
    except (binascii.Error, InvalidSignature, TypeError, ValueError):
        return False
    return True


def sign_document(
    doc_id: str,
    version: int,
    merkle_root: str,
    private_key: Path | bytes | PrivateKeyType,
) -> str:
    """Sign canonical document attestation payload ``{doc_id}:{version}:{merkle_root}``."""
    payload = build_signing_payload(doc_id, version, merkle_root)
    return sign_payload(payload, private_key)


def verify_document(
    doc_id: str,
    version: int,
    merkle_root: str,
    signature_b64: str,
    public_key: Path | bytes | PublicKeyType,
) -> bool:
    """Verify base64 signature against canonical document attestation payload."""
    payload = build_signing_payload(doc_id, version, merkle_root)
    return verify_payload(payload, signature_b64, public_key)


class OrgKeyRegistry:
    """In-memory registry mapping normalized org IDs to public keys."""

    def __init__(self) -> None:
        self._keys: dict[str, PublicKeyType] = {}

    def register(self, org_id: str, public_key: Path | bytes | PublicKeyType) -> str:
        """Register (or update) an organization's public key and return canonical org ID."""
        canonical_org = normalize_org_id(org_id)
        self._keys[canonical_org] = _coerce_public_key(public_key)
        return canonical_org

    def has_org(self, org_id: str) -> bool:
        """Return whether a public key is registered for ``org_id``."""
        try:
            canonical_org = normalize_org_id(org_id)
        except (TypeError, ValueError):
            return False
        return canonical_org in self._keys

    def get_public_key(self, org_id: str) -> PublicKeyType:
        """Retrieve registered public key for ``org_id``, raising KeyError if missing."""
        canonical_org = normalize_org_id(org_id)
        if canonical_org not in self._keys:
            raise KeyError(f"no public key registered for org {org_id!r}")
        return self._keys[canonical_org]

    def verify_for_org(self, org_id: str, payload: bytes, signature_b64: str) -> bool:
        """Verify ``payload`` signature against ``org_id``'s registered public key."""
        try:
            key = self.get_public_key(org_id)
        except (KeyError, TypeError, ValueError):
            return False
        return verify_payload(payload, signature_b64, key)

    def verify_document_for_org(
        self,
        org_id: str,
        doc_id: str,
        version: int,
        merkle_root: str,
        signature_b64: str,
    ) -> bool:
        """Verify document signature against ``org_id``'s registered public key."""
        try:
            key = self.get_public_key(org_id)
            payload = build_signing_payload(doc_id, version, merkle_root)
        except (KeyError, TypeError, ValueError):
            return False
        return verify_payload(payload, signature_b64, key)

    @classmethod
    def from_directory(cls, directory: Path) -> OrgKeyRegistry:
        """Load all ``*.pub.pem`` public keys from ``directory``."""
        registry = cls()
        target_dir = Path(directory)
        if not target_dir.is_dir():
            raise ValueError(f"key directory does not exist: {target_dir}")
        for pub_path in sorted(target_dir.glob("*.pub.pem")):
            org_name = pub_path.name[: -len(".pub.pem")]
            registry.register(org_name, pub_path)
        return registry
