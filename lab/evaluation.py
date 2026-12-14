"""Evidence extraction and conservative policy selection, independent of executors."""

from collections import defaultdict
from itertools import combinations
from statistics import mean
from math import isfinite
import random
from contracts import audit
from model import percentile
from workloads import HOLDOUT, POLICIES, CAPACITIES


def measure(trace, run, w):
    events = run["events"]
    state = run["state"]
    verdict = audit(trace, state)
    duration = run["duration"]
    paid = {i: t for i, _, t in state["paid"]}
    final = {
        i: t if k == "confirm" else paid.get(i) for i, _, k, c, t in state["ledger"]
    }
    latency = [
        final[j["id"]] - j["at"]
        for j in trace["jobs"]
        if final.get(j["id"]) is not None
    ]
    busy = 0
    starts = 0
    changes = []
    links = []
    last = {}
    disposition = {}
    for index, e in enumerate(events):
        i = e["pid"]
        item = dict(id=index, **e)
        if e["worker"] == "provider":
            item["parent"] = disposition.get(i)
        else:
            delivery = e["delivery"]
            item["parent"] = last.get(delivery)
            last[delivery] = index
            if e["action"] != "disconnect_before" and e.get(
                "intended", e["action"]
            ) in ("refund", "confirm"):
                disposition[i] = index
            busy += e["end"] - e["start"]
            starts += 1
            # A rolled-back transaction is ready again only once its lock is released.
            ready = e["due"]
            if item["parent"] is not None:
                ready = max(ready, events[item["parent"]]["end"])
            changes.extend([(min(ready, e["start"]), 1), (e["start"], -1)])
        links.append(item)
    depth = peak = 0
    pressure = []
    for t, group in grouped(changes):
        depth += group
        peak = max(peak, depth)
        pressure.append([t, depth])
    deliveries = sum(1 + (j["duplicate"] is not None) for j in trace["jobs"])
    metrics = dict(
        **verdict,
        **{f"p{p}": percentile(latency, p) for p in (50, 95, 99)},
        elapsed=duration,
        throughput=1000 * verdict["reconciled"] / duration,
        queue_peak=peak,
        attempts=starts,
        amplification=starts / deliveries,
        recovery=max(0, duration - run["release"]),
        busy=busy,
        utilization=busy / (duration * w),
    )
    result = dict(
        metrics=metrics,
        clock=run["clock"],
        release=run["release"],
        state=state,
        events=links,
        pressure=pressure,
    )
    if "capacity" in run:
        changes = result["capacity"] = run["capacity"]
        area = sum(
            (b[0] - a[0]) * a[2]
            for a, b in zip(changes, changes[1:] + [[duration]], strict=True)
        )
        metrics.update(
            capacity_ms=area,
            peak_workers=max(row[2] for row in changes),
            utilization=busy / area,
        )
    return result


def grouped(changes):
    delta = defaultdict(int)
    for t, d in changes:
        delta[t] += d
    return sorted(delta.items())


def paired(a, b):
    delta = [x - y for x, y in zip(a, b, strict=True)]
    rng = random.Random(977)
    samples = [mean(rng.choices(delta, k=len(delta))) for _ in range(2000)]
    return dict(
        mean=mean(delta), lo=percentile(samples, 2.5), hi=percentile(samples, 97.5)
    )


def eligible(m):
    return not m["violations"] and not m["unresolved"] and m["p95"] is not None


def order(group, key):
    def score(name):
        rows = group[name]
        return (
            mean(r[key]["p95"] for r in rows),
            mean(r[key]["busy"] for r in rows),
            name,
        )

    return sorted(
        [
            name
            for name, rows in group.items()
            if rows and all(eligible(r[key]) for r in rows)
        ],
        key=score,
    )


def decide(rows):
    group = defaultdict(list)
    for r in sorted(rows, key=lambda x: x["seed"]):
        group[r["label"]].append(r)
    names = {f"{p}-{w}" for p in POLICIES for w in CAPACITIES}
    variants = ("model", "late_release", "slow_service", "observed")
    complete = set(group) == names and all(
        [r["seed"] for r in batch] == list(HOLDOUT) for batch in group.values()
    )
    measured = bool(rows) and all(r.get("observed") is not None for r in rows)
    keys = variants if measured else variants[:-1]
    rankings = {k: order(group, k) for k in keys}
    common = set.intersection(*(set(ordering) for ordering in rankings.values()))
    comparisons = {}
    nominal = rankings["model"]
    candidate = nominal[0] if nominal else None
    reasons = {}
    statuses = {}
    for name, batch in group.items():
        evidence = [r[k] for r in batch for k in variants if r.get(k) is not None]
        failures = []
        if any(m["violations"] for m in evidence):
            state = "rejected_safety"
        elif any(m["unresolved"] or m["p95"] is None for m in evidence):
            state = "rejected_incomplete"
        elif not measured:
            state = (
                "model_only"
                if all(r.get("observed") is None for r in rows)
                else "insufficient"
            )
            failures.append("missing independent executions")
        else:
            if any(
                not isfinite(m[key]) or m[key] < 0
                for m in evidence
                for key in ("p95", "recovery", "busy")
            ):
                failures.append("invalid timing evidence")
            if not complete:
                failures.append("incomplete paired grid")
            if name != candidate:
                failures.append("not the nominal leader")
            if any(not o or o[0] != name for o in rankings.values()):
                failures.append("not first in all rankings")
            if any(r["workers"] > 4 for r in batch) or any(
                mean(r[k]["busy"] for r in batch) > 1500 for k in keys
            ):
                failures.append("resource budget")
            if any(m["recovery"] > 1000 for m in evidence):
                failures.append("recovery deadline")
            if any(
                r["error_pct"] is None
                or not isfinite(r["error_pct"])
                or not 0 <= r["error_pct"] <= 20
                or abs(r["model"]["p95"] - r["observed"]["p95"])
                > 0.20 * r["observed"]["p95"]
                for r in batch
            ):
                failures.append("p95 error")
            if name == candidate and complete:
                for other in sorted(common - {name}):
                    d = paired(
                        [r["observed"]["p95"] for r in batch],
                        [r["observed"]["p95"] for r in group[other]],
                    )
                    comparisons[other] = d
                    if d["hi"] >= 0:
                        failures.append("uncertain advantage over " + other)
                if not comparisons:
                    failures.append("no feasible comparator")
            state = "insufficient" if failures else "supported_in_sample"
        statuses[name] = state
        reasons[name] = failures or ([state] if state.startswith("rejected") else [])
    ranking_pairs = list(combinations(sorted(common), 2))
    inversions = (
        sum(
            (nominal.index(a) < nominal.index(b))
            != (rankings["observed"].index(a) < rankings["observed"].index(b))
            for a, b in ranking_pairs
        )
        if measured
        else None
    )
    return dict(
        statuses=statuses,
        reasons=reasons,
        rankings=rankings,
        pair_inversions=inversions,
        comparable_pairs=len(ranking_pairs),
        differences=comparisons,
        recommendation=next(
            (n for n, v in statuses.items() if v == "supported_in_sample"), None
        ),
    )
