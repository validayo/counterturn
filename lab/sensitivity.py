"""Offline recalibration and exploratory robustness checks from saved synthetic data."""

import argparse
from collections import defaultdict
from pathlib import Path
from statistics import median
import json

from benchmark import apply_fit, compare, key, save, summarize
from model import Run, Policy, workload


def analyze(path):
    observations = json.loads((path / "observations.json").read_text())
    samples = defaultdict(list)
    for record in observations:
        trace = record["trace"]
        if trace["seed"] < 104:
            jobs = {j["id"]: j for j in trace["jobs"]}
            for e in record["observed"]["spans"]:
                samples[jobs[e["id"]]["service"]].append(e["finish"] - e["start"])
    demands = {k: max(3, round(median(v))) for k, v in samples.items()}
    validation = json.loads((path / "validation.json").read_text())
    if demands != {int(k): v for k, v in validation["fitted_service_ms"].items()}:
        raise ValueError("Calibration mismatch")
    held = [r for r in observations if r["trace"]["seed"] >= 104]
    for r, saved in zip(held, validation["held_out"], strict=True):
        obs = r["observed"]
        obs["rows"] = list(map(tuple, obs["rows"]))
        for version in ("nominal", "fitted"):
            tr = r["trace"] if version == "nominal" else apply_fit(r["trace"], demands)
            run = Run(tr).advance(2).branch(Policy(**r["policy"])).advance()
            if compare(run, obs) != saved[version]:
                raise ValueError("Mismatch in held-out prediction")
    base = json.loads((path / "summary.json").read_text())
    cases = {}
    for label in ("nominal", "fitted", "long_outage", "fitted_long_outage"):
        group = defaultdict(list)
        for seed in base["seeds"]:
            trace = workload(seed, base["payments"])
            if "fitted" in label:
                trace = apply_fit(trace, demands)
            if "long_outage" in label:
                trace["outage"] = [10, 100]
            checkpoint = Run(trace).advance(2)
            for w in (2, 6):
                for d in (1, 24):
                    p = Policy(True, w, d)
                    group[key(p)].append(checkpoint.branch(p).advance().metrics())
        cases[label] = {k: summarize(v) for k, v in group.items()}
        if label == "nominal" and any(
            base["summary"]["fault/" + k] != v for k, v in cases[label].items()
        ):
            raise ValueError("Baseline mismatch")
    return cases


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "results",
        type=Path,
        nargs="?",
        default=Path(__file__).resolve().parents[1] / ".local" / "evidence" / "rerun",
    )
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = analyze(args.results)
    if args.out:
        save(args.out, result)
    for label, rows in result.items():
        print(label)
        for policy, m in rows.items():
            print(
                policy,
                "unresolved",
                m["unresolved"],
                "incomplete runs",
                m["incomplete_runs"],
                "mean p95",
                m["p95_ms"],
                "mean confirmations",
                m["confirmed"],
            )
