"""Regression checks on the archived live trace. No credentials or network required."""

import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.crypto.hashing import hash_text
from app.crypto.merkle import compute_merkle_root
from defense.live import ALTERED, BACKUP, CLEAN, server


def test_archived_live_run():
    trace = Path(__file__).resolve().parents[3] / "docs/report/evidence/online.json"
    start, registration, first, second, clean, change, after, done = json.loads(
        trace.read_text(encoding="utf-8")
    )
    assert [e["status"] for e in (registration, first, second)] == [
        "PENDING",
        "PENDING",
        "APPROVED",
    ]
    assert len({e["tx"] for e in (registration, first, second)}) == 3
    assert done == {"step": "done", "doc": start["doc"]}
    assert (change["original"], change["altered"]) == (CLEAN, ALTERED)
    for mode in ("traditional", "basic_blockchain", "trusted"):
        assert clean["results"][mode]["used_chunks"][0]["text"] == CLEAN
        used = after["results"][mode]["used_chunks"][0]
        assert used["text"] == (BACKUP if mode == "trusted" else ALTERED)
    alert = after["alert"]
    trusted = after["results"]["trusted"]
    assert alert["doc_id"] == start["doc"]
    assert alert["tx_id"] == trusted["blocked_chunks"][0]["alert_tx_id"]
    assert alert["reason"] == "HASH_MISMATCH"
    assert alert["expected_hash"] == hash_text(CLEAN)
    assert alert["observed_hash"] == hash_text(ALTERED)
    proof = trusted["used_chunks"][0]["proof"]
    assert proof["tx_id"] == second["tx"]
    assert proof["merkle_root"] == compute_merkle_root([hash_text(CLEAN), hash_text(BACKUP)])


def test_run_requires_explicit_local_action():
    with TestClient(server, base_url="http://127.0.0.1:18793") as client:
        assert client.get("/").status_code == 200
        assert client.post("/run").status_code == 403
        assert (
            client.post(
                "/run", headers={"x-demo": "run", "origin": "https://example.org"}
            ).status_code
            == 403
        )
