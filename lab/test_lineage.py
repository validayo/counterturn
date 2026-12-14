"""Reconstruction through the same closed request schema used by the workbench."""

from copy import deepcopy
import json
import unittest

from scenario import run, scenario
from test_scenario import CONFIG
from virtual import begin, checkpoint, resume

ALT = dict(policy="backoff", budget=4, delay=20)


def fork(request, at, workers, change):
    parent = run(request)
    point = run(dict(request, at=at))["point"]
    step = dict(
        parent=parent["id"],
        checkpoint=point["id"],
        at=at,
        workers=workers,
        change=change,
    )
    return dict(request, path=[*request["path"], step])


def next_cut(result, after):
    return min(
        e["end"]
        for e in result["run"]["events"]
        if e["worker"] != "provider" and e["end"] > after
    )


class ContinuationTests(unittest.TestCase):
    def test_historical_fingerprints(self):
        base = dict(config=CONFIG)
        self.assertEqual(
            run(base)["id"],
            "8c439adf7e4007bbe71f1617313418c28127a2012d29d8de94c7114573d9a269",
        )
        checkpoint_id = run(dict(base, at=17))["point"]["id"]
        self.assertEqual(
            checkpoint_id,
            "187fa723bef339cb8d65498670a5c8bc0171ef4a18f655d7bfc7cc064342e6a4",
        )
        for budget, expected_id, missing in [
            (4, "1973879a14c27d31e6006a9d25aa84674b25751dfc440c31dad192a0cc09f703", 0),
            (0, "d4b6017243e7011b0b05018ed9c3c80cebdc3c17b4a500ccee065e13502618be", 12),
        ]:
            change = dict(ALT, budget=budget)
            old = run(dict(base, at=17, checkpoint=checkpoint_id, change=change))
            self.assertEqual(old["id"], expected_id)
            self.assertEqual(len(old["run"]["metrics"]["unresolved"]), missing)
            self.assertEqual(
                old["run"],
                run(fork(dict(base, version=1, path=[]), 17, 4, change))["run"],
            )

    def test_nested_reconstruction(self):
        request = dict(config=CONFIG, version=1, path=[])
        at = 17
        for workers in [7, 1, 5, 2]:
            parent = run(request)
            before = deepcopy(parent)
            request2 = fork(request, at, workers, ALT)
            child = run(request2)
            self.assertEqual(child, run(json.loads(json.dumps(request2))))
            self.assertEqual(child["workload"], parent["workload"])
            count = child["point"]["recorded"]
            events = child["run"]["events"]
            self.assertEqual(events[:count], parent["run"]["events"][:count])
            self.assertEqual(child["step"]["parent"], parent["id"])
            self.assertNotIn("observed", child)
            self.assertFalse(child["run"]["metrics"]["violations"])
            if workers == 7:
                self.assertEqual(
                    {
                        e["worker"]
                        for e in events
                        if e["start"] == 17 and e["worker"] in range(4, 7)
                    },
                    {4, 5, 6},
                )
            for i in range(8):
                lane = [e for e in events if e["worker"] == i]
                self.assertTrue(
                    all(a["end"] <= b["start"] for a, b in zip(lane, lane[1:]))
                )
            cap = child["run"]["capacity"]
            m = child["run"]["metrics"]
            area = sum(
                next(row[2] for row in reversed(cap) if row[0] <= t)
                for t in range(m["elapsed"])
            )
            self.assertEqual(area, m["capacity_ms"])
            self.assertAlmostEqual(m["utilization"], m["busy"] / area)
            self.assertLessEqual(m["utilization"], 1)
            if workers == 1:
                self.assertGreater(next(row[2] for row in cap if row[0] == at), 1)
                self.assertEqual(cap[-1][2], 1)
                self.assertFalse(
                    any(e["start"] > at and e["worker"] in range(1, 8) for e in events)
                )
            sibling = fork(request, at, 4, CONFIG["retry"])
            run(sibling)
            self.assertEqual(run(request), before)
            at = next_cut(child, at)
            request = request2
            if len(request["path"]) < 4:
                self.assertEqual(
                    run(fork(request, at, workers, ALT))["run"], child["run"]
                )
        with self.assertRaises(ValueError):
            run(dict(request, at=at))
        self.assertLess(len(json.dumps(request)), 2048)

    def test_contention_and_frozen_finances(self):
        for outage in (0, 35):
            c = dict(
                CONFIG,
                gap=0,
                loss=100,
                duplicate=100,
                start=8,
                duration=outage,
                count=32,
            )
            tr = scenario(c)
            root = begin(tr, checkpoint(tr), "custom", 4, 0, strategy=c["retry"])
            snap = resume(root, stop=8)
            self.assertTrue(snap["locks"])
            for w in (1, 8):
                frozen = deepcopy(snap)
                alt = resume(json.loads(json.dumps(snap)), workers=w, change=ALT)
                self.assertEqual(snap, frozen)
                self.assertEqual(alt["state"]["accepted"], snap["state"]["accepted"])
                self.assertEqual(
                    alt["state"]["ledger"][: len(snap["state"]["ledger"])],
                    snap["state"]["ledger"],
                )
                for _, _, i, (_, d, _, n), start in snap["busy"]:
                    self.assertTrue(
                        any(
                            e["worker"] == i
                            and e["delivery"] == d
                            and e["attempt"] == n
                            and e["start"] == start
                            for e in alt["events"]
                        )
                    )
                self.assertTrue(any(e.get("lost_ack") for e in alt["events"]))

    def test_invalid_lineages(self):
        base = dict(config=CONFIG, version=1, path=[])
        request = fork(base, 17, 4, ALT)
        step = request["path"][0]
        for invalid in [
            dict(version=True),
            dict(version=2),
            dict(at=17),
            dict(at=16),
            dict(at=run(request)["run"]["metrics"]["elapsed"]),
            dict(path=[step] * 5),
            dict(path=None),
            dict(state={}),
        ]:
            with self.assertRaises(ValueError):
                run(dict(request, **invalid))
        for invalid in [
            dict(workers=True),
            dict(workers=0),
            dict(workers=9),
            dict(parent="other"),
            dict(checkpoint="stale"),
            dict(accepted=[]),
        ]:
            with self.assertRaises(ValueError):
                run(dict(request, path=[dict(step, **invalid)]))
