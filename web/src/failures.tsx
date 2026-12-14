import { Session, useViewState } from "./ui";
import { useEffect, useState } from "react";
import { AlertTriangle, GitFork, ArrowUpLeft } from "lucide-react";
import { pid, stamp } from "./data";
import { usePlayer } from "./player";
type RecordEvent = {
  i: number;
  t: number;
  pid: number;
  kind: string;
  attempt: number;
  parent: number | null;
  effect?: string;
  seen?: boolean;
  taken?: boolean;
  lost_ack?: boolean;
};
type Artifact = {
  events: RecordEvent[];
  ledger: [number, number, string][];
  metrics: { missing: number[]; violations: [string, number][] };
  policy: { retries: number; workers: number; backoff: number };
};
type Pair = {
  before: Artifact;
  after: Artifact;
  fork: number;
  trace: { jobs: { id: number; slot: number }[]; outage: number[] };
};
type Cases = { double: Pair; retry: Pair; original: Pair; target: number };
function describe(e: RecordEvent) {
  if (e.kind === "read")
    return (
      "Read · " +
      (e.seen ? "already recorded" : e.taken ? "slot taken" : "slot open")
    );
  if (e.kind === "commit")
    return "Write · " + e.effect + (e.lost_ack ? " · ACK lost" : "");
  return (
    (
      {
        deliver: "Delivery",
        duplicate: "Duplicate",
        timeout: "Write timed out",
        exhausted: "Budget exhausted",
        retry: "Retry " + e.attempt,
      } as Record<string, string>
    )[e.kind] ?? e.kind
  );
}
export function Failures() {
  const [all, A] = useState<Cases>(),
    [key, K] = useViewState<"double" | "retry" | "original">("case", "double"),
    [error, E] = useState(false);
  useEffect(() => {
    fetch("/api/cases")
      .then((r) => r.json())
      .then(A)
      .catch(() => E(true));
  }, []);
  return (
    <main>
      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Failure witness">
          {(["double", "retry", "original"] as const).map((k, i) => (
            <button key={k} aria-pressed={key === k} onClick={() => K(k)}>
              {["Double booking", "Retry exhaustion", "Full retry workload"][i]}
            </button>
          ))}
        </div>
        <span className="grow" />
        <span className="hint">Stage 1 · Engine replay · Virtual time</span>
      </div>
      {all ? (
        <Session key={key} owner={Failures} scope={key}>
          <CaseView
            key={key}
            pair={all[key]}
            retry={key !== "double"}
            target={all.target}
          />
        </Session>
      ) : (
        <section role="status">
          {error ? "Case data unavailable." : "Loading witnesses…"}
        </section>
      )}
    </main>
  );
}
function CaseView({
  pair,
  retry,
  target,
}: {
  pair: Pair;
  retry: boolean;
  target: number;
}) {
  const { before, after, trace } = pair;
  const filter = (e: RecordEvent) => !retry || e.pid === target;
  const sched = before.events.filter(filter),
    fixed = after.events.filter(filter),
    failure = sched.at(-1)!;
  const [right, H] = useViewState<number | null>("right", null);
  const [focused, F] = useViewState<number | null>("left", failure.i);
  const end = Math.max(failure.t, fixed.at(-1)!.t);
  function step(d: number) {
    H(null);
    const j =
      focused != null && before.events[focused].t === time
        ? sched.findIndex((e) => e.i === focused)
        : sched.findLastIndex((e) => e.t <= time);
    const next = sched[time > failure.t && d < 0 ? sched.length - 1 : j + d];
    F(next?.i ?? null);
    return next?.t ?? (d > 0 ? end : 0);
  }
  const { time, seek, slider, transport, playing } = usePlayer(
    end,
    failure.t,
    step,
  );
  const current =
    !playing && focused != null && before.events[focused].t === time
      ? before.events[focused]
      : sched.findLast((e) => e.t <= time);
  const slot = trace.jobs.find((j) => j.id === failure.pid)!.slot;
  const first = retry ? "Progress failure" : "Slot conflict";
  const outcome = (a: Artifact) =>
    a.ledger
      .filter(([p]) => !retry || p === target)
      .map(([p, , v]) => pid(p) + " " + v)
      .join(" · ") || "No disposition";
  const rightCurrent =
    !playing && right != null && after.events[right].t === time
      ? after.events[right]
      : fixed.findLast((e) => e.t <= time);
  function pick(e: RecordEvent) {
    H(null);
    F(e.i);
    seek(e.t);
  }
  return (
    <div className="cases">
      <div className="caseintro">
        <section>
          <div className="eyebrow">First failed check · {stamp(failure.t)}</div>
          <h2 className="red">
            <AlertTriangle />
            {first} · Slot {slot}
          </h2>
          <p>
            {retry ? (
              <>
                {pid(target)}{" "}
                {trace.jobs.length > 1 ? "and its duplicate use" : "uses"} all
                retries during the outage [{trace.outage[0]}, {trace.outage[1]})
                ms. The payment ends without a disposition. This is a progress
                failure. The safety audit finds{" "}
                {before.metrics.violations.length} violations. Spacing retries
                moves this write beyond recovery. A longer outage could exhaust
                both schedules.
              </>
            ) : (
              <>
                Both payments read an open slot. {pid(sched.at(-2)!.pid)}{" "}
                commits first. {pid(failure.pid)} uses its stale read and also
                confirms. The atomic guard checks ownership at commit and
                records a refund instead.
              </>
            )}
          </p>
        </section>
        <section>
          <h3>
            <GitFork />
            Checkpoint at {pair.fork} ms
          </h3>
          <p>
            Seed 0 · {trace.jobs.length}{" "}
            {trace.jobs.length === 1 ? "payment" : "payments"} ·{" "}
            {before.policy.workers} workers
          </p>
          <p>
            {retry
              ? "Focused on " +
                pid(target) +
                (trace.jobs.length > 1
                  ? " and its duplicate. Other payments also contend for workers."
                  : " with duplicate delivery removed. One delivery suffices.")
              : "Two-payment reduction. Both reads precede the in-flight fork. Removing either payment eliminates the conflict."}
          </p>
        </section>
      </div>
      <div className="synced">
        {transport}
        {slider}
      </div>
      <div className="duo">
        {[sched, fixed].map((es, i) => {
          const a = i ? after : before,
            verdict = a.metrics.violations.length || a.metrics.missing.length;
          return (
            <section key={i}>
              <h2 className={verdict ? "red" : "mint"}>
                {retry
                  ? "Backoff · " + a.policy.backoff + " ms"
                  : i
                    ? "Guarded commit"
                    : "Stale read"}
              </h2>
              <Sequence
                events={es}
                retry={retry}
                current={i ? rightCurrent : current}
                pair={pair}
                time={time}
                end={end}
                artifact={a}
                select={(e) => (i ? (F(null), H(e.i), seek(e.t)) : pick(e))}
              />
              <p>Final · {outcome(a)}</p>
              {es.map((e) => {
                const hit = i
                  ? !playing && right != null && after.events[right].t === time
                    ? right === e.i
                    : e === es.findLast((v) => v.t <= time)
                  : current === e;
                return (
                  <div
                    className={
                      "event" +
                      (hit ? " current" : "") +
                      (e.t > time || (!i && current && e.i > current.i)
                        ? " future"
                        : "")
                    }
                    key={e.i}
                  >
                    <button
                      onClick={() =>
                        i ? (F(null), H(e.i), seek(e.t)) : pick(e)
                      }
                    >
                      <code>#{e.i}</code>
                      <code>{e.t} ms</code>
                      <b>{pid(e.pid)}</b>
                      <span
                        className={
                          e.kind === "timeout" ||
                          e.kind === "exhausted" ||
                          (!i && e === failure)
                            ? "red"
                            : e.kind === "commit"
                              ? "mint"
                              : ""
                        }
                      >
                        {describe(e)}
                      </span>
                    </button>
                    {e.parent !== null && (
                      <button
                        title="Jump to parent"
                        aria-label={"Cause " + e.parent}
                        onClick={() => {
                          if (i) {
                            F(null);
                            H(e.parent);
                            seek(a.events[e.parent!].t);
                          } else pick(a.events[e.parent!]);
                        }}
                      >
                        <ArrowUpLeft />#{e.parent}
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Sequence({
  events,
  retry,
  current,
  pair,
  time,
  end,
  artifact,
  select,
}: {
  events: RecordEvent[];
  retry: boolean;
  current?: RecordEvent;
  pair: Pair;
  time: number;
  end: number;
  artifact: Artifact;
  select: (e: RecordEvent) => void;
}) {
  const ids = [...new Set(events.map((e) => e.pid))];
  const past = events.filter((e) => e.i <= (current?.i ?? -1));
  const writes = past.filter((e) => e.kind === "commit" && e.effect !== "noop");
  const conflict = writes.filter((e) => e.effect === "confirm").length > 1;
  const attempts = past.filter((e) => e.kind === "retry");
  const [lo, hi] = pair.trace.outage;
  const pct = (n: number) => (100 * n) / end + "%";
  const row = (id: number) =>
    events.filter(
      (e) => e.pid === id && ["commit", "timeout", "read"].includes(e.kind),
    );
  const duplicates = events.some((e) => e.kind === "duplicate");
  return (
    <div className="sequence">
      <div className="seqHead">
        <code>
          {retry
            ? "Outage " + lo + "–" + hi + " ms"
            : "Shared checkpoint " + pair.fork + " ms"}
        </code>
        <strong className={conflict ? "red" : "mint"}>
          {conflict
            ? "Exclusivity failed at " + writes[1].t + " ms"
            : retry
              ? "Retries used " +
                attempts.length +
                " / " +
                artifact.policy.retries * (duplicates ? 2 : 1)
              : "Exclusive so far"}
        </strong>
      </div>
      <div className="seqPlot">
        {retry ? (
          <i
            className="window"
            style={{ left: pct(lo), width: pct(hi - lo) }}
          />
        ) : (
          <i className="forkline" style={{ left: pct(pair.fork) }} />
        )}
        <i className="playline" style={{ left: pct(time) }} />
        {ids.map((id) => (
          <div
            className="seqLane"
            key={id}
            style={{ height: duplicates ? 76 : 47 }}
          >
            <b>{pid(id)}</b>
            {row(id).map((e, j, list) => {
              const parent = events.find((q) => q.i === e.parent);
              const same = list.filter((v) => v.t === e.t && v.i < e.i).length;
              return (
                <span key={e.i}>
                  {parent && e.kind !== "read" && (
                    <i
                      style={{
                        left: pct(parent.t),
                        width: pct(e.t - parent.t),
                        top: same ? 52 : 21,
                      }}
                    />
                  )}
                  <button
                    title={"#" + e.i + " · " + describe(e) + " · " + stamp(e.t)}
                    aria-label={
                      pid(e.pid) +
                      " · " +
                      describe(e) +
                      " · event " +
                      e.i +
                      " at " +
                      e.t +
                      " ms"
                    }
                    aria-pressed={e === current}
                    className={
                      (e.kind === "timeout" || (e === writes[1] && conflict)
                        ? "red"
                        : e.kind === "read"
                          ? "blue"
                          : "mint") + (past.includes(e) ? "" : " ahead")
                    }
                    onClick={() => select(e)}
                    style={{ left: pct(e.t), top: same ? 37 : 6 }}
                  >
                    {e.kind === "read"
                      ? "R"
                      : e.kind === "timeout"
                        ? "×"
                        : e.effect === "refund"
                          ? "↩"
                          : "W"}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <small>
        R read · W write · {retry ? "× timeout" : "↩ refund"} · {stamp(time)}
      </small>
      <div className="ledgerNow">
        Ledger now ·{" "}
        {writes.map((e) => pid(e.pid) + " " + e.effect).join(" / ") ||
          (current === events.at(-1)
            ? "Missing disposition"
            : "No disposition yet")}
      </div>
    </div>
  );
}
