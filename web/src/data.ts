export const modes = {
  observed: "PostgreSQL",
  model: "Model",
  late_release: "Late release",
  slow_service: "Slow service",
};
export const policies = {
  bounded: "Bounded retry",
  backoff: "Backoff",
  jitter: "Jitter",
  durable: "Durable",
  aware: "Recovery-aware",
};
export const actions = {
  timeout: "Timeout",
  noop: "No change",
  confirm: "Confirmed",
  refund: "Refund due",
  settled: "Settled",
  disconnect_before: "Disconnected before commit",
  disconnect_after: "Disconnected after commit",
  deduplicated: "Already settled",
};
export type Mode = keyof typeof modes;
export type Policy = keyof typeof policies;
export type Rule = "race" | "priority";
export type Span = {
  id: number;
  pid: number;
  action: keyof typeof actions;
  start: number;
  end: number;
  worker: number | "provider";
  parent: number | null;
  intended?: string;
  due?: number;
  next_due?: number | null;
  lost_ack?: boolean;
  attempt?: number;
  delivery?: number;
};
export type Job = {
  id: number;
  slot: number;
  cents: number;
  at: number;
  expires: number;
  service: number;
};
export type Trace = {
  failure_start?: number;
  seed: number;
  rule: Rule;
  jobs: Job[];
  outage_ms: number;
  lock_ms: number;
};
export type Metrics = {
  capacity_ms?: number;
  peak_workers?: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  elapsed: number;
  throughput: number;
  attempts: number;
  amplification: number;
  busy: number;
  utilization: number;
  reconciled: number;
  confirmed: number;
  settled: number;
  queue_peak: number;
  recovery: number;
  unresolved: number[];
  violations: string[];
  winners: Record<string, number>;
  cents: Record<string, number>;
};
export type Run = {
  capacity?: [number, number, number][];
  clock: "wall_ms" | "virtual_ms";
  release: number;
  metrics: Metrics;
  events: Span[];
  pressure: [number, number][];
  state: {
    exhausted?: [number, number, number, number][];
    accepted: [number, number][];
    ledger: [number, number, "confirm" | "refund", number, number][];
    outbox: [number, number, boolean][];
    paid: [number, number, number][];
    pending: number[];
  };
};
export type Branch = {
  id: string;
  checkpoint: string;
  policy: Policy;
  workers: number;
  executions: Record<Mode, Run>;
};
type Decision = {
  rankings: Record<Mode, string[]>;
  statuses: Record<string, string>;
  reasons: Record<string, string[]>;
  recommendation: string | null;
  differences: Record<string, { mean: number; lo: number; hi: number }>;
  pair_inversions: number | null;
  comparable_pairs: number;
};
export type Experiment = {
  schema: string;
  id: string;
  domain: string;
  checkpoint_unit: string;
  money_unit: string;
  variant_parameters: {
    late_release: { late: number };
    slow_service: { extra: number };
  };
  branches: Branch[];
  checkpoints: Record<
    string,
    {
      workload: Trace;
      state: {
        t: number;
        seed: number;
        accepted: [number, number][];
        inputs: unknown[];
      };
    }
  >;
  summary: Record<Rule, { decision: Decision }>;
  comparisons: {
    id: string;
    label: string;
    rule: Rule;
    error_pct: number | null;
    slots: number[];
  }[];
};
export const LIMIT = 16 * 1024 * 1024;
export const keys = Object.keys(modes) as Mode[];
export const tag = (b: Branch) => b.policy + "-" + b.workers;
export const label = (b: Branch) =>
  policies[b.policy] + " · " + b.workers + " workers";
export const pid = (id: number) => "P" + String(id).padStart(2, "0");
export const clock = (mode: Mode) =>
  mode === "observed" ? "Wall clock" : "Virtual time";
export const fmt = (n: number | null, d = 1) =>
  n == null ? "—" : n.toFixed(d);
export const stamp = (n: number | null) => fmt(n) + " ms";
export const status = (m: Metrics) =>
  m.violations.length
    ? "Violation"
    : m.unresolved.length
      ? "Incomplete"
      : "Passed";
export const mean = (a: number[]) =>
  a.length ? a.reduce((n, v) => n + v, 0) / a.length : null;
