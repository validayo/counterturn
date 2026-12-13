"""Virtual execution of durable cohorts. No connections or wall-clock reads."""

import random

from engine import Calendar, restore
from workloads import deliveries, delay


def checkpoint(trace):
    inputs = Calendar()
    for delivery, pid, due in deliveries(trace):
        inputs.schedule((due, delivery, pid, 0))
    return dict(
        t=0,
        accepted=[(j["id"], j["cents"]) for j in trace["jobs"]],
        inputs=inputs,
        seed=trace["seed"],
    )


VERSION = "counterturn.durable/1"


def retry_wait(strategy, seed, delivery, attempt):
    base = strategy["delay"]
    if strategy["policy"] == "fixed":
        return base
    maximum = min(480, base * 2**attempt)
    if strategy["policy"] == "backoff":
        return maximum
    if strategy["policy"] != "jitter":
        raise ValueError("Unknown retry strategy")
    # Counter-based draws. No mutable RNG state crosses a boundary.
    return random.Random(seed * 100000 + delivery * 10 + attempt).randint(1, maximum)


def begin(trace, base, policy, workers, overhead, late=0, extra=0, *, strategy=None):
    if workers < 1 or min(overhead, late, extra) < 0:
        raise ValueError("Invalid worker count or timing")
    if base != checkpoint(trace):
        raise ValueError("Checkpoint inputs differ")
    state = restore(base)
    queue = state.pop("inputs")
    state.update(ledger=[], pending=[], outbox=[], paid=[])
    return dict(
        schema=VERSION,
        now=0,
        trace=restore(trace),
        policy=policy,
        strategy=restore(strategy),
        release=trace["outage_ms"] + late,
        service_extra=overhead + extra,
        state=state,
        queue=list(queue),
        busy=[],
        idle=list(range(workers)),
        events=[],
        locks={},
        cut=False,
        exhausted=[],
    )


def simulate(trace, base, policy, workers, overhead, late=0, extra=0):
    return resume(begin(trace, base, policy, workers, overhead, late, extra))


