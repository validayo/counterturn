import unittest

from evaluation import measure, eligible
from exploration import summarize
from scenario import scenario, run
from test_scenario import CONFIG
from virtual import begin, checkpoint, resume


class AccountingTests(unittest.TestCase):
    def observe(self, horizon, **changes):
        config = dict(
            dict(
                CONFIG,
                count=4,
                workers=1,
                gap=0,
                service=7,
                duration=0,
                loss=0,
                duplicate=0,
            ),
            **changes,
        )
        trace = scenario(config)
        saved = begin(
            trace,
            checkpoint(trace),
            "custom",
            config["workers"],
            0,
            strategy=config["retry"],
        )
        raw = resume(saved, horizon=horizon)
        measured = measure(trace, raw, config["workers"])
        a = measured["accounting"]
        self.assertEqual(a["requested"], a["pending"] + a["completed"])
        self.assertEqual(a["admitted"], a["ready"] + a["started"])
        self.assertEqual(a["pending"], a["future"] + a["ready"] + a["active"])
        self.assertLessEqual(measured["metrics"]["elapsed"], horizon)
        return measured, a

    def test_partial(self):
        r, a = self.observe(4, gap=2)
        self.assertEqual(
            [
                a[k]
                for k in (
                    "requested",
                    "admitted",
                    "started",
                    "completed",
                    "ready",
                    "future",
                )
            ],
            [4, 3, 1, 0, 2, 1],
        )
        self.assertEqual(r["metrics"]["elapsed"], 4)
        self.assertEqual(r["pressure"][-1], [4, 2])
        self.assertEqual(r["metrics"]["busy"], 4)
        self.assertEqual(r["metrics"]["utilization"], 1)
        self.assertIsNone(r["metrics"]["p95"])
        self.assertEqual(a["terminal"], "horizon")
        self.assertFalse(a["progress"])
        self.assertTrue(a["safe"])
        r, a = self.observe(12)
        self.assertEqual(a["completed_busy"], 8)
        self.assertEqual(a["partial_busy"], 4)
        self.assertEqual(r["metrics"]["queue_peak"], 3)
        self.assertFalse(eligible(r["metrics"]))

    def test_exact_endpoint_and_provider(self):
        r, a = self.observe(8)
        self.assertEqual((a["completed"], a["started"], a["ready"]), (1, 1, 3))
        r, a = self.observe(16, count=2)
        self.assertEqual((a["pending"], a["unsettled"]), (0, 1))
        self.assertEqual(a["terminal"], "horizon")
        r, a = self.observe(17, count=2)
        self.assertEqual((a["unsettled"], a["terminal"]), (0, "drained"))
        self.assertTrue(a["progress"])
        r, a = self.observe(10, count=2, gap=20)
        self.assertEqual(
            (a["future"], a["active"], r["metrics"]["elapsed"]), (1, 0, 10)
        )

    def test_exhaustion_and_business_quality(self):
        r, a = self.observe(
            200, expiry=5, loss=100, retry=dict(CONFIG["retry"], budget=0)
        )
        self.assertEqual(
            (a["exhausted"], a["expired_refunds"], a["valid_confirmations"]), (4, 4, 0)
        )
        self.assertTrue(a["progress"])
        self.assertEqual(a["fulfilment"], 0)
        c = dict(CONFIG, expiry=5, duration=0)
        result = run(dict(config=c))
        result.update(step={})
        self.assertFalse(summarize(result, result["run"], c)["reasons"])
        row = summarize(result, result["run"], c, dict(minimum=1, maxExpired=2))
        self.assertEqual(len(row["reasons"]), 2)
        self.assertFalse(row["metrics"]["violations"])
        with self.assertRaises(ValueError):
            summarize(result, result["run"], c, dict(minimum=True, maxExpired=2))
        r, a = self.observe(
            200, start=0, duration=500, retry=dict(CONFIG["retry"], budget=0)
        )
        self.assertEqual(a["terminal"], "drained")
        self.assertFalse(a["progress"])
        self.assertTrue(a["safe"])

    def test_pending_ack_is_ineligible_even_after_financial_success(self):
        r, a = self.observe(9, workers=2, loss=100)
        self.assertGreater(a["future"], 0)
        self.assertFalse(eligible(r["metrics"]))
        with self.assertRaises(ValueError):
            self.observe(-1)
