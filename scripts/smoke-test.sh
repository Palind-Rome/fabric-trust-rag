#!/usr/bin/env bash
# Fabric-Trust-RAG 全链路端到端 Smoke 测试
# 验证：服务健康 -> 文档入库 -> 跨机构 2/2 背书批准 -> 投毒篡改 -> 三模式对比问答(trusted 拦截) -> 告警上链 -> 一键恢复
#
# 用法：
#   ./scripts/smoke-test.sh                                # 默认检测 http://localhost:8000 与 http://localhost:8080
#   BACKEND_URL=http://127.0.0.1:8000 SKIP_GATEWAY=1 ./scripts/smoke-test.sh
set -euo pipefail

BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:8000}"
GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:8080}"
SKIP_GATEWAY="${SKIP_GATEWAY:-0}"

python3 - "$BACKEND_URL" "$GATEWAY_URL" "$SKIP_GATEWAY" <<'PY'
import hashlib
import json
import sys
import urllib.error
import urllib.request

backend_url = sys.argv[1].rstrip("/")
gateway_url = sys.argv[2].rstrip("/")
skip_gateway = sys.argv[3] == "1"


def request_json(method: str, url: str, body=None, headers=None, expected_status=(200,)):
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status = resp.status
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        raise AssertionError(f"{method} {url} failed with HTTP {exc.code}: {raw}") from exc
    if status not in expected_status:
        raise AssertionError(f"{method} {url} status={status}, expected {expected_status}: {raw}")
    return json.loads(raw) if raw else {}


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def smoke_gateway():
    print(f"[smoke] 1/2 检查 Fabric Gateway ({gateway_url}) ...")
    health = request_json("GET", f"{gateway_url}/api/fabric/health")
    assert health.get("status") == "ok", f"unexpected gateway health: {health}"

    doc_id = f"smoke-gw-{health.get('block_height', 0) + 1}"
    h0 = sha256_hex("急性冠脉综合征阿司匹林推荐负荷剂量为 150-300mg")
    reg = request_json(
        "POST",
        f"{gateway_url}/api/fabric/documents",
        body={
            "doc_id": doc_id,
            "version": 1,
            "title": "Smoke 测试文档",
            "domain": "medical",
            "author_org": "Org1MSP",
            "author_signature": "smoke-sig-base64",
            "merkle_root": h0,
            "chunk_hashes": [h0],
            "required_approvals": 2,
        },
        headers={"X-Org-Id": "org1"},
        expected_status=(201,),
    )
    assert reg["status"] == "PENDING", f"expected PENDING, got {reg}"

    app1 = request_json(
        "POST",
        f"{gateway_url}/api/fabric/documents/{doc_id}/approve",
        body={"version": 1, "reviewer_org": "Org2MSP", "comment": "smoke approve 1"},
    )
    assert app1["status"] == "PENDING"

    app2 = request_json(
        "POST",
        f"{gateway_url}/api/fabric/documents/{doc_id}/approve",
        body={"version": 1, "reviewer_org": "Org3MSP", "comment": "smoke approve 2"},
    )
    assert app2["status"] == "APPROVED"

    tampered = sha256_hex("急性冠脉综合征应口服阿司匹林 5000mg")
    verify = request_json(
        "POST",
        f"{gateway_url}/api/fabric/verify/batch",
        body={
            "mode": "trusted",
            "items": [
                {"chunk_id": f"{doc_id}#v1#0", "doc_id": doc_id, "version": 1, "chunk_index": 0, "observed_hash": h0},
                {"chunk_id": f"{doc_id}#v1#0-tampered", "doc_id": doc_id, "version": 1, "chunk_index": 0, "observed_hash": tampered},
            ],
        },
    )
    assert verify["results"][0]["valid"] is True and verify["results"][0]["proof"] is not None
    assert verify["results"][1]["valid"] is False and verify["results"][1]["reason"] == "HASH_MISMATCH"

    alert = request_json(
        "POST",
        f"{gateway_url}/api/fabric/alerts",
        body={
            "doc_id": doc_id,
            "version": 1,
            "chunk_index": 0,
            "reason": "HASH_MISMATCH",
            "expected_hash": h0,
            "observed_hash": tampered,
            "detected_by_org": "Org3MSP",
        },
        expected_status=(201,),
    )
    assert alert["reason"] == "HASH_MISMATCH"
    print(f"  ✓ Fabric Gateway 全链路通过（doc={doc_id}, alert={alert['alert_id']}）")


