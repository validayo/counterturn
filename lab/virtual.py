"""Virtual execution of durable cohorts. No connections or wall-clock reads."""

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


def simulate(trace, base, policy, workers, overhead, late=0, extra=0):
    if workers < 1 or min(overhead, late, extra) < 0:
        raise ValueError("Invalid worker count or timing")
    if base != checkpoint(trace):
        raise ValueError("Checkpoint inputs differ")
    state = restore(base)
    queue = state.pop("inputs")
    jobs = {j["id"]: j for j in trace["jobs"]}
    senior = {}
    for i, job in jobs.items():
        slot = job["slot"]
        senior[slot] = min(i, senior.get(slot, i))
    release = trace["outage_ms"] + late
    state.update(ledger=[], pending=[], outbox=[], paid=[])
    busy = Calendar()
    idle = list(range(workers))
    events = []
    locks = {}
    owners = set()
    done = set()
    cut = False
    now = 0
    while queue or busy:
        t = min(
            queue[0][0] if queue and idle else float("inf"),
            busy[0][0] if busy else float("inf"),
        )
        now = max(now, t)
        if now >= 4000:
            break
        while busy.ready(now):
            end, phase, w, task, start = busy.take()
            due, did, i, n = task
            job = jobs[i]
            slot = job["slot"]
            if phase == 0:
                if end + 4 < release:
                    busy.schedule((end + 4, 1, w, task, start))
                else:
                    finish = max(end, release, locks.get(slot, 0)) + (
                        0 if i in done else trace["lock_ms"]
                    )
                    locks[slot] = finish
                    busy.schedule((finish, 2, w, task, start))
                continue
            idle.append(w)
            crash = i == 0 and not cut and phase == 2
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
                retry = end + delay(
                    policy, trace["seed"], did, n, trace["outage_ms"] - end
                )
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
        while idle and queue.ready(now):
            task = queue.take()
            duration = jobs[task[2]]["service"] + overhead + extra
            busy.schedule((now + duration, 0, idle.pop(), task, now))
    state["pending"] = sorted({x[2] for x in queue} | {x[3][2] for x in busy})
    for box in sorted(state["outbox"]):
        if now >= 4000:
            break
        now += 1
        state["paid"].append([box[0], box[1], now])
        box[2] = True
        events.append(
            dict(
                pid=box[0], worker="provider", action="settled", start=now - 1, end=now
            )
        )
    return dict(
        state=state, events=events, duration=now, release=release, clock="virtual_ms"
    )