export const reasons: Record<string, string> = {
  rejected_safety: "Rejected • safety",
  rejected_incomplete: "Rejected • incomplete",
  insufficient: "Abstained",
  model_only: "Model only",
  supported_in_sample: "Supported in sample",
};
function requireValid(x: unknown, part: string): asserts x {
  if (!x) throw Error("Invalid or incomplete " + part + ".");
}
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e12;
const int = (v: unknown) => num(v) && Number.isSafeInteger(v);
const list = (v: unknown, n = 20000) => Array.isArray(v) && v.length <= n;
const short = (v: unknown) => typeof v === "string" && v.length <= 180;
const hash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
function validateRun(r: Run, b: Branch, mode: Mode, jobs: Map<number, Job>) {
  requireValid(
    r &&
      r.clock === (mode === "observed" ? "wall_ms" : "virtual_ms") &&
      num(r.release) &&
      list(r.events) &&
      list(r.pressure, 40000),
    "clock or execution",
  );
  const m = r.metrics,
    s = r.state;
  requireValid(
    m &&
      [
        m.throughput,
        m.attempts,
        m.recovery,
        m.queue_peak,
        m.reconciled,
        m.confirmed,
        m.settled,
        m.utilization,
        m.busy,
        m.amplification,
        m.elapsed,
      ].every(num) &&
      m.elapsed > 0 &&
      [m.p50, m.p95, m.p99].every((x) => x === null || num(x)) &&
      list(m.violations, 1000) &&
      m.violations.every(short) &&
      list(m.unresolved) &&
      m.unresolved.every((id) => jobs.has(id)) &&
      m.winners &&
      typeof m.winners === "object" &&
      !Array.isArray(m.winners) &&
      Object.entries(m.winners).every(
        ([k, v]) => jobs.has(v) && String(jobs.get(v)!.slot) === k,
      ) &&
      m.cents &&
      ["accepted", "confirmed", "settled", "owed", "pending"].every((k) =>
        int(m.cents[k]),
      ),
    "metrics",
  );
  requireValid(
    s &&
      list(s.accepted) &&
      s.accepted.length === jobs.size &&
      s.accepted.every(
        (a) =>
          Array.isArray(a) &&
          a.length === 2 &&
          jobs.has(a[0]) &&
          jobs.get(a[0])!.cents === a[1],
      ) &&
      new Set(s.accepted.map((a) => a[0])).size === jobs.size &&
      list(s.ledger) &&
      s.ledger.every(
        (a) =>
          Array.isArray(a) &&
          a.length === 5 &&
          jobs.get(a[0])?.slot === a[1] &&
          ["confirm", "refund"].includes(a[2]) &&
          int(a[3]) &&
          num(a[4]) &&
          a[4] <= m.elapsed,
      ) &&
      list(s.paid) &&
      s.paid.every(
        (a) =>
          a.length === 3 &&
          jobs.has(a[0]) &&
          int(a[1]) &&
          num(a[2]) &&
          a[2] <= m.elapsed,
      ) &&
      list(s.outbox) &&
      s.outbox.every(
        (a) =>
          a.length === 3 &&
          jobs.has(a[0]) &&
          int(a[1]) &&
          typeof a[2] === "boolean",
      ) &&
      list(s.pending) &&
      s.pending.every((i) => jobs.has(i)),
    "ledger",
  );
  let last = 0;
  for (const [i, e] of r.events.entries()) {
    requireValid(
      e &&
        i === e.id &&
        jobs.has(e.pid) &&
        num(e.start) &&
        num(e.end) &&
        e.end >= Math.max(last, e.start) &&
        e.end <= m.elapsed &&
        (e.intended == null || typeof e.intended === "string") &&
        typeof e.action === "string" &&
        Object.hasOwn(actions, e.action),
      "event",
    );
    requireValid(
      e.worker === "provider"
        ? ["settled", "deduplicated"].includes(e.action)
        : int(e.worker) &&
            e.worker < b.workers &&
            int(e.attempt) &&
            int(e.delivery) &&
            num(e.due) &&
            typeof e.lost_ack === "boolean" &&
            (e.next_due === null || num(e.next_due)),
      "worker",
    );
    requireValid(
      e.parent === null ||
        (int(e.parent) && e.parent < i && r.events[e.parent].pid === e.pid),
      "causal parent",
    );
    last = e.end;
  }
  requireValid(
    r.events.length > 0 &&
      r.events.filter((e) => e.worker !== "provider").length === m.attempts &&
      r.pressure.length,
    "execution length",
  );
  last = 0;
  for (const a of r.pressure) {
    requireValid(
      a.length === 2 &&
        num(a[0]) &&
        a[0] >= last &&
        int(a[1]) &&
        a[1] <= m.queue_peak,
      "pressure",
    );
    last = a[0];
  }
}
export function parseExperiment(raw: string): Experiment {
  if (raw.length > LIMIT || new TextEncoder().encode(raw).length > LIMIT)
    throw Error("File exceeds the 16 MiB limit.");
  let x: Experiment;
  try {
    x = JSON.parse(raw);
  } catch {
    throw Error("Cannot read JSON. Select a version 1 experiment export.");
  }
  if (
    (x?.schema !== "counterturn.experiment/1" &&
      x?.schema !== "flowforge.experiment/1") ||
    x.domain !== "deposit-reconciliation"
  )
    throw Error(
      "Unsupported export. Expected a Counterturn v1 experiment for deposit reconciliation.",
    );
  try {
    requireValid(
      x.checkpoint_unit === "ms" &&
        x.money_unit === "cent" &&
        x.variant_parameters.late_release.late === 40 &&
        x.variant_parameters.slow_service.extra === 5 &&
        hash(x.id) &&
        list(x.branches, 512) &&
        x.branches.length &&
        x.checkpoints &&
        list(x.comparisons, 512) &&
        x.comparisons.length === x.branches.length,
      "experiment",
    );
    const ids = new Set(),
      groups = new Map<string, Set<string>>(),
      comparisons = new Map(x.comparisons.map((v) => [v.id, v]));
    for (const b of x.branches) {
      requireValid(
        hash(b.checkpoint) &&
          Object.hasOwn(x.checkpoints, b.checkpoint) &&
          typeof b.policy === "string" &&
          Object.hasOwn(policies, b.policy) &&
          int(b.workers) &&
          b.workers >= 1 &&
          b.workers <= 32,
        "branch",
      );
      const { workload: t, state } = x.checkpoints[b.checkpoint];
      requireValid(
        t &&
          int(t.seed) &&
          list(state.inputs) &&
          list(state.accepted) &&
          state.accepted.length === t.jobs.length &&
          ["race", "priority"].includes(t.rule) &&
          list(t.jobs, 4096) &&
          t.jobs.length > 0 &&
          num(t.outage_ms) &&
          num(t.lock_ms) &&
          state.t === 0 &&
          state.seed === t.seed,
        "checkpoint",
      );
      const jobs = new Map(t.jobs.map((j) => [j.id, j]));
      requireValid(
        state.accepted.every(
          ([id, cents]) => jobs.has(id) && jobs.get(id)!.cents === cents,
        ) &&
          jobs.size === t.jobs.length &&
          t.jobs.every(
            (j) =>
              [j.id, j.slot, j.cents].every(int) &&
              j.cents > 0 &&
              [j.at, j.expires, j.service].every(num),
          ),
        "workload",
      );
      const c = comparisons.get(b.id);
      requireValid(
        b.id === t.rule + "/" + t.seed + "/" + tag(b) &&
          !ids.has(b.id) &&
          c &&
          c.label === tag(b) &&
          c.rule === t.rule &&
          (c.error_pct === null || num(c.error_pct)) &&
          list(c.slots) &&
          c.slots.every(int),
        "comparison",
      );
      ids.add(b.id);
      if (!groups.has(b.checkpoint)) groups.set(b.checkpoint, new Set());
      groups.get(b.checkpoint)!.add(tag(b));
      for (const k of keys) validateRun(b.executions[k], b, k, jobs);
      const a = b.executions.model.metrics,
        z = b.executions.observed.metrics;
      const slots = [
        ...new Set([...Object.keys(a.winners), ...Object.keys(z.winners)]),
      ]
        .filter((k) => a.winners[k] !== z.winners[k])
        .map(Number)
        .sort((l, r) => l - r);
      requireValid(
        slots.length === c.slots.length &&
          slots.every((v, i) => v === c.slots[i]),
        "allocation differences",
      );
      requireValid(
        z.p95 && a.p95 !== null
          ? c.error_pct !== null &&
              Math.abs((100 * Math.abs(a.p95 - z.p95)) / z.p95 - c.error_pct) <
                1e-6
          : c.error_pct === null,
        "latency comparison",
      );
    }
    for (const [id, names] of groups) {
      const d = x.summary[x.checkpoints[id].workload.rule].decision;
      requireValid(
        d &&
          int(d.comparable_pairs) &&
          (d.pair_inversions === null || int(d.pair_inversions)) &&
          (d.recommendation === null || names.has(d.recommendation)) &&
          d.differences &&
          typeof d.differences === "object" &&
          Object.keys(d.differences).every(
            (name) => names.has(name) && d.differences[name],
          ),
        "decision",
      );
      for (const k of keys)
        requireValid(
          list(d.rankings[k], 512) &&
            new Set(d.rankings[k]).size === d.rankings[k].length &&
            d.rankings[k].every((v) => names.has(v)),
          "rankings",
        );
      for (const name of names) {
        requireValid(
          typeof d.statuses[name] === "string" &&
            Object.hasOwn(reasons, d.statuses[name]) &&
            list(d.reasons[name], 100) &&
            d.reasons[name].every(short),
          "verdict",
        );
        requireValid(
          (d.statuses[name] === "supported_in_sample") ===
            (d.recommendation === name),
          "recommendation",
        );
        const diff = d.differences[name];
        if (diff)
          requireValid(
            [diff.mean, diff.lo, diff.hi].every(Number.isFinite) &&
              diff.lo <= diff.hi,
            "interval",
          );
      }
    }
    return x;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Invalid or incomplete"))
      throw e;
    throw Error("Invalid or incomplete experiment structure.");
  }
}

