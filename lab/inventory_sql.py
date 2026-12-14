"""Conditional SQL reference for a fixed external and worker-completion schedule."""

from collections import Counter


def initialize(db):
    db.execute("""
      CREATE TABLE balance(sku int PRIMARY KEY, free int NOT NULL CHECK(free>=0));
      CREATE TABLE orders(id int PRIMARY KEY, status text NOT NULL, deadline int);
      CREATE TABLE lines(id int REFERENCES orders, sku int REFERENCES balance, demand int CHECK(demand>0),
         units int CHECK(units>=0 AND units<=demand), PRIMARY KEY(id,sku));
      CREATE TABLE shipments(id int PRIMARY KEY REFERENCES orders, at_ms int);
    """)


def admit(db, job, rule, ttl):
    with db.transaction():
        i = job["id"]
        db.execute("INSERT INTO orders VALUES (%s,'shortage',NULL)", (i,))
        db.execute("SELECT sku FROM balance ORDER BY sku FOR UPDATE").fetchall()
        for sku, n in enumerate(job["need"]):
            if n:
                db.execute(
                    "INSERT INTO lines SELECT %s,sku,%s,least(free,%s) FROM balance WHERE sku=%s",
                    (i, n, n, sku),
                )
        full, some = db.execute(
            "SELECT bool_and(demand=units),bool_or(units>0) FROM lines WHERE id=%s",
            (i,),
        ).fetchone()
        if not some or (rule == "complete" and not full):
            db.execute("UPDATE lines SET units=0 WHERE id=%s", (i,))
            return
        db.execute(
            "UPDATE balance SET free=free-l.units FROM lines l WHERE l.sku=balance.sku AND l.id=%s",
            (i,),
        )
        db.execute(
            "UPDATE orders SET status='reserved',deadline=%s WHERE id=%s",
            (job["at"] + ttl, i),
        )


def finish(db, i, now, action):
    with db.transaction():
        live = db.execute(
            "SELECT deadline FROM orders WHERE id=%s AND status='reserved' FOR UPDATE",
            (i,),
        ).fetchone()
        if not live:
            return
        if action == "ship":
            if now >= live[0]:
                raise ValueError("Late dispatch")
            db.execute("INSERT INTO shipments VALUES (%s,%s)", (i, now))
            db.execute(
                """UPDATE orders SET status=CASE WHEN EXISTS
              (SELECT 1 FROM lines WHERE id=%s AND units<demand) THEN 'partial' ELSE 'fulfilled' END WHERE id=%s""",
                (i, i),
            )
        else:
            db.execute(
                "UPDATE balance SET free=free+l.units FROM lines l WHERE l.sku=balance.sku AND l.id=%s",
                (i,),
            )
            db.execute("UPDATE orders SET status=%s WHERE id=%s", (action, i))


def replay(db, trace, config, steps, events):
    db.execute("TRUNCATE shipments,lines,orders,balance")
    for i, n in enumerate(trace["initial"]):
        db.execute("INSERT INTO balance VALUES (%s,%s)", (i, n))
    actions = [(trace["arrival"], 0, -1)]
    for j in trace["orders"]:
        actions.append((j["at"], 3, j["id"]))
        if j["cancel"] is not None:
            actions.append((j["cancel"], 1, j["id"]))
        rule = next((s["change"] for s in reversed(steps) if s["at"] < j["at"]), config)
        actions.append((j["at"] + rule["expiry"], 2, j["id"]))
    actions.extend((e["end"], 4, e["order"]) for e in events if e["worker"] != "stock")
    for t, phase, i in sorted(actions):
        if phase == 0:
            with db.transaction():
                for k, n in enumerate(trace["receipt"]):
                    db.execute("UPDATE balance SET free=free+%s WHERE sku=%s", (n, k))
        elif phase == 3:
            rule = next((s["change"] for s in reversed(steps) if s["at"] < t), config)
            admit(db, trace["orders"][i], rule["rule"], rule["expiry"])
        else:
            finish(db, i, t, {1: "cancelled", 2: "expired", 4: "ship"}[phase])
    orders = db.execute("SELECT status FROM orders ORDER BY id").fetchall()
    stock = db.execute("""SELECT b.free, coalesce(sum(l.units) FILTER (WHERE s.id IS NOT NULL),0)
        FROM balance b LEFT JOIN lines l USING(sku) LEFT JOIN shipments s ON s.id=l.id GROUP BY b.sku ORDER BY b.sku""").fetchall()
    statuses = [v for (v,) in orders]
    return dict(
        statuses=statuses,
        counts=dict(Counter(statuses)),
        free=[v for v, _ in stock],
        shipped=[n for _, n in stock],
        units=db.execute("SELECT id,sku,units FROM lines ORDER BY id,sku").fetchall(),
    )
