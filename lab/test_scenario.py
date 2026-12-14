"""Durable branch and local admission regressions."""

from copy import deepcopy
from http.client import HTTPConnection
import json
import threading
import unittest
from unittest.mock import patch
import subprocess

from model import digest
from scenario import LIMIT, parse, run, scenario
from virtual import begin, checkpoint, resume
from workbench import server

CONFIG = {
    "seed": 305,
    "count": 18,
    "gap": 2,
    "workers": 4,
    "service": 7,
    "start": 12,
    "duration": 60,
    "duplicate": 30,
    "loss": 15,
    "expiry": 150,
    "rule": "race",
    "retry": {"budget": 3, "delay": 6, "policy": "fixed"},
}


class ScenarioTests(unittest.TestCase):
    def test_observation_preview_preserves_unfinished_work(self):
        a = run(dict(config=CONFIG, horizon=1))["accounting"]
        self.assertEqual(a["terminal"], "horizon")
        self.assertEqual(a["pending"], a["active"] + a["ready"] + a["future"])
        self.assertGreater(a["active"], 0)
        self.assertEqual(a["completed"], 0)
        full = run(dict(config=CONFIG, horizon=4000))
        self.assertEqual(full["accounting"]["terminal"], "drained")
        self.assertEqual(full["workload"], run(dict(config=CONFIG))["workload"])
        for value in (None, True, 0, 4001, 2.5):
            with self.assertRaises(ValueError):
                run(dict(config=CONFIG, horizon=value))
        with self.assertRaises(ValueError):
            run(dict(config=CONFIG, horizon=5, at=2))

    def test_freeze_every_boundary(self):
        for rule in ("race", "priority"):
            for policy in ("fixed", "backoff", "jitter"):
                c = dict(CONFIG, rule=rule, retry=dict(CONFIG["retry"], policy=policy))
                tr = scenario(c)
                origin = begin(
                    tr, checkpoint(tr), "custom", c["workers"], 0, strategy=c["retry"]
                )
                expected = resume(origin)
                self.assertEqual(scenario(c), tr)
                for at in {
                    e["end"] for e in expected["events"] if e["worker"] != "provider"
                }:
                    frozen = json.loads(json.dumps(resume(origin, stop=at)))
                    before = deepcopy(frozen)
                    unchanged = resume(frozen, change=c["retry"])
                    self.assertEqual(unchanged, expected)
                    self.assertEqual(digest(unchanged), digest(expected))
                    alt = resume(
                        frozen, change=dict(policy="backoff", budget=4, delay=20)
                    )
                    self.assertEqual(
                        alt["events"][: len(frozen["events"])], frozen["events"]
                    )
                    for _, _, worker, (_, delivery, _, n), start in frozen["busy"]:
                        self.assertTrue(
                            any(
                                e["worker"] == worker
                                and e["delivery"] == delivery
                                and e["attempt"] == n
                                and e["start"] == start
                                for e in alt["events"]
                            )
                        )
                    self.assertEqual(frozen, before)
                self.assertEqual(resume(origin), expected)

    def test_branch_identity_and_pending_retry(self):
        request = dict(config=CONFIG, at=17)
        point = run(request)["point"]
        self.assertGreater(point["active"], 0)
        self.assertGreater(point["obligations"], 0)
        alternative = dict(
            request,
            change=dict(policy="jitter", budget=0, delay=16),
            checkpoint=point["id"],
        )
        child = run(alternative)
        self.assertEqual(child, run(alternative))
        base = run(dict(config=CONFIG))
        self.assertEqual(
            digest(run(dict(alternative, change=CONFIG["retry"]))["run"]),
            digest(base["run"]),
        )
        self.assertEqual(child["workload"], base["workload"])
        self.assertNotEqual(child["run"]["events"], base["run"]["events"])
        self.assertTrue(child["run"]["metrics"]["unresolved"])
        self.assertFalse(child["run"]["metrics"]["violations"])
        self.assertNotIn("observed", child)
        event = base["run"]["events"][3]
        self.assertTrue(
            any(
                e.get("delivery") == event["delivery"]
                and e.get("due") == event["next_due"]
                for e in child["run"]["events"]
            )
        )
        with self.assertRaises(ValueError):
            run(dict(alternative, config=dict(CONFIG, seed=1)))

    def test_limits(self):
        heavy = dict(
            CONFIG,
            count=48,
            workers=1,
            service=1,
            start=0,
            duration=500,
            duplicate=100,
            loss=100,
            gap=0,
            retry=dict(policy="fixed", budget=5, delay=1),
        )
        result = run(dict(config=heavy))
        self.assertLess(len(json.dumps(result)), LIMIT)
        self.assertLessEqual(len(result["run"]["events"]), 600)
        self.assertFalse(result["run"]["metrics"]["violations"])
        self.assertEqual(
            run(dict(config=dict(CONFIG, duration=0)))["run"]["release"], 0
        )
        for bad in [
            dict(count=True),
            dict(workers=9),
            dict(gap=-1),
            dict(seed=2.5),
            dict(rule="other"),
            dict(path="../"),
            dict(retry=dict(CONFIG["retry"], budget=6)),
            dict(service=10000000),
        ]:
            with self.assertRaises(ValueError):
                run(dict(config=dict(CONFIG, **bad)))
        with self.assertRaises(ValueError):
            run(dict(config=CONFIG, at=1))
        with self.assertRaises(ValueError):
            parse('{"config":1,"config":2}')

    def test_http(self):
        with server(0) as s:
            t = threading.Thread(target=s.serve_forever)
            t.start()
            origin = "http://{}:{}".format(*s.server_address)
            body = json.dumps(dict(config=CONFIG))

            def send(data=body, site=origin, kind="application/json"):
                db = HTTPConnection(*s.server_address, timeout=10)
                try:
                    db.request(
                        "POST",
                        "/api/simulate",
                        data,
                        {"Origin": site, "Content-Type": kind},
                    )
                    res = db.getresponse()
                    return res.status, res.read()
                finally:
                    db.close()

            try:
                self.assertEqual(
                    json.loads(send()[1])["id"], run(dict(config=CONFIG))["id"]
                )
                self.assertEqual(send(site="null")[0], 403)
                self.assertEqual(send(kind="text/plain")[0], 415)
                self.assertEqual(send("a" * 2049)[0], 413)
                self.assertEqual(send("{")[0], 400)
                self.assertEqual(send('{"command":"invalid"}')[0], 400)
                with patch(
                    "workbench.subprocess.run",
                    side_effect=subprocess.TimeoutExpired("scenario", 5),
                ):
                    self.assertEqual(send()[0], 408)
                with s.slots, s.slots:
                    self.assertEqual(send()[0], 429)
            finally:
                s.shutdown()
                t.join()
