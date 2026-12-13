import { Session, useViewState } from "./ui";
import { useMemo } from "react";
import {
  GitFork,
  ArrowRight,
  ChartNoAxesCombined,
  Scale,
  FlaskConical,
} from "lucide-react";
import {
  differences,
  type Run,
  snapshot,
  actions,
  tag,
  label,
  stamp,
  mean,
  fmt,
  reasons,
  modes,
  keys,
  pid,
  status,
  type Experiment,
  type Branch,
  type Mode,
  type Trace,
  type Rule,
  type Span,
} from "./data";
import { Timeline } from "./execution";
import { nearest, usePlayer } from "./player";
const explain = {
  bounded: "Short fixed retries, then deferred retry",
  backoff: "Exponential retry delay, then deferred retry",
  jitter: "Seeded random delay within exponential bounds",
  durable: "Fixed retry delay",
  aware: "Delay informed by the configured outage",
};
const warning =
  "Recovery-aware uses the configured outage in this controlled experiment. Production recovery is unvalidated.";
export function Compare({
  b,
  same,
  mode,
  w,
  choose,
}: {
  b: Branch;
  same: Branch[];
  mode: Mode;
  w: Trace;
  choose: (id: string) => void;
}) {
  const [other, O] = useViewState<string | undefined>(
    "alternative",
    same.find((q) => q.workers === b.workers && q.policy !== b.policy)?.id,
  );
  const alt =
    same.find((q) => q.id === other && q !== b) ?? same.find((q) => q !== b);
  if (!alt) return <section>No matched alternative for this workload.</section>;
  function select(a: Branch, left: boolean) {
    if (left) {
      if (alt === a) O(b.id);
      choose(a.id);
    } else {
      if (b === a) choose(alt!.id);
      O(a.id);
    }
  }
  return (
    <div className="compare">
      <details className="tree">
        <summary>Matched branches · {same.length} choices</summary>
        <h2>
          <GitFork />
          Matched workload
        </h2>
        <p>
          Seed {w.seed} · {w.jobs.length} payments
        </p>
        <code>t = 0 · {b.checkpoint.slice(0, 10)}</code>
        <div className="branches">
          {same.map((q) => (
            <button
              key={q.id}
              aria-pressed={q === b || q === alt}
              onClick={() => select(q, false)}
            >
              <span>{label(q)}</span>
              <b className={q === b ? "mint" : "violet"}>
                {q === b ? "A" : q === alt ? "B" : ""}
              </b>
            </button>
          ))}
        </div>
        <p>
          Choose a branch for B. Each replay starts from the same initial
          checkpoint. Use Design to branch a synthetic run.
        </p>
      </details>
      <div className="pair">
        <div className="duo">
          {[b, alt].map((q, i) => (
            <section key={i}>
              <label>
                <b className={i ? "alternative" : "baseline"}>
                  {i ? "B" : "A"}
                </b>
                <select
                  aria-label={i ? "Alternative" : "Baseline"}
                  value={q.id}
                  onChange={(e) =>
                    select(
                      same.find((v) => v.id === e.target.value)!,
                      i === 0,
                    )
                  }
                >
                  {same.map((v) => (
                    <option key={v.id} value={v.id}>
                      {label(v)}
                    </option>
                  ))}
                </select>
              </label>
              <p>{explain[q.policy]}</p>
            </section>
          ))}
        </div>
        <Session key={b.id + alt.id} owner={b.executions[mode]} scope={alt.id}>
          <Comparison
            key={b.id + alt.id}
            a={b.executions[mode]}
            z={alt.executions[mode]}
            workers={[b.workers, alt.workers]}
          />
        </Session>
        {[alt, b].some((v) => v.policy === "aware") && (
          <div className="note">{warning}</div>
        )}
      </div>
    </div>
  );
}
export function Comparison({
  a,
  z,
  workers,
  start = 0,
  at,
}: {
  a: Run;
  z: Run;
  workers: number[];
  start?: number;
  at?: number;
}) {
  const end = Math.max(a.metrics.elapsed, z.metrics.elapsed);
  const {
    time: timing,
    behavior,
    unmatched,
  } = useMemo(() => differences(a, z), [a, z]);
  const times = useMemo(
    () => [...a.events, ...z.events].map((e) => e.end).sort((l, r) => l - r),
    [a, z],
  );
  const { time, slider, transport, seek } = usePlayer(
    end,
    at ?? timing?.at ?? 0,
    (d): number => nearest(times, time, d, end),
  );
  const [focus, focusOn] = useViewState("focus", "both");
  const [expanded, expand] = useViewState("stack", false);
  const metrics = [a.metrics, z.metrics];
  const affected = Array.from(
    new Set([
      ...Object.keys(a.metrics.winners),
      ...Object.keys(z.metrics.winners),
    ]),
  ).filter((s) => a.metrics.winners[s] !== z.metrics.winners[s]);
  const retry = (e?: Span) =>
    e?.next_due == null ? "No retry" : pid(e.pid) + " due " + stamp(e.next_due);
  const detail = (r: typeof a) => r.events.filter((e) => e.next_due != null);
  const [left, right] = [detail(a), detail(z)];
  const show = (value: number | undefined) =>
    value == null ? "∅" : pid(value);
  return (
    <>
      <div className="impact">
        <strong>Final outcomes</strong>
        <span>
          {metrics[1].reconciled - metrics[0].reconciled === 0
            ? "Same number reconciled"
            : Math.abs(metrics[1].reconciled - metrics[0].reconciled) +
              (metrics[1].reconciled > metrics[0].reconciled
                ? " more"
                : " fewer") +
              " reconciled in B"}{" "}
          ·{" "}
          {affected.length
            ? affected.length +
              " changed slot " +
              (affected.length === 1 ? "winner" : "winners")
            : "Same slot winners"}
        </span>
      </div>
      <div className="outcomes">
        {metrics.map((m, i) => (
          <div key={i}>
            <b className={i ? "violet" : "mint"}>
              {i ? "B" : "A"} · {status(m)}
            </b>
            <span>
              {m.reconciled} reconciled · {m.unresolved.length} unresolved{" "}
              {m.unresolved.map(pid).join(", ")}
            </span>
            <span>
              {m.confirmed} confirmed · {m.settled} settled
            </span>
            <span>
              {m.unresolved.length
                ? "Incomplete recovery"
                : [a, z][i].release === 0
                  ? "No outage"
                  : m.elapsed < [a, z][i].release
                    ? "Finished before release"
                    : stamp(m.recovery) + " recovery"}{" "}
              · {fmt(m.amplification, 2)}× attempts · {fmt(100 * m.utilization)}
              % busy
              {at != null && (
                <span>
                  {" "}
                  · {m.busy} busy / {m.capacity_ms ?? m.elapsed * workers[i]}{" "}
                  worker-ms · peak queue {m.queue_peak}
                </span>
              )}
            </span>
          </div>
        ))}
      </div>
      <div className="synced">
        <span>
          <GitFork />
          Synchronized replay
        </span>
        <select
          aria-label="Visible timelines"
          value={focus}
          onChange={(e) => focusOn(e.target.value)}
        >
          <option value="both">Both timelines</option>
          <option value="0">Focus A</option>
          <option value="1">Focus B</option>
        </select>
        <button
          disabled={focus !== "both"}
          className="stackControl"
          aria-pressed={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? "Side by side" : "Stack lanes"}
        </button>
        {transport}
      </div>
      <div className="decisionActions">
        <button
          className="difference"
          disabled={!timing}
          onClick={() => timing && seek(timing.at)}
        >
          <GitFork />
          <span>
            <strong>First timing difference</strong>
            <small>
              {timing
                ? timing.key +
                  " · " +
                  timing.field +
                  " " +
                  fmt(timing.l, 3) +
                  " / " +
                  fmt(timing.r, 3) +
                  " ms"
                : "Matched times agree"}
            </small>
          </span>
          <ArrowRight />
        </button>
        <button
          className="behavior"
          disabled={!behavior}
          onClick={() => behavior && seek(behavior.at)}
        >
          <GitFork />
          <span>
            <strong>First behaviour change</strong>
            <small>
              {behavior
                ? stamp(behavior.at) +
                  " · " +
                  behavior.key +
                  " · " +
                  behavior.l +
                  " → " +
                  behavior.r
                : "No differing outcomes or retry decisions"}
            </small>
          </span>
          <ArrowRight />
        </button>
      </div>
      <div
        className={
          "duo plots" + (expanded || focus !== "both" ? " stacked" : "")
        }
      >
        {[a, z].map((r, i) => {
          if (focus !== "both" && focus !== String(i)) return null;
          const s = snapshot(r, time);
          return (
            <div key={i}>
              <label className="pickCompare">
                <b>{i ? "B" : "A"}</b>
                <select
                  aria-label={i ? "Inspect B event" : "Inspect A event"}
                  value=""
                  onChange={(ev) => seek(r.events[+ev.target.value].end)}
                >
                  <option value="" disabled>
                    Jump to completion
                  </option>
                  {r.events.map((e) => (
                    <option key={e.id} value={e.id}>
                      #{e.id} · {pid(e.pid)} · {actions[e.action]} ·{" "}
                      {stamp(e.end)}
                    </option>
                  ))}
                </select>
              </label>
              <Timeline
                r={r}
                n={workers[i]}
                start={start}
                end={end}
                t={time}
                selected={r.events.findLast((e) => e.end <= time)}
                pick={(e) => seek(e.end)}
                slider={slider}
              />
              <p data-testid="cursor">
                {stamp(time)} · {s.waiting} waiting · {s.count} confirmed ·{" "}
                {s.paid.length} settled
              </p>
            </div>
          );
        })}
      </div>
      <section className="scroll">
        <h3>Recovery and allocation</h3>
        <p>
          Retries scheduled A / B · {left.length} / {right.length}. First retry
          · {retry(left[0])} / {retry(right[0])}.{" "}
          {affected.length
            ? "Winners A → B · " +
              affected
                .map(
                  (s) =>
                    "Slot " +
                    s +
                    " " +
                    show(a.metrics.winners[s]) +
                    " → " +
                    show(z.metrics.winners[s]),
                )
                .join(", ")
            : "Both runs have the same slot winners."}
        </p>
        <p>
          Aligned by payment, delivery, attempt and repeat number. Settlement
          uses payment ID. {unmatched} unmatched events.{" "}
          {a.clock === "wall_ms"
            ? "Independent scheduling can change order and prevent alignment. Timing alone cannot explain a winner."
            : "Virtual retry decisions include their relative delay."}
        </p>
        <details className="metricsTable">
          <summary>Detailed metrics and deltas</summary>
          <table aria-label="Final metrics and differences">
            <thead>
              <tr>
                <th>Final outcome</th>
                <th>A · Baseline</th>
                <th>B · Alternative</th>
                <th>Δ B − A</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  "p95",
                  "throughput",
                  "recovery",
                  "attempts",
                  "amplification",
                  "utilization",
                  "confirmed",
                  "settled",
                  "reconciled",
                ] as const
              ).map((key, i) => {
                const [l, r] = metrics.map((m, j) =>
                    key === "recovery" &&
                    ([a, z][j].release === 0 || m.elapsed < [a, z][j].release)
                      ? null
                      : m[key],
                  ),
                  mul = i === 5 ? 100 : 1,
                  d = [3, 6, 7, 8].includes(i) ? 0 : 2;
                return (
                  <tr key={key}>
                    <td>
                      {
                        [
                          "p95 latency · ms",
                          "Throughput · /s",
                          "Elapsed after release · ms",
                          "Attempts",
                          "Amplification · ×",
                          "Utilization · %",
                          "Confirmed",
                          "Refunds settled",
                          "Reconciled",
                        ][i]
                      }
                    </td>
                    {[l, r, l === null || r === null ? null : r - l].map(
                      (v, k) => (
                        <td key={k}>
                          {k === 2 && v != null && v > 0 ? "+" : ""}
                          {fmt(v === null ? null : v * mul, d)}
                          {v != null && i === 5 && k === 2 ? " pp" : ""}
                        </td>
                      ),
                    )}
                  </tr>
                );
              })}
              <tr>
                <td>Correctness & progress</td>
                {metrics.map((m, i) => (
                  <td
                    key={i}
                    className={status(m) === "Passed" ? "mint" : "red"}
                  >
                    {status(m)}
                  </td>
                ))}
                <td>—</td>
              </tr>
            </tbody>
          </table>
          <p>
            Lock release A / B · {stamp(a.release)} / {stamp(z.release)}.
          </p>
        </details>
      </section>
    </>
  );
}
const rank = (names: string[], id: string) =>
  names.includes(id) ? "#" + (names.indexOf(id) + 1) : "—";
