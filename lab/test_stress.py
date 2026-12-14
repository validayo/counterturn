import unittest
from stress import trial
from scenario import run
from test_scenario import CONFIG


class LoadTests(unittest.TestCase):
    def test_units_and_bounds(self):
        for domain in ("inventory", "booking"):
            row = trial(domain, 1000, "scale")
            self.assertTrue(row["safe"] and row["progress"])
            self.assertEqual(row["processed"], row["scheduled"])
            self.assertGreater(row["processed"], row["transitions"])
            self.assertEqual(row["calendar_pending"], 0)
        with self.assertRaises(ValueError):
            trial("booking", 1500, "scale")
        with self.assertRaises(ValueError):
            run(dict(config=dict(CONFIG, count=333)))

    def test_truncation_is_not_a_process_failure(self):
        row = trial("booking", 1000, "pressure")
        self.assertTrue(row["safe"])
        self.assertFalse(row["progress"])
        self.assertGreater(row["calendar_pending"], 0)
        self.assertEqual(row["terminal"], "horizon")
        self.assertGreater(row["utility"]["pending"], 0)
