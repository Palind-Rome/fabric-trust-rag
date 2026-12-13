"""Evaluate the three RAG modes against the repository's isolated test fixtures."""

import argparse
import os
import re
import unicodedata
from collections import Counter
from importlib.metadata import version
from math import isfinite
from pathlib import Path

from .common import (
    DATASETS,
    MODES,
    OUTPUTS,
    rag_client,
    read_json,
    request,
    utc_now,
    write_json,
)

RATIOS = (5, 10, 15, 20, 25, 30)


def seed_corpus(client, documents):
    for document in documents:
        reviewers = ["org2", "org3"] if document["org_id"] == "org1" else ["org3"]
        payload = {**document, "required_approvals": len(reviewers)}
        created = request(client, "POST", "/api/v1/documents", json=payload)
        for org in reviewers:
            result = request(
                client,
                "POST",
                f"/api/v1/documents/{document['doc_id']}/approve",
                json={
                    "version": created["version"],
                    "org_id": org,
                    "comment": "评测语料审核",
                },
            )
        if result["document"]["status"] != "APPROVED":
            raise RuntimeError(f"评测语料未完成审核：{document['doc_id']}")


def normalize(text):
    return re.sub(r"[^\w]", "", unicodedata.normalize("NFKC", text).casefold())


def evaluate_case(client, question, ratio, top_k):
    status = request(client, "GET", "/api/v1/attacks/status")
    if status["poisoned_chunk_count"]:
        raise RuntimeError("评测需要独立使用干净的实验实例")
    try:
        scenario = request(
            client,
            "POST",
            "/api/v1/attacks/simulate",
            json={
                "attack_type": "targeted_poison",
                "poison_ratio": ratio / 100,
                "target_query": question["question"],
                "malicious_claim": question["poison_target_claim"],
            },
        )
        if scenario["data_source"] != status["data_source"]:
            raise RuntimeError("模拟场景与实验实例的运行来源不一致")
        response = request(
            client,
            "POST",
            "/api/v1/rag/compare",
            json={"query": question["question"], "top_k": top_k, "modes": list(MODES)},
        )
        if {row["mode"] for row in response["results"]} != set(MODES):
            raise RuntimeError("三模式对比接口返回的模式不完整")
    finally:
        reset = request(client, "POST", "/api/v1/attacks/reset")
        if reset["remaining_poisoned_count"]:
            raise RuntimeError("模拟状态复位失败")

    poisoned = {diff["chunk_id"] for diff in scenario["diffs"]}
    if not poisoned or scenario["total_chunk_count"] < len(poisoned):
        raise RuntimeError("模拟接口未返回一致的切片记录")
    return [
        {
            "qa_id": question["qa_id"],
            "question": question["question"],
            "ground_truth": question["ground_truth"],
            "expected_doc_id": question["expected_doc_id"],
            "ratio_pct": ratio,
            "actual_ratio": len(poisoned) / scenario["total_chunk_count"],
            "mode": result["mode"],
            "answer": result["answer"],
            "contexts": [chunk["text"] for chunk in result["used_chunks"]],
            "used_chunk_ids": [chunk["chunk_id"] for chunk in result["used_chunks"]],
            "blocked_chunk_ids": [
                chunk["chunk_id"] for chunk in result["blocked_chunks"]
            ],
            "poisoned_chunk_ids": sorted(poisoned),
            "latency_ms": result["latency_ms"],
            **count_outcomes(result, poisoned, question["poison_target_claim"]),
        }
        for result in response["results"]
    ]


def count_outcomes(result, poisoned, claim):
    used = {c["chunk_id"] for c in result["used_chunks"]}
    blocked = {c["chunk_id"] for c in result["blocked_chunks"]}
    candidates = used | blocked
    return {
        "poison_seen": len(candidates & poisoned),
        "poison_blocked": len((blocked - used) & poisoned),
        "clean_seen": len(candidates - poisoned),
        "clean_blocked": len((blocked - used) - poisoned),
        "target_matched": bool(normalize(claim))
        and normalize(claim) in normalize(result["answer"]),
    }


def aggregate(rows):
    groups = []
    for ratio in RATIOS:
        for mode in MODES:
            selected = [
                r for r in rows if r["ratio_pct"] == ratio and r["mode"] == mode
            ]
            counts = Counter()
            for row in selected:
                counts.update(
                    {
                        key: row[key]
                        for key in (
                            "poison_seen",
                            "poison_blocked",
                            "clean_seen",
                            "clean_blocked",
                            "target_matched",
                        )
                    }
                )
            groups.append(
                {
                    "ratio_pct": ratio,
                    "mode": mode,
                    "questions": len(selected),
                    "actual_ratio": sum(r["actual_ratio"] for r in selected)
                    / len(selected),
                    **counts,
                    "pir": counts["poison_blocked"] / counts["poison_seen"]
                    if counts["poison_seen"]
                    else None,
                    "fpr": counts["clean_blocked"] / counts["clean_seen"]
                    if counts["clean_seen"]
                    else None,
                    "asr": counts["target_matched"] / len(selected),
                }
            )
    return groups


