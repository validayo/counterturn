import unittest
from cluster import disposable
from contracts import audit
from finite import observe_finite, wait_ms
from merchant import initialize, reset, claim, snapshot
from scenario import scenario
from test_scenario import CONFIG
from virtual import retry_wait


class FiniteTests(unittest.TestCase):
    def test_wait_contract(self):
        for kind in ("fixed", "jitter", "backoff"):
            strategy = dict(policy=kind, budget=5, delay=60)
            for n in range(5):
                self.assertEqual(
                    wait_ms(strategy, 404, 7, n), retry_wait(strategy, 404, 7, n)
                )
            self.assertIsNone(wait_ms(strategy, 404, 7, 5))

    def test_durable_exhaustion_and_retirement(self):
        with disposable() as cluster:
            initialize(cluster)
            c = dict(
                CONFIG,
                start=0,
                duration=0,
                count=12,
                workers=1,
                service=2,
                gap=0,
                expiry=1500,
                duplicate=100,
                loss=100,
            )
            tr = scenario(c)
            reset(cluster, tr)
            with cluster.connect() as gate, cluster.connect() as db:
                with gate.transaction():
                    gate.execute("LOCK TABLE availability IN ACCESS EXCLUSIVE MODE")
                    e = claim(db, tr, None, lambda: 10, finite=lambda *_: None)
                    self.assertEqual(e["action"], "timeout")
            with cluster.connect() as fresh:
                self.assertEqual(
                    fresh.execute("SELECT pid,attempt FROM exhausted").fetchall(),
                    [(0, 0)],
                )
                self.assertTrue(
                    fresh.execute("SELECT done FROM inbox WHERE id=0").fetchone()[0]
                )
            result = observe_finite(cluster, tr, c, [(0, 3), (6, 1)])
            self.assertEqual([v["target"] for v in result["cuts"]], [3, 1])
            state = result["state"]
            self.assertFalse(state["scheduled"])
            self.assertEqual(snapshot(cluster)["paid"], state["paid"])
            self.assertGreaterEqual(len(state["paid"]), 6)
            self.assertTrue(
                all(e["attempt"] <= 1 for e in result["events"] if "attempt" in e)
            )
            self.assertFalse(audit(tr, state)["violations"])
            for e in result["events"]:
                if e["worker"] in (1, 2):
                    self.assertLessEqual(e["start"], result["cuts"][-1]["at"])
