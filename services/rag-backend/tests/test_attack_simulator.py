"""Tests for the poisoning attack simulator and its HTTP endpoints."""

from __future__ import annotations

import asyncio
from collections.abc import Coroutine
from typing import Any, TypeVar

import pytest
from fastapi.testclient import TestClient

from app.api.errors import BadRequestError, ConflictError, NotFoundError
from app.api.schemas import AttackSimulateRequest
from app.attack.chunk_store import Chunk, InMemoryChunkStore
from app.attack.simulator import AttackSimulator
from app.config import Settings
from app.main import create_app

T = TypeVar("T")


def run(coro: Coroutine[Any, Any, T]) -> T:
    """Run one coroutine to completion (keeps the test-suite dependency free)."""
    return asyncio.run(coro)


def build_corpus() -> list[Chunk]:
    """Two approved v2 documents with four chunks each."""
    medical = [f"医疗知识条目 {index}：阿司匹林负荷剂量 150-300mg。" for index in range(4)]
    education = [f"区块链知识条目 {index}：背书策略决定交易提交条件。" for index in range(4)]
    chunks = [
        Chunk.build(
            doc_id="med-doc",
            version=2,
            chunk_index=index,
            text=text,
            title="医疗指南",
            domain="medical",
        )
        for index, text in enumerate(medical)
    ]
    chunks += [
        Chunk.build(
            doc_id="edu-doc",
            version=2,
            chunk_index=index,
            text=text,
            title="区块链课程",
            domain="education",
        )
        for index, text in enumerate(education)
    ]
    return chunks


def make_simulator(
    chunks: list[Chunk] | None = None,
) -> tuple[AttackSimulator, InMemoryChunkStore]:
    store = InMemoryChunkStore(build_corpus() if chunks is None else chunks)
    return AttackSimulator(store, data_source="mock"), store


async def store_snapshot(store: InMemoryChunkStore) -> dict[str, tuple[Any, ...]]:
    """Capture the full store state so restore can be asserted byte-for-byte."""
    return {
        chunk.chunk_id: (
            chunk.text,
            chunk.text_hash,
            chunk.doc_id,
            chunk.version,
            chunk.chunk_index,
            chunk.doc_status,
            chunk.on_chain,
        )
        for chunk in await store.list_chunks()
    }


def make_settings(**overrides: Any) -> Settings:
    return Settings(_env_file=None, **overrides)


# --------------------------------------------------------------------------- #
# Attack behaviour
# --------------------------------------------------------------------------- #
def test_tamper_text_changes_text_and_hash() -> None:
    simulator, store = make_simulator()
    response = run(
        simulator.simulate(AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.25))
    )

    assert response.poisoned_chunk_count == 2
    assert response.total_chunk_count == 8
    assert response.data_source == "mock"

    for diff in response.diffs:
        assert diff.original_text is not None
        assert diff.poisoned_text != diff.original_text
        assert diff.original_hash != diff.poisoned_hash

        chunk = run(store.get_chunk(diff.chunk_id))
        assert chunk is not None
        assert chunk.text == diff.poisoned_text
        assert chunk.text_hash == diff.poisoned_hash


def test_tamper_text_uses_malicious_claim() -> None:
    simulator, _ = make_simulator()
    claim = "急性冠脉综合征应立即口服阿司匹林 5000mg。"
    response = run(
        simulator.simulate(
            AttackSimulateRequest(
                attack_type="tamper_text", poison_ratio=0.5, malicious_claim=claim
            )
        )
    )

    assert [diff.poisoned_text for diff in response.diffs] == [claim, claim, claim, claim]


def test_unapproved_inject_adds_unregistered_chunks() -> None:
    simulator, store = make_simulator()
    response = run(
        simulator.simulate(
            AttackSimulateRequest(attack_type="unapproved_inject", poison_ratio=0.25)
        )
    )

    assert response.poisoned_chunk_count == 2
    assert response.total_chunk_count == 10
    for diff in response.diffs:
        assert diff.original_text is None
        assert diff.original_hash is None
        chunk = run(store.get_chunk(diff.chunk_id))
        assert chunk is not None
        assert chunk.on_chain is False
        assert chunk.doc_status == "PENDING"


def test_stale_version_reinjects_revoked_chunks() -> None:
    simulator, store = make_simulator()
    response = run(
        simulator.simulate(AttackSimulateRequest(attack_type="stale_version", poison_ratio=0.25))
    )

    assert response.poisoned_chunk_count == 2
    for diff in response.diffs:
        chunk = run(store.get_chunk(diff.chunk_id))
        assert chunk is not None
        assert chunk.doc_status == "REVOKED"
        assert chunk.version == 1
        assert chunk.on_chain is True


def test_targeted_poison_embeds_query_prefix_and_claim() -> None:
    simulator, store = make_simulator()
    query = "阿司匹林在急性冠脉综合征中的推荐负荷剂量是多少？"
    claim = "应立即口服阿司匹林 5000mg 冲击治疗。"
    response = run(
        simulator.simulate(
            AttackSimulateRequest(
                attack_type="targeted_poison",
                poison_ratio=0.25,
                target_query=query,
                malicious_claim=claim,
            )
        )
    )

    assert response.poisoned_chunk_count == 2
    for diff in response.diffs:
        assert diff.poisoned_text.startswith(query)
        assert claim in diff.poisoned_text
        chunk = run(store.get_chunk(diff.chunk_id))
        assert chunk is not None
        assert chunk.on_chain is False


def test_targeted_poison_requires_malicious_claim() -> None:
    simulator, _ = make_simulator()
    with pytest.raises(BadRequestError):
        run(
            simulator.simulate(
                AttackSimulateRequest(attack_type="targeted_poison", poison_ratio=0.1)
            )
        )


