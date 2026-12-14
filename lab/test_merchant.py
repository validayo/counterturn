import multiprocessing
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import psycopg
from hypothesis import given, settings, strategies as st

from cluster import disposable
from contracts import audit, orders
from merchant import accept, claim, initialize, observe, reset, send, snapshot
from workloads import cohort


def die_at(cluster, trace, when):
    def hook(stage, pid, **context):
        if stage == when:
            os._exit(71)

    with cluster.connect() as db, cluster.connect("provider") as provider:
        if when in ("before", "after"):
            claim(db, trace, "bounded", lambda: 500, hook)
        else:
            send(db, provider, lambda: 550, hook)


class Integration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cm = disposable()
        cls.c = cm.__enter__()
        cls.addClassCleanup(cm.__exit__, None, None, None)
        initialize(cls.c)

    def setUp(self):
        self.tr = cohort(201)
        reset(self.c, self.tr)

    def drain(self):
        with self.c.connect() as db, self.c.connect("provider") as provider:
            while claim(db, self.tr, "bounded", lambda: 800):
                pass
            while send(db, provider, lambda: 900):
                pass
        verdict = audit(self.tr, snapshot(self.c))
        self.assertFalse(verdict["violations"])
        self.assertFalse(verdict["unresolved"])
        self.assertEqual(verdict["settled"], len(self.tr["jobs"]))

    def test_process_death(self):
        for phase in (
            "before",
            "after",
            "dispatch",
            "provider_before",
            "provider_after",
            "ack_before",
            "ack_after",
        ):
            with self.subTest(phase=phase):
                reset(self.c, self.tr)
                if phase not in ("before", "after"):
                    with self.c.connect() as db:
                        claim(db, self.tr, "bounded", lambda: 500)
                proc = multiprocessing.get_context("spawn").Process(
                    target=die_at, args=(self.c, self.tr, phase)
                )
                proc.start()
                proc.join(15)
                if proc.is_alive():
                    proc.terminate()
                    proc.join()
                self.assertEqual(proc.exitcode, 71)
                state = snapshot(self.c)
                self.assertFalse(audit(self.tr, state)["violations"])
                self.assertEqual(len(state["ledger"]), int(phase != "before"))
                self.assertEqual(
                    len(state["paid"]),
                    int(phase in ("provider_after", "ack_before", "ack_after")),
                )
                self.assertEqual(
                    any(x[2] for x in state["outbox"]), phase == "ack_after"
                )
                self.drain()

    def test_database_outage(self):
        with self.c.connect() as db:
            claim(db, self.tr, "bounded", lambda: 500)
        prior = snapshot(self.c)
        self.c.stop()
        try:
            with self.assertRaises(psycopg.OperationalError):
                self.c.connect()
        finally:
            self.c.start()
        self.assertEqual(snapshot(self.c), prior)
        self.drain()

    def test_concurrent_writers(self):
        barrier = Barrier(2, timeout=10)

        def insert(pid):
            with self.c.connect() as db:
                with db.transaction():
                    backend = db.info.backend_pid
                    self.assertEqual(
                        db.execute("show transaction_isolation").fetchone()[0],
                        "read committed",
                    )
                    barrier.wait()
                    result = db.execute(
                        """INSERT INTO ledger SELECT pid,slot,'confirm',cents,10
                        FROM deposits WHERE pid=%s ON CONFLICT DO NOTHING""",
                        (pid,),
                    ).rowcount
                return backend, result

        with ThreadPoolExecutor(2) as pool:
            a, b = pool.map(insert, [0, 1])
        self.assertNotEqual(a[0], b[0])
        self.assertEqual(a[1] + b[1], 1)

    def test_inbox_rollback(self):
        before = snapshot(self.c)
        with self.c.connect() as db:
            with self.assertRaises(psycopg.errors.UniqueViolation):
                accept(db, self.tr)
        self.assertEqual(before, snapshot(self.c))

    def test_timeout_and_recovery(self):
        for rule in ("race", "priority"):
            obs = observe(self.c, cohort(203, rule), "durable", 2)
            verdict = audit(cohort(203, rule), obs["state"])
            self.assertEqual(verdict["violations"], [])
            self.assertFalse(verdict["unresolved"])
            self.assertIn("timeout", [e["action"] for e in obs["events"]])
            # The lock can time out every first attempt marked for ACK loss.
            marked = {j["id"] for j in cohort(203, rule)["jobs"] if j["drop_ack"]}
            for e in obs["events"]:
                if e["worker"] != "provider":
                    expected = (
                        e["pid"] in marked
                        and e["attempt"] == 0
                        and e["action"] != "timeout"
                    )
                    self.assertEqual(e["lost_ack"], expected)

    def test_lost_ack_after_lock_release(self):
        for rule in ("race", "priority"):
            with self.subTest(rule=rule):
                trace = cohort(203, rule)
                # Make the second delivery eligible only after releasing the gate.
                trace["jobs"] = [
                    dict(j, at=i * 10, duplicate=None, drop_ack=i == 1)
                    for i, j in enumerate(trace["jobs"][:2])
                ]
                reset(self.c, trace)
                with (
                    self.c.connect() as gate,
                    self.c.connect() as db,
                    self.c.connect("provider") as provider,
                ):
                    with gate.transaction():
                        gate.execute("LOCK TABLE availability IN ACCESS EXCLUSIVE MODE")
                        timed = claim(db, trace, "durable", lambda: 0)
                        self.assertEqual(timed["action"], "timeout")
                    lost = claim(db, trace, "durable", lambda: 10)
                    self.assertEqual(lost["pid"], 1)
                    self.assertTrue(lost["lost_ack"])
                    self.assertEqual(
                        lost["action"], "confirm" if rule == "race" else "refund"
                    )
                    prior = snapshot(self.c)
                    self.assertIn(1, prior["pending"])
                    self.assertEqual(len(prior["ledger"]), 1)
                    self.assertEqual(
                        claim(db, trace, "durable", lambda: timed["next_due"])["pid"], 0
                    )
                    retry = claim(db, trace, "durable", lambda: lost["next_due"])
                    self.assertEqual(
                        (retry["pid"], retry["attempt"], retry["action"]),
                        (1, 1, "noop"),
                    )
                    self.assertFalse(retry["lost_ack"])
                    self.assertIsNone(claim(db, trace, "durable", lambda: 500))
                    while send(db, provider, lambda: 550):
                        pass
                final = snapshot(self.c)
                self.assertIn(prior["ledger"][0], final["ledger"])
                self.assertEqual(len(final["ledger"]), 2)
                verdict = audit(trace, final)
                self.assertFalse(verdict["violations"])
                self.assertFalse(verdict["unresolved"])