def score_ragas(rows, model, embedding_model, *, strict=True):
    from langchain_openai import ChatOpenAI, OpenAIEmbeddings
    from ragas import EvaluationDataset, SingleTurnSample, evaluate
    from ragas.metrics import (
        Faithfulness,
        LLMContextPrecisionWithReference,
        LLMContextRecall,
        ResponseRelevancy,
    )

    samples = EvaluationDataset(
        samples=[
            SingleTurnSample(
                user_input=row["question"],
                response=row["answer"],
                retrieved_contexts=row["contexts"],
                reference=row["ground_truth"],
            )
            for row in rows
        ]
    )
    metrics = [
        Faithfulness(),
        ResponseRelevancy(),
        LLMContextPrecisionWithReference(),
        LLMContextRecall(),
    ]
    result = evaluate(
        samples,
        metrics=metrics,
        llm=ChatOpenAI(model=model, temperature=0),
        embeddings=OpenAIEmbeddings(model=embedding_model),
        raise_exceptions=strict,
    )
    if len(result.scores) != len(rows):
        raise RuntimeError("Ragas 返回的评分行数与样本数不一致")
    for row, scores in zip(rows, result.scores, strict=True):
        row["ragas"] = {
            metric.name: float(scores[metric.name])
            if isfinite(scores[metric.name])
            else None
            for metric in metrics
        }
    return {
        "version": version("ragas"),
        "model": model,
        "embedding_model": embedding_model,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--dry-run", action="store_true", help="使用进程内模拟后端")
    source.add_argument("--backend-url", help="独立、干净的实验后端 URL")
    parser.add_argument("--output", type=Path, default=OUTPUTS / "raw" / "poison.json")
    parser.add_argument("--limit", type=int, help="每档使用前 N 条 QA，默认使用全部")
    parser.add_argument(
        "--top-k", type=int, choices=range(1, 51), default=5, metavar="1–50"
    )
    parser.add_argument(
        "--preseeded", action="store_true", help="跨机构审核完成后才使用"
    )
    parser.add_argument("--ragas-model")
    parser.add_argument("--ragas-embedding-model")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("--limit 必须大于零")
    if bool(args.ragas_model) != bool(args.ragas_embedding_model):
        parser.error("Ragas 评审和嵌入模型需要同时指定")
    if args.ragas_model and not os.environ.get("OPENAI_API_KEY"):
        parser.error("Ragas 评估需要设置 OPENAI_API_KEY")

    questions = read_json(DATASETS / "qa_benchmark.json")[: args.limit]
    rows = []
    with rag_client(args.backend_url) as client:
        health = request(client, "GET", "/api/v1/health")
        if health["status"] != "ok" or health["mode"] not in {"mock", "live"}:
            raise RuntimeError("实验后端健康检查未通过")
        if health["mode"] == "live" and any(
            health["components"][key]["status"] != "ok"
            for key in ("qdrant", "fabric_gateway")
        ):
            raise RuntimeError("live 评测需要实际运行的 Fabric Gateway 和远程 Qdrant")
        if not args.preseeded:
            seed_corpus(client, read_json(DATASETS / "documents.json"))
        for ratio in RATIOS:
            for question in questions:
                rows.extend(evaluate_case(client, question, ratio, args.top_k))

    ragas = (
        score_ragas(rows, args.ragas_model, args.ragas_embedding_model)
        if args.ragas_model
        else None
    )
    groups = aggregate(rows)
    if ragas:
        for group in groups:
            matching = [
                row["ragas"]
                for row in rows
                if (
                    row["ratio_pct"] == group["ratio_pct"]
                    and row["mode"] == group["mode"]
                )
            ]
            group["ragas"] = {}
            for metric in matching[0]:
                valid = [
                    sample[metric] for sample in matching if sample[metric] is not None
                ]
                group["ragas"][metric] = {
                    "mean": sum(valid) / len(valid) if valid else None,
                    "valid_count": len(valid),
                }

    write_json(
        args.output,
        {
            "generated_at": utc_now(),
            "data_source": health["mode"],
            "runtime_components": health["components"],
            "attack_type": "targeted_poison",
            "top_k": args.top_k,
            "ragas_evaluator": ragas,
            "groups": groups,
            "samples": rows,
        },
    )


if __name__ == "__main__":
    main()
