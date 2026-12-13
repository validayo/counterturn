"""Deterministic synthetic booking model. All times are integer milliseconds."""

from collections import Counter, deque
from copy import deepcopy
from dataclasses import dataclass, asdict
from hashlib import sha256
import heapq
import json
import math
import random


@dataclass(frozen=True)
class Policy:
    atomic: bool = True
    workers: int = 2
    backoff: int = 24
    retries: int = 2

    def __post_init__(self):
        if min(self.workers, self.backoff) < 1 or self.retries < 0:
            raise ValueError("Invalid capacity, delay or retry budget")


def workload(seed, count=48, faults=True):
    if count < 1:
        raise ValueError("At least one payment required")
    r = random.Random(seed)
    jobs = []
    t = 0
    for i in range(count):
        if i >= 2:
            t += r.randrange(4)
        duration = r.randint(3, 9)
        duplicate = r.choice([0, 1, 4]) if r.random() < 0.35 else None
        drop = r.random() < 0.2
        jobs.append(
            dict(
                id=i,
                slot=i // 2,
                at=t,
                ttl=r.randint(50, 125),
                service=duration,
                duplicate=duplicate if faults else None,
                drop_ack=drop and faults,
            )
        )
    return dict(seed=seed, jobs=jobs, outage=[10, 32] if faults else [0, 0])


def digest(value):
    return sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def percentile(values, p):
    return sorted(values)[math.ceil(p * len(values) / 100) - 1] if values else None


def safety(rows, jobs):
    """Return distinct offending entities, including inconsistent confirmations."""
    errors = set()
    seen, owners = set(), {}
    for pid, slot, status in rows:
        if (
            pid not in jobs
            or jobs[pid]["slot"] != slot
            or status not in ("confirm", "refund")
        ):
            errors.add(("invalid_effect", pid))
        if pid in seen:
            errors.add(("duplicate_payment", pid))
        seen.add(pid)
        if status == "confirm":
            if slot in owners and owners[slot] != pid:
                errors.add(("slot_conflict", slot))
            owners[slot] = pid
    return sorted(errors)


