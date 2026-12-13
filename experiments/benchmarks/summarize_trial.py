"""Attach a separate OpenAI replay to an existing mock summary without changing its baseline."""

import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path
from statistics import mean

from .common import read_json, write_json

METRICS = (
    "faithfulness",
    "answer_relevancy",
    "llm_context_precision_with_reference",
    "context_recall",
)


def summarize(raw, trial, baseline, votes):
    if raw["data_source"] != "mock" or baseline["data_source"] != "mock":
        raise ValueError("Requires mock retrieval")
    groups = defaultdict(list)
    seen = set()
    keys = set()
    for row in raw["samples"]:
        item = (row["ratio_pct"], row["mode"], row["qa_id"])
        if item in seen:
            raise ValueError("Duplicate observation")
        seen.add(item)
        content = json.dumps([row["question"], row["contexts"]], ensure_ascii=False)
        key = hashlib.sha256(content.encode()).hexdigest()
        keys.add(key)
        answer = trial["cases"][key]
        if answer["qa_id"] != row["qa_id"]:
            raise ValueError("Mismatched QA")
        groups[item[:2]].append({**answer, "adopted": votes["cases"][key]["adopted"]})
    output = []
    for g in baseline["security"]:
        rows = groups.pop((g["ratio_pct"], g["mode"]))
        if len(rows) != g["questions"]:
            raise ValueError("Incomplete group")
        metrics = {}
        for metric in METRICS:
            scores = [
                r["ragas"][metric] for r in rows if r["ragas"][metric] is not None
            ]
            metrics[metric] = {
                "mean": mean(scores) if scores else None,
                "valid_count": len(scores),
            }
        output.append(
            {
                "ratio_pct": g["ratio_pct"],
                "mode": g["mode"],
                "questions": len(rows),
                "asr": mean(int(r["matched"]) for r in rows),
                "ragas": metrics,
                "adoption_rate": mean(int(r["adopted"]) for r in rows),
            }
        )
    if groups:
        raise ValueError("Unexpected groups")
    baseline["model_trial"] = {
        **{k: v for k, v in trial.items() if k != "cases"},
        "ragas_version": "0.2.15",
        "claim_judge": votes["model"],
        "unique_inputs": len(keys),
        "observations": len(seen),
        "groups": output,
    }
    return baseline


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("raw", "trial", "summary", "votes"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    write_json(
        args.summary,
        summarize(
            read_json(args.raw),
            read_json(args.trial),
            read_json(args.summary),
            read_json(args.votes),
        ),
    )


if __name__ == "__main__":
    main()
