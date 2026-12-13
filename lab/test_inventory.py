from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import unittest
import json

from cluster import disposable
from inventory import audit, begin, choices, materialize, resume
import inventory_sql as sql
from scenario import run
from test_scenario import CONFIG
from test_lineage import fork

CASE = {
    "domain": "inventory",
    "seed": 73,
    "count": 16,
    "gap": 3,
    "workers": 2,
    "service": 8,
    "expiry": 13,
    "duplicate": 50,
    "stock": 5,
    "replenish": 4,
    "arrival": 21,
    "rule": "complete",
}
BASE = dict(version=1, path=[], config=CASE)
GRID = dict(workers=[1, 2, 4], rule=["complete", "partial"], expiry=[6, 40])
CHANGE = dict(rule="partial", expiry=40)


class InventoryTests(unittest.TestCase):
    def test_replay_and_interventions(self):
        root = run(BASE)
        self.assertEqual(root["evidence"], "simulation")
        self.assertEqual(root["run"]["metrics"]["expired"], 14)
        self.assertEqual(root["run"]["metrics"]["cancelled"], 1)
        self.assertEqual(
            root["run"], run(fork(BASE, 8, 2, dict(rule="complete", expiry=13)))["run"]
        )
        path = fork(BASE, 8, 4, CHANGE)
        alt = run(path)
        m = alt["run"]["metrics"]
        self.assertEqual((m["fulfilled"], m["units"], m["expired"]), (11, 26, 0))
        self.assertGreater(m["partial"], 0)
        self.assertEqual(alt["run"]["events"][:5], root["run"]["events"][:5])
        self.assertEqual(alt["run"]["state"]["orders"][2]["deadline"], 19)
        at = 8
        for w in (1, 3, 2):
            before = run(path)
            at = next(
                e["end"]
                for e in before["run"]["events"]
                if e["worker"] != "stock" and e["end"] > at
            )
            path = fork(path, at, w, CHANGE)
            new = run(path)
            self.assertEqual(run(json.loads(json.dumps(path))), new)
            self.assertEqual(new["step"]["parent"], before["id"])
            self.assertFalse(new["run"]["metrics"]["violations"])
        self.assertEqual(run(BASE), root)
        self.assertEqual(run(fork(BASE, 8, 4, CHANGE)), alt)
        with self.assertRaises(ValueError):
            run(dict(path, at=at + 1))

    def test_boundaries_and_grid(self):
        root = run(BASE)
        cut = run(dict(BASE, at=8))
        for i in range(len(choices(GRID))):
            row = run(
                dict(
                    BASE,
                    at=8,
                    grid=GRID,
                    index=i,
                    parent=root["id"],
                    checkpoint=cut["point"]["id"],
                )
            )
            actual = run(dict(BASE, path=[row["step"]]))
            self.assertEqual(row["metrics"], actual["run"]["metrics"])
            self.assertEqual(row["id"], actual["id"])
            self.assertFalse(row["reasons"])
        for invalid in [
            dict(config=dict(CASE, domain="booking")),
            dict(config=dict(CASE, stock=-1)),
            dict(config=dict(CASE, count=25)),
            dict(at=7),
            dict(state={}),
            dict(path=fork(dict(BASE, config=CONFIG), 17, 2, CONFIG["retry"])["path"]),
        ]:
            with self.assertRaises(ValueError):
                run(dict(BASE, **invalid))
        for extra in [
            dict(expiry=[1, 2, 3, 4, 5]),
            dict(rule=["fixed"]),
            dict(workers=[0]),
        ]:
            with self.assertRaises(ValueError):
                choices(dict(GRID, **extra))
        with self.assertRaises(ValueError):
            run(fork(BASE, 8, 4, CONFIG["retry"]))
        with self.assertRaises(ValueError):
            run(dict(fork(BASE, 8, 4, CHANGE), config=CONFIG))

    def test_competing_baskets_and_expiry(self):
        for rule in ["complete", "partial"]:
            c = dict(
                CASE,
                count=4,
                stock=1,
                workers=4,
                gap=0,
                duplicate=100,
                expiry=8,
                rule=rule,
            )
            trace = materialize(c)
            for order in trace["orders"]:
                order["need"] = [1, 1, 0]
            s = begin(trace, c)
            full = resume(s)
            self.assertEqual(full["metrics"]["expired"], 1)
            self.assertEqual(full["metrics"]["shortage"], 3)
            self.assertEqual(full["metrics"]["units"], 0)
            self.assertFalse(full["metrics"]["violations"])
            self.assertEqual(full["state"]["free"], [5] * 3)
            self.assertTrue(
                any(e["duplicate"] and e["action"] == "stale" for e in full["events"])
            )
            self.assertEqual(resume(json.loads(json.dumps(resume(s, stop=8)))), full)

    def test_checker_rejects_broken_ledgers(self):
        v = run(BASE)
        r = v["run"]
        events = r["events"]

        def check(error, mutate):
            state = deepcopy(r["state"])
            ev = deepcopy(events)
            mutate(state, ev)
            self.assertIn(error, audit(v["trace"], state, ev))

        check("negative_stock", lambda s, e: s["free"].__setitem__(0, -1))
        check("conservation", lambda s, e: s["shipped"].__setitem__(0, 1))
        check("oversold", lambda s, e: s["shipped"].__setitem__(0, 100))
        check("silent_loss", lambda s, e: s["orders"].pop())
        check(
            "duplicate_shipment",
            lambda s, e: e.append(next(x for x in e if x["action"] == "fulfilled")),
        )
        check(
            "invalid_release",
            lambda s, e: next(x for x in e if x["action"] == "cancelled").update(
                end=12
            ),
        )
        check("allocation", lambda s, e: e[0].update(units=[20, 20, 0]))
        check("order_status", lambda s, e: s["orders"][0].update(status="partial"))

    def test_sql_competing_claims_and_replay(self):
        with disposable() as cluster, cluster.connect() as db:
            sql.initialize(db)
            db.execute("INSERT INTO balance VALUES(0,1),(1,1),(2,0)")

            def allocate(i):
                with cluster.connect() as conn:
                    sql.admit(conn, dict(id=i, need=[1, 1, 0], at=0), "complete", 20)

            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(allocate, [0, 1]))
            [(i,)] = db.execute(
                "SELECT id FROM orders WHERE status='reserved'"
            ).fetchall()
            sql.finish(db, i, 4, "ship")
            sql.finish(db, i, 5, "ship")
            self.assertEqual(
                db.execute("SELECT count(*) FROM shipments").fetchone()[0], 1
            )
            for req in (BASE, fork(BASE, 8, 4, CHANGE)):
                r = run(req)
                state = r["run"]["state"]
                checked = sql.replay(
                    db, r["trace"], CASE, req["path"], r["run"]["events"]
                )
                self.assertEqual(checked["free"], state["free"])
                self.assertEqual(checked["shipped"], state["shipped"])
                self.assertEqual(
                    checked["statuses"], [v["status"] for v in state["orders"]]
                )
