import unittest
from contracts import audit
from model import digest
from trials import grid, predict
from virtual import checkpoint, simulate
from workloads import cohort, CALIBRATION, HOLDOUT, POLICIES, CAPACITIES


class CohortTests(unittest.TestCase):
    def test_paired_grid(self):
        self.assertFalse(set(CALIBRATION) & set(HOLDOUT))
        seen = set()
        traces = {}
        for trace, policy, workers in grid():
            cell = trace["seed"], trace["rule"], policy, workers
            self.assertNotIn(cell, seen)
            seen.add(cell)
            key = cell[:2]
            self.assertEqual(traces.setdefault(key, digest(trace)), digest(trace))
            for result in predict(trace, policy, workers, 2).values():
                self.assertEqual(audit(trace, result["state"])["violations"], [])
        self.assertEqual(len(seen), 2 * len(POLICIES) * len(CAPACITIES) * len(HOLDOUT))

    def test_priority_changes_contract(self):
        t = cohort(401)
        t["jobs"] = t["jobs"][:2]
        state = dict(
            accepted=[(j["id"], j["cents"]) for j in t["jobs"]],
            pending=[0],
            ledger=[(1, 0, "confirm", t["jobs"][1]["cents"], 12)],
            paid=[],
            outbox=[],
        )
        self.assertFalse(audit(t, state)["violations"])
        self.assertIn(
            "allocation", audit(dict(t, rule="priority"), state)["violations"]
        )

    def test_incomplete_is_not_fast(self):
        t = cohort(401)
        run = simulate(t, checkpoint(t), "durable", 2, 1, late=5000)
        verdict = audit(t, run["state"])
        self.assertFalse(verdict["violations"])
        self.assertTrue(verdict["unresolved"])
