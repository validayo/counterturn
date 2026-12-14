"""Small independent wall-clock dispatch probe for disposable inventory clusters."""

from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from contextlib import ExitStack
from heapq import heappush, heappop
from time import perf_counter, sleep

from inventory_sql import admit, finish


def observe(cluster, trace, config, *, intervene=False, scale=8, target=4):
    """No virtual journal or schedule input. One tick is scale wall milliseconds."""
    jobs = trace["orders"]
    if not (1 <= scale <= 10 and 1 <= len(jobs) <= 24 and 1 <= config["workers"] <= 8):
        raise ValueError("Probe bounds")
    if intervene and (
        type(target) is not int or target not in (1, 4) or target == config["workers"]
    ):
        raise ValueError("Use a different target of one or four")
    capacity = config["workers"]
    external = [(trace["arrival"], 0, -1)]
    for j in jobs:
        heappush(external, (j["at"], 3, j["id"]))
        if j["cancel"] is not None:
            heappush(external, (j["cancel"], 1, j["id"]))
    ready = []
    active = {}
    events = []
    idle = list(range(config["workers"]))
    changed = None

    def now():
        return (perf_counter() - epoch) * 1000

    def serve():
        start = now()
        sleep(trace["service"] * scale / 1000)
        return start, now()

    with ExitStack() as stack:
        db = stack.enter_context(cluster.connect())
        db.execute("TRUNCATE shipments,lines,orders,balance")
        for sku, n in enumerate(trace["initial"]):
            db.execute("INSERT INTO balance VALUES (%s,%s)", (sku, n))
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=8))
        conns = [
            stack.enter_context(cluster.connect()) for _ in range(min(4, len(jobs)))
        ]
        epoch = perf_counter()

        def reserve(conn, i, rule, lifetime):
            start = now()
            admit(conn, jobs[i], rule, lifetime)
            return start, now()

        while external or ready or active:
            elapsed = now()
            if elapsed > 10000:
                raise TimeoutError("Inventory probe deadline")
            tick = int(elapsed / scale)
            if external and external[0][0] <= tick:
                t, phase, i = heappop(external)
                if phase == 0:
                    with db.transaction():
                        for k, n in enumerate(trace["receipt"]):
                            db.execute(
                                "UPDATE balance SET free=free+%s WHERE sku=%s", (n, k)
                            )
                    events.append(dict(action="receipt", due=t, wall=now()))
                elif phase in (1, 2):
                    action = "cancelled" if phase == 1 else "expired"
                    finish(db, i, t, action)
                    events.append(
                        dict(action=action + "_check", order=i, due=t, wall=now())
                    )
                else:
                    batch = [i]
                    while (
                        external
                        and external[0][:2] == (t, phase)
                        and len(batch) < len(conns)
                    ):
                        batch.append(heappop(external)[2])
                    future = changed is not None and t > changed["tick"]
                    rule, ttl = (
                        ("partial", 40)
                        if future
                        else (config["rule"], config["expiry"])
                    )
                    pending = [
                        pool.submit(reserve, conn, k, rule, ttl)
                        for conn, k in zip(conns, batch)
                    ]
                    for k, f in zip(batch, pending, strict=True):
                        start, end = f.result()
                        status, deadline = db.execute(
                            "SELECT status,deadline FROM orders WHERE id=%s", (k,)
                        ).fetchone()
                        events.append(
                            dict(
                                action=status,
                                order=k,
                                due=t,
                                rule=rule,
                                start=start,
                                wall=end,
                                deadline=deadline,
                            )
                        )
                        if status == "reserved":
                            heappush(external, (deadline, 2, k))
                            due = t + jobs[k]["delay"]
                            heappush(ready, (due, k, False))
                            if jobs[k]["duplicate"] is not None:
                                heappush(ready, (due + jobs[k]["duplicate"], k, True))
                continue

            completed = sorted(
                (f for f in active if f.done()), key=lambda f: f.result()[1]
            )
            for f in completed:
                start, end = f.result()
                worker, due, i, duplicate = active.pop(f)
                finish(db, i, tick, "ship")
                events.append(
                    dict(
                        action="completion",
                        order=i,
                        due=due,
                        duplicate=duplicate,
                        worker=worker,
                        start=start,
                        done=end,
                        tick=tick,
                        wall=now(),
                    )
                )
                if worker < capacity:
                    idle.append(worker)
            while ready and ready[0][0] <= tick and idle:
                active[pool.submit(serve)] = (idle.pop(), *heappop(ready))
            if completed and intervene and changed is None:
                changed = dict(
                    tick=tick,
                    wall=now(),
                    workers=target,
                    draining=sorted(w for w, *_ in active.values() if w >= target),
                )
                idle[:] = [w for w in idle if w < target]
                idle.extend(range(capacity, target))
                capacity = target
                continue
            targets = ([external[0][0]] if external else []) + (
                [ready[0][0]] if ready and idle else []
            )
            delay = (
                max(0, min(0.1, (min(targets) * scale - now()) / 1000))
                if targets
                else 0.1
            )
            if active:
                wait(active, timeout=delay, return_when=FIRST_COMPLETED)
            elif targets:
                sleep(delay)
        statuses = db.execute(
            "SELECT status,deadline FROM orders ORDER BY id"
        ).fetchall()
        orders = [dict(status=s, deadline=d, units=[0] * 3) for s, d in statuses]
        for i, k, n in db.execute("SELECT id,sku,units FROM lines"):
            orders[i]["units"][k] = n
        free = [n for (n,) in db.execute("SELECT free FROM balance ORDER BY sku")]
        shipments = db.execute("SELECT id,at_ms FROM shipments ORDER BY id").fetchall()
    return dict(
        scale=scale,
        events=events,
        orders=orders,
        free=free,
        shipments=shipments,
        change=changed,
        violations=verify(trace, orders, free, shipments),
    )


def verify(trace, orders, free, shipments):
    errors = set()
    sent = dict(shipments)
    if any(i < 0 or i >= len(orders) for i in sent):
        errors.add("unknown_order")
    if len(sent) != len(shipments):
        errors.add("duplicate")
    remaining = [a + b for a, b in zip(trace["initial"], trace["receipt"], strict=True)]
    for job, o in zip(trace["orders"], orders, strict=True):
        i = job["id"]
        units = o["units"]
        status = o["status"]
        if any(v < 0 or v > n for v, n in zip(units, job["need"], strict=True)):
            errors.add("allocation")
        if i in sent:
            if not any(units) or status != (
                "fulfilled" if units == job["need"] else "partial"
            ):
                errors.add("shipment")
            if (
                o["deadline"] is None
                or sent[i] < job["at"] + job["delay"] + trace["service"]
                or sent[i] >= o["deadline"]
                or (job["cancel"] is not None and sent[i] >= job["cancel"])
            ):
                errors.add("lifetime")
            for k, n in enumerate(units):
                remaining[k] -= n
        elif status not in ("cancelled", "expired", "shortage"):
            errors.add("incomplete")
        elif status == "cancelled" and (
            o["deadline"] is None
            or job["cancel"] is None
            or job["cancel"] > o["deadline"]
        ):
            errors.add("cancel")
        elif status == "expired" and (
            o["deadline"] is None
            or (job["cancel"] is not None and job["cancel"] <= o["deadline"])
        ):
            errors.add("expiry")
        elif (status == "shortage") == any(units):
            errors.add("reservation")
    if free != remaining or min(free) < 0:
        errors.add("conservation")
    return sorted(errors)
