"""Exercise the same read-only routes used by the workbench."""

from http.client import HTTPConnection
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import workbench


class WorkbenchTests(unittest.TestCase):
    def test_witnesses(self):
        cases = workbench.investigations()
        double = cases["double"]
        self.assertEqual(
            double["before"]["metrics"]["violations"], [("slot_conflict", 0)]
        )
        self.assertEqual(double["after"]["metrics"]["violations"], [])
        self.assertEqual(len(double["trace"]["jobs"]), 2)
        for key in ("original", "retry"):
            pair = cases[key]
            self.assertIn(cases["target"], pair["before"]["metrics"]["missing"])
            self.assertEqual(pair["after"]["metrics"]["missing"], [])
            self.assertEqual(pair["before"]["metrics"]["violations"], [])
        (job,) = cases["retry"]["trace"]["jobs"]
        self.assertIsNone(job["duplicate"])

    def test_loopback_and_route_boundaries(self):
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workbench, "DATA", Path(root)),
            workbench.server(0) as listener,
        ):
            folder = Path(root) / "example"
            folder.mkdir()
            export = folder / "experiment-v1.json"
            export.write_bytes(b"{}")
            (folder / "other.json").write_bytes(b"[]")
            thread = threading.Thread(target=listener.serve_forever)
            thread.start()

            def request(path, method="GET", **headers):
                c = HTTPConnection(*listener.server_address, timeout=5)
                try:
                    c.request(method, path, headers=headers)
                    r = c.getresponse()
                    self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
                    return r.status, r.read()
                finally:
                    c.close()

            try:
                self.assertEqual(json.loads(request("/api/list")[1]), ["example"])
                self.assertEqual(request("/api/run/example"), (200, b"{}"))
                self.assertEqual(request("/api/studies")[0], 404)
                studies = Path(root) / "studies-v1.json"
                studies.write_bytes(b"{}")
                self.assertEqual(request("/api/studies"), (200, b"{}"))
                self.assertEqual(
                    request("/api/studies", Origin="https://invalid.example")[0], 403
                )
                self.assertEqual(request("/api/studies", "POST")[0], 501)
                self.assertEqual(request("/api/studies/other")[0], 404)
                studies.write_bytes(b" " * (4 * 1024 * 1024 + 1))
                self.assertEqual(request("/api/studies")[0], 413)
                self.assertEqual(
                    request("/api/run/example", Host="invalid.example")[0], 403
                )
                self.assertEqual(
                    request("/api/list", Origin="https://invalid.example")[0], 403
                )
                self.assertEqual(request("/api/list", "POST")[0], 501)
                for name in (
                    "/api/run/example/other.json",
                    "/assets/../index.html",
                    "/api/run/../example",
                    "/.git/config",
                ):
                    self.assertEqual(request(name)[0], 404)
                with patch.object(workbench, "LIMIT", 1):
                    self.assertEqual(request("/api/run/example")[0], 404)
                self.assertIn("retry", json.loads(request("/api/cases")[1]))
            finally:
                listener.shutdown()
                thread.join()
