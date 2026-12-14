from unittest import TestCase
from copy import deepcopy
from test_scenario import CONFIG
from scenario import scenario
from transactions import forecast, population
from contracts import audit
from cluster import disposable
from merchant import initialize
from finite import observe_finite


class TransactionTests(TestCase):
    def test_paired_clocks_and_frozen_inputs(self):
        samples = dict(
            claim=[[1, 0]],
            access=[[0, 1]],
            timeout=[[5, 1, 1, 1, 1]],
            write=[[2, 1, 1, 4]],
            noop=[[1, 0, 1, 1]],
            payment=[[1, 2, 1]],
        )
        c = dict(
            CONFIG,
            workers=2,
            start=0,
            duration=0,
            gap=0,
            count=8,
            loss=100,
            duplicate=100,
            expiry=200,
        )
        tr = scenario(c)
        old = deepcopy(tr)
        r = forecast(tr, c, [[0, 4]], samples, 0)
        self.assertEqual(r, forecast(tr, c, [[0, 4]], samples, 0))
        self.assertEqual(old, tr)
        self.assertFalse(audit(tr, r["state"])["violations"])
        self.assertEqual(len(r["cuts"]), 1)
        first = r["events"][0]
        p = first["phases"]
        self.assertLess(p["disposition"], p["committed"])
        self.assertLess(p["committed"], first["end"])
        self.assertEqual(first["next_due"], p["scheduled"] + c["retry"]["delay"])
        same = [
            e
            for e in r["events"]
            if e["worker"] != "provider" and tr["jobs"][e["pid"]]["slot"] == 0
        ]
        self.assertEqual(same[1]["phases"]["locked"], p["committed"])
        self.assertLess(same[1]["phases"]["locked"], first["end"])
        for pid, _, at in r["state"]["paid"]:
            e = next(
                x for x in r["events"] if x["worker"] == "provider" and x["pid"] == pid
            )
            self.assertLess(at, e["phases"]["transferred"])
            self.assertLess(e["phases"]["transferred"], e["end"])
        c.update(duration=450, retry=dict(c["retry"], budget=0))
        tr = scenario(c)
        raw = forecast(tr, c, [[1000, 4]], samples, 2)
        self.assertFalse(raw["cuts"])
        self.assertEqual(len(raw["state"]["pending"]), 8)
        self.assertFalse(audit(tr, raw["state"])["violations"])

    def test_phases_from_reference(self):
        with self.assertRaises(ValueError):
            population([dict(split="evaluation")], "warm")
        with disposable() as cluster:
            initialize(cluster)
            c = dict(
                CONFIG,
                start=0,
                duration=90,
                duplicate=100,
                gap=0,
                count=16,
                workers=2,
                loss=100,
            )
            tr = scenario(c)
            raw = observe_finite(cluster, tr, c, [], timed=True)
            kinds = population(
                [dict(split="calibration", session="cold", trace=tr, observed=raw)],
                "cold",
            )
            for rows in kinds.values():
                self.assertTrue(rows)
                self.assertTrue(all(v >= 0 for row in rows for v in row))
