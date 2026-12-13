import unittest
from cluster import disposable
from finite import observe_finite
from merchant import initialize
from scenario import scenario
from test_scenario import CONFIG
from timing import fit, Empirical
from virtual import begin, checkpoint, resume


class TimingTests(unittest.TestCase):
    def test_split_and_session_restrictions(self):
        for split, session in [("evaluation", "cold"), ("calibration", "warm")]:
            with self.assertRaisesRegex(ValueError, "calibration"):
                fit([dict(split=split, session=session)], "cold")
        with self.assertRaisesRegex(ValueError, "coverage"):
            fit([], "cold")

    def test_reference_events_have_ordered_phases(self):
        with disposable() as db:
            initialize(db)
            c = dict(CONFIG, start=0, duration=0, duplicate=100, loss=0)
            tr = scenario(c)
            raw = observe_finite(db, tr, c, [], timed=True)
            for e in raw["events"]:
                phases = e["phases"]
                values = list(phases.values())
                self.assertEqual(values, sorted(values))
                self.assertLessEqual(values[-1], e["end"])
                if e["worker"] == "provider":
                    self.assertIn("acknowledged", phases)
                else:
                    self.assertIn("committed", phases)
                    self.assertIn("gate", phases)
            self.assertTrue(raw["state"]["paid"])

    def test_optional_draws_do_not_contaminate_defaults_or_restores(self):
        tr = scenario(CONFIG)
        snap = begin(tr, checkpoint(tr), "custom", 4, 0, strategy=CONFIG["retry"])
        defaults = resume(snap)
        sample = Empirical(
            {
                k: [2, 3, 4]
                for k in ("admission", "timeout", "duplicate", "write", "provider")
            },
            305,
            0,
        )
        raw = resume(snap, timing=sample)
        cut = resume(snap, timing=sample, stop=raw["events"][0]["end"])
        self.assertEqual(raw, resume(cut, timing=sample))
        self.assertGreater(raw["duration"], defaults["duration"])
        self.assertEqual(resume(snap), defaults)
