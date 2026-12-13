import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
from threading import Barrier
import unittest

from model import Run, Policy, digest, safety, workload
from reference import Database, prescribed
from benchmark import apply_fit, compare, simulate
from tempfile import TemporaryDirectory


class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.results = Path(folder.name)
        simulate(cls.results, range(40), 48)

    def load(self, name):
        return json.loads((self.results / name).read_text(encoding="utf-8"))

    def test_witness_replay_and_minimality(self):
        case = self.load("witness.json")
        for name in ("vulnerable", "guarded"):
            stored = case[name]
            p = Policy(**stored["policy"])
            run = Run(case["trace"]).advance(case["fork_ms"]).branch(p).advance()
            self.assertEqual(stored["sha256"], run.fingerprint())
            self.assertEqual(
                prescribed(run), dict(different_commits=[], rows_equal=True)
            )
            self.assertEqual(bool(run.metrics()["violations"]), name == "vulnerable")
            for job in case["trace"]["jobs"]:
                one = Run(dict(case["trace"], jobs=[job]), p).advance()
                self.assertNotIn(tuple(case["signature"]), one.metrics()["violations"])

    def test_file_integrity_and_all_runs(self):
        records = self.load("runs.json")
        report = self.load("summary.json")
        self.assertEqual(digest(records), report["runs_digest"])
        self.assertEqual(
            report["runs_digest"],
            "896c4b082051c1cabeae3a1b7734f17cfbc150fd939e7b5b0b844eaa6b6d2a4b",
        )
        for r in records:
            tr = workload(
                r["seed"], report["payments"], r["scenario"].startswith("fault/")
            )
            run = Run(tr).advance(2).branch(Policy(**r["policy"])).advance()
            self.assertEqual(run.fingerprint(), r["run_sha256"])
            self.assertEqual(digest(run.metrics()), digest(r["metrics"]))
            self.assertEqual(
                prescribed(run), dict(different_commits=[], rows_equal=True)
            )

    def test_fitted_predictions_on_synthetic_observation(self):
        tr = workload(104)
        fitted = apply_fit(tr, {i: 8 for i in range(3, 10)})
        self.assertEqual({j["service"] for j in fitted["jobs"]}, {8})
        self.assertNotEqual(tr, fitted)
        run = Run(fitted).advance()
        obs = dict(rows=run.rows, p95_ms=run.metrics()["p95_ms"] * 2)
        result = compare(run, obs)
        self.assertEqual(result["ape_pct"], 50)
        self.assertFalse(result["disagree_slots"])
        obs["rows"] = []
        self.assertTrue(compare(run, obs)["disagree_slots"])

    def test_checkpoint_isolation_after_commits(self):
        for seed in range(20):
            tr = workload(seed)
            prefix = Run(tr).advance(35)
            before = prefix.fingerprint()
            other = prefix.branch(Policy(False, 6, 1)).advance()
            resumed = prefix.branch(Policy()).advance()
            self.assertEqual(resumed.fingerprint(), Run(tr).advance().fingerprint())
            self.assertEqual(prefix.fingerprint(), before)
            self.assertEqual(other.log[: len(prefix.log)], prefix.log)

    def test_generated_safety_and_drain(self):
        for seed in range(100):
            p = Policy(True, 1 + seed % 8, 1 + seed % 25, seed % 4)
            run = Run(workload(seed, 1 + seed % 52), p).advance()
            m = run.metrics()
            self.assertFalse(m["violations"])
            self.assertEqual(m["reconciled"] + len(m["missing"]), len(run.jobs))
            self.assertLessEqual(run.attempts, run.deliveries * (1 + p.retries))
            for e in run.log:
                if e["parent"] is not None:
                    self.assertLess(e["parent"], e["i"])
                    self.assertEqual(e["pid"], run.log[e["parent"]]["pid"])

    def test_duplicate_race(self):
        tr = workload(3, 1, False)
        tr["jobs"][0]["duplicate"] = 0
        broken = Run(tr, Policy(False)).advance()
        self.assertIn(("duplicate_payment", 0), broken.metrics()["violations"])
        self.assertEqual(len(Run(tr).advance().rows), 1)

    def test_ack_loss_and_expiry_boundary(self):
        tr = workload(1, 1, False)
        tr["jobs"][0].update(service=5, ttl=5, drop_ack=True)
        run = Run(tr).advance()
        self.assertEqual(run.rows, [(0, 0, "refund")])
        self.assertEqual(run.retries, 1)
        self.assertEqual(run.metrics()["amplification"], 2)

    def test_progress_separate_from_safety(self):
        tr = dict(workload(5), outage=[0, 10000])
        m = Run(tr).advance().metrics()
        self.assertFalse(m["violations"])
        self.assertEqual(len(m["missing"]), 48)
        self.assertIsNone(m["p95_ms"])

    def test_invalid_effect(self):
        self.assertIn(("invalid_effect", 2), safety([(2, 0, "confirm")], {}))

    def test_two_real_readers(self):
        # Separate SQLite sessions share an ephemeral DB. Force both reads before either write.
        # Serialize writes explicitly to isolate the stale read from DB lock scheduling.
        for guard in (False, True):
            uri = "file:counterturn_race?mode=memory&cache=shared"
            owner = Database(guard)
            keep = sqlite3.connect(uri, uri=True)
            try:
                owner.db.backup(keep)
                barrier = Barrier(2, timeout=5)

                def attempt(pid):
                    db = Database(guard)
                    db.db.close()
                    db.db = sqlite3.connect(uri, uri=True)
                    try:
                        job = dict(id=pid, slot=0, at=0, ttl=100)
                        observed = db.read(job)
                        barrier.wait()
                        if pid:
                            barrier.wait()
                        result = db.write(job, observed, 1)
                        if not pid:
                            barrier.wait()
                        return result
                    finally:
                        db.db.close()

                with ThreadPoolExecutor(max_workers=2) as pool:
                    effects = list(pool.map(attempt, [0, 1]))
                self.assertEqual(effects, ["confirm", "refund" if guard else "confirm"])
                self.assertEqual(
                    keep.execute("SELECT COUNT(*) FROM ledger").fetchone()[0], 2
                )
            finally:
                owner.db.close()
                keep.close()


if __name__ == "__main__":
    unittest.main()