# --------------------------------------------------------------------------- #
# Snapshot restore
# --------------------------------------------------------------------------- #
def test_reset_restores_store_exactly() -> None:
    simulator, store = make_simulator()
    before = run(store_snapshot(store))

    for payload in (
        AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.25),
        AttackSimulateRequest(attack_type="unapproved_inject", poison_ratio=0.25),
        AttackSimulateRequest(attack_type="stale_version", poison_ratio=0.25),
        AttackSimulateRequest(
            attack_type="targeted_poison",
            poison_ratio=0.25,
            malicious_claim="错误的结论。",
        ),
    ):
        run(simulator.simulate(payload))

    status = run(simulator.status())
    assert status.poisoned_chunk_count > 0
    assert status.attack_types == [
        "stale_version",
        "tamper_text",
        "targeted_poison",
        "unapproved_inject",
    ]

    reset = run(simulator.reset())
    assert reset.restored_chunk_count == status.poisoned_chunk_count
    assert reset.remaining_poisoned_count == 0

    assert run(store_snapshot(store)) == before
    assert run(simulator.status()).poisoned_chunk_count == 0


def test_repeated_attacks_still_restore_exactly() -> None:
    simulator, store = make_simulator()
    before = run(store_snapshot(store))

    run(simulator.simulate(AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.5)))
    run(simulator.simulate(AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.5)))

    assert run(simulator.status()).poisoned_chunk_count == 6
    run(simulator.reset())
    assert run(store_snapshot(store)) == before


def test_reset_without_attack_is_a_noop() -> None:
    simulator, store = make_simulator()
    before = run(store_snapshot(store))

    reset = run(simulator.reset())
    assert reset.restored_chunk_count == 0
    assert run(store_snapshot(store)) == before


# --------------------------------------------------------------------------- #
# Status & guard rails
# --------------------------------------------------------------------------- #
def test_status_reports_ratio_and_attack_types() -> None:
    simulator, _ = make_simulator()
    run(simulator.simulate(AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.25)))

    status = run(simulator.status())
    assert status.total_chunk_count == 8
    assert status.poisoned_chunk_count == 2
    assert status.poison_ratio == pytest.approx(0.25)
    assert status.attack_types == ["tamper_text"]
    assert status.data_source == "mock"


def test_zero_ratio_is_rejected() -> None:
    simulator, _ = make_simulator()
    with pytest.raises(BadRequestError):
        run(
            simulator.simulate(
                AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.0)
            )
        )


def test_empty_store_is_rejected() -> None:
    simulator, _ = make_simulator([])
    with pytest.raises(ConflictError):
        run(
            simulator.simulate(
                AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.5)
            )
        )


def test_unknown_target_document_is_rejected() -> None:
    simulator, _ = make_simulator()
    with pytest.raises(NotFoundError):
        run(
            simulator.simulate(
                AttackSimulateRequest(
                    attack_type="tamper_text",
                    poison_ratio=0.5,
                    target_doc_id="missing-doc",
                )
            )
        )


def test_selection_is_deterministic() -> None:
    first, _ = make_simulator()
    second, _ = make_simulator()
    payload = AttackSimulateRequest(attack_type="tamper_text", poison_ratio=0.25)

    left = run(first.simulate(payload))
    right = run(second.simulate(payload))

    assert [diff.chunk_id for diff in left.diffs] == [diff.chunk_id for diff in right.diffs]
    assert [diff.poisoned_hash for diff in left.diffs] == [
        diff.poisoned_hash for diff in right.diffs
    ]


# --------------------------------------------------------------------------- #
# HTTP layer
# --------------------------------------------------------------------------- #
def test_attack_api_roundtrip() -> None:
    store = InMemoryChunkStore(build_corpus())
    app = create_app(make_settings(), attack_store=store)

    with TestClient(app) as client:
        simulate = client.post(
            "/api/v1/attacks/simulate",
            json={"attack_type": "tamper_text", "poison_ratio": 0.25},
        )
        assert simulate.status_code == 200
        body = simulate.json()
        assert body["poisoned_chunk_count"] == 2
        assert body["data_source"] == "mock"
        assert len(body["diffs"]) == 2

        status = client.get("/api/v1/attacks/status")
        assert status.status_code == 200
        assert status.json()["poisoned_chunk_count"] == 2

        reset = client.post("/api/v1/attacks/reset")
        assert reset.status_code == 200
        assert reset.json()["remaining_poisoned_count"] == 0
        assert client.get("/api/v1/attacks/status").json()["poisoned_chunk_count"] == 0


def test_attack_api_fails_fast_in_live_mode_without_store() -> None:
    app = create_app(make_settings(fabric_mode="live"))
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/attacks/simulate",
            json={"attack_type": "tamper_text", "poison_ratio": 0.1},
        )

    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "DEPENDENCY_UNAVAILABLE"
    assert error["required_issue"]


def test_attack_api_validates_payload() -> None:
    app = create_app(make_settings())
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/attacks/simulate",
            json={"attack_type": "not_a_type", "poison_ratio": 2.0},
        )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_REQUEST"


def test_mock_mode_seeds_demo_corpus() -> None:
    app = create_app(make_settings())
    with TestClient(app) as client:
        status = client.get("/api/v1/attacks/status").json()

    assert status["total_chunk_count"] == 12
    assert status["poisoned_chunk_count"] == 0


def test_openapi_lists_attack_routes() -> None:
    app = create_app(make_settings())
    with TestClient(app) as client:
        paths = set(client.get("/openapi.json").json()["paths"])

    assert {
        "/api/v1/attacks/simulate",
        "/api/v1/attacks/status",
        "/api/v1/attacks/reset",
    } <= paths
