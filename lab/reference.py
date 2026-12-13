"""Isolated SQLite reference. Two modes: imposed operation order and timed callbacks."""

import asyncio
from collections import deque
import sqlite3
from model import percentile, safety


class Database:
    def __init__(self, guarded):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("CREATE TABLE ledger(pid INTEGER, slot INTEGER, status TEXT)")
        self.guarded = guarded
        if guarded:
            self.db.executescript("""
              CREATE UNIQUE INDEX payment_once ON ledger(pid);
              CREATE UNIQUE INDEX winner ON ledger(slot) WHERE status='confirm';
            """)

    def read(self, job):
        return self.db.execute(
            """
          SELECT EXISTS(SELECT 1 FROM ledger WHERE pid=?),
                 EXISTS(SELECT 1 FROM ledger WHERE slot=? AND status='confirm')
        """,
            (job["id"], job["slot"]),
        ).fetchone()

    def write(self, job, observed, t):
        pid, slot = job["id"], job["slot"]
        expired = t >= job["at"] + job["ttl"]
        with self.db:
            if not self.guarded:
                if observed[0]:
                    return "noop"
                status = "refund" if observed[1] or expired else "confirm"
                self.db.execute("INSERT INTO ledger VALUES(?,?,?)", (pid, slot, status))
                return status
            # The constraints arbitrate both conflicts. A losing payment still needs a row.
            for status in ["refund"] if expired else ["confirm", "refund"]:
                cursor = self.db.execute(
                    "INSERT INTO ledger VALUES(?,?,?) ON CONFLICT DO NOTHING",
                    (pid, slot, status),
                )
                if cursor.rowcount:
                    return status
            return "noop"

    def rows(self):
        return self.db.execute("SELECT * FROM ledger ORDER BY rowid").fetchall()


def prescribed(run):
    """SQL sees read/commit order and time, never the simulated read values or decisions."""
    sql = Database(run.policy.atomic)
    reads, differences = {}, []
    try:
        for e in run.log:
            job = run.jobs[e["pid"]]
            if e["kind"] == "read":
                reads[e["i"]] = sql.read(job)
            elif e["kind"] == "commit":
                result = sql.write(job, reads[e["parent"]], e["t"])
                if result != e["effect"]:
                    differences.append(e["i"])
        return dict(different_commits=differences, rows_equal=sql.rows() == run.rows)
    finally:
        sql.db.close()


async def timed(trace, policy, scale=2):
    """Real monotonic clock, queued overlapping operations, serialized SQLite commits."""
    sql = Database(policy.atomic)
    loop = asyncio.get_running_loop()
    unit = scale / 1000
    pending = deque()
    first, measurements = {}, []
    slots, outstanding = 2, 0
    busy = 0
    done = loop.create_future()
    start = loop.time() + 0.01

    def now():
        return (loop.time() - start) / unit

    def enqueue(job, n):
        pending.append((job, n, now()))
        pump()

    def pump():
        nonlocal busy
        while pending and busy < slots:
            job, n, arrived = pending.popleft()
            busy += 1
            read = sql.read(job)
            began = now()
            loop.call_later(
                job["service"] * unit, complete, job, n, read, arrived, began
            )

    def resize():
        nonlocal slots
        slots = policy.workers
        pump()

    def complete(job, n, read, arrived, began):
        nonlocal busy, outstanding
        t = now()
        pid = job["id"]
        low, high = trace["outage"]
        timeout = low <= t < high
        try:
            result = "timeout" if timeout else sql.write(job, read, t)
        except Exception as exc:
            done.set_exception(exc)
            return
        if not timeout:
            first.setdefault(pid, t)
        measurements.append(
            dict(
                id=pid, attempt=n, arrived=arrived, start=began, finish=t, effect=result
            )
        )
        if (timeout or (job["drop_ack"] and n == 0)) and n < policy.retries:
            loop.call_later(policy.backoff * 2**n * unit, enqueue, job, n + 1)
        else:
            outstanding -= 1
        busy -= 1
        pump()
        if not outstanding:
            done.set_result(True)

    jobs = {j["id"]: j for j in trace["jobs"]}
    for j in jobs.values():
        offsets = [0] if j["duplicate"] is None else [0, j["duplicate"]]
        for offset in offsets:
            outstanding += 1
            loop.call_at(start + (j["at"] + offset) * unit, enqueue, j, 0)
    loop.call_at(start + 2 * unit, resize)
    try:
        await asyncio.wait_for(done, timeout=10)
        rows = sql.rows()
        latencies = [t - jobs[pid]["at"] for pid, t in first.items()]
        return dict(
            rows=rows,
            violations=safety(rows, jobs),
            p95_ms=percentile(latencies, 95),
            missing=sorted(jobs.keys() - first.keys()),
            spans=measurements,
            real_ms_per_model_ms=scale,
        )
    finally:
        sql.db.close()
