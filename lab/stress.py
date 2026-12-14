"""Isolated scale trials. Only the offline entry point constructs large cohorts."""

import argparse
import json
import subprocess
import sys
import time
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

import engine
import evaluation
import inventory
import virtual
from resources import limit_memory

MEMORY_MIB = 512
SECONDS = 18
TIERS = (1000, 10000, 100000, 1000000)
DOMAINS = ("booking", "inventory", "calendar")
CASES = ("scale", "burst", "pressure", "recovery")


def peak_bytes():
    if sys.platform != "win32":
        import resource

        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (
            1 if sys.platform == "darwin" else 1024
        )
    import ctypes as ct
    from ctypes.wintypes import DWORD, HANDLE

    class Counts(ct.Structure):
        _fields_ = [("size", DWORD), ("faults", DWORD), ("values", ct.c_size_t * 8)]

    k = ct.WinDLL("kernel32", use_last_error=True)
    k.GetCurrentProcess.restype = HANDLE
    p = ct.WinDLL("psapi", use_last_error=True)
    p.GetProcessMemoryInfo.argtypes = [HANDLE, ct.POINTER(Counts), DWORD]
    c = Counts()
    if not p.GetProcessMemoryInfo(k.GetCurrentProcess(), ct.byref(c), ct.sizeof(c)):
        raise ct.WinError(ct.get_last_error())
    return c.values[0]


class Counted(engine.Calendar):
    scheduled = processed = 0

    def schedule(self, e):
        Counted.scheduled += 1
        super().schedule(e)

    def take(self):
        Counted.processed += 1
        return super().take()


def workload(domain, target, case):
    scale = case == "scale"
    workers = 8 if scale or case == "recovery" else 1
    n = target // (3 if domain == "booking" else 4) if scale else 240
    gap = 0 if case == "burst" or scale else 1
    if domain == "booking":
        jobs = [
            dict(
                id=i,
                slot=i // 2,
                at=i * gap,
                expires=i * gap + (80000 if scale else 300),
                cents=100 + i % 17,
                service=1 if scale else 6,
                duplicate=None if scale else i % 5,
                drop_ack=not scale,
            )
            for i in range(n)
        ]
        trace = dict(
            seed=811,
            rule="race",
            jobs=jobs,
            disconnect="none",
            failure_start=0,
            outage_ms=0 if scale else 180,
            lock_ms=1,
        )
        return virtual.begin(
            trace,
            virtual.checkpoint(trace),
            "custom",
            workers,
            0,
            strategy=dict(budget=3, delay=12, policy="jitter"),
        ), workers
    jobs = [
        dict(
            id=i,
            need=[1 if i % 3 != sku else 0 for sku in range(3)],
            at=i * gap,
            cancel=i * gap + 4 if i % 13 == 1 else None,
            delay=i % 4,
            duplicate=None if scale else 3,
        )
        for i in range(n)
    ]
    trace = dict(
        domain="inventory",
        seed=811,
        orders=jobs,
        initial=[n if scale else 12] * 3,
        receipt=[4 if scale else 24] * 3,
        arrival=100,
        service=1 if scale else 8,
    )
    return inventory.begin(
        trace,
        dict(
            workers=workers,
            rule="complete" if scale else "partial",
            expiry=50000 if scale else 26,
        ),
    ), workers


