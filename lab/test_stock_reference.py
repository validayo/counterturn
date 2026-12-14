import unittest
from cluster import disposable
from inventory import materialize
from inventory_sql import initialize
from stock_reference import observe, verify
from test_inventory import CASE


class StockReferenceTests(unittest.TestCase):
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
