"""Run the decision gate. No network or third-party dependencies."""

from collections import Counter, defaultdict
from dataclasses import asdict
from pathlib import Path
from statistics import mean, median
from time import perf_counter, process_time
import argparse
import asyncio
import json
import os
import platform
import random
import sqlite3
import tracemalloc

from model import Policy, Run, digest, percentile, workload
from reference import prescribed, timed


def save(path, data):
    path.write_text(
        json.dumps(data, indent=2, sort_keys=True, allow_nan=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def key(p):
    return f"{'guard' if p.atomic else 'stale'}-{p.workers}-{p.backoff}"


def paired(a, b):
    """Paired bootstrap, resampling entire seed pairs."""
    delta = [x["p95_ms"] - y["p95_ms"] for x, y in zip(a, b, strict=True)]
    rng = random.Random(411)
    means = [sum(rng.choices(delta, k=len(delta))) / len(delta) for _ in range(5000)]
    return dict(
        mean_ms=mean(delta), lo=percentile(means, 2.5), hi=percentile(means, 97.5)
    )


def summarize(group):
    errors = Counter(name for m in group for name, _ in m["violations"])
    result = dict(
        runs=len(group),
        offending_entities=dict(errors),
        unsafe_runs=sum(bool(m["violations"]) for m in group),
        incomplete_runs=sum(bool(m["missing"]) for m in group),
        unresolved=sum(len(m["missing"]) for m in group),
    )
    for field in (
        "confirmed",
        "reconciled",
        "p50_ms",
        "p95_ms",
        "p99_ms",
        "max_queue",
        "amplification",
        "retries",
        "recovery_ms",
        "busy_ms",
        "throughput_s",
    ):
        vals = [m[field] for m in group if m[field] is not None]
        result[field] = round(mean(vals), 4) if vals else None
    return result


def minimize(trace, policy, signature):
    """Greedy 1-minimization over accepted jobs, preserving named entity."""
    jobs = trace["jobs"][:]
    changed = True
    while changed and len(jobs) > 1:
        changed = False
        for j in jobs:
            smaller = [x for x in jobs if x != j]
            test = Run(dict(trace, jobs=smaller)).advance(2).branch(policy).advance()
            if signature in test.metrics()["violations"]:
                jobs = smaller
                changed = True
                break
    return dict(trace, jobs=jobs)


def artifact(run):
    return dict(
        policy=asdict(run.policy),
        events=run.log,
        ledger=run.rows,
        metrics=run.metrics(),
        sha256=run.fingerprint(),
        sql=prescribed(run),
    )


def simulate(path, seeds, count):
    groups, runs, pairs = defaultdict(list), [], {}
    witness = None
    policies = [Policy(g, w, d) for g in (False, True) for w in (2, 6) for d in (1, 24)]
    for seed in seeds:
        for mode in ("clean", "fault"):
            trace = workload(seed, count, mode == "fault")
            base = Run(trace).advance(2)
            fork = base.fingerprint()
            branches = {}
            for p in policies:
                if mode == "clean" and p.backoff != 24:
                    continue
                branch = base.branch(p).advance()
                second = Run(trace).advance(2).branch(p).advance()
                metrics = branch.metrics()
                label = mode + "/" + key(p)
                proof = prescribed(branch)
                record = dict(
                    seed=seed,
                    scenario=label,
                    policy=asdict(p),
                    input_sha256=digest(trace),
                    checkpoint_sha256=fork,
                    run_sha256=branch.fingerprint(),
                    repeated=branch.fingerprint() == second.fingerprint(),
                    sql=proof,
                    metrics=metrics,
                )
                if p == Policy():
                    record["resume_equal"] = (
                        branch.fingerprint() == Run(trace).advance().fingerprint()
                    )
                groups[label].append(metrics)
                runs.append(record)
                if seed == seeds[0] and mode == "fault":
                    branches[key(p)] = artifact(branch)
                if not witness and mode == "fault" and metrics["violations"]:
                    signature = next(
                        (s for s in metrics["violations"] if s[0] == "slot_conflict"),
                        None,
                    )
                    if signature:
                        small = minimize(trace, p, signature)
                        prefix = Run(small).advance(2)
                        fixed = Policy(True, p.workers, p.backoff)
                        witness = dict(
                            signature=signature,
                            trace=small,
                            fork_ms=2,
                            vulnerable=artifact(prefix.branch(p).advance()),
                            guarded=artifact(prefix.branch(fixed).advance()),
                        )
            if base.fingerprint() != fork:
                raise RuntimeError("Branch mutated checkpoint")
            if branches:
                save(
                    path / "branches.json",
                    dict(
                        trace=trace,
                        fork_ms=2,
                        checkpoint_sha256=fork,
                        prefix=base.log,
                        branches=branches,
                    ),
                )
    if witness:
        save(path / "witness.json", witness)
    summaries = {k: summarize(v) for k, v in groups.items()}
    feasible = [
        k
        for k, s in summaries.items()
        if k.startswith("fault/") and not s["unsafe_runs"] and not s["incomplete_runs"]
    ]
    feasible.sort(key=lambda k: (summaries[k]["p95_ms"], summaries[k]["busy_ms"]))
    if feasible:
        for other in feasible[1:]:
            pairs[other] = paired(groups[feasible[0]], groups[other])
    report = dict(
        seeds=list(seeds),
        payments=count,
        runs=len(runs),
        repeated=sum(r["repeated"] for r in runs),
        resume_checks=sum("resume_equal" in r for r in runs),
        resume_failures=sum(not r.get("resume_equal", True) for r in runs),
        sql_mismatches=sum(
            not r["sql"]["rows_equal"] or bool(r["sql"]["different_commits"])
            for r in runs
        ),
        witness_found=bool(witness),
        summary=summaries,
        feasible_in_order=feasible,
        fastest_minus_other_p95=pairs,
        runs_digest=digest(runs),
    )
    save(path / "runs.json", runs)
    save(path / "summary.json", report)
    return report


def performance(count):
    trace = workload(88, count)
    p = Policy(True, 6, 24)

    def execute():
        return Run(trace).advance(2).branch(p).advance()

    run = execute()
    laps = []
    start = process_time()
    for _ in range(5):
        mark = perf_counter()
        for _ in range(100):
            execute()
        laps.append(perf_counter() - mark)
    cpu = process_time() - start
    tracemalloc.start()
    sample = execute()
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    return dict(
        python=platform.python_version(),
        sqlite=sqlite3.sqlite_version,
        platform=platform.system(),
        architecture=platform.machine(),
        logical_cpus=os.cpu_count(),
        cpu=platform.processor(),
        batch_runs=100,
        seconds=laps,
        cpu_seconds=cpu,
        peak_traced_bytes=peak,
        events_per_run=len(sample.log),
        seed=88,
        policy=asdict(p),
        transitions_s=100 * len(run.log) / median(laps),
    )


def compare(run, observation):
    def winners(rows):
        return {s: pid for pid, s, status in rows if status == "confirm"}

    a, b = winners(run.rows), winners(observation["rows"])
    p95 = run.metrics()["p95_ms"]
    actual = observation["p95_ms"]
    return dict(
        predicted_p95=p95,
        measured_p95=actual,
        ape_pct=100 * abs(p95 - actual) / actual
        if actual and p95 is not None
        else None,
        disagree_slots=sorted(s for s in a.keys() | b.keys() if a.get(s) != b.get(s)),
        differing_effects=len(set(run.rows) ^ set(observation["rows"])),
    )


async def validation(path, count):
    # Independent training burst. Estimate one integer demand per nominal service class.
    samples = defaultdict(list)
    raw, checks = [], []
    demands = {}
    for seed in range(100, 110):
        trace = workload(seed, count)
        for w in (2, 6) if seed % 2 == 0 else (6, 2):
            p = Policy(True, w, 24)
            result = await timed(trace, p)
            raw.append(dict(trace=trace, policy=asdict(p), observed=result))
            if seed < 104:
                for event in result["spans"]:
                    nominal = trace["jobs"][event["id"]]["service"]
                    samples[nominal].append(event["finish"] - event["start"])
            else:
                fitted = apply_fit(trace, demands)
                checks.append(
                    dict(
                        seed=seed,
                        workers=w,
                        violations=result["violations"],
                        missing=result["missing"],
                        nominal=compare(
                            Run(trace).advance(2).branch(p).advance(), result
                        ),
                        fitted=compare(
                            Run(fitted).advance(2).branch(p).advance(), result
                        ),
                    )
                )
        if seed == 103:
            demands = {k: max(3, round(median(v))) for k, v in samples.items()}
    save(path / "observations.json", raw)
    summary = dict(fitted_service_ms=demands, held_out=checks)
    for variant in ("nominal", "fitted"):
        diffs = [r[variant] for r in checks]
        errors = [d["ape_pct"] for d in diffs if d["ape_pct"] is not None]
        summary[variant] = dict(
            mean_ape_pct=mean(errors) if errors else None,
            over_20=sum(e > 20 for e in errors),
            winner_mismatch_runs=sum(bool(d["disagree_slots"]) for d in diffs),
            slot_mismatches=sum(len(d["disagree_slots"]) for d in diffs),
        )
    save(path / "validation.json", summary)
    return {k: v for k, v in summary.items() if k != "held_out"}


def apply_fit(trace, demands):
    return dict(
        trace,
        jobs=[
            dict(j, service=demands.get(j["service"], j["service"]))
            for j in trace["jobs"]
        ],
    )


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parents[1] / ".local" / "evidence" / "rerun",
    )
    args.add_argument("--seeds", type=int, default=40)
    args.add_argument("--count", type=int, default=48)
    args.add_argument("--timed", action="store_true")
    cfg = args.parse_args()
    if cfg.seeds < 1 or cfg.count < 1:
        args.error("count and seeds must be positive")
    cfg.out.mkdir(exist_ok=True, parents=True)
    report = simulate(cfg.out, range(cfg.seeds), cfg.count)
    print(
        {k: v for k, v in report.items() if k not in ("summary", "seeds")}, flush=True
    )
    save(cfg.out / "performance.json", performance(cfg.count))
    if cfg.timed:
        print(asyncio.run(validation(cfg.out, cfg.count)))
    if (
        report["sql_mismatches"]
        or report["resume_failures"]
        or report["repeated"] != report["runs"]
    ):
        raise SystemExit("Integrity check failed")
