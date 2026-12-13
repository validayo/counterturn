import { useState, useLayoutEffect, useRef } from "react";
import {
  pareto,
  stamp,
  fmt,
  type Metrics,
  type StockChange,
  type StockMetrics,
} from "./data";
export type Step = {
  at: number;
  parent: string;
  checkpoint: string;
  workers: number;
  change: StockChange | { budget: number; delay: number; policy: string };
};
export type Candidate = {
  id: string;
  workload: string;
  step: Step;
  changed: number[];
  objectives: (number | null)[];
  reasons: string[];
} & (
  | { domain: "inventory"; metrics: StockMetrics }
  | {
      domain?: "booking";
      metrics: Metrics;
      utility: {
        valid_confirmations: number | null;
        expired_refunds: number;
        fulfilment: number | null;
      };
      exhausted: number;
    }
);
export const initialGrid = {
  minimum: "0",
  maxExpired: "48",
  workers: "2, 4, 6",
  delay: "20",
  budget: "0, 4",
  policy: ["fixed", "backoff", "jitter"],
};
type Draft = typeof initialGrid;
const axes = [
  ["workers", "Worker counts", 1, 8],
  ["delay", "Delays (ms)", 1, 60],
  ["budget", "Retry budgets", 0, 5],
] as const;
const read = (s: string) =>
  s.split(",").map((x) => (/^\d+$/.test(x.trim()) ? Number(x) : NaN));