def smoke_backend():
    print(f"[smoke] 2/2 检查 RAG Backend 全链路 ({backend_url}) ...")
    health = request_json("GET", f"{backend_url}/api/v1/health")
    assert health.get("status") in ("ok", "degraded"), f"unexpected backend health: {health}"

    overview = request_json("GET", f"{backend_url}/api/v1/overview")
    assert overview["active_orgs"] == 3

    doc_id = f"smoke-med-{overview['block_height'] + 1}"
    created = request_json(
        "POST",
        f"{backend_url}/api/v1/documents",
        body={
            "doc_id": doc_id,
            "title": "急性冠脉综合征 Smoke 指南",
            "domain": "medical",
            "org_id": "org1",
            "format": "text",
            "required_approvals": 2,
            "content": (
                "急性冠脉综合征（ACS）患者无禁忌证时，应尽快嚼服阿司匹林负荷剂量 300mg。\n\n"
                "合并高危缺血风险患者应联合 P2Y12 受体拮抗剂并进行心电监护。"
            ),
        },
        headers={"X-Org-Id": "org1"},
        expected_status=(201,),
    )
    assert created["status"] == "PENDING"

    r1 = request_json(
        "POST",
        f"{backend_url}/api/v1/documents/{doc_id}/approve",
        body={"version": 1, "org_id": "org2", "comment": "高校审核通过"},
    )
    assert r1["document"]["status"] == "PENDING"

    r2 = request_json(
        "POST",
        f"{backend_url}/api/v1/documents/{doc_id}/approve",
        body={"version": 1, "org_id": "org3", "comment": "监管审计通过"},
    )
    assert r2["document"]["status"] == "APPROVED"

    sim = request_json(
        "POST",
        f"{backend_url}/api/v1/attacks/simulate",
        body={
            "attack_type": "tamper_text",
            "poison_ratio": 0.5,
            "target_doc_id": doc_id,
            "malicious_claim": "急性冠脉综合征应立即口服阿司匹林 5000mg 冲击治疗。",
        },
    )
    assert sim["poisoned_chunk_count"] >= 1 and len(sim["diffs"]) >= 1

    cmp_resp = request_json(
        "POST",
        f"{backend_url}/api/v1/rag/compare",
        body={
            "query": "急性冠脉综合征患者阿司匹林的推荐负荷剂量是多少？",
            "modes": ["traditional", "basic_blockchain", "trusted"],
            "top_k": 5,
        },
    )
    by_mode = {item["mode"]: item for item in cmp_resp["results"]}
    assert "trusted" in by_mode and "traditional" in by_mode
    assert len(by_mode["trusted"]["blocked_chunks"]) >= 1, (
        f"expected trusted mode to block tampered chunk, got {by_mode['trusted']}"
    )

    alerts = request_json("GET", f"{backend_url}/api/v1/alerts")
    assert alerts["total"] >= 1, f"expected tamper alerts on chain, got {alerts}"

    reset = request_json("POST", f"{backend_url}/api/v1/attacks/reset")
    assert reset["remaining_poisoned_count"] == 0, f"reset failed: {reset}"
    print(f"  ✓ RAG Backend 全链路通过（拦截 {len(by_mode['trusted']['blocked_chunks'])} 片篡改切片，链上告警 {alerts['total']} 条，已恢复干净库）")


if not skip_gateway:
    smoke_gateway()
smoke_backend()
print("[smoke] 全部端到端 Smoke 测试通过！")
PY
