"""Bounded stock allocation and idempotent shipment of multi-SKU orders."""

import random
from collections import Counter
from engine import Calendar, restore, fields, finish_worker, resize_pool, worker_time
from exploration import enumerate_grid
from model import percentile

VERSION = "counterturn.inventory/1"
RULES = ("complete", "partial")
RANGES = dict(
    seed=(0, 999999),
    count=(4, 24),
    workers=(1, 8),
    gap=(0, 20),
    service=(1, 40),
    expiry=(1, 180),
    duplicate=(0, 100),
    stock=(1, 24),
    arrival=(1, 300),
    replenish=(0, 24),
)


def strategy(v):
    fields(v, {"expiry": RANGES["expiry"]}, {"rule"})
    if v["rule"] not in RULES:
        raise ValueError("Allocation rule")
    return v


def choices(grid):
    return enumerate_grid(grid, ("workers", "rule", "expiry"), RANGES, {"rule": RULES})


def materialize(c):
    fields(c, RANGES, {"domain", "rule"})
    if c["domain"] != "inventory" or c["rule"] not in RULES:
        raise ValueError("Inventory configuration")
    rng = random.Random(c["seed"])
    jobs = []
    for i in range(c["count"]):
        need = [0] * 3
        need[i % 3] = 1 + rng.randrange(2)
        if i % 3 != 2:
            need[(i + 1) % 3] = 1
        lag = 0 if i < 2 else rng.randrange(5)
        copy_at = rng.randint(1, 8) if rng.randrange(100) < c["duplicate"] else None
        at = i * c["gap"]
        jobs.append(
            dict(
                id=i,
                at=at,
                need=need,
                delay=lag,
                duplicate=copy_at,
                cancel=at + 4 if i == 1 else None,
            )
        )
    return dict(
        domain="inventory",
        seed=c["seed"],
        orders=jobs,
        initial=[c["stock"]] * 3,
        service=c["service"],
        receipt=[c["replenish"]] * 3,
        arrival=c["arrival"],
    )


def begin(trace, c):
    external = Calendar()
    external.schedule((trace["arrival"], 0, -1))
    for j in trace["orders"]:
        external.schedule((j["at"], 3, j["id"]))
        if j["cancel"] is not None:
            external.schedule((j["cancel"], 1, j["id"]))
    return dict(
        schema=VERSION,
        now=0,
        trace=trace,
        events=[],
        external=list(external),
        queue=[],
        busy=[],
        idle=list(range(c["workers"])),
        capacity=[[0, c["workers"], c["workers"]]],
        strategy=dict(rule=c["rule"], expiry=c["expiry"]),
        free=trace["initial"].copy(),
        received=[0] * 3,
        shipped=[0] * 3,
        orders=[
            dict(status="pending", units=[0] * 3, deadline=None)
            for _ in trace["orders"]
        ],
    )


def resume(saved, *, stop=None, workers=None, change=None):
    state = advance(saved, stop=stop, workers=workers, change=change)
    return state if stop is not None else measure(state)


