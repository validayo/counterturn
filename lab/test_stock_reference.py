import unittest
from cluster import disposable
from inventory import materialize
from inventory_sql import initialize
from stock_reference import observe, verify
from test_inventory import CASE


class StockReferenceTests(unittest.TestCase):
    def test_retiring_busy_workers_finish_without_new_claims(self):
        with disposable() as db, db.connect() as conn:
            initialize(conn)
            c = dict(CASE, duplicate=100, expiry=100, workers=4)
            tr = materialize(c)
            raw = observe(db, tr, c, intervene=True, target=1)
            self.assertEqual(raw["violations"], [])
            self.assertEqual(raw["change"]["workers"], 1)
            later = [
                e["worker"]
                for e in raw["events"]
                if e["action"] == "completion"
                and e["tick"] >= raw["change"]["tick"]
                and e["worker"] >= 1
                and e["wall"] > raw["change"]["wall"]
            ]
            self.assertCountEqual(later, raw["change"]["draining"])
            self.assertIn(
                "unknown_order",
                verify(
                    tr,
                    raw["orders"],
                    raw["free"],
                    [*raw["shipments"], (len(tr["orders"]), 0)],
                ),
            )

    def test_concurrent_admission_and_drain(self):
        with disposable() as cluster, cluster.connect() as db:
            initialize(db)
            for gap in (0, 3):
                config = dict(CASE, gap=gap, duplicate=100)
                trace = materialize(config)
                raw = observe(cluster, trace, config, intervene=True, scale=4)
                self.assertEqual(raw["violations"], [])
                self.assertEqual(raw["change"]["workers"], 4)
                self.assertTrue(any(e.get("duplicate") for e in raw["events"]))
                self.assertEqual(
                    sum(e["action"] == "receipt" for e in raw["events"]), 1
                )
                errors = verify(trace, raw["orders"], [-1] * 3, raw["shipments"])
                self.assertIn("conservation", errors)
