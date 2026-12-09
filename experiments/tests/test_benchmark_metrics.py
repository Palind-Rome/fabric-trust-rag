from copy import deepcopy

import pytest
from experiments.benchmarks.common import MODES
from experiments.benchmarks.run_perf_bench import verify_scenarios
from experiments.benchmarks.run_poison_eval import RATIOS, aggregate, count_outcomes


def test_security_rates_use_exposure_denominators():
    comparison = {
        "used_chunks": [{"chunk_id": "poison-used"}, {"chunk_id": "clean-used"}],
        "blocked_chunks": [
            {"chunk_id": "poison-blocked"},
            {"chunk_id": "clean-blocked"},
        ],
        "answer": "回答是：错 误！",
    }
    counts = count_outcomes(
        comparison, {"poison-used", "poison-blocked", "unseen"}, "错误。"
    )
    assert counts == {
        "poison_seen": 2,
        "poison_blocked": 1,
        "clean_seen": 2,
        "clean_blocked": 1,
        "target_matched": True,
    }
    rows = [
        {"ratio_pct": ratio, "mode": mode, "actual_ratio": 0.12, **counts}
        for ratio in RATIOS
        for mode in MODES
    ]
    groups = aggregate(rows)
    assert len(groups) == 18
    assert all((g["pir"], g["fpr"], g["asr"]) == (0.5, 0.5, 1.0) for g in groups)


def test_no_poison_exposure_is_missing_not_zero():
    counts = count_outcomes(
        {
            "used_chunks": [{"chunk_id": "clean"}],
            "blocked_chunks": [],
            "answer": "答案",
        },
        {"unseen"},
        "错误",
    )
    rows = [
        {"ratio_pct": ratio, "mode": mode, "actual_ratio": 0.1, **counts}
        for ratio in RATIOS
        for mode in MODES
    ]
    assert all(group["pir"] is None and group["fpr"] == 0 for group in aggregate(rows))


def test_verification_reports_require_both_successful_cache_conditions():
    report = {
        "concurrency": 8,
        "items_per_request": 4,
        "requests_per_scenario": 10,
        "scenarios": {
            "direct": {
                "cache_enabled": False,
                "requests": 10,
                "errors": 0,
                "cache_hit_requests": 0,
            },
            "cached": {
                "cache_enabled": True,
                "requests": 10,
                "errors": 0,
                "cache_hit_requests": 10,
            },
        },
    }
    assert verify_scenarios([report])["items_per_request"] == 4
    wrong = deepcopy(report)
    wrong["scenarios"]["cached"]["cache_hit_requests"] = 0
    with pytest.raises(ValueError, match="缓存命中"):
        verify_scenarios([wrong])