def trial(domain, target, case):
    if (
        domain not in DOMAINS
        or target not in TIERS
        or case not in CASES
        or (case != "scale" and target != 1000)
    ):
        raise ValueError("Offline trial bounds")
    row = dict(domain=domain, target=target, case=case, seed=811)
    phases = row["phases"] = {}
    start = time.perf_counter()
    cpu = time.process_time()

    def sample(key, fn):
        a = time.perf_counter()
        b = time.process_time()
        value = fn()
        phases[key] = dict(
            wall_ms=(time.perf_counter() - a) * 1000,
            cpu_ms=(time.process_time() - b) * 1000,
            peak_bytes=peak_bytes(),
        )
        return value

    if domain == "calendar":

        def schedule():
            q = engine.Calendar()
            for i in range(target):
                q.schedule((i * 113 % 1009, i))
            while q:
                q.take()

        sample("engine", schedule)
        row.update(processed=target, scheduled=target)
    else:
        source, workers = sample("materialize", lambda: workload(domain, target, case))
        trace = source["trace"]
        stock = domain == "inventory"
        module = inventory if stock else virtual
        row.update(accepted=len(trace["orders" if stock else "jobs"]), workers=workers)
        sample("copy", lambda: deepcopy(source))
        row["checkpoint_bytes"] = len(
            json.dumps(source, separators=(",", ":")).encode()
        )
        Counted.scheduled = len(source["queue"]) + len(source.get("external", []))
        Counted.processed = 0
        with patch.object(module, "Calendar", Counted):
            if stock:
                raw = sample(
                    "engine", lambda: inventory.advance(source, event_limit=target * 5)
                )
            else:
                horizon = 100000 if case == "scale" else 1200
                raw = sample(
                    "engine",
                    lambda: virtual.resume(
                        source, horizon=horizon, event_limit=target * 5
                    ),
                )
        row.update(
            processed=Counted.processed,
            scheduled=Counted.scheduled,
            transitions=len(raw["events"]),
        )
        row["calendar_pending"] = Counted.scheduled - Counted.processed
        events = raw["events"]
        if stock:
            result = sample("audit_and_metrics", lambda: inventory.measure(raw))
            m = result["metrics"]
            row.update(
                attempts=sum(e["worker"] != "stock" for e in events),
                completed_transactions=m["fulfilled"] + m["partial"],
                pending=len(m["pending"]),
                progress=not m["pending"],
                terminal="drained",
                utility={
                    k: m[k]
                    for k in [
                        "units",
                        "fulfilled",
                        "partial",
                        "expired",
                        "cancelled",
                        "shortage",
                        "requested",
                    ]
                },
            )
        else:
            result = sample(
                "audit_and_metrics", lambda: evaluation.measure(trace, raw, workers)
            )
            m = result["metrics"]
            a = result["accounting"]
            row.update(
                attempts=a["started"],
                completed_transactions=len(raw["state"]["ledger"]),
                pending=len(m["unresolved"]),
                progress=a["progress"],
                terminal=a["terminal"],
                utility=a,
            )
        row.update(
            violations=m["violations"],
            safe=not m["violations"],
            elapsed=m["elapsed"],
            p95=m["p95"],
            busy=m["busy"],
            peak_queue=m["queue_peak"],
        )
        row["journal_bytes"] = sample(
            "journal", lambda: len(json.dumps(events, separators=(",", ":")).encode())
        )
        row["output_bytes"] = sample(
            "serialization",
            lambda: len(
                json.dumps(result, separators=(",", ":"), allow_nan=False).encode()
            ),
        )
    row["wall_ms"] = (time.perf_counter() - start) * 1000
    row["cpu_ms"] = (time.process_time() - cpu) * 1000
    row["peak_bytes"] = peak_bytes()
    row["engine_per_s"] = row["processed"] * 1000 / phases["engine"]["wall_ms"]
    row["end_to_end_per_s"] = row["processed"] * 1000 / row["wall_ms"]
    return row


def isolated(domain, target, case):
    start = time.perf_counter()
    status = dict(domain=domain, target=target, case=case)
    try:
        p = subprocess.run(
            [
                sys.executable,
                "-B",
                "-E",
                "-s",
                str(Path(__file__).resolve()),
                domain,
                str(target),
                case,
                "--child",
            ],
            capture_output=True,
            timeout=SECONDS,
        )
        if p.returncode:
            status.update(
                error="child",
                code=p.returncode,
                diagnostic=p.stderr.decode(errors="replace").splitlines()[-1:],
            )
        else:
            status = json.loads(p.stdout)
    except subprocess.TimeoutExpired:
        status["error"] = "deadline"
    status["process_ms"] = 1000 * (time.perf_counter() - start)
    return status


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("domain", choices=DOMAINS)
    parser.add_argument("target", type=int, choices=TIERS)
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--child", action="store_true")
    args = parser.parse_args()
    if args.child:
        limit_memory(MEMORY_MIB * 1024**2)
        print(json.dumps(trial(args.domain, args.target, args.case)))
    else:
        print(json.dumps(isolated(args.domain, args.target, args.case)))
