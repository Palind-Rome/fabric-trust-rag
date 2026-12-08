"""Unit tests for asymmetric organization signing and key management."""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest

from app.crypto.hashing import sha256_hex
from app.crypto.signing import (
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


class TestOrgAndPayloadFormatting:
    def test_normalize_org_id_aliases(self) -> None:
        assert normalize_org_id("org1") == "org1"
        assert normalize_org_id("Org1MSP") == "org1"
        assert normalize_org_id("  ORG2MSP ") == "org2"
        assert normalize_org_id("Org3MSP") == "org3"
        assert normalize_org_id("custom-org") == "custom-org"

        with pytest.raises(ValueError):
            normalize_org_id("   ")
        with pytest.raises(TypeError):
            normalize_org_id(123)  # type: ignore[arg-type]

    def test_build_signing_payload_validation(self) -> None:
        root = sha256_hex("root")
        payload = build_signing_payload(" med-doc-1 ", 2, root.upper())
        assert payload == f"med-doc-1:2:{root}".encode()

        with pytest.raises(ValueError):
            build_signing_payload("", 1, root)
        with pytest.raises(ValueError):
            build_signing_payload("doc\n1", 1, root)
        with pytest.raises(ValueError):
            build_signing_payload("doc", 0, root)
        with pytest.raises(TypeError):
            build_signing_payload("doc", True, root)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            build_signing_payload("doc", 1, "bad-root")


class TestSigningAndVerification:
    @pytest.mark.parametrize("algorithm", ["ed25519", "ecdsa-p256"])
    def test_sign_and_verify_document_roundtrip(self, algorithm: str) -> None:
        kp = generate_keypair("Org1MSP", algorithm=algorithm)  # type: ignore[arg-type]
        root = sha256_hex("merkle-root")
        sig = sign_document("doc-001", 1, root, kp.private_key_pem)

        assert verify_document("doc-001", 1, root, sig, kp.public_key_pem) is True
        assert verify_document("doc-001", 2, root, sig, kp.public_key_pem) is False
        assert verify_document("doc-002", 1, root, sig, kp.public_key_pem) is False
        assert verify_document("doc-001", 1, sha256_hex("other"), sig, kp.public_key_pem) is False
        assert verify_document("doc-001", 1, root, "not-base64!!!", kp.public_key_pem) is False

    def test_cross_org_key_mismatch_fails(self) -> None:
        org1 = generate_keypair("org1", algorithm="ed25519")
        org2 = generate_keypair("org2", algorithm="ed25519")
        root = sha256_hex("merkle-root")
        sig = sign_document("doc-001", 1, root, org1.private_key_pem)

        assert verify_document("doc-001", 1, root, sig, org2.public_key_pem) is False

    def test_save_and_load_keypair_permissions(self, tmp_path: Path) -> None:
        kp = generate_keypair("Org2MSP", algorithm="ecdsa-p256")
        priv_path, pub_path = kp.save(tmp_path)

        assert priv_path.name == "org2.key.pem"
        assert pub_path.name == "org2.pub.pem"
        assert stat.S_IMODE(os.stat(priv_path).st_mode) == 0o600

        priv_key = load_private_key(priv_path)
        pub_key = load_public_key(pub_path)
        sig = sign_payload(b"hello-fabric", priv_key)
        assert verify_payload(b"hello-fabric", sig, pub_key) is True

    def test_unsupported_algorithm_rejected(self) -> None:
        with pytest.raises(ValueError):
            generate_keypair("org1", algorithm="rsa-2048")  # type: ignore[arg-type]


class TestOrgKeyRegistry:
    def test_registry_register_and_verify_with_msp_aliases(self) -> None:
        org1 = generate_keypair("Org1MSP", algorithm="ed25519")
        org3 = generate_keypair("org3", algorithm="ecdsa-p256")

        registry = OrgKeyRegistry()
        assert registry.register("Org1MSP", org1.public_key_pem) == "org1"
        assert registry.register("Org3MSP", org3.public_key_pem) == "org3"

        assert registry.has_org("org1") is True
        assert registry.has_org("Org1MSP") is True
        assert registry.has_org("org2") is False

        root = sha256_hex("doc-root")
        sig1 = sign_document("doc-1", 1, root, org1.private_key_pem)
        sig3 = sign_document("doc-1", 1, root, org3.private_key_pem)

        assert registry.verify_document_for_org("org1", "doc-1", 1, root, sig1) is True
        assert registry.verify_document_for_org("Org1MSP", "doc-1", 1, root, sig1) is True
        assert registry.verify_document_for_org("org3", "doc-1", 1, root, sig1) is False
        assert registry.verify_document_for_org("Org3MSP", "doc-1", 1, root, sig3) is True
        assert registry.verify_document_for_org("org2", "doc-1", 1, root, sig1) is False

    def test_registry_from_directory(self, tmp_path: Path) -> None:
        org1 = generate_keypair("org1", algorithm="ed25519")
        org2 = generate_keypair("Org2MSP", algorithm="ecdsa-p256")
        org1.save(tmp_path)
        org2.save(tmp_path)

        registry = OrgKeyRegistry.from_directory(tmp_path)
        assert registry.has_org("Org1MSP") is True
        assert registry.has_org("org2") is True

        root = sha256_hex("dir-root")
        sig2 = sign_document("doc-9", 3, root, org2.private_key_pem)
        assert registry.verify_document_for_org("Org2MSP", "doc-9", 3, root, sig2) is True
