"""Freeze the prediction grid before capturing any independent holdout outcomes."""

import argparse
import json
import platform
import random
from pathlib import Path
from statistics import median
from time import perf_counter

from cluster import disposable
from merchant import initialize, observe
from model import digest
from virtual import checkpoint, simulate
from workloads import cohort, CALIBRATION, HOLDOUT, POLICIES, CAPACITIES

VARIANTS = {"model": {}, "late_release": {"late": 40}, "slow_service": {"extra": 5}}
RULES = ("race", "priority")
LOCAL = Path(__file__).resolve().parents[1] / ".local" / "evidence"


def save(file, obj):
    with file.open("x", encoding="utf8") as out:
        json.dump(obj, out, sort_keys=True, allow_nan=False)


def calibrate(cluster):
    samples = []
    training = []
    for seed in CALIBRATION:
        trace = cohort(seed)
        actual = observe(cluster, trace, "durable", 2)
        training.append(dict(trace=trace, observed=actual))
        for e in actual["events"]:
            if e["action"] in ("confirm", "refund") and e["attempt"] == 0:
                excess = (
                    e["end"]
                    - e["start"]
                    - trace["jobs"][e["pid"]]["service"]
                    - trace["lock_ms"]
                )
                if excess > 0:
                    samples.append(excess)
    return dict(
        training=training,
        overhead=min(20, round(median(samples))) if samples else 0,
        calibration_count=len(samples),
    )


def grid():
    for seed in HOLDOUT:
        group = [(rule, p, w) for rule in RULES for p in POLICIES for w in CAPACITIES]
        random.Random(seed).shuffle(group)
        for rule, p, w in group:
            yield cohort(seed, rule), p, w


def predict(trace, p, w, overhead):
    base = checkpoint(trace)
    outputs = {
        name: simulate(trace, base, p, w, overhead, **delta)
        for name, delta in VARIANTS.items()
    }
    if (
        base != checkpoint(trace)
        or simulate(trace, base, p, w, overhead) != outputs["model"]
    ):
        raise ValueError("Non-deterministic branch")
    return outputs


def collect(path):
    path.mkdir(parents=True, exist_ok=False)
    with disposable() as cluster:
        initialize(cluster)
        fit = calibrate(cluster)
        with cluster.connect() as db:
            fit.update(
                postgres=db.info.server_version,
                python=platform.python_version(),
                os=platform.system(),
            )
        save(path / "calibration.json", fit)
        print("calibration", fit["calibration_count"], fit["overhead"], flush=True)
        planned = []
        for trace, p, w in grid():
            start = perf_counter()
            predictions = predict(trace, p, w, fit["overhead"])
            elapsed = perf_counter() - start
            planned.append(
                dict(
                    trace=trace,
                    policy=p,
                    workers=w,
                    variants=predictions,
                    predict_seconds=elapsed,
                    input_hash=digest(trace),
                )
            )
        save(path / "predictions.json", planned)
        with (path / "observations.jsonl").open("x", encoding="utf8") as file:
            for index, row in enumerate(planned):
                measured = observe(cluster, row["trace"], row["policy"], row["workers"])
                file.write(
                    json.dumps(
                        dict(
                            index=index,
                            input_hash=row["input_hash"],
                            policy=row["policy"],
                            workers=row["workers"],
                            observed=measured,
                        ),
                        allow_nan=False,
                    )
                    + "\n"
                )
                file.flush()
                if (index + 1) % 20 == 0:
                    print("Observed", index + 1, "of", len(planned), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("name")
    args = parser.parse_args()
    if not args.name.replace("-", "").isalnum():
        parser.error("Choose a fresh local run name")
    collect(LOCAL / args.name)