export function snapshot(r: Run, t: number) {
  const ledger = r.state.ledger.filter((a) => a[4] <= t),
    paid = r.state.paid.filter((a) => a[2] <= t);
  const count = ledger.filter((a) => a[2] === "confirm").length;
  let lo = 0,
    hi = r.pressure.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (r.pressure[mid][0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return {
    ledger,
    paid,
    count,
    owed: ledger.length - count - paid.length,
    waiting: r.pressure[lo - 1]?.[1] ?? 0,
  };
}
export function divergence(a: Run, b: Run) {
  function first(field: "start" | "end") {
    const seq = (r: Run) =>
      field === "end"
        ? r.events
        : [...r.events].sort(
            (x, y) =>
              x.start - y.start ||
              x.pid - y.pid ||
              (x.delivery ?? 0) - (y.delivery ?? 0),
          );
    const x = seq(a),
      y = seq(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const l = x[i],
        r = y[i];
      if (
        !l ||
        !r ||
        l[field] !== r[field] ||
        l.pid !== r.pid ||
        l.delivery !== r.delivery ||
        l.attempt !== r.attempt ||
        (field === "end" &&
          (l.action !== r.action || l.next_due !== r.next_due))
      )
        return {
          at: Math.min(l?.[field] ?? Infinity, r?.[field] ?? Infinity),
          l,
          r,
          kind: field === "start" ? "Dispatch" : "Completion",
        };
    }
    return null;
  }
  const start = first("start"),
    end = first("end");
  return !start || (end && end.at <= start.at) ? end : start;
}

// Align attempts by input identity. Completion order and worker identity are
// both scheduler-dependent. A reconnect may repeat the same attempt number.
export function differences(a: Run, b: Run) {
  function index(r: Run) {
    const counts = new Map<string, number>(),
      events = new Map<string, Span>();
    for (const e of r.events) {
      const key =
        pid(e.pid) +
        (e.worker === "provider"
          ? " · settlement"
          : " · D" + e.delivery + " · attempt " + ((e.attempt ?? 0) + 1));
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      events.set(key + (n > 1 ? " · repeat " + n : ""), e);
    }
    return events;
  }
  const x = index(a),
    y = index(b);
  const pairs = [...new Set([...x.keys(), ...y.keys()])].map((key) => ({
    key,
    l: x.get(key),
    r: y.get(key),
  }));
  const timings = pairs.flatMap(({ key, l, r }) =>
    !l || !r
      ? []
      : (["start", "end"] as const).flatMap((field) =>
          l[field] === r[field]
            ? []
            : [
                {
                  key,
                  l: l[field],
                  r: r[field],
                  field,
                  at: Math.min(l[field], r[field]),
                },
              ],
        ),
  );
  const describe = (e?: Span) => {
    if (!e) return "Unmatched";
    const wait =
      e.next_due == null
        ? ""
        : a.clock === "virtual_ms"
          ? " · retry +" + stamp(Math.max(0, e.next_due - e.end))
          : " · retry";
    return (
      actions[e.action] +
      (e.action === "disconnect_after" && e.intended
        ? " · " + e.intended
        : "") +
      (e.lost_ack ? " · ACK lost" : "") +
      wait
    );
  };
  const behavior = pairs
    .filter(({ l, r }) => describe(l) !== describe(r))
    .map(({ l, r, key }) => ({
      key,
      l: describe(l),
      r: describe(r),
      at: Math.min(l?.end ?? Infinity, r?.end ?? Infinity),
    }));
  return {
    time: timings.sort((l, r) => l.at - r.at)[0],
    behavior: behavior.sort((l, r) => l.at - r.at)[0],
    unmatched: pairs.filter((p) => !p.l || !p.r).length,
  };
}

type Score = { reasons: string[]; objectives: (number | null)[] };
export function pareto(rows: Score[], maximize: number[] = []) {
  const feasible = (r: Score) =>
    !r.reasons.length &&
    r.objectives.length === 5 &&
    r.objectives.every((x) => x != null && Number.isFinite(x) && x >= 0);
  const pool = rows.filter(feasible);
  return rows.map((r) =>
    !feasible(r)
      ? "Rejected"
      : pool.some(
            (q) =>
              q.objectives.every((x, i) =>
                maximize.includes(i)
                  ? x! >= r.objectives[i]!
                  : x! <= r.objectives[i]!,
              ) &&
              q.objectives.some((x, i) =>
                maximize.includes(i)
                  ? x! > r.objectives[i]!
                  : x! < r.objectives[i]!,
              ),
          )
        ? "Dominated"
        : "Frontier",
  );
}

export type StockChange = { rule: string; expiry: number };
export type StockTrace = {
  initial: number[];
  receipt: number[];
  arrival: number;
  orders: {
    id: number;
    need: number[];
    at: number;
    cancel: number | null;
    delay: number;
    duplicate: number | null;
  }[];
};
export type StockEvent = {
  id: number;
  order: number;
  worker: number | "stock";
  start: number;
  end: number;
  status: string;
  action: string;
  units: number[];
  free: number[];
  shipped: number[];
  deadline: number | null;
  duplicate: boolean;
  rule: string | null;
};
export type StockMetrics = {
  elapsed: number;
  busy: number;
  peak_workers: number;
  capacity_ms: number;
  queue_peak: number;
  utilization: number;
  p95: number | null;
  empty_ms: number;
  units: number;
  requested: number;
  fulfilled: number;
  partial: number;
  cancelled: number;
  expired: number;
  shortage: number;
  violations: string[];
  pending: number[];
};
export type StockRun = {
  domain: "inventory";
  events: StockEvent[];
  metrics: StockMetrics;
  capacity: [number, number, number][];
  pressure: [number, number][];
  state: {
    orders: { status: string; units: number[] }[];
    free: number[];
    shipped: number[];
  };
};
export const orderName = (id: number) =>
  id < 0 ? "Restock" : "Order " + (id + 1);
export function workerStatus(
  r: Pick<Run, "events" | "capacity"> | StockRun,
  t: number,
  i: number,
) {
  const target = r.capacity?.findLast((row) => row[0] <= t)?.[1] ?? Infinity;
  const active = r.events.some(
    (e) => e.worker === i && e.start <= t && e.end > t,
  );
  return i < target
    ? active
      ? "Active"
      : "Idle"
    : active
      ? "Draining"
      : r.capacity?.some((row) => row[0] <= t && row[1] > i)
        ? "Retired"
        : "Offline";
}
