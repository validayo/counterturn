import unittest
from exploration import choices, summarize
from scenario import run
from test_lineage import fork, ALT
from test_scenario import CONFIG

GRID = dict(
    workers=[6, 2, 4], policy=["jitter", "fixed", "backoff"], delay=[20], budget=[4, 0]
)


class SearchTests(unittest.TestCase):
    def test_stable_grid(self):
        self.assertEqual(choices(GRID)[0], (2, "backoff", 20, 0))
        self.assertEqual(choices(GRID), choices({k: v[::-1] for k, v in GRID.items()}))
        for bad in [
            dict(workers=[True]),
            dict(delay=[0]),
            dict(policy=["x"]),
            dict(budget=[]),
            dict(workers=[1, 1]),
            dict(delay=[2, 3]),
            dict(filename=["x"]),
        ]:
            with self.assertRaises(ValueError):
                choices(dict(GRID, **bad))

    def test_matched_nested_grid(self):
        base = fork(dict(version=1, config=CONFIG, path=[]), 17, 5, ALT)
        root = run(base)
        at = next(e["end"] for e in root["run"]["events"] if e["end"] > 17)
        point = run(dict(base, at=at))["point"]
        req = dict(base, checkpoint=point["id"], parent=root["id"], at=at, grid=GRID)
        for i, (workers, policy, delay, budget) in enumerate(choices(GRID)):
            row = run(dict(req, index=i))
            child = run(
                fork(base, at, workers, dict(policy=policy, delay=delay, budget=budget))
            )
            self.assertEqual(row["id"], child["id"])
            self.assertEqual(row["workload"], root["workload"])
            self.assertEqual(row["metrics"], child["run"]["metrics"])
            self.assertEqual(bool(row["reasons"]), bool(row["metrics"]["unresolved"]))
            self.assertNotIn("observed", row)
        for bad in [
            dict(index=-1),
            dict(index=True),
            dict(index=18),
            dict(index=1, checkpoint="stale"),
            dict(index=1, ledger=[]),
        ]:
            with self.assertRaises(ValueError):
                run(dict(req, **bad))

    def test_filter_and_holdout(self):
        for seed in [305, 401, 402]:
            config = dict(CONFIG, seed=seed)
            base = dict(config=config, version=1, path=[])
            root = run(base)["run"]
            c = run(fork(base, 17, 4, ALT))
            row = summarize(c, root, config)
            self.assertEqual(row["reasons"], [])
            if seed == 305:
                self.assertEqual(len(row["changed"]), 3)
            c["run"]["metrics"].update(p95=None, violations=["silent_loss"])
            self.assertEqual(len(summarize(c, root, config)["reasons"]), 2)