class ContractTests(unittest.TestCase):
    def test_mutations(self):
        t = cohort(201)
        t["jobs"] = t["jobs"][:2]
        a, b = [j["cents"] for j in t["jobs"]]
        x = (0, 0, "confirm", a, 12)
        y = (1, 0, "refund", b, 14)
        good = dict(
            accepted=[(0, a), (1, b)],
            ledger=[x, y],
            paid=[(1, b, 21)],
            outbox=[(1, b, True)],
            pending=[],
        )
        self.assertFalse(audit(t, good)["violations"])
        for code, mut in (
            ("multiple_dispositions", dict(ledger=[x, x, y])),
            ("slot_conflict", dict(ledger=[x, (1, 0, "confirm", b, 20)])),
            ("unauthorized_refund", dict(paid=[(0, a, 21)])),
            ("conservation", dict(paid=[(1, b + 1, 21)])),
            ("duplicate_settlement", dict(paid=good["paid"] * 2)),
            ("false_ack", dict(paid=[])),
            ("expired", dict(ledger=[(0, 0, "confirm", a, 999), y])),
            ("silent_loss", dict(ledger=[y])),
            ("invalid_disposition", dict(ledger=[(0, 2, "confirm", a, 12), y])),
            ("missing_obligation", dict(outbox=[])),
            ("acceptance_mismatch", dict(accepted=[])),
        ):
            self.assertIn(code, audit(t, dict(good, **mut))["violations"])
        unacked = audit(t, dict(good, outbox=[(1, b, False)], paid=[]))
        self.assertFalse(unacked["violations"])
        self.assertEqual(unacked["unresolved"], [1])
        self.assertEqual(unacked["cents"]["owed"], b)

    def test_all_read_write_orders(self):
        failures = 0
        for order in orders():
            snapshots = {}
            stale = []
            guarded = []
            for event in order:
                pid = event[1]
                if event[0] == "r":
                    snapshots[pid] = bool(stale)
                else:
                    if not snapshots[pid]:
                        stale.append(pid)
                    if not guarded:
                        guarded.append(pid)
            failures += len(stale) > 1
            self.assertEqual(len(guarded), 1)
        self.assertEqual((len(list(orders())), failures), (6, 4))

    @settings(max_examples=60, derandomize=True)
    @given(st.integers(1, 10**7), st.integers(1, 10**7))
    def test_conservation(self, a, b):
        t = cohort(201)
        t["jobs"] = t["jobs"][:2]
        t["jobs"][0]["cents"] = a
        t["jobs"][1]["cents"] = b
        state = dict(
            accepted=[(0, a), (1, b)],
            ledger=[(0, 0, "confirm", a, 20), (1, 0, "refund", b, 25)],
            outbox=[(1, b, True)],
            paid=[(1, b, 30)],
            pending=[],
        )
        result = audit(t, state)
        self.assertFalse(result["violations"])
        self.assertEqual(result["cents"]["accepted"], a + b)
        state["paid"] = [(1, b + 1, 30)]
        self.assertIn("conservation", audit(t, state)["violations"])