export function Validation({ x, rule }: { x: Experiment; rule: Rule }) {
  const d = x.summary[rule].decision,
    bs = x.branches.filter(
      (b) => x.checkpoints[b.checkpoint].workload.rule === rule,
    ),
    cs = x.comparisons.filter((c) => c.rule === rule);
  const [variant, V] = useViewState<Mode>("sensitivity", "model"),
    [sel, S] = useViewState("policy", d.rankings.model[0] ?? tag(bs[0]));
  const order = [...new Set([...d.rankings[variant], ...bs.map(tag)])];
  const rows = order.map((id) => {
    const batch = bs.filter((b) => tag(b) === id);
    const average = (k: Mode) =>
      mean(batch.flatMap((b) => b.executions[k].metrics.p95 ?? []));
    return { id, sim: average(variant), obs: average("observed"), batch };
  });
  const max = (key: "sim" | "obs") =>
    Math.max(1, ...rows.map((v) => v[key] ?? 0));
  const errors = cs.flatMap((c) => c.error_pct ?? []);
  const slots = bs.reduce(
    (n, b) =>
      n +
      new Set(x.checkpoints[b.checkpoint].workload.jobs.map((j) => j.slot))
        .size,
    0,
  );
  const batch = rows.find((r) => r.id === sel)!.batch;
  const checks = batch.flatMap((q) => keys.map((k) => q.executions[k].metrics));
  const candidate = d.rankings.model[0];
  const observed = d.rankings.observed[0];
  const pool = bs.flatMap((b) => keys.map((k) => b.executions[k].metrics));
  const unsafe = pool.filter((m) => m.violations.length).length;
  const incomplete = pool.filter(
    (m) => m.unresolved.length || m.p95 === null,
  ).length;
  const failures = (candidate ? d.reasons[candidate] : [])
    .map((r) =>
      r === "not first in all rankings"
        ? "Ranking changes across conditions"
        : r === "p95 error"
          ? "Missing or >20% p95 error"
          : r.startsWith("uncertain advantage")
            ? "Uncertain advantage"
            : r,
    )
    .filter((v, i, all) => all.indexOf(v) === i);
  const intervals = Object.entries(d.differences).filter(
    ([name]) => sel === candidate || name === sel,
  );
  return (
    <div className="validation">
      <div className="panelhead">
        <Scale />
        Model credibility
        <span className="grow" />
        <span className={d.recommendation ? "mint" : "amber"}>
          {d.recommendation
            ? "Supported in sample · " + d.recommendation
            : "Recommendation withheld"}
        </span>
      </div>
      <div className="verdict">
        <h2>
          {d.recommendation
            ? "Evidence supports " + d.recommendation + " in this sample"
            : "Why the model cannot recommend a policy"}
        </h2>
        <p>
          {!candidate
            ? "No policy met the conditions for ranking."
            : d.recommendation
              ? "The result applies only to the tested conditions."
              : failures.join(" · ") || "Insufficient independent evidence."}
        </p>
        <details>
          <summary>What would support a recommendation?</summary>
          <p>
            A candidate must pass safety and progress checks, stay within
            resource and recovery budgets, lead across sensitivity runs, keep
            paired p95 errors at or below 20% and show a clear observed
            advantage. Inspect each policy for its paired intervals and failed
            checks.
          </p>
        </details>
      </div>
      <div className="credibility">
        <div>
          <small>Nominal model · virtual</small>
          <strong className="violet">
            {candidate ?? "No eligible policy"}
          </strong>
          <span>
            {candidate
              ? "#1 → " + rank(d.rankings.observed, candidate) + " observed"
              : ""}
          </span>
        </div>
        <div>
          <small>PostgreSQL · wall clock</small>
          <strong className="mint">{observed ?? "No eligible policy"}</strong>
          <span>
            {observed ? rank(d.rankings.model, observed) + " model → #1" : ""}
          </span>
        </div>
        <div>
          <b>
            Safety · {unsafe ? unsafe + " failing runs" : "Passed"}　 Progress ·{" "}
            {incomplete ? incomplete + " incomplete" : "Passed"}
          </b>
          <p>
            {candidate && observed
              ? candidate === observed
                ? "The two leaders agree."
                : "The model and independent study rank different policies first."
              : "Rank evidence is incomplete."}
          </p>
        </div>
      </div>
      <div className="summary">
        {[
          ["Mean absolute p95 error", fmt(mean(errors), 2) + "%"],
          [
            "Slot disagreements",
            cs.reduce((n, c) => n + c.slots.length, 0) + " / " + slots,
          ],
          [
            "Pair inversions",
            (d.pair_inversions ?? "—") + " / " + d.comparable_pairs,
          ],
          ["Matched runs", bs.length],
        ].map(([s, v]) => (
          <div key={s}>
            <small>{s}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <div className="validationGrid">
        <div>
          <section>
            <h2>
              <ChartNoAxesCombined />
              Policy rankings
              <select
                aria-label="Sensitivity"
                value={variant}
                onChange={(e) => V(e.target.value as Mode)}
              >
                <option value="model">Nominal model</option>
                <option value="late_release">Lock release +40 ms</option>
                <option value="slow_service">Service +5 ms</option>
              </select>
            </h2>
            <p>
              Fewer slot differences do not establish latency accuracy. Mean p95
              per policy · Separate scales for virtual time and observed wall
              time. Summary above uses the nominal model ({errors.length}{" "}
              defined errors).
            </p>
            <div
              className="scroll"
              tabIndex={0}
              role="region"
              aria-label="Policy ranking table"
            >
              <table
                className="ranking"
                aria-label="Policy ranks in virtual and wall time"
              >
                <thead>
                  <tr>
                    <th>Policy · workers</th>
                    <th>Virtual ms</th>
                    <th>Wall ms</th>
                    <th>Rank change</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ id, sim, obs }) => (
                    <tr
                      key={id}
                      onClick={() => S(id)}
                      className={sel === id ? "current" : ""}
                    >
                      <td>
                        <button aria-pressed={sel === id}>{id}</button>
                      </td>
                      {[sim, obs].map((v, i) => (
                        <td key={i}>
                          <div className="measure">
                            <i
                              className={i ? "mint" : "violet"}
                              style={{
                                width:
                                  (100 * (v ?? 0)) / max(i ? "obs" : "sim") +
                                  "%",
                              }}
                            />
                            {fmt(v)}
                          </div>
                        </td>
                      ))}
                      <td>
                        {rank(d.rankings[variant], id)} →{" "}
                        {rank(d.rankings.observed, id)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Only eligible runs receive ranks. Safety violations or incomplete
              reconciliation disqualify a policy. Ties use busy time and policy
              label.
            </p>
          </section>
          <div className="note">{warning}</div>
        </div>
        <aside aria-label="Policy evidence">
          <section>
            <h2>
              <FlaskConical />
              {sel}
            </h2>
            <strong className={d.recommendation === sel ? "mint" : "amber"}>
              {reasons[d.statuses[sel]]}
            </strong>
            <ul>
              {d.reasons[sel].map((v, i) => (
                <li key={i}>
                  {v === "p95 error"
                    ? "p95 error missing or above 20% on a paired run"
                    : v.replaceAll("_", " ")}
                </li>
              ))}
            </ul>
            <dl>
              {keys.map((k) => (
                <div className="contents" key={k}>
                  <dt>{modes[k]}</dt>
                  <dd>{rank(d.rankings[k], sel)}</dd>
                </div>
              ))}
              <dt>Unsafe runs</dt>
              <dd>
                {checks.filter((m) => m.violations.length).length} /{" "}
                {checks.length}
              </dd>
              <dt>Incomplete runs</dt>
              <dd>
                {checks.filter((m) => m.unresolved.length).length} /{" "}
                {checks.length}
              </dd>
            </dl>
          </section>
          <section>
            <h3>Observed advantage · wall ms</h3>
            <p>
              Nominal leader {candidate ?? "—"} minus alternative. A paired
              bootstrap 95% interval must lie below zero to support an
              advantage.
            </p>
            {intervals.length ? (
              <dl>
                {intervals.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt>{k}</dt>
                    <dd className={v.hi >= 0 ? "amber" : ""}>
                      [{fmt(v.lo)}, {fmt(v.hi)}]
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>No paired interval available.</p>
            )}
          </section>
          <section>
            <details>
              <summary>Slot differences · nominal → observed</summary>
              {batch.map((q) => {
                const a = q.executions.model.metrics.winners,
                  z = q.executions.observed.metrics.winners,
                  c = cs.find((v) => v.id === q.id)!;
                return (
                  <p key={q.id}>
                    Seed {x.checkpoints[q.checkpoint].workload.seed} ·{" "}
                    {c.slots
                      .map(
                        (i) =>
                          "S" +
                          i +
                          " " +
                          (a[i] == null ? "∅" : pid(a[i])) +
                          " → " +
                          (z[i] == null ? "∅" : pid(z[i])),
                      )
                      .join(", ") || "Matched"}
                  </p>
                );
              })}
            </details>
          </section>
        </aside>
      </div>
    </div>
  );
}
