import { StockViewer, stockSummary } from "./inventory";
import type { StockChange, StockTrace, StockRun } from "./data";
import {
  StockGrid,
  initialStock,
  parseStockGrid,
  GridFields,
  StrategyResults,
  parseGrid,
  initialGrid,
  type Step,
  type Candidate,
  type Search,
} from "./strategies";
import { useId, useState, useRef, type ReactNode } from "react";
import {
  GitFork,
  Play,
  RotateCcw,
  Save,
  SlidersHorizontal,
  History,
} from "lucide-react";
import { Session, forget, InspectorToggle } from "./ui";
import { Execution } from "./execution";
import { Comparison } from "./analysis";
import { stamp, status, type Run, type Trace } from "./data";
type Retry = { policy: string; budget: number; delay: number };
const defaults = {
  seed: 305,
  count: 18,
  gap: 2,
  workers: 4,
  service: 7,
  start: 12,
  duration: 60,
  duplicate: 30,
  loss: 15,
  expiry: 150,
  rule: "race",
  retry: { budget: 3, delay: 6, policy: "fixed" },
};
type Decision = Retry | StockChange;
type Config = typeof defaults & {
  inventory?: { stock: number; arrival: number; replenish: number };
};
function stockEntry(): Entry {
  return {
    ...fresh(),
    name: "Inventory allocation",
    config: {
      ...defaults,
      seed: 73,
      count: 16,
      gap: 3,
      workers: 2,
      service: 8,
      expiry: 13,
      duplicate: 50,
      rule: "complete",
      inventory: { stock: 5, replenish: 4, arrival: 21 },
    },
  };
}
const ruleOptions = (
  <>
    <option value="complete">All or nothing</option>
    <option value="partial">Allow partial shipment</option>
  </>
);
type Point = {
  parent?: string;
  at: number;
  active: number;
  waiting: number;
  pending: number;
  obligations?: number;
  reserved?: number;
  recorded: number;
  id: string;
};
type RecordRun = (
  | { domain?: "booking"; trace: Trace; run: Run }
  | { domain: "inventory"; trace: StockTrace; run: StockRun }
) & { id: string; workload: string };
type Recipe = {
  version?: 1;
  path?: Step[];
  workers?: number;
  summary?: string;
  name: string;
  point: Point;
  change: Decision;
  id: string;
};
type Entry = {
  key: string;
  name: string;
  config: Config;
  branches: Recipe[];
  points: Point[];
  id?: string;
};
const storage = "counterturn:scenarios:1";
function library(): Entry[] {
  try {
    const list = JSON.parse(localStorage.getItem(storage) ?? "[]");
    return Array.isArray(list)
      ? list
          .filter(
            (e) =>
              typeof e?.name === "string" &&
              e.config?.retry &&
              Array.isArray(e.branches) &&
              Array.isArray(e.points),
          )
          .slice(0, 30)
      : [];
  } catch {
    return [];
  }
}
const params = [
  ["seed", "Seed", 0, 999999, "Reproduces amounts and faults"],
  ["count", "Payments", 2, 48, "Two consecutive IDs per slot"],
  ["gap", "Arrival gap", 0, 20, "ms between arrivals · 0 for a burst"],
  ["workers", "Workers", 1, 8, "Concurrent merchant transactions"],
  ["service", "Service time", 1, 40, "ms per attempt before lock check"],
  ["expiry", "Reservation lifetime", 5, 1500, "ms from each arrival"],
  ["start", "Outage begins", 0, 300, "Virtual ms from start"],
  ["duration", "Outage length", 0, 500, "ms · 0 disables the outage"],
  ["duplicate", "Duplicate chance", 0, 100, "% per payment · +1 to 12 ms"],
  ["loss", "ACK loss chance", 0, 100, "% per payment on first attempts"],
] as const;
function NumberField({
  title,
  v,
  lo,
  hi,
  help,
  change,
}: {
  title: string;
  v: number;
  lo: number;
  hi: number;
  help: string;
  change: (v: number) => void;
}) {
  const id = useId();
  const invalid = !Number.isInteger(v) || v < lo || v > hi;
  return (
    <label className="field">
      <span>{title}</span>
      <input
        type="number"
        aria-invalid={invalid}
        aria-describedby={id}
        required
        min={lo}
        max={hi}
        step={1}
        aria-label={title}
        value={Number.isNaN(v) ? "" : v}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <small id={id} className={invalid ? "red" : undefined}>
        {invalid ? "Enter a whole number in this range" : help} · {lo}–{hi}
      </small>
    </label>
  );
}
function Strategy({
  value: v,
  onChange: set,
}: {
  value: Retry;
  onChange: (v: Retry) => void;
}) {
  return (
    <div className="fields">
      <label className="field">
        <span>Retry policy</span>
        <select
          aria-label="Retry policy"
          value={v.policy}
          onChange={(e) => set({ ...v, policy: e.target.value })}
        >
          <option value="fixed">Fixed delay</option>
          <option value="backoff">Exponential</option>
          <option value="jitter">Seeded jitter</option>
        </select>
        <small>
          {v.policy === "fixed"
            ? "Constant delay"
            : v.policy === "backoff"
              ? "Double delay up to 480 ms"
              : "Uniform from 1 ms to exponential cap"}
        </small>
      </label>
      <NumberField
        title="Retry budget"
        lo={0}
        hi={5}
        v={v.budget}
        change={(budget) => set({ ...v, budget })}
        help="Retries per delivery"
      />
      <NumberField
        title="Base delay"
        lo={1}
        hi={60}
        v={v.delay}
        change={(delay) => set({ ...v, delay })}
        help="Delay in ms"
      />
    </div>
  );
}
function strategy(v: Decision) {
  if ("rule" in v)
    return (
      (v.rule === "complete" ? "All or nothing" : "Partial allowed") +
      " · " +
      v.expiry +
      " ms lifetime"
    );
  return v.policy + " · " + v.budget + " retries · " + v.delay + " ms base";
}
async function simulate<T>(
  config: Config,
  more: object = {},
  path = "/api/simulate",
): Promise<T> {
  const {
    inventory,
    seed,
    count,
    gap,
    workers,
    service,
    expiry,
    duplicate,
    rule,
  } = config;
  const inputs = inventory
    ? {
        domain: "inventory",
        ...inventory,
        seed,
        count,
        gap,
        workers,
        service,
        expiry,
        duplicate,
        rule,
      }
    : config;
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ config: inputs, ...more }),
  });
  if (!res.ok) throw Error(await res.text());
  return res.json();
}
type Observation = {
  elapsed: number;
  accounting: {
    terminal: "horizon" | "drained";
    horizon: number;
    progress: boolean;
    safe: boolean;
    pending: number;
    ready: number;
    future: number;
    active: number;
    completed: number;
    exhausted: number;
    accepted: number;
    latency_samples: number;
    unsettled: number;
  };
};
function denseEntry(): Entry {
  return {
    ...fresh(),
    name: "Retry pressure",
    config: {
      ...defaults,
      count: 48,
      workers: 8,
      gap: 0,
      service: 1,
      start: 0,
      duration: 500,
      duplicate: 100,
      loss: 100,
      retry: { policy: "fixed", budget: 5, delay: 1 },
    },
  };
}
function difference(a: number, b: number) {
  return a + " → " + b + " (" + (b > a ? "+" : "") + (b - a) + ")";
}
function fresh(): Entry {
  return {
    name: "Outage recovery",
    key: crypto.randomUUID(),
    config: defaults,
    branches: [],
    points: [],
  };
}
export function useDesigner(
  view: number,
  show: (v: number) => void,
  panel: boolean,
  open: () => void,
  toggle: () => void,
) {
  const [items, Items] = useState(library),
    [draft, edit] = useState(fresh),
    [active, select] = useState<Entry>();
  const [root, R] = useState<RecordRun>(),
    [child, C] = useState<RecordRun>(),
    [recipe, A] = useState<Recipe>(),
    [point, P] = useState<Point>();
  const [side, sideTo] = useState<"original" | "branch">("original");
  const mode = view === 4 ? "form" : view === 1 ? "compare" : side;
  const entry = mode === "form" ? draft : (active ?? draft);
  const [change, D] = useState<Decision>({
    policy: "backoff",
    budget: 4,
    delay: 20,
  });
  const [name, N] = useState("Longer backoff"),
    [busy, B] = useState(false),
    [error, Err] = useState(""),
    [info, I] = useState("");
  const [limit, setLimit] = useState("45"),
    [preview, setPreview] = useState<Observation>();
  const [rev, U] = useState(0);
  const c = entry.config,
    stock = c.inventory;
  function update(next: Partial<Entry>) {
    setPreview(undefined);
    edit({
      ...entry,
      ...next,
      id: undefined,
      key: entry.id ? crypto.randomUUID() : entry.key,
      branches: [],
      points: [],
    });
    I("");
  }
  function save(next: Entry) {
    const all = [next, ...items.filter((v) => v.key !== next.key)];
    if (all.length > 30)
      throw Error(
        "This browser already has 30 configurations. Remove one to save another.",
      );
    localStorage.setItem(storage, JSON.stringify(all));
    Items(all);
    if (mode === "form" || draft.key === next.key) edit(next);
    if (mode !== "form" || active?.key === next.key) select(next);
  }
  async function work(task: () => Promise<void>) {
    B(true);
    Err("");
    I("");
    try {
      await task();
    } catch (e) {
      Err(e instanceof Error ? e.message : "Simulation failed");
    } finally {
      B(false);
    }
  }
  function reset(v: Entry) {
    setPreview(undefined);
    advancedTo(false);
    edit(v);
    I("");
    Err("");
  }
  function run(v: Entry) {
    setPreview(undefined);
    void work(async () => {
      const result = await simulate<RecordRun>(v.config);
      if (v.id && v.id !== result.id)
        throw Error("Reproduction mismatch. Saved scenario retained.");
      save({ ...v, name: v.name.trim(), id: result.id });
      select({ ...v, name: v.name.trim(), id: result.id });
      cache.current.clear();
      report(undefined);
      exploreTo(false);
      setTree(false);
      R(result);
      C(undefined);
      P(undefined);
      A(undefined);

      sideTo("original");
      show(0);
      U((n) => n + 1);
    });
  }
  const [capacity, setCapacity] = useState(4);
  const [tree, setTree] = useState(false);
  const [grid, editGrid] = useState(initialGrid);
  const [stockGrid, editStock] = useState(initialStock);
  const options = stock ? (
    <StockGrid value={stockGrid} set={editStock} />
  ) : (
    <GridFields value={grid} set={editGrid} />
  );
  const [explore, exploreTo] = useState(false);
  const [search, report] = useState<Search>();
  const [filter, filterTo] = useState("All"),
    [pick, pickTo] = useState("");
  const cancel = useRef<AbortController | null>(null);
  const cache = useRef(new Map<string, RecordRun>());
  const [against, againstTo] = useState<"parent" | "original">("parent");
  const owner = side === "branch" ? recipe : undefined;
  const byId = (id?: string) => entry.branches.find((v) => v.id === id);
  const ownerId = owner?.id ?? root?.id;
  const pathOf = (r?: Recipe) => r?.path ?? [];
  const selected = side === "branch" ? child : root;
  const checkpointOwner = (p: Point) => byId(p.parent);
  const displayName = (id?: string) =>
    byId(id)?.name ?? (id && id === recipe?.id ? recipe.name : "Original");
  const parentRecord = byId(recipe?.point.parent);
  const relative = against === "parent" ? parentRecord : undefined;
  const baseline = relative ? cache.current.get(relative.id) : root;
  const sourceLabel = (r?: Recipe) =>
    (r?.workers ?? c.workers) +
    ((r?.workers ?? c.workers) === 1 ? " worker · " : " workers · ") +
    strategy(
      r?.change ?? (stock ? { rule: c.rule, expiry: c.expiry } : c.retry),
    );
  const peak = (v: RecordRun) => v.run.metrics.peak_workers ?? c.workers;
  const space = stock ? parseStockGrid(stockGrid) : parseGrid(grid);
  const canFork = pathOf(owner).length < 4 && (!owner || !!byId(owner.id));
  const chosenPoint =
    point ?? entry.points.find((p) => (p.parent ?? root?.id) === ownerId);
  const verify = async (r?: Recipe): Promise<RecordRun> => {
    if (!root) throw Error("Reproduce the experiment first.");
    if (!r) return root;
    const cached = cache.current.get(r.id);
    if (cached) return cached;
    if (r.version !== 1 || !r.path?.length)
      throw Error("Reopen the saved continuation first.");
    const record = await simulate<RecordRun>(c, { version: 1, path: r.path });
    if (record.id !== r.id || record.workload !== root.workload)
      throw Error("Branch reproduction mismatch.");
    cache.current.set(r.id, record);
    return record;
  };
  function checkpoint(at: number) {
    void work(async () => {
      const res = await simulate<{ point: Point; parent: string }>(c, {
        version: 1,
        path: pathOf(owner),
        at,
      });
      if (res.parent !== ownerId) throw Error("Parent mismatch.");
      const p = { ...res.point, parent: res.parent };
      if (entry.points.length >= 30 && !entry.points.some((v) => v.id === p.id))
        throw Error("This run already has 30 checkpoints.");
      save({
        ...entry,
        points: [p, ...entry.points.filter((v) => v.id !== p.id)],
      });
      await restorePoint(p);
    });
  }
  async function restorePoint(p: Point) {
    const from = checkpointOwner(p);
    const v = await verify(from);
    if (p.parent && v.id !== p.parent)
      throw Error("Missing checkpoint parent.");
    if (from) {
      await verify(checkpointOwner(from.point));
      A(from);
      C(v);
    }
    forget(v.run);
    sideTo(from ? "branch" : "original");
    show(0);
    P(p);
    setTree(false);
    exploreTo(false);
    U((n) => n + 1);
    N("Alternative " + (entry.branches.length + 1));
    D(
      from?.change ??
        (stock
          ? { rule: c.rule, expiry: 40 }
          : { policy: "backoff", budget: 4, delay: 20 }),
    );
    setCapacity(from?.workers ?? c.workers);
  }
  function branch(
    p: Point,
    policy: Decision,
    label: string,
    workers: number,
    expected?: string,
    legacy?: Recipe,
  ) {
    void work(async () => {
      const from = checkpointOwner(p);
      const parent = await verify(from);
      if (p.parent && parent.id !== p.parent)
        throw Error("Missing branch parent.");
      const step = {
        parent: parent.id,
        at: p.at,
        checkpoint: p.id,
        change: policy,
        workers,
      };
      const path = [...pathOf(from), step];
      if (legacy) {
        const old = await simulate<RecordRun>(c, {
          at: p.at,
          checkpoint: p.id,
          change: policy,
        });
        if (old.id !== legacy.id) throw Error("Saved continuation mismatch.");
      }
      const alt = await simulate<RecordRun>(c, { version: 1, path });
      if (alt.workload !== root?.workload || (expected && alt.id !== expected))
        throw Error("Branch no longer matches this workload.");
      let summary: string;
      if (alt.domain === "inventory" && parent.domain === "inventory") {
        const previous = parent.run.state.orders;
        const changed = alt.run.state.orders.filter(
          (o, i) =>
            o.status !== previous[i].status ||
            o.units.join() !== previous[i].units.join(),
        ).length;
        summary = stockSummary(alt.run) + " · " + changed + " changed orders";
      } else if (alt.domain !== "inventory" && parent.domain !== "inventory") {
        const m = alt.run.metrics,
          before = parent.run.metrics.winners;
        const changed = Array.from(
          new Set([...Object.keys(before), ...Object.keys(m.winners)]),
        ).filter((k) => before[k] !== m.winners[k]).length;
        summary =
          status(m) +
          " · " +
          m.reconciled +
          "/" +
          c.count +
          " reconciled · " +
          changed +
          " changed slots";
      } else throw Error("Unexpected continuation domain.");
      const rec: Recipe = {
        version: 1,
        path,
        workers,
        point: { ...p, parent: parent.id },
        change: policy,
        name: byId(alt.id)?.name ?? label.trim(),
        id: alt.id,
        summary,
      };
      const branches = [
        rec,
        ...entry.branches.filter((v) => v.id !== alt.id && v !== legacy),
      ];
      if (branches.length <= 20) {
        save({ ...entry, branches });
        cache.current.set(rec.id, alt);
      } else if (!expected)
        throw Error(
          "Limit of 20 saved branches. Reproduce a new configuration to save more.",
        );
      activate(rec, alt, !!expected);
    });
  }
  function activate(r: Recipe, run: RecordRun, inspect: boolean) {
    C(run);
    A(r);
    sideTo("branch");
    againstTo("parent");
    P(undefined);
    exploreTo(false);
    setTree(false);
    show(inspect ? 0 : 1);
  }
  function reopen(r: Recipe, inspect = false) {
    if (!r.version)
      return branch(r.point, r.change, r.name, c.workers, undefined, r);
    void work(async () => {
      const from = checkpointOwner(r.point);
      const parent = await verify(from);
      if (r.point.parent !== parent.id) throw Error("Parent unavailable.");
      activate(r, await verify(r), inspect);
    });
  }
  function compare(target: "parent" | "original") {
    againstTo(target);
    sideTo("branch");
    P(undefined);
    setTree(false);
    exploreTo(false);
    show(1);
  }
  function beginSearch() {
    if (!space.valid || !chosenPoint || !selected || !root || busy) return;
    const p = chosenPoint;
    const parent = selected.id;
    const controller = new AbortController();
    cancel.current = controller;
    const stop = () =>
      report((current) =>
        current?.phase === "Running"
          ? { ...current, phase: "Cancelling" }
          : current,
      );
    controller.signal.addEventListener("abort", stop, { once: true });
    const job: Search = {
      bounds: space.constraints
        ? space.constraints.minimum +
          " minimum confirmations, " +
          space.constraints.maxExpired +
          " maximum expired refunds"
        : "",
      rows: [],
      total: space.count,
      phase: "Running",
      label: displayName(parent),
      parent,
      at: p.at,
      checkpoint: p.id,
    };
    report(job);
    filterTo("All");
    pickTo("");
    void work(async () => {
      const rows: Candidate[] = [];
      let key: string | undefined;
      try {
        key = await simulate<string>(
          c,
          {
            version: 1,
            path: pathOf(owner),
            grid: space.grid,
            constraints: space.constraints,
            index: 0,
            at: p.at,
            parent,
            checkpoint: p.id,
          },
          "/api/search",
        );
        for (let index = 0; index < job.total; index++) {
          controller.signal.throwIfAborted();
          const response = await fetch("/api/simulate", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Search": key },
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(8000),
            ]),
            body: JSON.stringify(index),
          });
          if (!response.ok)
            throw Error(
              response.status === 410
                ? "The worker expired. Received rows remain partial. Restart the search to complete the grid."
                : await response.text(),
            );
          const res: Candidate = await response.json();
          controller.signal.throwIfAborted();
          if (
            res.workload !== root.workload ||
            res.step.parent !== parent ||
            res.step.checkpoint !== p.id
          )
            throw Error("Mismatched candidate.");
          rows.push(res);
          report({
            ...job,
            rows: [...rows],
            phase: rows.length === job.total ? "Complete" : "Running",
          });
        }
      } catch (error) {
        let confirmed = false;
        if (key) {
          try {
            const response = await fetch("/api/cancel", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Search": key },
              body: "{}",
              signal: AbortSignal.timeout(6000),
            });
            confirmed = response.ok && (await response.json()) === true;
          } catch {
            confirmed = false;
          }
        }
        report({
          ...job,
          rows,
          phase:
            controller.signal.aborted && confirmed ? "Cancelled" : "Stopped",
        });
        if (!confirmed && key)
          throw Error(
            "Could not verify worker shutdown. The server enforces a five-second job limit.",
          );
        if (!controller.signal.aborted || !key) throw error;
      } finally {
        controller.signal.removeEventListener("abort", stop);
        cancel.current = null;
      }
    });
  }
  function openCandidate(r: Candidate) {
    const p = entry.points.find((p) => p.id === r.step.checkpoint);
    if (!p) {
      Err("Checkpoint unavailable. Reproduce the parent first.");
      return;
    }
    branch(
      p,
      r.step.change,
      "Candidate " + r.id.slice(0, 6),
      r.step.workers,
      r.id,
    );
  }
  function explorer(id: string, depth = 0): ReactNode {
    if (depth === 4) return null;
    const descendants = entry.branches.filter(
      (v) => (v.point.parent ?? root?.id) === id,
    );
    return descendants.length ? (
      <ul>
        {descendants.map((v) => (
          <li key={v.id}>
            <details open>
              <summary>
                <b>{v.name}</b> {v.id === ownerId ? "· Selected " : ""}·{" "}
                {stamp(v.point.at)} from {displayName(v.point.parent)} ·{" "}
                {v.summary ?? "Reproduce to verify"}
              </summary>
              <div className="axisLine">
                <span>{sourceLabel(v)}</span>
                <code>{v.id.slice(0, 8)}</code>
                <button
                  disabled={busy}
                  onClick={() => reopen(v, true)}
                  aria-label={"Inspect " + v.name}
                >
                  Inspect
                </button>
                <button
                  disabled={busy}
                  onClick={() => void work(() => restorePoint(v.point))}
                >
                  Return to fork
                </button>
              </div>
              {explorer(v.id, depth + 1)}
            </details>
          </li>
        ))}
      </ul>
    ) : null;
  }
  const board = mode === "compare" && explore;
  const shown = mode === "branch" ? child : root;
  function openForm() {
    show(4);
  }
  function newExperiment() {
    reset(fresh());
    openForm();
    requestAnimationFrame(() =>
      document.querySelector<HTMLInputElement>(".formHeading input")?.select(),
    );
  }
  const [advanced, advancedTo] = useState(false);
  function fields(a: number, b: number) {
    const stockParams = [
      ["seed", "Seed", 0, 999999, "Reproduces demand and delays"],
      ["count", "Orders", 4, 24, "One or more SKUs per order"],
      params[2],
      ["workers", "Workers", 1, 8, "Concurrent fulfilment"],
      ["service", "Service time", 1, 40, "Base ms per shipment attempt"],
      ["expiry", "Reservation lifetime", 1, 180, "ms from allocation"],
      ["duplicate", "Duplicate chance", 0, 100, "% per order"],
    ] as const;
    return (stock ? stockParams : params)
      .slice(a, b)
      .map(([k, t, min, max, h]) => (
        <NumberField
          key={k}
          title={t}
          v={c[k]}
          lo={min}
          hi={max}
          help={h}
          change={(value) => update({ config: { ...c, [k]: value } })}
        />
      ));
  }
  const content = (
    <main className="studio">
      <div className="toolbar">
        <span className="simulated">
          <SlidersHorizontal /> {stock ? "Inventory" : "Bookings"} · Synthetic ·
          Virtual time
        </span>
        {mode !== "form" && (
          <>
            <code title={root?.workload}>
              Input {root?.workload.slice(0, 10)}
            </code>
            <button
              disabled={busy}
              onClick={() => {
                if (active) reset(active);
                openForm();
              }}
            >
              Edit / history
            </button>
          </>
        )}
        <span className="grow" />
        <span className="hint">
          Simulation only · No independent validation
        </span>
        {mode !== "form" && mode !== "compare" && (
          <InspectorToggle visible={panel} toggle={toggle} />
        )}
      </div>
      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      {busy && !board && (
        <div className="note" role="status">
          Computing locally…
        </div>
      )}
      {mode === "form" ? (
        <div className="designGrid">
          <form
            aria-label="Experiment configuration"
            onInvalidCapture={(e) => {
              if ((e.target as HTMLElement).closest("details"))
                advancedTo(true);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!entry.name.trim()) {
                Err("Enter a scenario name.");
                return;
              }
              if (
                (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
                  "value",
                ) === "save"
              )
                void work(async () => {
                  save({ ...entry, name: entry.name.trim() });
                  I("Saved in this browser");
                });
              else run(entry);
            }}
          >
            <fieldset disabled={busy}>
              <div className="designTitle">
                <h2>Experiment designer</h2>
                <a className="jumpExamples" href="#examples">
                  Browse examples ↓
                </a>
                <button
                  type="button"
                  onClick={() => reset(stock ? stockEntry() : fresh())}
                >
                  <RotateCcw />
                  Reset defaults
                </button>
              </div>
              <div className="formHeading">
                <label className="field">
                  <span>Domain</span>
                  <select
                    aria-label="Experiment domain"
                    value={stock ? "inventory" : "booking"}
                    onChange={(e) =>
                      reset(
                        e.target.value === "inventory" ? stockEntry() : fresh(),
                      )
                    }
                  >
                    <option value="booking">Bookings</option>
                    <option value="inventory">Inventory</option>
                  </select>
                </label>
                <label className="field">
                  <span>Experiment name</span>
                  <input
                    required
                    maxLength={54}
                    aria-label="Experiment name"
                    value={entry.name}
                    onChange={(e) => update({ name: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Allocation rule</span>
                  <select
                    aria-label="Allocation rule"
                    value={c.rule}
                    onChange={(e) =>
                      update({ config: { ...c, rule: e.target.value } })
                    }
                  >
                    {stock ? (
                      ruleOptions
                    ) : (
                      <>
                        <option value="race">First eligible commit</option>
                        <option value="priority">
                          Lowest payment ID per slot
                        </option>
                      </>
                    )}
                  </select>
                </label>
              </div>
              <section>
                <h3>Workload and capacity</h3>
                <div className="fields">{fields(0, 6)}</div>
              </section>
              {stock ? (
                <section>
                  <h3>Stock and delivery</h3>
                  <div className="fields">
                    {(
                      [
                        ["stock", "Initial units", 1, 24, "Per SKU"],
                        [
                          "replenish",
                          "Replenishment",
                          0,
                          24,
                          "Units added per SKU",
                        ],
                        ["arrival", "Receipt time", 1, 300, "ms from start"],
                      ] as const
                    ).map(([k, t, lo, hi, help]) => (
                      <NumberField
                        key={k}
                        title={t}
                        lo={lo}
                        hi={hi}
                        help={help}
                        v={stock[k]}
                        change={(value) =>
                          update({
                            config: {
                              ...c,
                              inventory: { ...stock, [k]: value },
                            },
                          })
                        }
                      />
                    ))}
                    {fields(6, 7)}
                  </div>
                </section>
              ) : (
                <>
                  <section>
                    <h3>Database outage</h3>
                    <div className="fields">{fields(6, 8)}</div>
                    <details
                      className="advanced"
                      onToggle={(e) => {
                        const el = e.currentTarget;
                        if (!el.open && el.querySelector("input:invalid"))
                          el.open = true;
                        advancedTo(el.open);
                      }}
                      open={advanced}
                    >
                      <summary>
                        Delivery faults · {c.duplicate}% duplicate · {c.loss}%
                        lost ACK
                      </summary>
                      <div className="fields">{fields(8, 10)}</div>
                    </details>
                  </section>
                  <section>
                    <h3>Retry strategy</h3>
                    <Strategy
                      value={c.retry}
                      onChange={(retry) => update({ config: { ...c, retry } })}
                    />
                  </section>
                </>
              )}
              <div className="designTitle">
                <span role="status">{info}</span>
                <button value="save">
                  <Save />
                  Save configuration
                </button>
                <button className="solid" value="run">
                  <Play />
                  {entry.id ? "Reproduce run" : "Run experiment"}
                </button>
              </div>
            </fieldset>
          </form>
          <aside>
            <section className="examples">
              <h3 id="examples" tabIndex={-1}>
                Reproducible examples
              </h3>
              <p>
                Load a seeded configuration, then run it or edit the inputs.
              </p>
              {(
                [
                  ["Outage recovery", fresh],
                  ["Retry pressure", denseEntry],
                  ["Inventory allocation", stockEntry],
                ] as const
              ).map(([label, create]) => (
                <div className="seedChoice" key={label}>
                  <button
                    aria-describedby={"seed-" + label.replaceAll(" ", "-")}
                    disabled={busy}
                    onClick={() => {
                      reset(create());
                      I(label + " loaded");
                      document
                        .querySelector<HTMLInputElement>(".formHeading input")
                        ?.focus();
                    }}
                  >
                    {label}
                  </button>
                  <span
                    id={"seed-" + label.replaceAll(" ", "-")}
                    className="exampleSeed"
                  >
                    Seed {label === "Inventory allocation" ? 73 : defaults.seed}
                  </span>
                </div>
              ))}
            </section>
            {!stock && (
              <section className="examples">
                <h3>Observation window</h3>
                <label className="field">
                  Stop at (ms)
                  <input
                    disabled={busy}
                    type="number"
                    min="1"
                    max="4000"
                    value={limit}
                    onChange={(e) => {
                      setPreview(undefined);
                      setLimit(e.target.value);
                    }}
                  />
                </label>
                <button
                  disabled={
                    busy ||
                    !Number.isInteger(+limit) ||
                    +limit < 1 ||
                    +limit > 4000
                  }
                  onClick={() =>
                    void work(async () => {
                      setPreview(undefined);
                      setPreview(
                        await simulate<Observation>(c, { horizon: +limit }),
                      );
                    })
                  }
                >
                  Preview window
                </button>
                <div role="status">
                  {preview ? (
                    <>
                      <b>
                        {preview.accounting.terminal === "horizon"
                          ? "Horizon reached"
                          : preview.accounting.progress
                            ? "Drained"
                            : "Drained with unresolved payments"}{" "}
                        · {stamp(preview.elapsed)}
                      </b>
                      <p>
                        {preview.accounting.latency_samples} of{" "}
                        {preview.accounting.accepted} payments reconciled ·{" "}
                        {preview.accounting.unsettled} refunds outstanding ·
                        safety {preview.accounting.safe ? "passed" : "failed"}
                      </p>
                      <p>
                        {preview.accounting.completed} attempts completed ·{" "}
                        {preview.accounting.pending} pending (
                        {preview.accounting.active} active,{" "}
                        {preview.accounting.ready} ready,{" "}
                        {preview.accounting.future} future) ·{" "}
                        {preview.accounting.exhausted} exhausted
                      </p>
                    </>
                  ) : (
                    <p>
                      Preview the simulated workload at 1–4,000 ms. A full run
                      uses its usual completion limit.
                    </p>
                  )}
                </div>
              </section>
            )}
            <section>
              <details className="gridSettings">
                <summary>Strategy grid · {space.count} candidates</summary>
                <p>
                  Set comma-separated values. Run the experiment, pause at a
                  checkpoint, then choose Explore strategies in Compare.
                </p>
                {options}
              </details>
            </section>
            <section>
              <h3>
                <History />
                Local history
              </h3>
              <p>
                {items.length
                  ? "Open a configuration to edit it or reproduce a run from its seed."
                  : "No saved experiments yet. Save a configuration or run it to keep it in this browser."}
              </p>
            </section>
            {items.map((item) => (
              <section className="saved" key={item.key}>
                <b>{item.name}</b>
                <p>
                  Seed {item.config.seed} · {item.config.count}{" "}
                  {item.config.inventory ? "orders" : "payments"} ·{" "}
                  {item.branches.length} branches
                </p>
                <button disabled={busy} onClick={() => reset(item)}>
                  Open
                </button>
                <button disabled={busy} onClick={() => run(item)}>
                  Reproduce
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "Remove this local configuration and its branch recipes?",
                      )
                    )
                      void work(async () => {
                        const next = items.filter((v) => v.key !== item.key);
                        localStorage.setItem(storage, JSON.stringify(next));
                        Items(next);
                        if (draft.key === item.key) reset(fresh());
                        if (active?.key === item.key) {
                          select(undefined);
                          R(undefined);
                          C(undefined);
                        }
                      });
                  }}
                >
                  Remove
                </button>
              </section>
            ))}
            <section>
              <h3>Model assumptions</h3>
              {stock ? (
                <>
                  <p>
                    Orders compete for A, B and C at arrival. Each reservation
                    ships once or returns to stock. Expiry wins ties. Order 2
                    requests cancellation after 4 ms.
                  </p>
                  <p>
                    Delayed and duplicate attempts consume capacity. Checkpoint
                    a worker completion to change future reservations or
                    staffing.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    All deposits start accepted. At the service check, a blocked
                    worker waits up to 4 ms for availability. A new write holds
                    a slot for 1 ms. Refunds settle sequentially after the
                    workers drain. An exhausted payment can remain unresolved.
                  </p>
                  <p>
                    Pause on a worker completion to try another retry strategy
                    from that state.
                  </p>
                </>
              )}
            </section>
          </aside>
        </div>
      ) : (
        <>
          <fieldset
            aria-label="Branches and checkpoints"
            className="labnav"
            disabled={busy}
          >
            <button
              aria-pressed={mode === "original"}
              onClick={() => {
                sideTo("original");
                setTree(false);
                exploreTo(false);
                P(undefined);
                show(0);
              }}
            >
              Original
            </button>
            {child && (
              <>
                <button
                  aria-pressed={mode === "branch"}
                  onClick={() => {
                    sideTo("branch");
                    setTree(false);
                    exploreTo(false);
                    show(0);
                    P(undefined);
                  }}
                >
                  {recipe?.name}
                </button>
              </>
            )}
            {recipe && (mode === "branch" || mode === "compare") && (
              <button
                onClick={() => void work(() => restorePoint(recipe.point))}
              >
                Fork · {displayName(recipe.point.parent)} at{" "}
                {stamp(recipe.point.at)}
              </button>
            )}
            {entry.points.length > 0 && (
              <select
                aria-label="Return to checkpoint"
                value=""
                onChange={(e) => {
                  const p = entry.points[+e.target.value];
                  void work(() => restorePoint(p));
                }}
              >
                <option value="" disabled>
                  Return to checkpoint
                </option>
                {entry.points.map((p, i) => (
                  <option key={p.id} value={i}>
                    {displayName(p.parent)} · {stamp(p.at)} · {p.active} active
                  </option>
                ))}
              </select>
            )}
            {!tree && entry.branches.length > 0 && (
              <select
                aria-label="Reopen branch"
                value=""
                onChange={(e) => {
                  const r = entry.branches[+e.target.value];
                  reopen(r);
                }}
              >
                <option disabled value="">
                  Branches ({entry.branches.length})
                </option>
                {entry.branches.map((r, i) => (
                  <option key={r.id + ":" + i} value={i}>
                    {r.name} · {displayName(r.point.parent)} at{" "}
                    {stamp(r.point.at)} · {strategy(r.change)}
                  </option>
                ))}
              </select>
            )}
            <button aria-expanded={tree} onClick={() => setTree(!tree)}>
              <GitFork />
              Lineage · {entry.branches.length}
            </button>
            <button
              aria-pressed={board}
              onClick={() => {
                setTree(false);
                exploreTo(!board);
                if (board && child) {
                  sideTo("branch");
                  P(undefined);
                }
                show(1);
              }}
            >
              Explore strategies
            </button>
            {recipe && (
              <button onClick={() => compare("parent")}>
                {parentRecord ? "Compare to parent" : "Compare to original"}
              </button>
            )}
            {parentRecord && (
              <button onClick={() => compare("original")}>
                Compare to original
              </button>
            )}
            <span>
              {board || mode !== "compare"
                ? displayName(ownerId)
                : recipe?.name}{" "}
              · {sourceLabel(mode === "compare" && !board ? recipe : owner)}
            </span>
          </fieldset>
          {tree && root && (
            <section aria-label="Branch lineage" className="lineage">
              <h3>
                Original · {sourceLabel()} ·{" "}
                {root.domain === "inventory"
                  ? stockSummary(root.run)
                  : status(root.run.metrics) +
                    " · " +
                    root.run.metrics.reconciled +
                    "/" +
                    c.count +
                    " reconciled"}
              </h3>
              {entry.branches.length ? (
                explorer(root.id)
              ) : (
                <p>
                  No continuations yet. Pause after a worker completion and
                  create a checkpoint.
                </p>
              )}
            </section>
          )}
          {point && mode !== "compare" && (
            <form
              aria-label="Checkpoint continuation"
              className="forkbox"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) branch(point, change, name, capacity);
                else Err("Enter a branch name.");
              }}
            >
              <fieldset disabled={busy}>
                <h3>
                  <GitFork />
                  Frozen at {stamp(point.at)} · {point.active} active ·{" "}
                  {point.waiting} waiting ·{" "}
                  {stock
                    ? point.reserved + " reservations"
                    : point.obligations +
                      (point.obligations === 1
                        ? " refund obligation"
                        : " refund obligations")}
                </h3>
                <p>
                  {stock ? (
                    "After dispatch. Existing reservations keep their deadlines and contents. Only new orders use these rules. Active workers finish before retiring."
                  ) : (
                    <>
                      After all completions and dispatch at this time. Active
                      work and scheduled retries stay intact. New workers take
                      ready work immediately. Retiring workers finish their
                      current attempt. Spent retries count toward the new
                      budget.
                    </>
                  )}
                </p>
                <div className="forkcontrols">
                  <label className="field">
                    Branch name
                    <input
                      autoFocus
                      aria-label="Branch name"
                      required
                      maxLength={40}
                      value={name}
                      onChange={(e) => N(e.target.value)}
                    />
                  </label>
                  <NumberField
                    title="Worker target"
                    v={capacity}
                    lo={1}
                    hi={8}
                    help="After draining"
                    change={setCapacity}
                  />
                  {"policy" in change ? (
                    <Strategy value={change} onChange={D} />
                  ) : (
                    <div className="fields">
                      <label className="field">
                        Future allocation
                        <select
                          aria-label="Future allocation"
                          value={change.rule}
                          onChange={(e) =>
                            D({ ...change, rule: e.target.value })
                          }
                        >
                          {ruleOptions}
                        </select>
                      </label>
                      <NumberField
                        title="New lifetime"
                        lo={1}
                        hi={180}
                        help="ms for new orders"
                        v={change.expiry}
                        change={(expiry) => D({ ...change, expiry })}
                      />
                    </div>
                  )}
                  <button className="solid">Run continuation</button>
                  <button type="button" onClick={() => P(undefined)}>
                    Close
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          {board ? (
            <section
              className="strategyBoard"
              aria-label="Strategy exploration"
            >
              <h2>Strategy exploration</h2>
              <p>
                Continue {displayName(ownerId)}{" "}
                {chosenPoint
                  ? "from " +
                    stamp(chosenPoint.at) +
                    " · " +
                    chosenPoint.id.slice(0, 10)
                  : "from a saved checkpoint"}
                . Scheduled work stays intact. Each candidate replays the same
                verified prefix.
              </p>
              <details
                className="gridSettings"
                key={search?.phase}
                open={
                  search?.phase !== "Complete" ||
                  search.parent !== ownerId ||
                  search.checkpoint !== chosenPoint?.id
                }
              >
                <summary>Configure search · {space.count} candidates</summary>
                <fieldset disabled={busy}>{options}</fieldset>
                <div className="axisLine">
                  {chosenPoint && canFork ? (
                    <button
                      disabled={busy || !space.valid}
                      className="solid"
                      onClick={beginSearch}
                    >
                      Start search
                    </button>
                  ) : (
                    <>
                      <button onClick={() => show(0)}>Open execution</button>
                      <span>
                        {canFork
                          ? "Pause after a worker completion and create a checkpoint."
                          : "Choose an earlier saved branch to continue."}
                      </span>
                    </>
                  )}
                </div>
              </details>
              <div className="axisLine">
                {search?.phase === "Running" && (
                  <span>
                    One isolated worker · 5 s limit · Cancel stops computation
                    and keeps received rows.
                  </span>
                )}
                {search?.phase === "Running" && (
                  <button onClick={() => cancel.current?.abort()}>
                    Cancel search
                  </button>
                )}
              </div>
              {search?.phase === "Cancelling" && (
                <p role="status">Stopping the worker and releasing its slot…</p>
              )}
              {search && (
                <StrategyResults
                  search={search}
                  open={openCandidate}
                  busy={busy}
                  filter={filter}
                  setFilter={filterTo}
                  pick={pick}
                  setPick={pickTo}
                />
              )}
            </section>
          ) : mode === "compare" && !child ? (
            <section className="empty">
              <h2>Compare a continuation</h2>
              <p>
                Pause the original run after a worker completion. Create a
                checkpoint, then run an alternative strategy.
              </p>
              <button className="solid" onClick={() => show(0)}>
                Open execution
              </button>
            </section>
          ) : mode === "compare" && child && baseline && recipe ? (
            <div className="pair">
              <div className="duo">
                <section>
                  <b>A · {relative?.name ?? "Original"}</b>
                  {" · "}
                  {sourceLabel(relative)}
                </section>
                <section>
                  <b>B · {recipe.name}</b>
                  {" · "}
                  {sourceLabel(recipe)}
                </section>
              </div>
              <div className="outcomeLine">
                <strong>Final simulation · A → B</strong>
                {child.domain === "inventory" &&
                baseline.domain === "inventory" ? (
                  <>
                    <span>
                      Full orders{" "}
                      {difference(
                        baseline.run.metrics.fulfilled,
                        child.run.metrics.fulfilled,
                      )}
                    </span>
                    <span>
                      Shipped units{" "}
                      {difference(
                        baseline.run.metrics.units,
                        child.run.metrics.units,
                      )}
                    </span>
                    <span>
                      Expired{" "}
                      {difference(
                        baseline.run.metrics.expired,
                        child.run.metrics.expired,
                      )}
                    </span>
                  </>
                ) : child.domain !== "inventory" &&
                  baseline.domain !== "inventory" ? (
                  <>
                    <span>
                      Confirmed{" "}
                      {difference(
                        baseline.run.metrics.confirmed,
                        child.run.metrics.confirmed,
                      )}
                    </span>
                    <span>
                      Refunds settled{" "}
                      {difference(
                        baseline.run.metrics.settled,
                        child.run.metrics.settled,
                      )}
                    </span>
                    <span>
                      Unresolved{" "}
                      {difference(
                        baseline.run.metrics.unresolved.length,
                        child.run.metrics.unresolved.length,
                      )}
                    </span>
                  </>
                ) : null}
              </div>
              <Session owner={child} scope={baseline.id}>
                {child.domain === "inventory" &&
                baseline.domain === "inventory" ? (
                  <StockViewer
                    key={baseline.id + child.id}
                    r={child.run}
                    w={child.trace}
                    base={baseline.run}
                    initial={
                      relative
                        ? recipe.point.at
                        : (recipe.path?.[0]?.at ?? recipe.point.at)
                    }
                  />
                ) : (
                  child.domain !== "inventory" &&
                  baseline.domain !== "inventory" && (
                    <Comparison
                      key={baseline.id + child.id}
                      a={baseline.run}
                      z={child.run}
                      workers={[peak(baseline), peak(child)]}
                      start={c.start}
                      at={
                        relative
                          ? recipe.point.at
                          : (recipe.path?.[0]?.at ?? recipe.point.at)
                      }
                    />
                  )
                )}
              </Session>
            </div>
          ) : shown?.domain === "inventory" ? (
            <Session owner={shown.run}>
              <StockViewer
                key={shown.id + mode + rev}
                r={shown.run}
                w={shown.trace}
                initial={point?.at ?? owner?.point.at ?? 0}
                after={owner?.point.at}
                panel={panel}
                checkpoint={canFork && !point && !busy ? checkpoint : undefined}
              />
            </Session>
          ) : (
            shown && (
              <>
                <div className="runhint">
                  Final simulation · Safety{" "}
                  {shown.run.metrics.violations.length ? "failed" : "passed"} ·{" "}
                  {status(shown.run.metrics)} · {shown.run.metrics.confirmed}/
                  {Math.ceil(c.count / 2)} slots confirmed ·{" "}
                  {shown.run.metrics.reconciled}/{c.count} reconciled ·{" "}
                  {shown.run.state.exhausted?.length ?? 0} exhausted deliveries
                  ·{" "}
                  {point
                    ? "Editing a continuation from " + stamp(point.at) + "."
                    : !canFork
                      ? "Saved branch or depth limit reached."
                      : owner
                        ? "Pause after a worker completion later than " +
                          stamp(owner.point.at) +
                          "."
                        : "Pause after a worker completion to create a checkpoint."}
                  {shown.run.metrics.unresolved.length > 0 &&
                    " Unresolved amounts remain recorded without scheduled retries."}
                </div>
                <Session owner={shown.run}>
                  <Execution
                    key={shown.id + mode + rev}
                    r={shown.run}
                    w={shown.trace}
                    n={peak(shown)}
                    after={owner?.point.at}
                    panel={panel}
                    open={open}
                    initial={point?.at ?? owner?.point.at ?? 0}
                    scopeId={shown.id}
                    checkpoint={
                      canFork && !point && !busy ? checkpoint : undefined
                    }
                  />
                </Session>
              </>
            )
          )}
        </>
      )}
    </main>
  );
  return { content, active, items, run, newExperiment, busy, draft, error };
}