def resume(saved, *, stop=None, change=None, workers=None, horizon=None):
    """Resume a trusted snapshot. Stop after all completions and dispatch at a given millisecond."""
    if saved["schema"] != VERSION:
        raise ValueError("Unsupported checkpoint")
    snap = restore(saved)
    if change is not None:
        if snap["strategy"] is None:
            raise ValueError("Only custom workloads support interventions")
        snap["strategy"] = restore(change)
    treatment = snap["strategy"]
    trace, policy, state = snap["trace"], snap["policy"], snap["state"]
    # JSON encodes the immutable deposit pairs as arrays.
    state["accepted"] = [tuple(pair) for pair in state["accepted"]]
    queue = Calendar(tuple(item) for item in snap["queue"])
    jobs = {j["id"]: j for j in trace["jobs"]}
    senior = {}
    for i, job in jobs.items():
        slot = job["slot"]
        senior[slot] = min(i, senior.get(slot, i))
    release = snap["release"]
    busy = Calendar(
        (end, phase, w, tuple(task), start)
        for end, phase, w, task, start in snap["busy"]
    )
    idle = snap["idle"]
    events = snap["events"]
    locks = {int(k): v for k, v in snap["locks"].items()}
    owners = {s for _, s, k, _, _ in state["ledger"] if k == "confirm"}
    done = {i for i, *_ in state["ledger"]}
    cut = snap["cut"]
    now = snap["now"]
    capacity = snap.get("capacity")
    target = capacity[-1][1] if capacity else len(idle) + len(busy)
    if workers is not None:
        if (
            treatment is None
            or not now
            or type(workers) is not int
            or not 1 <= workers <= 8
        ):
            raise ValueError("Invalid capacity intervention")
        if target != workers:
            if capacity is None:
                capacity = snap["capacity"] = [[0, target, target]]
            occupied = {event[2] for event in busy}
            idle[:] = [i for i in idle if i < workers]
            idle.extend(i for i in range(target, workers) if i not in occupied)
            target = workers
            capacity.append([now, target, len(idle) + len(busy)])
            # A ready queue is considered at 'now' before any future completion.
    exhausted = snap["exhausted"]
    limit = 4000 if treatment is None else 100000
    if horizon is not None:
        if type(horizon) is not int or not now < horizon <= limit:
            raise ValueError("Invalid observation horizon")
        limit = horizon
    while queue or busy:
        previous = len(events)
        t = min(
            queue[0][0] if queue and idle else float("inf"),
            busy[0][0] if busy else float("inf"),
        )
        if t > limit:
            now = limit
            break
        now = max(now, t)
        while busy.ready(now):
            end, phase, w, task, start = busy.take()
            due, did, i, n = task
            job = jobs[i]
            slot = job["slot"]
            if phase == 0:
                if not trace.get("failure_start", 0) <= end < release:
                    gate = end
                elif end + 4 < release:
                    busy.schedule((end + 4, 1, w, task, start))
                    continue
                else:
                    gate = release
                finish = max(gate, locks.get(slot, 0)) + (
                    0 if i in done else trace["lock_ms"]
                )
                locks[slot] = finish
                busy.schedule((finish, 2, w, task, start))
                continue
            if w < target:
                idle.append(w)
            else:
                effective = len(idle) + len(busy)
                if capacity[-1][0] == end:
                    capacity[-1][2] = effective
                else:
                    capacity.append([end, target, effective])
            crash = i == 0 and not cut and phase == 2 and trace["disconnect"] != "none"
            if crash:
                cut = True
            before = crash and trace["disconnect"] == "before"
            action = "timeout" if phase == 1 else "noop"
            if phase == 2 and i not in done and not before:
                eligible = trace["rule"] == "race" or i == senior[slot]
                confirm = eligible and slot not in owners and end < job["expires"]
                action = "confirm" if confirm else "refund"
                done.add(i)
                if confirm:
                    owners.add(slot)
                else:
                    state["outbox"].append([i, job["cents"], False])
                state["ledger"].append([i, slot, action, job["cents"], end])
            lost = not before and phase == 2 and job["drop_ack"] and n == 0
            retry = None
            if before:
                queue.schedule(task)
                retry = due
            elif lost or phase == 1:
                if treatment is not None and n >= treatment["budget"]:
                    exhausted.append([i, did, n, end])
                else:
                    wait = (
                        delay(policy, trace["seed"], did, n, trace["outage_ms"] - end)
                        if treatment is None
                        else retry_wait(treatment, trace["seed"], did, n)
                    )
                    retry = end + wait
                    queue.schedule((retry, did, i, n + 1))
            events.append(
                dict(
                    pid=i,
                    delivery=did,
                    worker=w,
                    due=due,
                    attempt=n,
                    start=start,
                    end=end,
                    next_due=retry,
                    lost_ack=lost,
                    intended=action,
                    action="disconnect_" + trace["disconnect"] if crash else action,
                )
            )
        if now == limit:
            break
        while idle and queue.ready(now):
            task = queue.take()
            duration = jobs[task[2]]["service"] + snap["service_extra"]
            busy.schedule((now + duration, 0, idle.pop(), task, now))
        if treatment is not None and len(events) > 600:
            raise ValueError("Event limit")
        if stop is not None and now == stop and len(events) > previous:
            snap.update(
                now=now,
                queue=list(queue),
                busy=list(busy),
                locks={str(k): v for k, v in locks.items()},
                cut=cut,
            )
            return snap
    if stop is not None:
        raise ValueError("Choose a worker completion boundary")
    state["pending"] = sorted(
        {x[2] for x in queue}
        | {x[3][2] for x in busy}
        | {x[0] for x in exhausted if x[0] not in done}
    )
    if treatment is not None:
        state["exhausted"] = exhausted
    for box in sorted(state["outbox"]):
        if now >= limit:
            break
        now += 1
        state["paid"].append([box[0], box[1], now])
        box[2] = True
        events.append(
            dict(
                pid=box[0], worker="provider", action="settled", start=now - 1, end=now
            )
        )
    result = dict(
        state=state, events=events, duration=now, release=release, clock="virtual_ms"
    )
    if (
        horizon is not None
        or busy
        or queue
        or len(state["paid"]) != len(state["outbox"])
    ):
        result["terminal"] = dict(horizon=limit, queue=list(queue), busy=list(busy))
    if capacity:
        result["capacity"] = capacity
    return result
