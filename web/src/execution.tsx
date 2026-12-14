import { memo, useState } from "react";
import {
  Boxes,
  Database,
  Layers,
  Wallet,
  Activity,
  ChevronRight,
  ArrowUpLeft,
  Timer,
  PanelRight,
  GitBranch,
} from "lucide-react";
import {
  actions,
  fmt,
  stamp,
  pid,
  snapshot,
  status,
  type Branch,
  type Trace,
  type Mode,
  type Span,
  type Run,
} from "./data";
import { usePlayer } from "./player";
const worker = (n: Span["worker"]) =>
  n === "provider" ? "Provider" : "Worker " + String(n + 1).padStart(2, "0");
const tone = (e: Span) =>
  e.action.startsWith("disconnect") || e.lost_ack
    ? "red"
    : e.action === "timeout"
      ? "amber"
      : e.worker === "provider"
        ? "blue"
        : e.action === "refund"
          ? "violet"
          : e.action === "noop"
            ? "gray"
            : "mint";
const lanes = (n: number): Span["worker"][] => [
  ...Array.from({ length: n }, (_, i) => i),
  "provider",
];
type GraphProps = {
  r: Run;
  n: number;
  t: number;
  selected: Span | undefined;
  pick: (e: Span) => void;
};
function Network({
  r,
  n,
  t,
  selected,
  pick,
  inspect,
}: GraphProps & { inspect: (v: string) => void }) {
  const s = snapshot(r, t),
    nodes = lanes(n),
    active = nodes.map((w) =>
      r.events.find((e) => e.worker === w && e.start <= t && e.end > t),
    );
  const size = Math.max(300, n * 68 + 28),
    y = size / 2;
  const at = (i: number) => y + (i - (n - 1) / 2) * 68;
  const gate = t < r.release;
  function link(
    x: number,
    a: number,
    z: number,
    b: number,
    e: Span | undefined,
    id: string,
  ) {
    const m = (x + z) / 2,
      d =
        "M" +
        x +
        " " +
        a +
        " C" +
        m +
        " " +
        a +
        " " +
        m +
        " " +
        b +
        " " +
        z +
        " " +
        b;
    return (
      <g key={id} className={e ? "mint" : "gray"}>
        <path
          d={d}
          fill="none"
          stroke={e ? "currentColor" : "var(--line2)"}
          opacity={e?.id === selected?.id ? 1 : 0.65}
          strokeWidth="1.6"
        />
        {e && (
          <path
            d={d}
            pathLength="100"
            stroke="currentColor"
            strokeWidth="5"
            fill="none"
            strokeLinecap="round"
            strokeDasharray="1 105"
            strokeDashoffset={(-99 * (t - e.start)) / (e.end - e.start)}
          />
        )}
      </g>
    );
  }
  function node(
    x: number,
    mid: number,
    width: number,
    title: string,
    sub: string,
    kind: string,
    icon: typeof Database,
    click: () => void,
    on = false,
  ) {
    const Icon = icon,
      h = kind === "worker" ? 48 : 88;
    return (
      <g
        key={title}
        transform={"translate(" + x + "," + (mid - h / 2) + ")"}
        className={"node " + kind + (on ? " chosen" : "")}
        role="button"
        tabIndex={0}
        onClick={click}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            click();
          }
        }}
      >
        <rect width={width} height={h} rx="8" />
        {kind === "worker" ? (
          <>
            <circle
              cx={16}
              cy={24}
              r="4"
              fill={sub === "Idle" ? "var(--faint)" : "var(--mint)"}
            />
            <text x={29} y="29">
              {title}{" "}
            </text>
            <text x={width - 13} textAnchor="end" y="29" className="sub">
              {sub}
            </text>
          </>
        ) : (
          <>
            <Icon x={14} y={14} width={21} height={21} />
            <text x={14} y={54}>
              {title}{" "}
            </text>
            <text x={14} y={74} className="sub">
              {sub}
            </text>
          </>
        )}
      </g>
    );
  }
  return (
    <div className="map">
      <div className="compact">
        <button onClick={() => inspect("Events")}>
          <Layers />
          Queue · {s.waiting} waiting
        </button>
        <div>
          {active.slice(0, n).map((e, i) => (
            <button
              key={i}
              className={e ? "mint" : ""}
              disabled={!r.events.some((v) => v.worker === i)}
              onClick={() =>
                pick(
                  e ??
                    r.events.findLast((v) => v.worker === i && v.end <= t) ??
                    r.events.find((v) => v.worker === i)!,
                )
              }
            >
              {worker(i)} · {e ? pid(e.pid) : "Idle"}
            </button>
          ))}
        </div>
        <button className="violet" onClick={() => inspect("Payments")}>
          <Database />
          Ledger · {gate ? "Lock held" : s.ledger.length + " recorded"}
        </button>
        <button className="blue" onClick={() => inspect("Payments")}>
          <Wallet />
          Provider · {s.paid.length} settled
        </button>
      </div>
      <svg
        viewBox={"0 0 920 " + size}
        style={{ minHeight: n > 5 ? size : undefined }}
        aria-label="Service topology"
      >
        {Array.from({ length: n }, (_, i) => [
          link(170, y, 304, at(i), active[i], "i" + i),
          link(478, at(i), 593, y, active[i], "o" + i),
        ])}
        {link(733, y, 788, y, active[n], "refund")}
        {node(
          26,
          y,
          144,
          "Queue",
          s.waiting + " waiting",
          "queue",
          Layers,
          () => inspect("Events"),
        )}
        {Array.from({ length: n }, (_, i) =>
          node(
            304,
            at(i),
            174,
            worker(i),
            active[i] ? pid(active[i]!.pid) : "Idle",
            "worker",
            Boxes,
            () => {
              const e =
                active[i] ??
                r.events.findLast((v) => v.worker === i && v.end <= t) ??
                r.events.find((v) => v.worker === i);
              if (e) pick(e);
            },
            selected?.worker === i,
          ),
        )}
        {node(
          593,
          y,
          140,
          "Ledger",
          gate ? "Lock held" : s.ledger.length + " recorded",
          gate ? "locked" : "ledger",
          Database,
          () => inspect("Payments"),
        )}
        {node(
          788,
          y,
          112,
          "Provider",
          s.paid.length + " settled",
          "provider",
          Wallet,
          () => inspect("Payments"),
        )}
      </svg>
    </div>
  );
}
const Tracks = memo(
  function Tracks({
    r,
    n,
    end,
    selected,
    pick,
  }: {
    r: Run;
    n: number;
    end: number;
    selected?: Span;
    pick: (e: Span) => void;
  }) {
    const pct = (v: number) => (v * 100) / end + "%";
    const path = r.pressure
      .map(
        ([x, y]) =>
          "H" +
          (x * 1000) / end +
          " V" +
          (30 - (y * 27) / Math.max(1, r.metrics.queue_peak)),
      )
      .join(" ");
    return (
      <div className="tracks">
        <div className="ticks">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} style={{ left: i * 20 + "%" }}>
              {fmt((i * end) / 5, 0)}
            </span>
          ))}
        </div>
        <div
          className="release"
          style={{ width: pct(Math.min(end, r.release)) }}
          title={"Lock released at " + stamp(r.release)}
        />
        {lanes(n).map((l) => (
          <div className="lane" key={l}>
            <span>{worker(l)}</span>
            {r.events
              .filter((e) => e.worker === l)
              .map((e) => (
                <button
                  key={e.id}
                  title={
                    "#" +
                    e.id +
                    " · " +
                    pid(e.pid) +
                    " · " +
                    actions[e.action] +
                    " · " +
                    stamp(e.end)
                  }
                  aria-label={
                    "Event " + e.id + " " + pid(e.pid) + " " + actions[e.action]
                  }
                  className={
                    "bar " + tone(e) + (e === selected ? " selected" : "")
                  }
                  tabIndex={-1}
                  style={{ left: pct(e.start), width: pct(e.end - e.start) }}
                  onClick={() => pick(e)}
                >
                  {(e.end - e.start) / end > 0.053 ? pid(e.pid) : ""}
                </button>
              ))}
          </div>
        ))}
        <div className="lane">
          <span>Queue</span>
          <svg
            width="100%"
            height="100%"
            viewBox="0 0 1000 30"
            preserveAspectRatio="none"
          >
            <path
              d={"M0 30 " + path + " H1000 V30"}
              fill="var(--blue)"
              fillOpacity=".18"
              stroke="var(--blue)"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </div>
      </div>
    );
  },
  (a, b) =>
    a.r === b.r && a.end === b.end && a.selected === b.selected && a.n === b.n,
);
export function Timeline({
  r,
  n,
  end,
  t,
  selected,
  pick,
  slider,
}: { end: number; slider: React.ReactNode } & GraphProps) {
  return (
    <div className="timeline">
      <Tracks {...{ r, n, end, selected, pick }} />
      <div className="needle" style={{ left: (100 * t) / end + "%" }} />
      {slider}
    </div>
  );
}

