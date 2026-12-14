import json
import threading
import unittest
from http.client import HTTPConnection
from unittest.mock import patch

import scenario
from test_inventory import BASE, GRID
from test_lineage import ALT, fork, next_cut
from test_scenario import CONFIG
from workbench import server

SPACE = dict(
    workers=[2, 4, 6], policy=["fixed", "backoff", "jitter"], budget=[0, 4], delay=[20]
)


def request(stock=False, nested=False):
    req = BASE if stock else dict(config=CONFIG, version=1, path=[])
    at = 8 if stock else 17
    if nested:
        req = fork(req, at, 6, ALT)
        at = next_cut(scenario.run(req), at)
    point = scenario.run(dict(req, at=at))
    return dict(
        req,
        grid=GRID if stock else SPACE,
        parent=point["parent"],
        checkpoint=point["point"]["id"],
        index=0,
        at=at,
    )


class SearchTests(unittest.TestCase):
    def test_cached_prefix_equivalence(self):
        for req in [
            request(True),
            request(),
            dict(request(nested=True), constraints=dict(minimum=2, maxExpired=4)),
        ]:
            with patch("scenario.freeze", wraps=scenario.freeze) as freeze:
                n, values = scenario.run(req, batch=True)
                rows = list(values)
                self.assertEqual(freeze.call_count, len(req["path"]) + 1)
            self.assertEqual(rows, [scenario.run(dict(req, index=i)) for i in range(n)])
            for key in ["checkpoint", "parent"]:
                with self.assertRaises(ValueError):
                    scenario.run(dict(req, **{key: "wrong"}), batch=True)
        with self.assertRaises(ValueError):
            scenario.run(dict(req, index=1), batch=True)

    def test_pull_termination_and_recovery(self):
        with server(0) as listener:
            t = threading.Thread(target=listener.serve_forever)
            t.start()

            def post(op, value, key=None, status=200):
                conn = HTTPConnection(*listener.server_address, timeout=7)
                headers = {
                    "Origin": "http://%s:%d" % listener.server_address,
                    "Content-Type": "application/json",
                }
                if key:
                    headers["X-Search"] = key
                try:
                    conn.request("POST", "/api/" + op, json.dumps(value), headers)
                    r = conn.getresponse()
                    data = r.read()
                    self.assertEqual(r.status, status, data[:80])
                    if status == 200:
                        return json.loads(data)
                finally:
                    conn.close()

            try:
                base = request()
                a = post("search", base)
                b = post("search", base)
                post("search", base, status=429)
                job = listener.searches.get(a)
                self.assertIsNotNone(job)
                with job.reading:
                    post("simulate", 0, a, 400)
                post("cancel", {"unexpected": 1}, a, 400)
                self.assertIs(listener.searches.get(a), job)
                first = post("simulate", 0, a)
                self.assertEqual(first["id"], scenario.run(base)["id"])
                proc = listener.searches.get(a).process
                post("cancel", {}, a)
                self.assertIsNotNone(proc.poll())
                self.assertTrue(proc.stdout.closed)
                post("cancel", {}, a)
                post("simulate", 1, a, 410)
                self.assertEqual(post("simulate", 0, b), first)
                post("simulate", 0, b, 400)
                c = post("search", base)
                proc = listener.searches.get(c).process
                proc.kill()
                proc.wait()
                post("simulate", 0, c, 400)
                self.assertFalse(listener.searches.jobs)
                key = post("search", request(True))
                for i in range(12):
                    self.assertEqual(post("simulate", i, key)["domain"], "inventory")
                self.assertFalse(listener.searches.jobs)
                post("search", dict(config=CONFIG), status=400)
                abandoned = post("search", base)
                job = listener.searches.get(abandoned)
                job.timer.join(timeout=7)
                self.assertTrue(job.closed)
                self.assertIsNotNone(job.process.poll())
                self.assertTrue(job.process.stdout.closed)
                post("simulate", 0, abandoned, 410)
                key = post("search", base)
                self.assertEqual(post("simulate", 0, key), first)
                post("cancel", {}, key)
                self.assertFalse(listener.searches.jobs)
            finally:
                listener.shutdown()
                t.join()
