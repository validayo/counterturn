from copy import deepcopy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from export import write_export
from evaluation import decide, measure
from trials import grid, predict
from virtual import checkpoint, simulate
from contracts import audit
from workloads import cohort


class PredictionTests(unittest.TestCase):
    def test_legacy_export_is_verified_without_overwrite(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "experiment-v1.json"
            current = dict(
                schema="counterturn.experiment/1", id="example", slots={0: (1, 2)}
            )
            self.assertEqual(write_export(path, current), current)
            archived = b'{"schema":"flowforge.experiment/1","id":"example","slots":{"0":[1,2]}}'
            path.write_bytes(archived)
            self.assertEqual(
                write_export(path, current)["schema"], "flowforge.experiment/1"
            )
            with self.assertRaises(ValueError):
                write_export(path, dict(current, id="different"))
            self.assertEqual(path.read_bytes(), archived)

    def test_restore_and_causality(self):
        trace = cohort(401)
        saved = checkpoint(trace)
        results = predict(trace, "backoff", 4, 3)
        self.assertEqual(saved, checkpoint(trace))
        for branch in results.values():
            self.assertEqual(audit(trace, branch["state"])["violations"], [])
            data = measure(trace, branch, 4)
            self.assertLessEqual(data["metrics"]["utilization"], 1)
            for e in data["events"]:
                if e["parent"] is not None:
                    self.assertLess(e["parent"], e["id"])
                    self.assertEqual(data["events"][e["parent"]]["pid"], e["pid"])
        self.assertEqual(simulate(trace, saved, "backoff", 4, 3), results["model"])
        self.assertEqual(saved, checkpoint(trace))

    def test_unauthorized_compensation(self):
        trace = cohort(402)
        trace["jobs"] = trace["jobs"][:1]
        c = trace["jobs"][0]["cents"]
        state = dict(
            accepted=[(0, c)],
            pending=[],
            ledger=[(0, 0, "refund", c, 20)],
            outbox=[(0, c, True)],
            paid=[(0, c, 10)],
        )
        result = audit(trace, state)
        self.assertEqual(
            set(result["violations"]), {"unjustified_refund", "premature_settlement"}
        )

    def test_gate_precedence_and_missing_evidence(self):
        sample = dict(p95=20, busy=100, violations=[], unresolved=[], recovery=50)
        row = dict(
            label="bounded-2",
            seed=1,
            workers=2,
            model=sample,
            late_release=sample,
            slow_service=sample,
            error_pct=0,
        )

        def status(r):
            return decide([r])["statuses"][row["label"]]

        self.assertEqual(status(row), "model_only")
        self.assertEqual(status(dict(row, observed=sample)), "insufficient")
        self.assertEqual(
            status(dict(row, observed=dict(sample, unresolved=[1]))),
            "rejected_incomplete",
        )
        self.assertEqual(
            status(dict(row, observed=dict(sample, violations=["bad"]))),
            "rejected_safety",
        )

    def test_support_requires_stability(self):
        rows = []
        for trace, policy, w in grid():
            if trace["rule"] != "race":
                continue
            leader = policy == "durable" and w == 2
            sample = dict(
                p95=10 if leader else 20,
                busy=100,
                violations=[],
                unresolved=[],
                recovery=50,
            )
            rows.append(
                dict(
                    label=f"{policy}-{w}",
                    seed=trace["seed"],
                    workers=w,
                    model=sample,
                    observed=sample,
                    late_release=sample,
                    slow_service=sample,
                    error_pct=0,
                )
            )
        self.assertEqual(decide(rows)["recommendation"], "durable-2")
        for change in (
            {"error_pct": 21},
            {"error_pct": float("nan")},
            {"observed": dict(sample, p95=15)},
            {"observed": dict(sample, busy=10000)},
            {"late_release": dict(sample, p95=1000)},
        ):
            altered = deepcopy(rows)
            next(x for x in altered if x["label"] == "durable-2").update(change)
            self.assertIsNone(decide(altered)["recommendation"])
        self.assertIsNone(decide(rows[:-1])["recommendation"])
