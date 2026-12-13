"""Check the published artifacts without model calls or a running network."""
import json
from math import ceil
from pathlib import Path

OUTPUTS = Path(__file__).resolve().parents[1] / "outputs"


def load(name):
    return json.loads((OUTPUTS / name).read_text(encoding="utf-8"))


def test_model_trial():
    trial = load("summary.json")["model_trial"]
    answers = load("openai.json")["cases"]
    judgments = load("adoption.json")["cases"]
    assert len(answers) == trial["unique_inputs"] == 160
    assert answers.keys() == judgments.keys()
    for key, vote in judgments.items():
        if vote["adopted"]:
            assert vote["quote"] and vote["quote"] in answers[key]["answer"]
    groups = trial["groups"]
    assert len(groups) == 18
    assert sum(g["questions"] for g in groups) == trial["observations"] == 720
    for group in groups:
        assert len(group["ragas"]) == 4
        assert all(m["valid_count"] == 40 for m in group["ragas"].values())
        assert 0 <= group["adoption_rate"] <= 1


def test_live_timing():
    data = load("live-smoke.json")
    times = sorted(data["latency_ms"])
    assert data["mode"] == "live"
    assert len(times) == data["requests"] == data["valid"] + data["hash_mismatch"]
    for q in (50, 95, 99):
        assert data[f"p{q}_ms"] == times[ceil(len(times) * q / 100) - 1]
