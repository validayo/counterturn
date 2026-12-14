"""Independent finite-budget experiments on the disposable merchant and provider."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from functools import partial
from random import Random
from threading import Condition, Event
from time import perf_counter, sleep

from merchant import claim, reset, send, snapshot


def wait_ms(strategy, seed, delivery, attempt):
    if attempt >= strategy["budget"]:
        return None
    base = strategy["delay"]
    kind = strategy["policy"]
    if kind == "fixed":
        return base
    cap = min(480, base * (1 << attempt))
    if kind == "backoff":
        return cap
    if kind != "jitter":
        raise ValueError("Invalid retry policy")
    return Random(100000 * seed + 10 * delivery + attempt).randrange(1, cap + 1)


class Retired(Exception):
    """Capacity changed while the worker was polling for a claim."""


def observe_finite(cluster, trace, config, plan, *, warm=False, timed=False):
    if trace["failure_start"] or trace["disconnect"] != "none":
        raise ValueError("Only initial outages without disconnect are supported")
    initial = config["workers"]
    size = max([initial] + [w for _, w in plan])
    if not 1 <= initial <= 8 or len(plan) > 4 or any(not 1 <= w <= 8 for _, w in plan):
        raise ValueError("Capacity bounds")
    retry = partial(wait_ms, config["retry"])
    ready = Event()
    lock = Condition()
    active = set()
    target = initial
    closed = False
    events = []
    cuts = []
    epoch = 0

    def now():
        return 1000 * (perf_counter() - epoch)

    def worker(i, db):
        nonlocal target, closed
        previous = None

        def admission(stage, pid, **record):
            nonlocal target
            if stage != "admitted":
                return
            with lock:
                if closed or i >= target:
                    raise Retired()
                active.add(i)
                if previous and len(cuts) < len(plan):
                    marker, next_target = plan[len(cuts)]
                    if previous["delivery"] == marker and previous["attempt"] == 0:
                        target = next_target
                        cuts.append(
                            dict(
                                marker=marker,
                                at=now(),
                                active=sorted(active),
                                target=target,
                                trigger_worker=i,
                                trigger_end=previous["end"],
                                next_delivery=record["delivery"],
                            )
                        )
                        lock.notify_all()

        ready.wait()
        while now() < 4000:
            with lock:
                if closed:
                    return
                if i >= target:
                    lock.wait(0.01)
                    continue
            try:
                phases = {} if timed else None
                span = claim(
                    db, trace, None, now, admission, finite=retry, phases=phases
                )
                if span and timed:
                    span["phases"] = phases
            except Retired:
                continue
            if span:
                with lock:
                    active.remove(i)
                    events.append(dict(worker=i, **span))
                    previous = span
            elif not db.execute(
                "SELECT EXISTS(SELECT 1 FROM inbox WHERE NOT done)"
            ).fetchone()[0]:
                with lock:
                    closed = True
                    lock.notify_all()
                return
            else:
                sleep(0.001)

    with ExitStack() as stack:
        gate = stack.enter_context(cluster.connect())
        db = stack.enter_context(cluster.connect())
        provider = stack.enter_context(cluster.connect("provider"))
        conns = [stack.enter_context(cluster.connect()) for _ in range(size)]
        if warm:
            reset(cluster, trace)
            for conn in conns:
                claim(conn, trace, None, lambda: 0, finite=retry)
            send(db, provider, lambda: 100)
        reset(cluster, trace)
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=size))
        with gate.transaction():
            if trace["outage_ms"]:
                gate.execute("LOCK TABLE availability IN ACCESS EXCLUSIVE MODE")
            epoch = perf_counter()
            tasks = [pool.submit(worker, i, conn) for i, conn in enumerate(conns)]
            ready.set()
            if trace["outage_ms"]:
                sleep(max(0, trace["outage_ms"] - now()) / 1000)
        release = now() if trace["outage_ms"] else 0
        for task in tasks:
            task.result(timeout=6)
        while now() < 4000:
            phases = {} if timed else None
            payment = send(db, provider, now, phases=phases)
            if payment and timed:
                payment["phases"] = phases
            if payment is None:
                break
            events.append(dict(worker="provider", **payment))
        elapsed = now()
        state = snapshot(cluster)
        state["exhausted"] = db.execute(
            "SELECT pid,delivery,attempt,at_ms FROM exhausted ORDER BY delivery"
        ).fetchall()
        state["scheduled"] = list(state["pending"])
        outstanding = db.execute(
            "SELECT DISTINCT e.pid FROM exhausted e LEFT JOIN ledger l USING(pid) WHERE l.pid IS NULL"
        ).fetchall()
        state["pending"] = sorted(set(state["pending"]) | {i for (i,) in outstanding})
    return dict(
        state=state,
        events=sorted(events, key=lambda e: e["end"]),
        clock="wall_ms",
        release=release,
        duration=elapsed,
        cuts=cuts,
        deadline_missed=elapsed > 4000,
    )
