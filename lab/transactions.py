"""Offline booking clock. No interface to the interactive checkpoint codec."""

from heapq import heappop, heappush, heapify
from random import Random
from virtual import retry_wait
from workloads import deliveries


def population(records, session):
    samples = {
        k: [] for k in ("claim", "access", "timeout", "write", "noop", "payment")
    }
    for row in records:
        if row["split"] != "calibration" or row["session"] != session:
            raise ValueError("Different cohort")
        raw = row["observed"]
        if raw["deadline_missed"] or raw["clock"] != "wall_ms":
            raise ValueError("Invalid reference")
        for e in raw["events"]:
            p = e["phases"]
            if e["worker"] == "provider":
                samples["payment"].append(
                    [
                        p["transfer_start"] - p["request"],
                        p["transferred"] - p["transfer_start"],
                        e["end"] - p["transferred"],
                    ]
                )
                continue
            samples["claim"].append(
                [
                    e["start"] - p["request"],
                    p["gate"] - e["start"] - row["trace"]["jobs"][e["pid"]]["service"],
                ]
            )
            tail = [
                p["committed"] - p.get("retry_origin", p["decision"]),
                e["end"] - p["committed"],
            ]
            if e["action"] == "timeout":
                samples["timeout"].append(
                    [
                        p["detected"] - p["gate"],
                        p["rolled_back"] - p["detected"],
                        p.get("retry_origin", p["decision"]) - p["rolled_back"],
                        *tail,
                    ]
                )
            else:
                # Use uncontended access overhead. The calendar supplies the lock queue.
                slot = row["trace"]["jobs"][e["pid"]]["slot"]
                conflict = any(
                    other is not e
                    and "locked" in other["phases"]
                    and row["trace"]["jobs"][other["pid"]]["slot"] == slot
                    and other["phases"]["locked"] < p["locked"]
                    and other["phases"]["committed"] > p["lock"]
                    for other in raw["events"]
                )
                if p["gate"] >= raw["release"] and not conflict:
                    samples["access"].append(
                        [p["lock"] - p["gate"], p["locked"] - p["lock"]]
                    )
                decision = p.get("disposition", p["decision"])
                samples["noop" if e["action"] == "noop" else "write"].append(
                    [
                        decision - p["locked"],
                        p.get("retry_origin", p["decision"]) - decision,
                        *tail,
                    ]
                )
    if not all(samples.values()):
        raise ValueError("Missing phase class")
    return samples