export const initialStock = {
  workers: "1, 2, 4",
  expiry: "6, 40",
  rule: ["complete", "partial"],
};
type StockDraft = typeof initialStock;
export function parseStockGrid(v: StockDraft) {
  const grid = {
    workers: read(v.workers),
    expiry: read(v.expiry),
    rule: v.rule,
  };
  const valid = (
    [
      ["workers", 8],
      ["expiry", 180],
    ] as const
  ).every(
    ([k, hi]) =>
      grid[k].every((x) => x >= 1 && x <= hi) &&
      new Set(grid[k]).size === grid[k].length,
  );
  const count = valid
    ? grid.workers.length * grid.expiry.length * grid.rule.length
    : 0;
  return {
    grid,
    count,
    valid: count > 0 && count <= 24,
    constraints: undefined,
  };
}
export function StockGrid({
  value,
  set,
}: {
  value: StockDraft;
  set: (v: StockDraft) => void;
}) {
  const { valid, count } = parseStockGrid(value);
  return (
    <div className="optionGrid">
      <div className="gridAxes">
        {(
          [
            ["workers", "Worker counts", 8],
            ["expiry", "Lifetimes (ms)", 180],
          ] as const
        ).map(([k, t, hi]) => (
          <label key={k} className="field">
            <span>{t}</span>
            <input
              aria-label={t}
              maxLength={80}
              value={value[k]}
              onChange={(e) => set({ ...value, [k]: e.target.value })}
            />
            <small>Distinct values · 1–{hi}</small>
          </label>
        ))}
      </div>
      <div
        className="axisLine"
        role="group"
        aria-label="Search allocation policies"
      >
        {["complete", "partial"].map((rule, i) => (
          <label key={rule}>
            <input
              type="checkbox"
              checked={value.rule.includes(rule)}
              onChange={(e) =>
                set({
                  ...value,
                  rule: e.target.checked
                    ? [...value.rule, rule]
                    : value.rule.filter((q) => q !== rule),
                })
              }
            />
            {i ? "Allow partial shipment" : "All or nothing"}
          </label>
        ))}
        <strong className={valid ? "" : "red"} role="status">
          {count
            ? count + " candidates · limit 24"
            : "Check ranges and allocation policies"}
        </strong>
      </div>
    </div>
  );
}
export function parseGrid(v: Draft) {
  const grid = {
    policy: v.policy,
    workers: read(v.workers),
    delay: read(v.delay),
    budget: read(v.budget),
  };
  const constraints = {
    minimum: Number(v.minimum),
    maxExpired: Number(v.maxExpired),
  };
  const valid =
    [v.minimum, v.maxExpired].every(
      (s) => /^\d+$/.test(s) && Number(s) <= 48,
    ) &&
    axes.every(
      ([key, , lo, hi]) =>
        grid[key].every((x) => x >= lo && x <= hi) &&
        new Set(grid[key]).size === grid[key].length,
    );
  const count = valid
    ? Object.values(grid).reduce((n, list) => n * list.length, 1)
    : 0;
  return { grid, constraints, count, valid: count > 0 && count <= 24 };
}
export function GridFields({
  value,
  set,
}: {
  value: Draft;
  set: (v: Draft) => void;
}) {
  const { count, valid } = parseGrid(value);
  const [bounds, showBounds] = useState(false);
  return (
    <div className="optionGrid">
      <div className="gridAxes">
        {axes.map(([k, label, lo, hi]) => (
          <label className="field" key={k}>
            <span>{label}</span>
            <input
              aria-label={label}
              value={value[k]}
              maxLength={80}
              onChange={(e) => set({ ...value, [k]: e.target.value })}
            />
            <small>
              Distinct values · {lo}–{hi}
            </small>
          </label>
        ))}
      </div>
      <button
        type="button"
        aria-expanded={bounds}
        onClick={() => showBounds(!bounds)}
      >
        Reservation requirements · optional
      </button>
      {bounds && (
        <div>
          <div className="gridAxes">
            {(["minimum", "maxExpired"] as const).map((k) => (
              <label className="field" key={k}>
                <span>
                  {k === "minimum"
                    ? "Minimum confirmations"
                    : "Maximum expired refunds"}
                </span>
                <input
                  type="number"
                  aria-label={
                    k === "minimum"
                      ? "Minimum confirmations"
                      : "Maximum expired refunds"
                  }
                  min="0"
                  max="48"
                  step="1"
                  value={value[k]}
                  onChange={(e) => set({ ...value, [k]: e.target.value })}
                />
                <small>Whole number · 0–48</small>
              </label>
            ))}
          </div>
          <p>
            Fulfilment is confirmed slots divided by requested slots. Expired
            refunds were decided at or after the reservation deadline. These
            bounds filter outcomes separately from safety.
          </p>
        </div>
      )}
      <div className="axisLine" role="group" aria-label="Search retry policies">
        {["fixed", "backoff", "jitter"].map((p, i) => (
          <label key={p}>
            <input
              type="checkbox"
              checked={value.policy.includes(p)}
              onChange={(e) =>
                set({
                  ...value,
                  policy: e.target.checked
                    ? [...value.policy, p]
                    : value.policy.filter((q) => q !== p),
                })
              }
            />
            {["Fixed", "Exponential", "Seeded jitter"][i]}
          </label>
        ))}
        <strong className={valid ? "" : "red"} role="status">
          {count
            ? count + " candidates · limit 24"
            : "Check ranges, reservation requirements and retry policies"}
        </strong>
      </div>
    </div>
  );
}
export type Search = {
  bounds: string;
  rows: Candidate[];
  total: number;
  phase: "Running" | "Complete" | "Cancelled" | "Stopped" | "Cancelling";
  at: number;
  parent: string;
  label: string;
  checkpoint: string;
};
function pointName(r: Candidate) {
  const { workers, change } = r.step;
  if ("rule" in change)
    return (
      workers +
      (workers === 1 ? " worker · " : " workers · ") +
      change.rule +
      " · " +
      change.expiry +
      " ms"
    );
  return (
    workers +
    (workers === 1 ? " worker · " : " workers · ") +
    change.policy +
    " · " +
    change.delay +
    " ms · " +
    change.budget +
    " retries"
  );
}
function ticks(values: number[]) {
  const a = Math.min(...values),
    b = Math.max(...values);
  return a === b
    ? [[50, a]]
    : [
        [0, a],
        [50, (a + b) / 2],
        [100, b],
      ];
}
function Scatter({
  axis,
  axisName,
  points,
  x,
  y,
  front,
  active,
  select,
}: {
  axis: number;
  axisName: string;
  points: Candidate[];
  x: number[];
  y: number[];
  front: boolean[];
  active: Candidate;
  select: (id: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0, target: 32 });
  useLayoutEffect(() => {
    const el = host.current!;
    const observer = new ResizeObserver(() => {
      resize({
        width: el.clientWidth,
        height: el.clientHeight,
        target: el.querySelector("button")!.offsetWidth + 2,
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Keep exact positions. Neighboring points share a cycling hit target.
  const groups: number[][] = [];
  points.forEach((_, i) => {
    const near = groups.find(
      ([j]) =>
        Math.abs(x[i] - x[j]) * size.width < 100 * size.target &&
        Math.abs(y[i] - y[j]) * size.height < 100 * size.target,
    );
    if (near) near.push(i);
    else groups.push([i]);
  });
  const position = (i: number) => ({ left: x[i] + "%", bottom: y[i] + "%" });
  return (
    <div
      className="scatter"
      ref={host}
      role="group"
      aria-label="Trade-offs among visible feasible candidates"
    >
      {ticks(points.map((r) => r.objectives[axis]!)).map(([position, v]) => (
        <small
          key={position}
          className="xTick"
          aria-hidden
          style={{ left: position + "%" }}
        >
          {Number(v.toFixed(2))}
        </small>
      ))}
      {ticks(points.map((r) => r.objectives[0]!)).map(([position, v]) => (
        <small
          key={position}
          className="yTick"
          aria-hidden
          style={{ bottom: position + "%" }}
        >
          {Number(v.toFixed(2))}
        </small>
      ))}
      {points.map((r, i) => (
        <span
          key={r.id}
          aria-hidden="true"
          style={position(i)}
          className={
            (front[i] ? "mint" : "gray") +
            (active === r ? " selectedPoint" : "")
          }
        >
          {front[i] ? "◆" : "●"}
        </span>
      ))}
      {groups.map((indices) => {
        const first = indices[0],
          current = indices.findIndex((i) => points[i] === active);
        const next = points[indices[(current + 1) % indices.length]];
        const label =
          (indices.length > 1
            ? "Cycle " +
              indices.length +
              " adjacent points. Next " +
              (((current + 1) % indices.length) + 1) +
              " of " +
              indices.length +
              " · "
            : "Inspect ") +
          pointName(next) +
          " · " +
          stamp(next.metrics.p95!) +
          " p95 · " +
          axisName +
          " " +
          fmt(next.objectives[axis]!, 2) +
          " · " +
          (front[points.indexOf(next)] ? "Frontier" : "Dominated");
        return (
          <button
            key={points[first].id}
            type="button"
            style={position(first)}
            title={label}
            aria-label={label}
            onClick={() => select(next.id)}
            aria-pressed={current >= 0}
          />
        );
      })}
    </div>
  );
}
export function StrategyResults({
  search,
  open,
  busy,
  filter,
  setFilter,
  pick,
  setPick,
}: {
  search: Search;
  open: (r: Candidate) => void;
  busy: boolean;
  filter: string;
  setFilter: (s: string) => void;
  pick: string;
  setPick: (s: string) => void;
}) {
  const { rows, phase, total } = search;
  const inventory = rows[0]?.domain === "inventory";
  const verdict = pareto(rows, inventory ? [3, 4] : []);
  const [axis, setAxis] = useState(1);
  const visible = rows.filter(
    (_, i) =>
      filter === "All" ||
      filter === verdict[i] ||
      (filter === "Feasible" && verdict[i] !== "Rejected"),
  );
  const active =
    visible.find((r) => r.id === pick) ??
    visible.find((r) => !r.reasons.length) ??
    visible[0];
  const feasible = rows.filter((_, i) => verdict[i] !== "Rejected");
  const points = feasible.filter((r) => visible.includes(r));
  const x = points.map((r) => r.objectives[axis]!);
  const y = points.map((r) => r.metrics.p95!);
  const pct = (v: number, values: number[]) =>
    Math.min(...values) === Math.max(...values)
      ? 50
      : (100 * (v - Math.min(...values))) /
        (Math.max(...values) - Math.min(...values));
  const titles = inventory
    ? [
        "",
        "Capacity (worker-ms)",
        "Empty stock (SKU-ms)",
        "Full orders",
        "Shipped units",
      ]
    : [
        "",
        "Capacity (worker-ms)",
        "Busy (worker-ms)",
        "Attempts per delivery",
        "Recovery (ms)",
      ];
  const range = (values: number[]) =>
    fmt(Math.min(...values), 2) + " – " + fmt(Math.max(...values), 2);
  return (
    <>
      <div className="axisLine progressLine">
        <span role="status">
          {phase} · {rows.length} of {total} executed · {feasible.length}{" "}
          feasible · {rows.length - feasible.length} rejected
        </span>
        <progress
          aria-label="Executed candidates"
          max={total}
          value={rows.length}
        />
        <span>
          {search.label} · {stamp(search.at)} · {search.checkpoint.slice(0, 10)}
        </span>
      </div>
      {phase === "Cancelled" && (
        <p role="status">
          Worker stopped · Partial results retained. Start a new search to
          evaluate the entire grid.
        </p>
      )}
      {phase === "Stopped" && (
        <p role="status">
          Incomplete search · Only received results are available.
        </p>
      )}
      {rows.length > 0 && (
        <>
          <div className="axisLine">
            <label>
              Show{" "}
              <select
                aria-label="Filter candidates"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {["All", "Feasible", "Frontier", "Dominated", "Rejected"].map(
                  (v) => (
                    <option key={v}>{v}</option>
                  ),
                )}
              </select>
            </label>
            <label>
              Horizontal axis
              <select
                aria-label="Horizontal axis"
                value={axis}
                onChange={(e) => setAxis(+e.target.value)}
              >
                {titles.slice(1).map((v, i) => (
                  <option key={v} value={i + 1}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <span>
              {phase !== "Complete" ? "Partial frontier" : "Frontier"} ·{" "}
              {verdict.filter((s) => s === "Frontier").length} non-dominated ·
              Simulation only
            </span>
          </div>
          <div className="trade">
            {!!points.length && (
              <div>
                <b>
                  {inventory ? "Shipped " : ""}p95 latency ↑ · {range(y)} ms
                </b>
                <Scatter
                  axis={axis}
                  axisName={titles[axis]}
                  points={points}
                  x={x.map((v) => pct(v, x))}
                  y={y.map((v) => pct(v, y))}
                  front={points.map(
                    (r) => verdict[rows.indexOf(r)] === "Frontier",
                  )}
                  active={active}
                  select={setPick}
                />
                <div className="axisLine">
                  <span>
                    {titles[axis]} → {range(x)}
                  </span>
                  <span className="mint">◆ Frontier</span>
                  <span>● Dominated</span>
                </div>
              </div>
            )}
            {active ? (
              <div className="detailScore" aria-live="polite">
                <b>{pointName(active)}</b>
                <p>
                  {verdict[rows.indexOf(active)]} ·{" "}
                  {active.reasons.join(" · ") || "Safety and progress passed"}
                </p>
                {active.domain === "inventory" ? (
                  <>
                    <p>
                      {active.metrics.fulfilled} full · {active.metrics.partial}{" "}
                      partial · {active.metrics.units}/
                      {active.metrics.requested} units shipped ·{" "}
                      {active.changed.length} changed orders
                    </p>
                    <p>
                      {active.metrics.expired} expired ·{" "}
                      {active.metrics.cancelled} cancelled ·{" "}
                      {active.metrics.shortage} shortages ·{" "}
                      {active.metrics.pending.length} pending
                    </p>
                    <p>
                      {active.metrics.p95 == null
                        ? "No shipments"
                        : stamp(active.metrics.p95) + " shipped p95"}{" "}
                      · {active.metrics.capacity_ms} worker-ms ·{" "}
                      {active.metrics.empty_ms} empty SKU-ms
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      {active.metrics.reconciled} reconciled ·{" "}
                      {active.metrics.confirmed} confirmed ·{" "}
                      {active.metrics.settled} simulated settlements ·{" "}
                      {active.changed.length} changed slots vs parent ·{" "}
                      {active.exhausted} exhausted deliveries
                    </p>
                    <p>
                      {active.utility.fulfilment == null
                        ? "Unknown"
                        : fmt(100 * active.utility.fulfilment, 1) + "%"}{" "}
                      fulfilment · {active.utility.expired_refunds} expired
                      refunds
                    </p>
                    <p>
                      {active.metrics.p95 == null
                        ? "p95 unavailable"
                        : stamp(active.metrics.p95) +
                          " p95" +
                          (active.metrics.unresolved.length
                            ? " of reconciled payments"
                            : "")}{" "}
                      · {fmt(active.metrics.throughput, 1)} payments/s ·{" "}
                      {active.metrics.queue_peak} peak queue ·{" "}
                      {fmt(active.metrics.utilization * 100, 1)}% busy
                    </p>
                  </>
                )}
                <button
                  className="solid"
                  disabled={busy}
                  onClick={() => open(active)}
                >
                  Open candidate
                </button>
              </div>
            ) : (
              <p>No matching candidates.</p>
            )}
          </div>
          {search.bounds && <p>Applied limits · {search.bounds}. </p>}
          <p>
            {inventory
              ? "Minimize shipped-order p95, capacity and time with no available stock summed over SKUs. Maximize full orders and shipped units. Latency excludes orders without shipments."
              : "Minimize p95, capacity, busy time, attempts per delivery and recovery together. Recovery is zero without an outage."}{" "}
            Equal outcomes stay tied. Click again to cycle nearby points or
            choose a row below. No independent recommendation.
          </p>
          {!!visible.length && (
            <div
              className="scoreTable"
              tabIndex={0}
              role="region"
              aria-label="Numerical trade-offs"
            >
              <table>
                <caption className="sr">
                  Executed candidates and objectives
                </caption>
                <thead>
                  <tr>
                    {(inventory
                      ? [
                          "Workers · rule · lifetime",
                          "Verdict",
                          "Shipped p95 ms ↓",
                          "Worker-ms ↓",
                          "Empty SKU-ms ↓",
                          "Full ↑",
                          "Units ↑",
                          "Expired",
                          "Shortage",
                          "Partial",
                          "Cancelled",
                        ]
                      : [
                          "Workers · policy · delay · retries",
                          "Verdict",
                          "p95 ms",
                          "Capacity ms",
                          "Busy ms",
                          "Attempts ×",
                          "Recovery ms",
                          "Unresolved",
                          "Queue peak",
                          "Confirmed",
                          "Expired refunds",
                        ]
                    ).map((v) => (
                      <th scope="col" key={v}>
                        {v}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.id} className={r === active ? "chosen" : ""}>
                      <th scope="row">
                        <button
                          aria-pressed={r === active}
                          onClick={() => setPick(r.id)}
                        >
                          {pointName(r)}
                        </button>
                      </th>
                      <td>{verdict[rows.indexOf(r)]}</td>
                      {r.objectives.map((v, i) => (
                        <td key={i}>
                          {v == null
                            ? "—"
                            : fmt(v, !inventory && i === 3 ? 3 : 0)}
                        </td>
                      ))}
                      {r.domain === "inventory" ? (
                        <>
                          <td>{r.metrics.expired}</td>
                          <td>{r.metrics.shortage}</td>
                          <td>{r.metrics.partial}</td>
                          <td>{r.metrics.cancelled}</td>
                        </>
                      ) : (
                        <>
                          <td>{r.metrics.unresolved.length}</td>
                          <td>{r.metrics.queue_peak}</td>
                          <td>{r.metrics.confirmed}</td>
                          <td>{r.utility.expired_refunds}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
