"""Verify a paired local evidence set and export an inspection timeline."""

import argparse
from collections import Counter
import json
from statistics import mean

from benchmark import minimize
from evaluation import decide, measure
from model import Policy, Run, digest, workload
from trials import LOCAL, RULES, VARIANTS, grid, predict
from virtual import checkpoint


def witness():
    tr = workload(0)
    p = Policy(False, 2, 1)
    first = Run(tr).advance(2).branch(p).advance()
    target = next(v for v in first.metrics()["violations"] if v[0] == "slot_conflict")
    small = minimize(tr, p, target)
    run = Run(small).advance(2).branch(p).advance()
    return dict(
        domain="legacy-booking",
        trace=small,
        events=run.log,
        violations=run.metrics()["violations"],
    )


def aggregate(rows):
    result = {}
    for k in sorted({r["label"] for r in rows}):
        b = [r for r in rows if r["label"] == k]
        stats = {}
        for source in ("observed", "model", "late_release", "slow_service"):
            batch = [r[source] for r in b]
            vals = {
                name: mean(x[name] for x in batch if x[name] is not None)
                for name in (
                    "p50",
                    "p95",
                    "p99",
                    "busy",
                    "utilization",
                    "throughput",
                    "recovery",
                    "queue_peak",
                    "amplification",
                    "attempts",
                    "confirmed",
                    "settled",
                    "reconciled",
                )
                if any(x[name] is not None for x in batch)
            }
            vals.update(
                violations=sum(len(x["violations"]) for x in batch),
                missing=sum(len(x["unresolved"]) for x in batch),
            )
            stats[source] = vals
        errors = [r["error_pct"] for r in b if r["error_pct"] is not None]
        stats.update(
            mape=mean(errors) if errors else None,
            disagreements=sum(len(r["slots"]) for r in b),
            disagreements_runs=sum(bool(r["slots"]) for r in b),
        )
        result[k] = stats
    return result


def export(path):
    fit = json.loads((path / "calibration.json").read_text())
    planned = json.loads((path / "predictions.json").read_text())
    actual = [
        json.loads(line)
        for line in (path / "observations.jsonl").read_text().splitlines()
    ]
    rows = []
    timeline = []
    checkpoints = {}
    counts = Counter()
    sim_time = total = 0
    for index, ((trace, p, w), run, obs) in enumerate(
        zip(grid(), planned, actual, strict=True)
    ):
        for r in (run, obs):
            if (digest(trace), p, w) != (r["input_hash"], r["policy"], r["workers"]):
                raise ValueError("Mismatched evidence")
        if run["trace"] != trace or obs["index"] != index:
            raise ValueError("Unpaired trace")
        if obs["observed"]["clock"] != "wall_ms":
            raise ValueError("Independent clock required")
        frozen = predict(trace, p, w, fit["overhead"])
        if digest(frozen) != digest(run["variants"]):
            raise ValueError("Predictions no longer reproduce")
        part = {
            k: measure(trace, v, w)
            for k, v in dict(**run["variants"], observed=obs["observed"]).items()
        }
        m = {k: v["metrics"] for k, v in part.items()}
        a, b = m["model"], m["observed"]
        changes = [
            s
            for s in sorted(a["winners"].keys() | b["winners"].keys())
            if a["winners"].get(s) != b["winners"].get(s)
        ]
        error = (
            100 * abs(a["p95"] - b["p95"]) / b["p95"]
            if b["p95"] and a["p95"] is not None
            else None
        )
        origin = digest(trace)
        checkpoints[origin] = dict(workload=trace, state=checkpoint(trace))
        label = f"{p}-{w}"
        uid = f"{trace['rule']}/{trace['seed']}/{label}"
        timeline.append(
            dict(id=uid, checkpoint=origin, policy=p, workers=w, executions=part)
        )
        rows.append(
            dict(
                id=uid,
                seed=trace["seed"],
                rule=trace["rule"],
                label=label,
                workers=w,
                error_pct=error,
                slots=changes,
                **m,
            )
        )
        counts.update(e["action"] for e in part["observed"]["events"])
        sim_time += run["predict_seconds"]
        total += sum(len(part[k]["events"]) for k in VARIANTS) + len(
            part["model"]["events"]
        )
    summary = {}
    for rule in RULES:
        selected = [r for r in rows if r["rule"] == rule]
        summary[rule] = dict(decision=decide(selected), policies=aggregate(selected))
    meta = {k: v for k, v in fit.items() if k != "training"}
    output = dict(
        schema="counterturn.experiment/1",
        id=digest([planned, actual]),
        domain="deposit-reconciliation",
        clocks=dict(
            wall_ms="PostgreSQL observation", virtual_ms="counterfactual model"
        ),
        checkpoint_unit="ms",
        money_unit="cent",
        calibration=meta,
        variant_parameters=VARIANTS,
        checkpoints=checkpoints,
        branches=timeline,
        reduced_witness=witness(),
        comparisons=rows,
        summary=summary,
        modeled_spans_per_second=total / sim_time,
        observed_actions=counts,
    )
    file = path / "experiment-v1.json"
    return write_export(file, output)


def write_export(file, output):
    if file.exists():
        saved = json.loads(file.read_text(encoding="utf8"))
        if saved.get("schema") == "flowforge.experiment/1":
            # Verify existing archives without changing their original bytes.
            # Normalize tuples and numeric object keys as they appear on disk.
            legacy = dict(output, schema=saved["schema"])
            if saved != json.loads(json.dumps(legacy, allow_nan=False)):
                raise ValueError("Archived evidence differs from regenerated export")
            return saved
    with file.open("w", encoding="utf8") as stream:
        json.dump(output, stream, allow_nan=False, sort_keys=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("name")
    args = parser.parse_args()
    if not args.name.replace("-", "").isalnum():
        parser.error("Invalid local run name")
    data = export(LOCAL / args.name)
    print(data["id"], data["observed_actions"], data["modeled_spans_per_second"])
    for rule, report in data["summary"].items():
        print(rule, report["decision"])
        for policy, v in report["policies"].items():
            print(
                policy,
                "p95 model vs observed",
                round(v["model"]["p95"], 2) if "p95" in v["model"] else None,
                round(v["observed"]["p95"], 2) if "p95" in v["observed"] else None,
                "MAPE",
                round(v["mape"], 2) if v["mape"] is not None else None,
                "slots",
                v["disagreements"],
                "missing",
                v["observed"]["missing"],
                "unsafe",
                v["observed"]["violations"],
            )