def forecast(trace, config, plan, samples, draw):
    """One bounded finite experiment, from the closed cohort to sequential payout."""
    jobs = trace["jobs"]
    if (
        len(jobs) > 48
        or trace["disconnect"] != "none"
        or trace["failure_start"]
        or any(w not in range(1, 9) for _, w in plan)
    ):
        raise ValueError("Unsupported trace")
    strategy = config["retry"]
    ready = [(t, d, i, 0) for d, i, t in deliveries(trace)]
    heapify(ready)
    now = 0
    target = config["workers"]
    # One clock orders admission, access, slot ownership, commit and worker return.
    clock = []
    busy = set()
    previous = {}
    owners = set()
    committed = set()
    locks = {}
    cuts = []
    events = []
    ledger = []
    boxes = []
    paid = []
    exhausted = []
    senior = {}
    for j in jobs:
        senior[j["slot"]] = min(senior.get(j["slot"], j["id"]), j["id"])
    release = trace["outage_ms"]

    def sample(kind, d, n):
        return Random(f"{trace['seed']}:{draw}:{kind}:{d}:{n}").choice(samples[kind])

    def schedule(t, phase, w, e):
        heappush(clock, (t, phase, w, e))

    while clock or ready:
        idle = set(range(target)) - busy
        now = max(
            now,
            min(
                clock[0][0] if clock else float("inf"),
                ready[0][0] if ready and idle else float("inf"),
            ),
        )
        if now > 4000 or len(events) > 600:
            raise ValueError("Forecast limit")
        if not clock or now < clock[0][0]:
            due, d, i, n = heappop(ready)
            w = min(idle)
            busy.add(w)
            claim, extra = sample("claim", d, n)
            e = dict(
                worker=w,
                delivery=d,
                due=due,
                pid=i,
                attempt=n,
                start=now + claim,
                phases=dict(request=now, gate=now + claim + jobs[i]["service"] + extra),
            )
            schedule(e["start"], 2, w, e)
            continue
        _, phase, w, e = heappop(clock)
        i = e["pid"]
        j = jobs[i]
        s = j["slot"]
        d = e["delivery"]
        n = e["attempt"]
        p = e["phases"]
        if phase == 2:
            if w >= target:
                busy.remove(w)
                heappush(ready, (e["due"], d, i, n))
                continue
            if len(cuts) < len(plan) and previous.get(w) == (plan[len(cuts)][0], 0):
                marker, target = plan[len(cuts)]
                cuts.append(
                    dict(
                        at=now,
                        target=target,
                        marker=marker,
                        trigger_worker=w,
                        next_delivery=d,
                        active=sorted(busy),
                    )
                )
            schedule(p["gate"], 3, w, e)
            continue
        if phase == 3:
            detect, rollback, lag, final, ret = sample("timeout", d, n)
            if now + detect < release:
                p.update(detected=now + detect, rolled_back=now + detect + rollback)
                decision = p["rolled_back"] + lag
                action = "timeout"
            else:
                access, acquire = sample("access", d, n)
                p["lock"] = max(release, now) + access
                schedule(p["lock"] + acquire, 4, w, e)
                continue
        elif phase == 4:
            if locks.get(s, 0) > now:
                schedule(locks[s], 4, w, e)
                continue
            p["locked"] = now
            noop = i in committed
            service, lag, final, ret = sample("noop" if noop else "write", d, n)
            at = now + service
            decision = at + lag
            eligible = trace["rule"] == "race" or senior[s] == i
            action = (
                "noop"
                if noop
                else (
                    "confirm"
                    if eligible and s not in owners and at < j["expires"]
                    else "refund"
                )
            )
            if not noop:
                p["disposition"] = at
            locks[s] = decision + final
        elif phase == 0:
            # A write is decided under the slot lock and becomes visible at commit.
            if e["action"] in ("confirm", "refund"):
                committed.add(i)
                ledger.append([i, s, e["action"], j["cents"], p["disposition"]])
                if e["action"] == "confirm":
                    owners.add(s)
                else:
                    boxes.append([i, j["cents"], False])
            if e["next_due"] is not None:
                heappush(ready, (max(now, e["next_due"]), d, i, n + 1))
            elif e["lost_ack"] or e["action"] == "timeout":
                exhausted.append([i, d, n, now])
            schedule(e["end"], 1, w, e)
            continue
        else:
            events.append(e)
            busy.remove(w)
            previous[w] = (d, n)
            continue
        lost = action != "timeout" and j["drop_ack"] and not n
        retry = None
        if (lost or action == "timeout") and n < strategy["budget"]:
            retry = decision + retry_wait(strategy, trace["seed"], d, n)
        p.update(scheduled=decision, committed=decision + final)
        e.update(
            action=action, lost_ack=lost, next_due=retry, end=decision + final + ret
        )
        schedule(p["committed"], 0, w, e)
    for box in sorted(boxes):
        setup, transfer, ack = sample("payment", box[0], 0)
        start = now
        paid.append([box[0], box[1], now + setup])
        now += setup + transfer + ack
        box[2] = True
        events.append(
            dict(
                worker="provider",
                action="settled",
                pid=box[0],
                start=start,
                end=now,
                phases=dict(
                    transfer_start=start + setup,
                    transferred=start + setup + transfer,
                    acknowledged=now,
                ),
            )
        )
    state = dict(
        accepted=[[j["id"], j["cents"]] for j in jobs],
        pending=sorted(set(range(len(jobs))) - committed),
        ledger=ledger,
        paid=paid,
        outbox=boxes,
        exhausted=exhausted,
    )
    return dict(
        state=state,
        events=events,
        release=release,
        cuts=cuts,
        clock="virtual_ms",
        duration=now,
        deadline_missed=now > 4000,
    )
