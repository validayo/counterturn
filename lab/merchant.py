"""Merchant and provider transactions for a closed cohort of synthetic deposits."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from threading import Barrier, Event
from time import perf_counter, sleep

import psycopg

from workloads import delay, deliveries


def initialize(cluster):
    with cluster.connect() as db, cluster.connect("provider") as provider:
        db.execute(Path(__file__).with_name("merchant.sql").read_text())
        provider.execute("""CREATE TABLE transfers(
          pid int PRIMARY KEY, cents int NOT NULL CHECK(cents>0), at_ms float8 NOT NULL)""")


def accept(db, trace):
    with db.transaction():
        for j in trace["jobs"]:
            db.execute(
                "INSERT INTO slots VALUES(%s) ON CONFLICT DO NOTHING", (j["slot"],)
            )
            db.execute(
                "INSERT INTO deposits VALUES(%s,%s,%s,%s,%s,%s)",
                (
                    j["id"],
                    j["slot"],
                    j["cents"],
                    j["expires"],
                    j["service"],
                    j["drop_ack"],
                ),
            )
        for delivery, pid, due in deliveries(trace):
            db.execute(
                "INSERT INTO inbox(id,pid,due) VALUES(%s,%s,%s)", (delivery, pid, due)
            )


def reset(cluster, trace):
    with cluster.connect() as db, cluster.connect("provider") as provider:
        db.execute("TRUNCATE exhausted, outbox, ledger, inbox, deposits, slots")
        provider.execute("TRUNCATE transfers")
        accept(db, trace)


def snapshot(cluster):
    with cluster.connect() as db, cluster.connect("provider") as provider:
        return dict(
            accepted=db.execute(
                "SELECT pid,cents FROM deposits ORDER BY pid"
            ).fetchall(),
            pending=[
                r[0]
                for r in db.execute(
                    "SELECT DISTINCT pid FROM inbox WHERE NOT done ORDER BY pid"
                )
            ],
            ledger=db.execute(
                "SELECT pid,slot,status,cents,at_ms FROM ledger ORDER BY pid"
            ).fetchall(),
            outbox=db.execute(
                "SELECT pid,cents,ack FROM outbox ORDER BY pid"
            ).fetchall(),
            paid=provider.execute(
                "SELECT pid,cents,at_ms FROM transfers ORDER BY pid"
            ).fetchall(),
        )


def normal(stage, pid, **context):
    pass


def claim(db, trace, policy, now, hook=normal, *, finite=None, phases=None):
    def stamp(name):
        if phases is not None:
            phases[name] = now()

    stamp("request")
    with db.transaction():
        stamp("transaction")
        job = db.execute(
            """SELECT i.id,i.pid,i.tries,i.due,d.slot,d.cents,d.expires,d.service,d.lose_ack
           FROM inbox i JOIN deposits d USING(pid)
           WHERE NOT i.done AND i.due<=%s ORDER BY i.due,i.id
           LIMIT 1 FOR UPDATE OF i SKIP LOCKED""",
            (now(),),
        ).fetchone()
        if not job:
            return None
        delivery, pid, n, due, slot, cents, expires, service, lose_ack = job
        start = now()
        if finite is not None:
            hook("admitted", pid, delivery=delivery, attempt=n, start=start)
        stamp("service")
        sleep(service / 1000)
        stamp("served")
        try:
            with db.transaction():
                db.execute("SET LOCAL lock_timeout='4ms'")
                stamp("gate")
                try:
                    db.execute("SELECT * FROM availability")
                except psycopg.errors.LockNotAvailable:
                    stamp("detected")
                    raise
                stamp("available")
                db.execute("SET LOCAL lock_timeout='2000ms'")
                stamp("lock")
                db.execute("SELECT slot FROM slots WHERE slot=%s FOR UPDATE", (slot,))
                stamp("locked")
                existing = db.execute(
                    "SELECT status FROM ledger WHERE pid=%s", (pid,)
                ).fetchone()
                if existing:
                    action = "noop"
                else:
                    sleep(trace["lock_ms"] / 1000)
                    occupied = db.execute(
                        "SELECT 1 FROM ledger WHERE slot=%s AND status='confirm'",
                        (slot,),
                    ).fetchone()
                    senior = db.execute(
                        "SELECT min(pid) FROM deposits WHERE slot=%s", (slot,)
                    ).fetchone()[0]
                    at = now()
                    if phases is not None:
                        phases["disposition"] = at
                    eligible = trace["rule"] == "race" or senior == pid
                    action = (
                        "confirm"
                        if eligible and not occupied and at < expires
                        else "refund"
                    )
                    db.execute(
                        "INSERT INTO ledger VALUES(%s,%s,%s,%s,%s)",
                        (pid, slot, action, cents, at),
                    )
                    if action == "refund":
                        db.execute(
                            "INSERT INTO outbox(pid,cents) VALUES(%s,%s)", (pid, cents)
                        )
        except psycopg.errors.LockNotAvailable:
            stamp("rolled_back")
            action = "timeout"
        stamp("decision")
        lost = action != "timeout" and lose_ack and n == 0
        again = action == "timeout" or lost
        due_next = None
        if again:
            if finite is None:
                due_next = now() + delay(
                    policy, trace["seed"], delivery, n, trace["outage_ms"] - now()
                )
            else:
                wait = finite(trace["seed"], delivery, n)
                if wait is None:
                    db.execute(
                        "INSERT INTO exhausted VALUES (%s,%s,%s,%s)",
                        (pid, delivery, n, now()),
                    )
                    again = False
                else:
                    origin = now()
                    if phases is not None:
                        phases["retry_origin"] = origin
                    due_next = origin + wait
        stamp("scheduled")
        db.execute(
            """UPDATE inbox SET done=%s,tries=tries+1,due=coalesce(%s,due)
                       WHERE id=%s""",
            (not again, due_next, delivery),
        )
        if action != "timeout":
            hook(
                "before",
                pid,
                delivery=delivery,
                attempt=n,
                due=due,
                start=start,
                next_due=due_next,
                intended=action,
                lost_ack=lost,
            )
        stamp("commit")
    stamp("committed")
    if action != "timeout":
        hook(
            "after",
            pid,
            delivery=delivery,
            attempt=n,
            due=due,
            start=start,
            next_due=due_next,
            intended=action,
            lost_ack=lost,
        )
    return dict(
        delivery=delivery,
        pid=pid,
        attempt=n,
        due=due,
        start=start,
        end=now(),
        action=action,
        lost_ack=lost,
        next_due=due_next,
    )


def send(db, provider, now, hook=normal, *, phases=None):
    if phases is not None:
        phases["request"] = now()
    # Merchant locks cannot roll back a committed transfer in the other database.
    with db.transaction():
        row = db.execute("""SELECT pid,cents FROM outbox WHERE NOT ack ORDER BY pid
                          LIMIT 1 FOR UPDATE SKIP LOCKED""").fetchone()
        if not row:
            return None
        pid, cents = row
        start = now()
        hook("dispatch", pid)
        if phases is not None:
            phases["dispatch"] = start
        with provider.transaction():
            if phases is not None:
                phases["transfer_start"] = now()
            inserted = provider.execute(
                "INSERT INTO transfers VALUES(%s,%s,%s) ON CONFLICT DO NOTHING",
                (pid, cents, now()),
            ).rowcount
            if (
                provider.execute(
                    "SELECT cents FROM transfers WHERE pid=%s", (pid,)
                ).fetchone()[0]
                != cents
            ):
                raise ValueError("Idempotency key reused with different amount")
            hook("provider_before", pid)
        hook("provider_after", pid)
        if phases is not None:
            phases["transferred"] = now()
        db.execute("UPDATE outbox SET ack=true WHERE pid=%s", (pid,))
        hook("ack_before", pid)
    hook("ack_after", pid)
    if phases is not None:
        phases["acknowledged"] = now()
    return dict(
        pid=pid,
        action="settled" if inserted else "deduplicated",
        start=start,
        end=now(),
    )


class Disconnected(Exception):
    pass


def observe(cluster, trace, policy, workers):
    reset(cluster, trace)
    events = []
    fault = Event()
    epoch = None

    def begin():
        nonlocal epoch
        epoch = perf_counter()

    barrier = Barrier(workers + 1, timeout=15, action=begin)

    def now():
        return (perf_counter() - epoch) * 1000

    def worker(w):
        db = cluster.connect()

        def disconnect(stage, pid, **context):
            if stage == trace["disconnect"] and pid == 0 and not fault.is_set():
                fault.set()
                db.close()
                raise Disconnected(context)

        try:
            barrier.wait()
            while now() < 4000:
                try:
                    span = claim(db, trace, policy, now, disconnect)
                except Disconnected as failure:
                    db = cluster.connect()
                    events.append(
                        dict(
                            worker=w,
                            pid=0,
                            action="disconnect_" + trace["disconnect"],
                            **failure.args[0],
                            end=now(),
                        )
                    )
                    continue
                if span:
                    events.append(dict(worker=w, **span))
                elif not db.execute(
                    "SELECT EXISTS(SELECT 1 FROM inbox WHERE NOT done)"
                ).fetchone()[0]:
                    break
                else:
                    sleep(0.002)
        finally:
            db.close()

    with ExitStack() as stack:
        gate = stack.enter_context(cluster.connect())
        db = stack.enter_context(cluster.connect())
        provider = stack.enter_context(cluster.connect("provider"))
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=workers))
        with gate.transaction():
            gate.execute("LOCK TABLE availability IN ACCESS EXCLUSIVE MODE")
            futures = [pool.submit(worker, w) for w in range(workers)]
            barrier.wait()
            sleep(trace["outage_ms"] / 1000)
        release = now()
        for future in futures:
            future.result()
        while now() < 4000:
            tx = send(db, provider, now)
            if tx is None:
                break
            events.append(dict(worker="provider", **tx))
        duration = now()
    return dict(
        state=snapshot(cluster),
        events=sorted(events, key=lambda e: e["end"]),
        duration=duration,
        release=release,
        clock="wall_ms",
    )
