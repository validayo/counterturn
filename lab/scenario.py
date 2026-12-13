"""Closed synthetic scenarios with deterministic, server-derived checkpoint boundaries."""

import json
import random
import sys

import inventory
from engine import fields
from evaluation import measure
from exploration import choices, summarize
from model import digest
from virtual import begin, checkpoint, resume

LIMIT = 1024 * 1024
RANGES = dict(
    seed=(0, 999999),
    count=(2, 48),
    gap=(0, 20),
    workers=(1, 8),
    service=(1, 40),
    start=(0, 300),
    duration=(0, 500),
    duplicate=(0, 100),
    loss=(0, 100),
    expiry=(5, 1500),
)
RETRY = dict(budget=(0, 5), delay=(1, 60))


def strategy(value):
    fields(value, RETRY, {"policy"})
    if value["policy"] not in ("fixed", "backoff", "jitter"):
        raise ValueError("policy")
    return value


def scenario(c):
    fields(c, RANGES, {"rule", "retry"})
    strategy(c["retry"])
    if c["rule"] not in ("priority", "race"):
        raise ValueError("rule")
    rng = random.Random(c["seed"])
    jobs = []
    for i in range(c["count"]):
        at = i * c["gap"]
        duplicate = rng.randrange(100) < c["duplicate"]
        offset = rng.randint(1, 12)
        jobs.append(
            dict(
                id=i,
                slot=i // 2,
                at=at,
                expires=at + c["expiry"],
                cents=rng.randint(100, 5000),
                service=c["service"],
                duplicate=offset if duplicate else None,
                drop_ack=rng.randrange(100) < c["loss"],
            )
        )
    return dict(
        seed=c["seed"],
        rule=c["rule"],
        jobs=jobs,
        disconnect="none",
        lock_ms=1,
        failure_start=c["start"],
        outage_ms=c["start"] + c["duration"] if c["duration"] else 0,
    )


DEPTH = 4


def freeze(source, at, parent=None, **decision):
    if type(at) is not int or not source["now"] < at < 100000:
        raise ValueError("Invalid boundary")
    stock = source["schema"] == inventory.VERSION
    advance = inventory.resume if stock else resume
    snap = json.loads(json.dumps(advance(source, stop=at, **decision)))
    point = dict(
        at=at,
        id=digest(snap if parent is None else [parent, snap]),
        active=len(snap["busy"]),
        recorded=len(snap["events"]),
        waiting=sum(item[0] <= at for item in snap["queue"]),
        pending=len(snap["queue"]),
    )
    if stock:
        point["reserved"] = sum(v["status"] == "reserved" for v in snap["orders"])
    else:
        point["obligations"] = len(snap["state"]["outbox"])
    return snap, point