def advance(saved, *, stop=None, workers=None, change=None, event_limit=600):
    if saved["schema"] != VERSION:
        raise ValueError("Wrong domain")
    s = restore(saved)
    if change is not None:
        s["strategy"] = strategy(change).copy()
    rule = s["strategy"]
    trace = s["trace"]
    events, orders, free = s["events"], s["orders"], s["free"]
    external = Calendar(map(tuple, s["external"]))
    queue = Calendar(map(tuple, s["queue"]))
    busy = Calendar(map(tuple, s["busy"]))
    idle = s["idle"]
    target, history = resize_pool(s, idle, busy, workers)
    now = s["now"]

    def record(i, action, w="stock", start=None, due=None, duplicate=False):
        order = orders[i] if i >= 0 else None
        events.append(
            dict(
                id=len(events),
                order=i,
                worker=w,
                start=now if start is None else start,
                end=now,
                due=due,
                action=action,
                duplicate=duplicate,
                free=free.copy(),
                shipped=s["shipped"].copy(),
                units=order["units"].copy() if order else trace["receipt"],
                deadline=order["deadline"] if order else None,
                status=order["status"] if order else "receipt",
                rule=order.get("rule") if order else None,
            )
        )

    while external or busy or queue:
        next_at = min(
            cal[0][0] for cal in [external, busy] + ([queue] if idle else []) if cal
        )
        now = max(now, next_at)
        if now >= 100000 or len(events) > event_limit:
            raise ValueError("Inventory bound")
        while external.ready(now):
            _, phase, i = external.take()
            if phase == 0:
                s["received"] = trace["receipt"].copy()
                for k, v in enumerate(s["received"]):
                    free[k] += v
                record(i, "receipt")
                continue
            order = orders[i]
            job = trace["orders"][i]
            if phase in (1, 2):
                if order["status"] == "reserved":
                    for k, v in enumerate(order["units"]):
                        free[k] += v
                    order["status"] = "cancelled" if phase == 1 else "expired"
                    record(i, order["status"])
                continue
            need = job["need"]
            take = [min(f, n) for f, n in zip(free, need, strict=True)]
            order["rule"] = rule["rule"]
            if not any(take) or (rule["rule"] == "complete" and take != need):
                order["status"] = "shortage"
            else:
                for k, v in enumerate(take):
                    free[k] -= v
                order.update(
                    status="reserved", units=take, deadline=now + rule["expiry"]
                )
                external.schedule((order["deadline"], 2, i))
                queue.schedule((now + job["delay"], i, False))
                if job["duplicate"] is not None:
                    queue.schedule((now + job["delay"] + job["duplicate"], i, True))
            record(i, order["status"])
        completed = False
        while busy.ready(now):
            _, i, w, start, due, dup = busy.take()
            completed = True
            order = orders[i]
            action = "stale"
            if order["status"] == "reserved":
                for k, v in enumerate(order["units"]):
                    s["shipped"][k] += v
                action = (
                    "fulfilled"
                    if order["units"] == trace["orders"][i]["need"]
                    else "partial"
                )
                order["status"] = action
            record(i, action, w, start, due, dup)
            finish_worker(w, idle, busy, target, history, now)
        while idle and queue.ready(now):
            due, i, dup = queue.take()
            busy.schedule((now + trace["service"], i, idle.pop(), now, due, dup))
        if completed and now == stop:
            s.update(
                now=now, busy=list(busy), queue=list(queue), external=list(external)
            )
            return s
    if stop is not None:
        raise ValueError("Choose an inventory worker completion")
    return s


def audit(trace, state, events):
    """Rebuild holdings from the journal and check every materialized balance."""
    errors = set()
    jobs = trace["orders"]
    free = trace["initial"].copy()
    shipped = [0] * 3
    received = [0] * 3
    statuses = ["pending"] * len(jobs)
    held = {}
    reserved = [0] * 3
    admissions = {}
    delivered = set()
    receipts = 0
    for e in events:
        i, a, t = e["order"], e["action"], e["end"]
        v = e["units"]
        if a == "receipt":
            receipts += 1
            if (
                receipts > 1
                or i != -1
                or t != trace["arrival"]
                or v != trace["receipt"]
            ):
                errors.add("invalid_receipt")
            received = v.copy()
            for k, n in enumerate(v):
                free[k] += n
        elif not 0 <= i < len(jobs):
            errors.add("unknown_order")
        elif a in ("reserved", "shortage"):
            job = jobs[i]
            if i in admissions or t != job["at"]:
                errors.add("invalid_admission")
            maximum = [min(x, y) for x, y in zip(job["need"], free, strict=True)]
            if e["rule"] == "complete" and maximum != job["need"]:
                maximum = [0] * 3
            if (
                e["rule"] not in RULES
                or v != maximum
                or (a == "reserved") != any(maximum)
            ):
                errors.add("allocation")
            admissions[i] = e
            statuses[i] = a
            if a == "reserved":
                held[i] = v
                for k, n in enumerate(v):
                    reserved[k] += n
                    free[k] -= n
        elif a in ("expired", "cancelled", "fulfilled", "partial"):
            if a in ("fulfilled", "partial") and i in delivered:
                errors.add("duplicate_shipment")
            if held.get(i) != v or i not in held:
                errors.add("unreserved_effect")
            else:
                for k, n in enumerate(held.pop(i)):
                    reserved[k] -= n
                deadline = admissions[i]["deadline"]
                cancel = jobs[i]["cancel"]
                if a in ("expired", "cancelled"):
                    if (
                        a == "expired"
                        and (t != deadline or (cancel is not None and cancel <= t))
                    ) or (a == "cancelled" and (t != cancel or t > deadline)):
                        errors.add("invalid_release")
                    for k, n in enumerate(v):
                        free[k] += n
                else:
                    if (
                        t >= deadline
                        or (cancel is not None and t >= cancel)
                        or (a == "fulfilled") != (v == jobs[i]["need"])
                    ):
                        errors.add("invalid_shipment")
                    delivered.add(i)
                    for k, n in enumerate(v):
                        shipped[k] += n
                statuses[i] = a
        elif a != "stale" or i in held:
            errors.add("invalid_transition")
        if i >= 0 and i < len(jobs) and statuses[i] != e["status"]:
            errors.add("order_status")
        if min(free + e["free"] + v) < 0:
            errors.add("negative_stock")
        if e["free"] != free or e["shipped"] != shipped:
            errors.add("journal_balance")
        if any(
            free[k] + shipped[k] + reserved[k] != trace["initial"][k] + received[k]
            for k in range(3)
        ):
            errors.add("conservation")
    if receipts != 1 or state["received"] != received:
        errors.add("missing_receipt")
    if held or any(reserved):
        errors.add("reservation_leak")
    if len(admissions) != len(jobs) or len(state["orders"]) != len(jobs):
        errors.add("silent_loss")
    for i, o in enumerate(state["orders"]):
        if (
            i not in admissions
            or o["status"] != statuses[i]
            or any(o.get(k) != admissions[i][k] for k in ("units", "rule", "deadline"))
        ):
            errors.add("order_status")
    if state["free"] != free or state["shipped"] != shipped:
        errors.add("conservation")
    if min(state["free"]) < 0:
        errors.add("negative_stock")
    if any(
        n > trace["initial"][k] + received[k] for k, n in enumerate(state["shipped"])
    ):
        errors.add("oversold")
    return sorted(errors)


