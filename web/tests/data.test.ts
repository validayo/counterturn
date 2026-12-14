import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  pareto,
  LIMIT,
  keys,
  parseExperiment,
  divergence,
  differences,
  snapshot,
  status,
  type Experiment,
} from "../src/data.ts";

const name = process.env.COUNTERTURN_TEST_RUN ?? "durable-01";
const raw = readFileSync(
  "../.local/evidence/" + name + "/experiment-v1.json",
  "utf8",
);
const x = parseExperiment(raw);
const a = x.branches[0].executions.observed;
test("version one archives retain the same experiment identity under both names", () => {
  const current = { ...x, schema: "counterturn.experiment/1" };
  const legacy = { ...x, schema: "flowforge.experiment/1" };
  for (const exportData of [current, legacy]) {
    const loaded = parseExperiment(JSON.stringify(exportData));
    assert.equal(loaded.id, x.id);
    assert.deepEqual(loaded.branches, x.branches);
  }
});
test("every execution reconstructs its recorded terminal ledger and queue", () => {
  for (const b of x.branches)
    for (const k of keys) {
      const r = b.executions[k],
        s = snapshot(r, r.metrics.elapsed);
      assert.deepEqual(s.ledger, r.state.ledger);
      assert.deepEqual(s.paid, r.state.paid);
      assert.equal(s.waiting, r.pressure.at(-1)![1]);
      assert.equal(s.count, r.metrics.confirmed);
      const before = snapshot(r, -1);
      assert.equal(
        before.ledger.length + before.paid.length + before.waiting,
        0,
      );
      for (const [t, q] of r.pressure) assert.equal(snapshot(r, t).waiting, q);
      for (const [id, , , , t] of r.state.ledger) {
        assert(snapshot(r, t).ledger.some((v) => v[0] === id));
        assert(!snapshot(r, t - 0.00001).ledger.some((v) => v[0] === id));
      }
    }
});
test("invalid structures, dangling parents, changed clocks, unsupported units and oversize files fail closed", () => {
  const mutate = (fn: (d: Experiment) => void) => {
    const data: Experiment = JSON.parse(raw);
    fn(data);
    assert.throws(() => parseExperiment(JSON.stringify(data)));
  };
  assert.throws(() => parseExperiment("{"), /JSON/);
  assert.throws(() => parseExperiment("x".repeat(LIMIT + 1)), /16 MiB/);
  mutate((d) => (d.schema = "future"));
  mutate((d) => (d.money_unit = "other"));
  mutate((d) => (d.branches[0].executions.observed.clock = "virtual_ms"));
  mutate((d) => (d.branches[0].executions.model.events[0].parent = 0));
  mutate((d) => (d.branches[0].executions.model.events[0].end = -1));
  mutate((d) => (d.branches[0].executions.observed.pressure = []));
  mutate((d) => (d.comparisons[0].error_pct = 99999));
  mutate((d) => d.branches.pop());
  mutate((d) => (d.summary.race.decision.differences.bad = null!));
  mutate((d) => (d.summary.race.decision.recommendation = "unknown"));
});
test("first divergence considers overlapping dispatches and terminal changes", () => {
  assert.equal(divergence(a, a), null);
  const changed = structuredClone(a);
  changed.events[0].action = a.events[0].action === "noop" ? "confirm" : "noop";
  assert.equal(divergence(a, changed)?.at, a.events[0].end);
  const faster = structuredClone(a);
  const first = faster.events.reduce((l, r) => (l.start < r.start ? l : r));
  first.start = 0;
  assert.equal(divergence(a, faster)?.kind, "Dispatch");
  assert.equal(status({ ...a.metrics, violations: ["conflict"] }), "Violation");
  assert.equal(
    status({ ...a.metrics, violations: [], unresolved: [1] }),
    "Incomplete",
  );
});
test("large histories retain the final event and sample pressure by timestamp", () => {
  const long = structuredClone(a);
  long.events = Array.from({ length: 18000 }, (_, i) => ({
    ...a.events[0],
    id: i,
    start: i,
    end: i + 1,
  }));
  long.pressure = long.events.map((e) => [e.end, e.id % 23]);
  assert.equal(snapshot(long, 17005.9).waiting, 17004 % 23);
  assert.equal(
    divergence(long, { ...long, events: long.events.slice(0, -1) })?.at,
    17999,
  );
});

test("separate scheduler variance from changed outcomes and unmatched attempts", () => {
  const delayed = structuredClone(a);
  for (const event of delayed.events) {
    event.start += 1;
    event.end += 1;
    if (event.next_due != null) event.next_due += 1;
  }
  const drift = differences(a, delayed);
  assert.ok(drift.time);
  assert.equal(drift.behavior, undefined);
  assert.equal(drift.unmatched, 0);
  const first = delayed.events[0];
  first.action = first.action === "noop" ? "timeout" : "noop";
  assert.equal(differences(a, delayed).behavior?.at, a.events[0].end);
  delayed.events.pop();
  assert.equal(differences(a, delayed).unmatched, 1);
});

test("Pareto membership requires feasibility, complete metrics and strict improvement", () => {
  const row = (p95: number | null, busy = 2, reasons: string[] = []) => ({
    objectives: [p95, 4, busy, 2, 0],
    reasons,
  });
  assert.deepEqual(
    pareto([
      row(0, 0, ["loss"]),
      row(null),
      row(NaN),
      row(2),
      row(2),
      row(3),
      row(4, 1),
      row(2, 3),
    ]),
    [
      "Rejected",
      "Rejected",
      "Rejected",
      "Frontier",
      "Frontier",
      "Dominated",
      "Frontier",
      "Dominated",
    ],
  );
  assert.deepEqual(pareto([]), []);
});

test("inventory efficiency cannot dominate through fewer shipments or unsafe allocation", () => {
  const row = (
    cost: number,
    orders: number,
    units: number,
    reasons: string[] = [],
  ) => ({ objectives: [12, cost, 42, orders, units], reasons });
  assert.deepEqual(
    pareto(
      [
        row(10, 15, 33, ["oversell"]),
        row(176, 11, 24),
        row(176, 11, 23),
        row(212, 11, 26),
        row(176, 10, 24),
      ],
      [3, 4],
    ),
    ["Rejected", "Frontier", "Dominated", "Frontier", "Dominated"],
  );
});