function Inspector({
  r,
  t,
  w,
  selected: e,
  pick,
  tab,
  set,
}: { w: Trace; tab: string; set: (v: string) => void } & GraphProps) {
  const s = snapshot(r, t),
    p = e && w.jobs.find((j) => j.id === e.pid),
    m = r.metrics;
  const state = (id: number) =>
    s.paid.some((a) => a[0] === id)
      ? "Settled"
      : s.ledger.find((a) => a[0] === id)?.[2] === "confirm"
        ? "Confirmed"
        : s.ledger.some((a) => a[0] === id)
          ? "Refund due"
          : w.jobs.find((j) => j.id === id)!.at > t
            ? "Scheduled"
            : "Pending";
  const [offset, O] = useState(0);
  const list = tab === "Payments" ? w.jobs : r.events;
  const start = Math.min(offset, Math.floor((list.length - 1) / 100) * 100);
  return (
    <aside>
      <div className="panelhead">
        <PanelRight />
        Inspector
        <span className="grow" />
        <code>{r.events.length} events</code>
      </div>
      <div className="tabs">
        {["Details", "Events", "Payments"].map((v) => (
          <button
            key={v}
            aria-pressed={v === tab}
            onClick={() => {
              O(0);
              set(v);
            }}
          >
            {v}
          </button>
        ))}
      </div>
      {tab === "Details" ? (
        <>
          {e && p ? (
            <>
              <section>
                <div className="eyebrow">
                  Selected event <code>#{e.id}</code>
                </div>
                <h2 className={tone(e)}>
                  <Activity />
                  {actions[e.action]}
                </h2>
                <dl>
                  <dt>Executor</dt>
                  <dd>{worker(e.worker)}</dd>
                  <dt>Started</dt>
                  <dd>{stamp(e.start)}</dd>
                  <dt>Completed</dt>
                  <dd>{stamp(e.end)}</dd>
                  <dt>Duration</dt>
                  <dd>{stamp(e.end - e.start)}</dd>
                  {e.attempt != null && (
                    <>
                      <dt>Attempt</dt>
                      <dd>{e.attempt + 1}</dd>
                    </>
                  )}
                  {e.next_due != null && (
                    <>
                      <dt>Retry due</dt>
                      <dd>{stamp(e.next_due)}</dd>
                    </>
                  )}
                  {e.lost_ack && (
                    <>
                      <dt>Acknowledgement</dt>
                      <dd className="red">Lost</dd>
                    </>
                  )}
                </dl>
                {e.parent != null ? (
                  <button
                    className="jump"
                    onClick={() => pick(r.events[e.parent!])}
                  >
                    <ArrowUpLeft />
                    Parent #{e.parent} · {actions[r.events[e.parent].action]}
                    <ChevronRight />
                  </button>
                ) : (
                  <p>
                    Root event ·{" "}
                    {e.delivery != null
                      ? "Delivery " + e.delivery
                      : "No linked parent"}
                  </p>
                )}
              </section>
              <section>
                <div className="eyebrow">
                  Payment at cursor <code>{pid(p.id)}</code>
                </div>
                <dl>
                  <dt>Reservation</dt>
                  <dd>Slot {p.slot}</dd>
                  <dt>Deposit</dt>
                  <dd>{p.cents} ¢</dd>
                  <dt>Disposition</dt>
                  <dd>{state(p.id)}</dd>
                </dl>
                <div className="chain">
                  {r.events
                    .filter((q) => q.pid === p.id)
                    .slice(0, 60)
                    .map((q) => (
                      <button
                        title={actions[q.action]}
                        className={tone(q)}
                        key={q.id}
                        aria-pressed={q === e}
                        onClick={() => pick(q)}
                      >
                        #{q.id}
                      </button>
                    ))}
                </div>
              </section>
            </>
          ) : (
            <section>
              Step forward or select an event to inspect its history.
            </section>
          )}
          <section>
            <div className="eyebrow">
              Final audit{" "}
              <span className={status(m) === "Passed" ? "mint" : "red"}>
                {status(m)}
              </span>
            </div>
            <dl>
              <dt>Reconciled</dt>
              <dd>
                {m.reconciled} / {w.jobs.length}
              </dd>
              <dt>Invariant violations</dt>
              <dd>{m.violations.length}</dd>
              <dt>p95 latency</dt>
              <dd>{stamp(m.p95)}</dd>
            </dl>
            {m.violations.map((v, i) => (
              <p className="red" key={i}>
                {v}
              </p>
            ))}
            {m.unresolved.length > 0 && (
              <p>Unresolved · {m.unresolved.map(pid).join(", ")}</p>
            )}
          </section>
        </>
      ) : (
        <>
          {list.length > 100 && (
            <div className="tabs">
              <button disabled={!start} onClick={() => O(start - 100)}>
                Previous
              </button>
              <button
                disabled={start + 100 >= list.length}
                onClick={() => O(start + 100)}
              >
                Next
              </button>
            </div>
          )}
          {tab === "Events"
            ? r.events.slice(start, start + 100).map((q) => (
                <button
                  key={q.id}
                  className="row"
                  aria-pressed={e === q}
                  onClick={() => pick(q)}
                >
                  <code>#{q.id}</code>
                  <span>
                    {pid(q.pid)}
                    <small className={tone(q)}>{actions[q.action]}</small>
                  </span>
                  <code>{stamp(q.end)}</code>
                </button>
              ))
            : w.jobs.slice(start, start + 100).map((j) => {
                const end = r.events.findLast((q) => q.pid === j.id);
                return (
                  <button
                    key={j.id}
                    className="row"
                    title="Jump to last payment event"
                    disabled={!end}
                    onClick={() => end && pick(end)}
                  >
                    <code>{pid(j.id)}</code>
                    <span>
                      {state(j.id)}
                      <small>Slot {j.slot}</small>
                    </span>
                    <code>{j.cents} ¢</code>
                  </button>
                );
              })}
        </>
      )}
    </aside>
  );
}
export function Execution({
  b,
  w,
  mode,
  panel,
  open,
}: {
  b: Branch;
  w: Trace;
  mode: Mode;
  panel: boolean;
  open: () => void;
}) {
  const r = b.executions[mode],
    n = b.workers,
    end = r.metrics.elapsed;
  const [tab, set] = useState("Details"),
    [index, J] = useState<number | null>(null);
  const initial =
    r.events.find(
      (e) => e.parent != null && e.end >= end * 0.57 && e.end < end * 0.8,
    )?.end ?? end * 0.6;
  function move(d: number) {
    const i =
      d > 0
        ? (selected?.id ?? -1) + 1
        : selected && selected.end < time
          ? selected.id
          : (selected?.id ?? 0) - 1;
    J(i >= 0 && i < r.events.length ? i : null);
    return r.events[i]?.end ?? (d < 0 ? 0 : end);
  }
  const { time, transport, slider, seek, playing } = usePlayer(
    end,
    initial,
    move,
  );
  const selected =
    !playing && index != null && r.events[index].end === time
      ? r.events[index]
      : r.events.findLast((e) => e.end <= time);
  function pick(e: Span) {
    open();
    J(e.id);
    seek(e.end);
    set("Details");
  }
  const props = { r, n, t: time, selected, pick };
  const s = snapshot(r, time);
  return (
    <div className={"workspace" + (panel ? "" : " wide")}>
      <div className="canvas">
        <div className="panelhead">
          <GitBranch />
          Service topology
          <span className="grow" />
          <span
            className="hint"
            title="Dots show progress through recorded spans, not network transit times."
          >
            Span progress
          </span>
          <span className={time < r.release ? "amber" : "mint"}>
            ● {time < r.release ? "Lock held" : "Lock released"}
          </span>
        </div>
        <Network
          {...props}
          inspect={(v) => {
            open();
            set(v);
          }}
        />
        <div className="strip">
          {[
            ["Waiting", s.waiting],
            ["Confirmed", s.count],
            ["Refund due", s.owed],
            ["Settled", s.paid.length],
          ].map(([k, v]) => (
            <span key={k}>
              {k} <b>{v}</b>
            </span>
          ))}
        </div>
        <div className="panelhead timehead">
          <Timer />
          Timeline
          <span className="grow" />
          {transport}
        </div>
        <div className="plot">
          <Timeline {...props} end={end} slider={slider} />
        </div>
        <div className="legend">
          {[
            "Confirmed",
            "Refund",
            "Provider",
            "Timeout",
            "Fault / lost ACK",
            "No change",
          ].map((v, i) => (
            <span key={v}>
              <i
                className={
                  ["mint", "violet", "blue", "amber", "red", "gray"][i]
                }
              />
              {v}
            </span>
          ))}
          <span className="grow" />
          <span>ms · 1× = 20 ms/s</span>
        </div>
      </div>
      {panel && <Inspector {...props} w={w} tab={tab} set={set} />}
    </div>
  );
}
