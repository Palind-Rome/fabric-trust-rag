"""Render experiment charts from the JSON reports and export the frontend summary."""

import argparse
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt

from .common import MODES, OUTPUTS, read_json, utc_now, write_json

NAMES = {
    "traditional": "Traditional",
    "basic_blockchain": "Basic blockchain",
    "trusted": "Trusted",
}
COLORS = ("#536985", "#bf6538", "#167c73")
FILES = ("security_rates", "rag_latency", "verification_latency", "gateway_throughput")


def save(fig, output, name, source):
    fig.suptitle(
        f"{source.upper()}  |  {fig.get_suptitle()}",
        x=0.06,
        ha="left",
        fontweight="bold",
        fontsize=13,
    )
    fig.tight_layout(rect=(0.02, 0.01, 0.98, 0.93))
    for suffix in ("png", "svg"):
        path = output / f"{name}.{suffix}"
        fig.savefig(path, dpi=300, facecolor="white")
        if suffix == "svg":
            lines = path.read_text(encoding="utf-8").splitlines()
            path.write_text(
                "\n".join(line.rstrip() for line in lines) + "\n", encoding="utf-8"
            )
    plt.close(fig)


def percent(value):
    return 100 * value if value is not None else float("nan")


def security(groups, output, source):
    fig, axes = plt.subplots(1, 3, figsize=(11, 3.6), sharex=True, sharey=True)
    fig.suptitle("Security outcomes by nominal poison ratio")
    for axis, name in zip(axes, ("pir", "asr", "fpr"), strict=True):
        for mode, color, offset, marker in zip(
            MODES, COLORS, (-0.38, 0, 0.38), ("o", "s", "^"), strict=True
        ):
            rows = [row for row in groups if row["mode"] == mode]
            axis.plot(
                [r["ratio_pct"] + offset for r in rows],
                [percent(r[name]) for r in rows],
                marker=marker,
                markersize=4,
                color=color,
                label=NAMES[mode],
            )
        axis.set(title=name.upper(), xlabel="Nominal poison ratio (%)", ylim=(-5, 105))
        axis.set_xticks(sorted({r["ratio_pct"] for r in groups}))
        axis.grid(axis="y", alpha=0.2)
    axes[0].set_ylabel("Rate (%)")
    axes[-1].legend(loc="upper left", fontsize=8)
    save(fig, output, FILES[0], source)


def rag_latency(performance, output, source):
    fig, axis = plt.subplots(figsize=(7.8, 3.8))
    fig.suptitle("Mean latency by RAG stage")
    rows = performance["rag_latency"]
    x = range(len(rows))
    for index, (stage, color) in enumerate(
        zip(
            ("retrieval", "verification", "generation", "total"),
            (*COLORS, "#453c62"),
            strict=True,
        )
    ):
        axis.bar(
            [i + (index - 1.5) * 0.19 for i in x],
            [r["mean_ms"][stage] for r in rows],
            width=0.18,
            label=stage,
            color=color,
        )
    axis.set(
        xticks=list(x),
        xticklabels=[NAMES[r["mode"]] for r in rows],
        ylabel="Milliseconds",
    )
    axis.legend(frameon=False, ncols=2)
    axis.grid(axis="y", alpha=0.2)
    save(fig, output, FILES[1], source)


def gateway(performance, output, source):
    scenarios = performance["verification"]["scenarios"]
    fig, axis = plt.subplots(figsize=(7.8, 3.8))
    fig.suptitle("Gateway batch verification latency")
    for index, label in enumerate(("direct", "cached")):
        axis.bar(
            [x + (index - 0.5) * 0.32 for x in range(3)],
            [scenarios[label][f"{p}_ms"] for p in ("p50", "p95", "p99")],
            width=0.30,
            label=label,
            color=COLORS[index],
        )
    axis.set(xticks=[0, 1, 2], xticklabels=["P50", "P95", "P99"], ylabel="Milliseconds")
    axis.legend(frameon=False)
    axis.grid(axis="y", alpha=0.2)
    save(fig, output, FILES[2], source)

    fig, axis = plt.subplots(figsize=(7.8, 3.8))
    fig.suptitle("Gateway verification and registration throughput")
    axis.bar(
        ["Verify · direct", "Verify · cached", "Register"],
        [
            scenarios["direct"]["tps"],
            scenarios["cached"]["tps"],
            performance["gateway_write"]["tps"],
        ],
        color=COLORS,
    )
    axis.set_ylabel("Successful requests / second")
    axis.grid(axis="y", alpha=0.2)
    save(fig, output, FILES[3], source)


def ragas_chart(groups, output, source):
    metrics = list(groups[0]["ragas"])
    fig, axes = plt.subplots(2, 2, figsize=(9, 6.2), sharex=True, sharey=True)
    fig.suptitle("Ragas scores by nominal poison ratio")
    for axis, metric in zip(axes.flat, metrics, strict=True):
        for mode, color in zip(MODES, COLORS, strict=True):
            rows = [g for g in groups if g["mode"] == mode]
            scores = [r["ragas"][metric]["mean"] for r in rows]
            axis.plot(
                [r["ratio_pct"] for r in rows],
                [s if s is not None else float("nan") for s in scores],
                marker="o",
                color=color,
                label=NAMES[mode],
            )
        axis.set(
            title=metric.replace("_", " "),
            xlabel="Nominal poison ratio (%)",
            ylim=(-0.04, 1.04),
        )
        axis.grid(axis="y", alpha=0.2)
    axes[0, 1].legend(loc="upper left", frameon=False, fontsize=8)
    save(fig, output, "ragas_scores", source)


def build_summary(poison, performance, output):
    source = poison["data_source"]
    if source != performance["data_source"] or source not in {"mock", "live"}:
        raise ValueError("评测与性能结果必须来自同一运行模式")
    output.mkdir(parents=True, exist_ok=True)
    security(poison["groups"], output, source)
    rag_latency(performance, output, source)
    gateway(performance, output, source)
    charts = list(FILES)
    if poison["ragas_evaluator"]:
        ragas_chart(poison["groups"], output, source)
        charts.append("ragas_scores")
    else:
        for suffix in ("png", "svg"):
            (output / f"ragas_scores.{suffix}").unlink(missing_ok=True)
    summary = {
        "schema_version": 1,
        "generated_at": utc_now(),
        "data_source": source,
        "conditions": {
            "top_k": poison["top_k"],
            "attack_type": poison["attack_type"],
            "runtime_components": poison["runtime_components"],
            "ragas_evaluator": poison["ragas_evaluator"],
        },
        "security": poison["groups"],
        "performance": performance,
        "charts": {
            name: {fmt: f"{name}.{fmt}" for fmt in ("png", "svg")} for name in charts
        },
    }
    write_json(output / "summary.json", summary)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--poison", type=Path, default=OUTPUTS / "raw" / "poison.json")
    parser.add_argument(
        "--performance", type=Path, default=OUTPUTS / "raw" / "performance.json"
    )
    parser.add_argument("--output-dir", type=Path, default=OUTPUTS)
    args = parser.parse_args()
    build_summary(read_json(args.poison), read_json(args.performance), args.output_dir)


if __name__ == "__main__":
    main()