def measure(s):
    trace, events, cap = s["trace"], s["events"], s["capacity"]
    state = {k: s[k] for k in ("orders", "free", "received", "shipped")}
    elapsed = events[-1]["end"]
    counts = Counter(v["status"] for v in state["orders"])
    pending = [
        i
        for i, v in enumerate(state["orders"])
        if v["status"] in ("pending", "reserved")
    ]
    latency = []
    zero = prev = busy = depth = peak = 0
    free = trace["initial"]
    changes = Counter()
    pressure = []
    for e in events:
        zero += (e["end"] - prev) * free.count(0)
        prev, free = e["end"], e["free"]
        if e["action"] in ("partial", "fulfilled"):
            latency.append(prev - trace["orders"][e["order"]]["at"])
        if e["worker"] != "stock":
            busy += prev - e["start"]
            changes[e["due"]] += 1
            changes[e["start"]] -= 1
    for t in sorted(changes):
        depth += changes[t]
        peak = max(peak, depth)
        pressure.append([t, depth])
    area = worker_time(cap, elapsed)
    metrics = dict(
        violations=audit(trace, state, events),
        pending=pending,
        elapsed=elapsed,
        busy=busy,
        utilization=busy / area,
        capacity_ms=area,
        peak_workers=max(c[2] for c in cap),
        queue_peak=peak,
        p95=percentile(latency, 95),
        empty_ms=zero,
        units=sum(state["shipped"]),
        requested=sum(sum(j["need"]) for j in trace["orders"]),
        **{
            k: counts[k]
            for k in ("fulfilled", "partial", "expired", "cancelled", "shortage")
        },
    )
    return dict(
        domain="inventory",
        events=events,
        capacity=cap,
        metrics=metrics,
        pressure=pressure,
        state=state,
        clock="virtual_ms",
    )


def summarize(result, parent):
    run = result["run"]
    m = run["metrics"]
    reasons = m["violations"].copy()
    if m["pending"]:
        reasons.append("Pending orders")
    if m["p95"] is None:
        reasons.append("No shipments")
    return dict(
        domain="inventory",
        id=result["id"],
        workload=result["workload"],
        metrics=m,
        step=result["step"],
        reasons=reasons,
        changed=[
            i
            for i, (a, b) in enumerate(
                zip(parent["state"]["orders"], run["state"]["orders"], strict=True)
            )
            if (a["status"], a["units"]) != (b["status"], b["units"])
        ],
        objectives=[
            m["p95"],
            m["capacity_ms"],
            m["empty_ms"],
            m["fulfilled"],
            m["units"],
        ],
    )
