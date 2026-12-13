"""Bounded search units. Each request replays one fully specified candidate."""

from itertools import product
from math import isfinite, prod

from evaluation import utility

MAX_CANDIDATES = 24
AXES = ("workers", "policy", "delay", "budget")


def choices(grid):
    return enumerate_grid(
        grid,
        AXES,
        dict(workers=(1, 8), delay=(1, 60), budget=(0, 5)),
        {"policy": ("fixed", "backoff", "jitter")},
    )


def enumerate_grid(grid, axes, limits, enums):
    if type(grid) is not dict or grid.keys() != set(axes):
        raise ValueError("Grid axes")

    for axis, values in grid.items():
        if type(values) is not list or not 1 <= len(values) <= MAX_CANDIDATES:
            raise ValueError("Grid size")
        for value in values:
            if axis in enums:
                if value not in enums[axis]:
                    raise ValueError(axis)
            else:
                lo, hi = limits[axis]
                if type(value) is not int or not lo <= value <= hi:
                    raise ValueError(axis)
        if len(values) != len(set(values)):
            raise ValueError("Duplicate value")
    if prod(map(len, grid.values())) > MAX_CANDIDATES:
        raise ValueError("Candidate limit")
    return list(product(*(sorted(grid[key]) for key in axes)))


def summarize(result, parent, config, constraints=None):
    m = result["run"]["metrics"]
    before, after = parent["metrics"]["winners"], m["winners"]
    changes = sorted(
        k for k in before.keys() | after.keys() if before.get(k) != after.get(k)
    )
    reasons = list(m["violations"])
    if m["unresolved"]:
        reasons.append(f"{len(m['unresolved'])} unresolved")
    if m["reconciled"] != config["count"]:
        reasons.append("Incomplete reconciliation")
    quality = utility(result["trace"], result["run"]["state"], m)
    if m.get("horizon_limited"):
        reasons.append("Observation window ended")
    if constraints is not None:
        if (
            type(constraints) is not dict
            or constraints.keys() != {"minimum", "maxExpired"}
            or any(type(v) is not int or not 0 <= v <= 48 for v in constraints.values())
        ):
            raise ValueError("Outcome bounds")
        if (quality["valid_confirmations"] or 0) < constraints["minimum"]:
            reasons.append("Confirmation minimum missed")
        if quality["expired_refunds"] > constraints["maxExpired"]:
            reasons.append("Expired refund limit exceeded")
    capacity = m.get("capacity_ms", m["elapsed"] * config["workers"])
    recovery = m["recovery"] if config["duration"] else 0
    objectives = [m["p95"], capacity, m["busy"], m["amplification"], recovery]
    if any(v is None or not isfinite(v) or v < 0 for v in objectives):
        reasons.append("Missing or invalid objective")
    return dict(
        id=result["id"],
        workload=result["workload"],
        step=result["step"],
        metrics=m,
        changed=changes,
        utility=quality,
        objectives=objectives,
        reasons=reasons,
        exhausted=len(result["run"]["state"]["exhausted"]),
    )
