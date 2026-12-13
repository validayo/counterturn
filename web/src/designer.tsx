import { useState } from "react";
import {
  GitFork,
  PanelRight,
  Play,
  RotateCcw,
  Save,
  SlidersHorizontal,
  History,
} from "lucide-react";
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
type Config = typeof defaults;
type Point = {
  at: number;
  active: number;
  waiting: number;
  pending: number;
  obligations: number;
  recorded: number;
  id: string;
};
type RecordRun = { trace: Trace; run: Run; id: string; workload: string };
type Recipe = { name: string; point: Point; change: Retry; id: string };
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
  return (
    <label className="field">
      <span>{title}</span>
      <input
        type="number"
        required
        min={lo}
        max={hi}
        step={1}
        aria-label={title}
        value={Number.isNaN(v) ? "" : v}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <small>
        {help} · {lo}–{hi}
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
function strategy(v: Retry) {
  return v.policy + " · " + v.budget + " retries · " + v.delay + " ms base";
}
async function simulate<T>(config: Config, more: object = {}): Promise<T> {
  const res = await fetch("/api/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ config, ...more }),
  });
  if (!res.ok) throw Error(await res.text());
  return res.json();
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
export function Designer({
  panel,
  open,
  toggle,
}: {
  panel: boolean;
  open: () => void;
  toggle: () => void;
}) {
  const [items, Items] = useState(library),
    [entry, E] = useState(fresh);
  const [root, R] = useState<RecordRun>(),
    [child, C] = useState<RecordRun>(),
    [recipe, A] = useState<Recipe>(),
    [point, P] = useState<Point>();
  const [mode, V] = useState<"form" | "original" | "branch" | "compare">(
    "form",
  );
  const [change, D] = useState<Retry>({
    policy: "backoff",
    budget: 4,
    delay: 20,
  });
  const [name, N] = useState("Longer backoff"),
    [busy, B] = useState(false),
    [error, Err] = useState(""),
    [info, I] = useState("");
  const [seekAt, T] = useState(0),
    [rev, U] = useState(0);
  const c = entry.config;
  function update(next: Partial<Entry>) {
    E({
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
    E(next);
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
    E(v);
    P(undefined);
    R(undefined);
    C(undefined);
    A(undefined);
    T(0);
    V("form");
    I("");
    Err("");
  }
  function run(v: Entry) {
    void work(async () => {
      const result = await simulate<RecordRun>(v.config);
      if (v.id && v.id !== result.id)
        throw Error("Reproduction mismatch. Saved scenario retained.");
      save({ ...v, name: v.name.trim(), id: result.id });
      R(result);
      C(undefined);
      P(undefined);
      A(undefined);
      T(0);
      V("original");
      U((n) => n + 1);
    });
  }
  function checkpoint(at: number) {
    void work(async () => {
      const { point } = await simulate<{ point: Point }>(c, { at });
      if (
        entry.points.length >= 30 &&
        !entry.points.some((v) => v.id === point.id)
      )
        throw Error("This run already has 30 checkpoints.");
      save({
        ...entry,
        points: [point, ...entry.points.filter((v) => v.id !== point.id)],
      });
      returnTo(point);
    });
  }
  function returnTo(p: Point) {
    T(p.at);
    V("original");
    P(p);
    U((n) => n + 1);
    N("Alternative " + (entry.branches.length + 1));
    D({ policy: "backoff", budget: 4, delay: 20 });
  }
  function branch(p: Point, policy: Retry, label: string, expected?: string) {
    void work(async () => {
      const alt = await simulate<RecordRun>(c, {
        at: p.at,
        checkpoint: p.id,
        change: policy,
      });
      if (alt.workload !== root?.workload || (expected && alt.id !== expected))
        throw Error("Branch no longer matches this workload.");
      const rec = { point: p, change: policy, name: label.trim(), id: alt.id };
      const branches = [
        rec,
        ...entry.branches.filter(
          (v) =>
            v.id !== alt.id ||
            v.change.policy !== policy.policy ||
            v.change.delay !== policy.delay ||
            v.change.budget !== policy.budget,
        ),
      ];
      if (branches.length > 20)
        throw Error("This scenario already has 20 branches.");
      save({ ...entry, branches });
      A(rec);
      C(alt);
      P(undefined);
      V("compare");
      T(p.at);
    });
  }
  const shown = mode === "branch" ? child : root;
  return (
    <main className="studio">
      <div className="toolbar">
        <span className="mint">
          <SlidersHorizontal /> Synthetic · Virtual time
        </span>
        {mode !== "form" && (
          <>
            <strong>{entry.name}</strong>
            <code title={root?.workload}>
              Input {root?.workload.slice(0, 10)}
            </code>
            <button disabled={busy} onClick={() => V("form")}>
              Edit / history
            </button>
          </>
        )}
        <span className="grow" />
        <span className="hint">
          Simulation only · No independent validation
        </span>
        {mode !== "form" && (
          <button
            title="Toggle inspector"
            aria-label="Toggle inspector"
            onClick={toggle}
          >
            <PanelRight />
          </button>
        )}
      </div>
      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      {busy && (
        <div className="note" role="status">
          Computing locally…
        </div>
      )}
      {mode === "form" ? (
        <div className="designGrid">
          <form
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
                <button type="button" onClick={() => reset(fresh())}>
                  <RotateCcw />
                  Reset defaults
                </button>
              </div>
              <div className="formHeading">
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
                    <option value="race">First eligible commit</option>
                    <option value="priority">Lowest payment ID per slot</option>
                  </select>
                </label>
              </div>
              {[
                ["Workload and capacity", 0, 6],
                ["Failure conditions", 6, 10],
              ].map(([title, a, b]) => (
                <section key={title}>
                  <h3>{title}</h3>
                  <div className="fields">
                    {params.slice(+a, +b).map(([k, t, min, max, h]) => (
                      <NumberField
                        key={k}
                        title={t}
                        v={c[k]}
                        lo={min}
                        hi={max}
                        help={h}
                        change={(value) =>
                          update({ config: { ...c, [k]: value } })
                        }
                      />
                    ))}
                  </div>
                </section>
              ))}
              <section>
                <h3>Recovery</h3>
                <Strategy
                  value={c.retry}
                  onChange={(retry) => update({ config: { ...c, retry } })}
                />
              </section>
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
            <section>
              <h3>
                <History />
                Local history
              </h3>
              <p>
                Configurations, checkpoint references and branch recipes are
                saved in this browser. Reopening a run recomputes its history
                from the seed.
              </p>
            </section>
            {items.map((item) => (
              <section className="saved" key={item.key}>
                <b>{item.name}</b>
                <p>
                  Seed {item.config.seed} · {item.config.count} payments ·{" "}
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
                        if (entry.key === item.key) reset(fresh());
                      });
                  }}
                >
                  Remove
                </button>
              </section>
            ))}
            <section>
              <h3>Model assumptions</h3>
              <p>
                All deposits start accepted. At the service check, a blocked
                worker waits up to 4 ms for availability. A new write holds a
                slot for 1 ms. Refunds settle sequentially after the workers
                drain. An exhausted payment can remain unresolved.
              </p>
              <p>
                Pause on a worker completion to try another retry strategy from
                that state.
              </p>
            </section>
          </aside>
        </div>
      ) : (
        <>
          <fieldset className="labnav" disabled={busy}>
            <button
              aria-pressed={mode === "original"}
              onClick={() => {
                V("original");
                T(0);
                P(undefined);
                U((n) => n + 1);
              }}
            >
              Original
            </button>
            {child && (
              <>
                <button
                  aria-pressed={mode === "branch"}
                  onClick={() => {
                    V("branch");
                    P(undefined);
                    T(recipe!.point.at);
                  }}
                >
                  {recipe?.name}
                </button>
                <button
                  aria-pressed={mode === "compare"}
                  onClick={() => {
                    V("compare");
                    P(undefined);
                  }}
                >
                  Compare
                </button>
              </>
            )}
            {entry.points.length > 0 && (
              <select
                aria-label="Return to checkpoint"
                value=""
                onChange={(e) => returnTo(entry.points[+e.target.value])}
              >
                <option value="" disabled>
                  Return to checkpoint
                </option>
                {entry.points.map((p, i) => (
                  <option key={p.id} value={i}>
                    {stamp(p.at)} · {p.active} active
                  </option>
                ))}
              </select>
            )}
            {entry.branches.length > 0 && (
              <select
                aria-label="Reopen branch"
                value=""
                onChange={(e) => {
                  const r = entry.branches[+e.target.value];
                  branch(r.point, r.change, r.name, r.id);
                }}
              >
                <option disabled value="">
                  Branches ({entry.branches.length})
                </option>
                {entry.branches.map((r, i) => (
                  <option key={r.id + ":" + i} value={i}>
                    {r.name} · {stamp(r.point.at)} · {strategy(r.change)}
                  </option>
                ))}
              </select>
            )}
            <span>
              {mode === "original"
                ? strategy(c.retry)
                : "Fork at " +
                  stamp(recipe!.point.at) +
                  " · " +
                  strategy(recipe!.change)}
            </span>
          </fieldset>
          {point && (
            <form
              className="forkbox"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) branch(point, change, name);
                else Err("Enter a branch name.");
              }}
            >
              <fieldset disabled={busy}>
                <h3>
                  <GitFork />
                  Frozen at {stamp(point.at)} · {point.active} active ·{" "}
                  {point.waiting} waiting · {point.obligations} refund
                  obligations
                </h3>
                <p>
                  After all completions and dispatch at this time. Active work
                  and scheduled retries stay intact. Only subsequent retry
                  decisions change. Attempts already spent count against the new
                  budget.
                </p>
                <div className="forkcontrols">
                  <label className="field">
                    Branch name
                    <input
                      aria-label="Branch name"
                      required
                      maxLength={40}
                      value={name}
                      onChange={(e) => N(e.target.value)}
                    />
                  </label>
                  <Strategy value={change} onChange={D} />
                  <button className="solid">Run continuation</button>
                  <button type="button" onClick={() => P(undefined)}>
                    Close
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          {mode === "compare" && child && root && recipe ? (
            <div className="pair">
              <div className="duo">
                <section>
                  <b>A · Original</b>　{strategy(c.retry)}
                </section>
                <section>
                  <b>B · {recipe.name}</b>　{strategy(recipe.change)}
                </section>
              </div>
              <Comparison
                key={child.id}
                a={root.run}
                z={child.run}
                workers={[c.workers, c.workers]}
                start={c.start}
                at={recipe.point.at}
              />
            </div>
          ) : (
            shown && (
              <>
                <div className="runhint">
                  Final simulation · {status(shown.run.metrics)} ·{" "}
                  {shown.run.metrics.reconciled}/{c.count} reconciled ·{" "}
                  {shown.run.state.exhausted?.length ?? 0} exhausted deliveries
                  ·{" "}
                  {mode === "original"
                    ? "Pause after a worker completion to create a checkpoint."
                    : "Return to an original checkpoint to branch again."}
                </div>
                <Execution
                  key={shown.id + mode + rev}
                  r={shown.run}
                  w={shown.trace}
                  n={c.workers}
                  panel={panel}
                  open={open}
                  initial={seekAt}
                  scopeId={shown.id}
                  checkpoint={
                    mode === "original" && !busy ? checkpoint : undefined
                  }
                />
              </>
            )
          )}
        </>
      )}
    </main>
  );
}
