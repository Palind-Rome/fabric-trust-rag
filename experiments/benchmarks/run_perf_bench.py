"""Combine RAG latency, Gateway read benchmarks and registration write throughput."""

import argparse
import hashlib
import math
import statistics
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import perf_counter
from uuid import uuid4

import httpx

from .common import MODES, OUTPUTS, read_json, request, utc_now, write_json

STAGES = ("retrieval", "verification", "generation", "total")


def latency_breakdown(samples):
    return [
        {
            "mode": mode,
            "samples": len(timings),
            "mean_ms": {
                stage: statistics.fmean(row[stage] for row in timings)
                for stage in STAGES
            },
        }
        for mode in MODES
        if (timings := [row["latency_ms"] for row in samples if row["mode"] == mode])
    ]


def verify_scenarios(reports):
    scenarios = {}
    configs = set()
    for report in reports:
        configs.add(
            tuple(
                report[key]
                for key in ("concurrency", "items_per_request", "requests_per_scenario")
            )
        )
        for result in report["scenarios"].values():
            label = "cached" if result["cache_enabled"] else "direct"
            if label in scenarios or result["errors"] or not result["requests"]:
                raise ValueError(f"网关压测场景重复、为空或含错误：{label}")
            hits = result["cache_hit_requests"]
            if (label == "cached" and not hits) or (label == "direct" and hits):
                raise ValueError(f"缓存命中结果与场景配置不一致：{label}")
            scenarios[label] = result
    if len(configs) != 1 or scenarios.keys() != {"direct", "cached"}:
        raise ValueError("需提供并发数、批大小和请求数一致的直连与缓存报告")
    concurrency, items, requests = configs.pop()
    return {
        "concurrency": concurrency,
        "items_per_request": items,
        "requests_per_scenario": requests,
        "scenarios": scenarios,
    }


def mock_registrations(count):
    for _ in range(count):
        doc_id = f"bench-write-{uuid4().hex}"
        digest = hashlib.sha256(doc_id.encode()).hexdigest()
        yield {
            "doc_id": doc_id,
            "version": 1,
            "title": "Gateway benchmark document",
            "domain": "benchmark",
            "author_org": "org1",
            "author_signature": "bench-demo-signature",
            "merkle_root": digest,
            "chunk_hashes": [digest],
            "required_approvals": 2,
        }


def write_throughput(client, payloads, concurrency):
    def register(payload):
        reply = request(client, "POST", "/api/fabric/documents", json=payload)
        if not reply["tx_id"]:
            raise RuntimeError("登记写入没有返回交易 ID")
        return reply["tx_id"]

    if not payloads or len({(p["doc_id"], p["version"]) for p in payloads}) != len(
        payloads
    ):
        raise ValueError("登记压测需提供非空且版本唯一的文档")
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        start = perf_counter()
        tx_ids = list(pool.map(register, payloads))
        elapsed = perf_counter() - start
    if len(set(tx_ids)) != len(tx_ids):
        raise RuntimeError("登记压测返回重复的交易 ID")
    return {
        "operation": "register_document",
        "requests": len(tx_ids),
        "concurrency": concurrency,
        "elapsed_seconds": elapsed,
        "tps": len(tx_ids) / elapsed,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--poison", type=Path, default=OUTPUTS / "raw" / "poison.json")
    parser.add_argument("--gateway-report", action="append", required=True, type=Path)
    parser.add_argument(
        "--gateway-url", required=True, help="写入压测使用的独立测试网关"
    )
    parser.add_argument("--cached-gateway-url", help="外部缓存读压测的网关 URL")
    parser.add_argument(
        "--write-payloads", type=Path, help="live 环境的合法预签名请求数组"
    )
    parser.add_argument("--requests", type=int, default=100)
    parser.add_argument("--concurrency", type=int, default=8)
    parser.add_argument(
        "--output", type=Path, default=OUTPUTS / "raw" / "performance.json"
    )
    args = parser.parse_args()
    if not (args.requests > 0 and args.concurrency > 0):
        parser.error("写入请求数和并发数必须大于零")

    poison = read_json(args.poison)
    reports = [read_json(path) for path in args.gateway_report]
    verification = verify_scenarios(reports)
    direct_mock = len(reports) == 1 and reports[0]["mode"] == "in-process-mock"
    if not direct_mock and (
        len(reports) != 2
        or any(r["mode"] != "external" for r in reports)
        or not args.cached_gateway_url
    ):
        parser.error("外部读压测需提供两个 Gateway 报告及缓存网关 URL")
    with httpx.Client(base_url=args.gateway_url, timeout=60) as gateway:
        health = request(gateway, "GET", "/api/fabric/health")
        mode = health["mode"]
        if health["status"] != "ok" or mode not in {"mock", "live"}:
            raise RuntimeError("网关健康检查未通过")
        if poison["data_source"] != mode or (direct_mock and mode != "mock"):
            raise ValueError("RAG 与 Gateway 的运行来源不一致")
        if not direct_mock:
            with httpx.Client(base_url=args.cached_gateway_url, timeout=60) as cached:
                if request(cached, "GET", "/api/fabric/health")["mode"] != mode:
                    raise ValueError("直连和缓存网关的运行来源不一致")
        if mode == "live" and not args.write_payloads:
            parser.error("live 写入压测需要提供预签名请求")
        payloads = (
            read_json(args.write_payloads)[: args.requests]
            if args.write_payloads
            else list(mock_registrations(args.requests))
        )
        writes = write_throughput(gateway, payloads, args.concurrency)
        if not math.isfinite(writes["tps"]):
            raise RuntimeError("写入吞吐量无效")

    write_json(
        args.output,
        {
            "generated_at": utc_now(),
            "data_source": mode,
            "rag_latency": latency_breakdown(poison["samples"]),
            "verification": verification,
            "gateway_write": writes,
            "read_benchmark_mode": reports[0]["mode"],
        },
    )


if __name__ == "__main__":
    main()