class Run:
    def __init__(self, trace, policy=Policy()):
        self.trace, self.policy = trace, policy
        self.jobs = {j["id"]: j for j in trace["jobs"]}
        if not self.jobs or len(self.jobs) != len(trace["jobs"]):
            raise ValueError("Need distinct accepted payments")
        self.now = self.seq = self.busy = self.work = self.peak = 0
        self.events, self.log, self.rows, self.fault_times = [], [], [], []
        self.queue, self.first, self.owners = deque(), {}, {}
        self.attempts = self.retries = self.deliveries = 0
        for pid, j in self.jobs.items():
            if j["at"] < 0 or j["service"] <= 0 or j["ttl"] <= 0:
                raise ValueError("Invalid timing")
            self.schedule(j["at"], "deliver", pid, 0, None)
            if j["duplicate"] is not None:
                if j["duplicate"] < 0:
                    raise ValueError("Negative duplicate delay")
                self.schedule(j["at"] + j["duplicate"], "duplicate", pid, 0, None)

    def schedule(self, when, kind, pid, n, parent, snapshot=None):
        self.seq += 1
        heapq.heappush(
            self.events,
            (when, int(kind == "finish"), self.seq, kind, pid, n, parent, snapshot),
        )

    def record(self, kind, pid, n, parent=None, **facts):
        i = len(self.log)
        self.log.append(
            dict(i=i, t=self.now, kind=kind, pid=pid, attempt=n, parent=parent, **facts)
        )
        return i

    def dispatch(self):
        while self.queue and self.busy < self.policy.workers:
            pid, n, cause = self.queue.popleft()
            j = self.jobs[pid]
            snapshot = (pid in self.first, j["slot"] in self.owners)
            read = self.record(
                "read", pid, n, cause, seen=snapshot[0], taken=snapshot[1]
            )
            self.busy += 1
            self.work += j["service"]
            self.attempts += 1
            self.schedule(self.now + j["service"], "finish", pid, n, read, snapshot)
        self.peak = max(self.peak, len(self.queue))

    def finish(self, pid, n, parent, snapshot):
        self.busy -= 1
        j = self.jobs[pid]
        lo, hi = self.trace["outage"]
        if lo <= self.now < hi:
            cause = self.record("timeout", pid, n, parent)
            failed = True
        else:
            seen, taken = snapshot
            if self.policy.atomic:
                seen, taken = pid in self.first, j["slot"] in self.owners
            if seen:
                effect = "noop"
            else:
                effect = (
                    "refund" if taken or self.now >= j["at"] + j["ttl"] else "confirm"
                )
                self.rows.append((pid, j["slot"], effect))
                self.first.setdefault(pid, self.now)
                if effect == "confirm":
                    self.owners.setdefault(j["slot"], pid)
            failed = j["drop_ack"] and n == 0
            cause = self.record(
                "commit", pid, n, parent, effect=effect, lost_ack=failed
            )
        if failed:
            self.fault_times.append(self.now)
            if n < self.policy.retries:
                self.retries += 1
                self.schedule(
                    self.now + self.policy.backoff * 2**n, "retry", pid, n + 1, cause
                )
            else:
                self.record("exhausted", pid, n, cause)

    def advance(self, until=None):
        if until is not None and until < self.now:
            raise ValueError("Restore a checkpoint to go backwards")
        while self.events and (until is None or self.events[0][0] <= until):
            self.now, _, _, kind, pid, n, parent, snapshot = heapq.heappop(self.events)
            if kind == "finish":
                self.finish(pid, n, parent, snapshot)
            else:
                self.deliveries += kind != "retry"
                cause = self.record(kind, pid, n, parent)
                self.queue.append((pid, n, cause))
            self.dispatch()
        if until is not None:
            self.now = until
        return self

    def branch(self, policy):
        child = deepcopy(self)
        child.policy = policy
        child.dispatch()  # in-flight jobs are never preempted
        return child

    def fingerprint(self):
        return digest(
            dict(
                trace=self.trace,
                policy=asdict(self.policy),
                log=self.log,
                rows=self.rows,
                queue=list(self.queue),
                pending=sorted(self.events),
                now=self.now,
                seq=self.seq,
                busy=self.busy,
                work=self.work,
                first=self.first,
                owners=self.owners,
                peak=self.peak,
                fault_times=self.fault_times,
                retries=self.retries,
                attempts=self.attempts,
                deliveries=self.deliveries,
            )
        )

    def metrics(self):
        if self.events or self.queue or self.busy:
            raise ValueError("Metrics require a drained run")
        counts = Counter(pid for pid, _, _ in self.rows)
        slots = Counter(s for _, s, k in self.rows if k == "confirm")
        valid = [
            pid
            for pid, s, k in self.rows
            if counts[pid] == 1 and (k == "refund" or slots[s] == 1)
        ]
        success = sum(
            k == "confirm" and counts[pid] == 1 and slots[s] == 1
            for pid, s, k in self.rows
        )
        missing = sorted(self.jobs.keys() - self.first.keys())
        times = [t - self.jobs[pid]["at"] for pid, t in self.first.items()]
        elapsed = self.now - min(j["at"] for j in self.jobs.values())
        return dict(
            violations=safety(self.rows, self.jobs),
            missing=missing,
            reconciled=len(valid),
            confirmed=success,
            attempts=self.attempts,
            retries=self.retries,
            amplification=self.attempts / self.deliveries,
            max_queue=self.peak,
            busy_ms=self.work,
            elapsed_ms=elapsed,
            throughput_s=1000 * len(valid) / elapsed,
            recovery_ms=(self.now - min(self.fault_times))
            if self.fault_times
            else None,
            events=len(self.log),
            **{f"p{p}_ms": percentile(times, p) for p in (50, 95, 99)},
        )