def lineage(request, config, trace, source, *, batch=False):
    stock = source["schema"] == inventory.VERSION
    choose = inventory.choices if stock else choices
    validate = inventory.strategy if stock else strategy

    def execute(start, **decision):
        if stock:
            return inventory.resume(start, **decision)
        return measure(trace, resume(start, **decision), config["workers"])

    searching = "grid" in request
    constraints = None
    if batch and not searching:
        raise ValueError("Expected grid")
    if searching:
        if not stock and "constraints" in request:
            request = request.copy()
            constraints = request.pop("constraints")
            if constraints is None:
                raise ValueError("Outcome bounds")
        fields(
            request,
            {"version": (1, 1)},
            {"config", "path", "grid", "index", "checkpoint", "parent", "at"},
        )
        grid = choose(request["grid"])
        index = request["index"]
        if (
            type(index) is not int
            or not 0 <= index < len(grid)
            or type(request["path"]) is not list
        ):
            raise ValueError("Grid index")
        if batch and index != 0:
            raise ValueError("Start at first candidate")
        spec = request

        def intervention(item):
            workers, *values = item
            change = (
                dict(rule=values[0], expiry=values[1])
                if stock
                else dict(policy=values[0], delay=values[1], budget=values[2])
            )
            return dict(
                workers=workers,
                parent=spec["parent"],
                at=spec["at"],
                checkpoint=spec["checkpoint"],
                change=change,
            )

        step = intervention(grid[index])
        request = dict(config=config, version=1, path=[*request["path"], step])
    fields(
        request,
        {"version": (1, 1)},
        {"config", "path"} | ({"at"} if "at" in request else set()),
    )
    path = request["path"]
    if type(path) is not list or len(path) + int("at" in request) > DEPTH:
        raise ValueError("Branch depth limit")
    base = dict(workload=digest(trace), trace=trace)
    if stock:
        base.update(domain="inventory", evidence="simulation")
    result = dict(base, run=execute(source))
    result["id"] = digest(result)

    def apply(snapshot, point, step):
        decision = dict(change=validate(step["change"]), workers=step["workers"])
        alternative = dict(
            base, point=point, step=step, run=execute(snapshot, **decision)
        )
        alternative["id"] = digest(alternative)
        return alternative, decision

    def candidates(snapshot, point, parent):
        # Only the verified prefix and immutable grid live across pulls.
        for item in grid:
            row, _ = apply(snapshot, point, intervention(item))
            yield (
                inventory.summarize(row, parent)
                if stock
                else summarize(row, parent, config, constraints)
            )

    decision = {}
    for depth, step in enumerate(path):
        fields(step, {"workers": (1, 8)}, {"parent", "at", "change", "checkpoint"})
        if step["parent"] != result["id"]:
            raise ValueError("Wrong parent")
        source, point = freeze(
            source, step["at"], result["id"] if depth else None, **decision
        )
        if step["checkpoint"] != point["id"]:
            raise ValueError("Stale checkpoint")
        parent = result["run"]
        if batch and depth == len(path) - 1:
            return len(grid), candidates(source, point, parent)
        result, decision = apply(source, point, step)
    if searching:
        if stock:
            return inventory.summarize(result, parent)
        return summarize(result, parent, config, constraints)
    if "at" in request:
        source, point = freeze(
            source, request["at"], result["id"] if path else None, **decision
        )
        return dict(base, point=point, parent=result["id"])
    return result


def run(request, *, batch=False):
    if type(request) is not dict or "config" not in request:
        raise ValueError("Unexpected request")
    if "version" not in request and set(request) not in (
        {"config"},
        {"config", "horizon"},
        {"config", "at"},
        {"config", "at", "change", "checkpoint"},
    ):
        raise ValueError("Unexpected request")
    if batch and ("grid" not in request or "version" not in request):
        raise ValueError("Expected versioned grid")
    config = request["config"]
    if type(config) is dict and config.get("domain") == "inventory":
        trace = inventory.materialize(config)
        if set(request) == {"config"}:
            request = dict(request, path=[], version=1)
        return lineage(
            request, config, trace, inventory.begin(trace, config), batch=batch
        )
    trace = scenario(config)
    source = begin(
        trace,
        checkpoint(trace),
        "custom",
        config["workers"],
        0,
        strategy=config["retry"],
    )
    if set(request) == {"config", "horizon"}:
        h = request["horizon"]
        if type(h) is not int or not 1 <= h <= 4000:
            raise ValueError("Observation bounds")
        raw = resume(source, horizon=h)
        measured = measure(trace, raw, config["workers"])
        return dict(
            workload=digest(trace),
            accounting=measured["accounting"],
            elapsed=raw["duration"],
        )
    if "version" in request:
        return lineage(request, config, trace, source, batch=batch)
    result = dict(workload=digest(trace), trace=trace)
    change = None
    if "at" in request:
        source, result["point"] = freeze(source, request["at"])
        if "change" not in request:
            return result
        if request["checkpoint"] != result["point"]["id"]:
            raise ValueError("Stale checkpoint")
        change = strategy(request["change"])
    raw = resume(source, change=change)
    result["run"] = measure(trace, raw, config["workers"])
    result["id"] = digest(result)
    return result


def parse(body):
    def unique(items):
        data = dict(items)
        if len(data) != len(items):
            raise ValueError("Duplicate keys")
        return data

    return json.loads(body, object_pairs_hook=unique)


if __name__ == "__main__":
    from resources import limit_memory

    limit_memory()
    try:
        output = json.dumps(
            run(parse(sys.stdin.buffer.read(2049))),
            allow_nan=False,
            separators=(",", ":"),
        ).encode()
        if len(output) > LIMIT:
            raise ValueError("Output limit")
        sys.stdout.buffer.write(output)
    except (ValueError, TypeError, RecursionError):
        sys.exit(2)
