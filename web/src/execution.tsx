import { useViewState } from "./ui";
import { memo, useState, useRef, useLayoutEffect, useMemo } from "react";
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
  type StockEvent,
  type StockRun,
  orderName,
  workerStatus,
  fmt,
  stamp,
  pid,
  snapshot,
  status,
  type Trace,
  type Span,
  type Run,
} from "./data";
import { usePlayer } from "./player";
const stockTone = (e: StockEvent) =>
  (
    ({
      receipt: "blue",
      reserved: "violet",
      expired: "amber",
      cancelled: "gray",
      partial: "blue",
      shortage: "red",
      stale: "gray",
    }) as Record<string, string>
  )[e.action] ?? "mint";
const worker = (n: Span["worker"] | "stock") =>
  n === "stock"
    ? "Stock"
    : n === "provider"
      ? "Provider"
      : "Worker " + String(n + 1).padStart(2, "0");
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
  zoom?: number;
  filter?: number;
  marks?: number[];
  start?: number;
  scope?: string;
  r: Run;
  n: number;
  t: number;
  selected: Span | undefined;
  pick: (e: Span) => void;
};
function Network({
  start = 0,
  scope,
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
  const statusAt = (i: number) => workerStatus(r, t, i);
  const gate = t >= start && t < r.release;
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
    const caption = kind === "worker" ? title.replace("Worker ", "W") : title;
    const Icon = icon,
      h = kind === "worker" ? 48 : 88;
    return (
      <g
        key={title}
        transform={"translate(" + x + "," + (mid - h / 2) + ")"}
        className={"node " + kind + (on ? " chosen" : "")}
        role="button"
        aria-label={
          caption + " · " + sub + (kind === "worker" ? " · " + title : "")
        }
        aria-pressed={on}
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
              fill={
                sub === "Idle" || sub === "Offline" || sub === "Retired"
                  ? "var(--faint)"
                  : "var(--mint)"
              }
            />
            <text x={29} y="29">
              {caption}{" "}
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
    <div
      className={n > 5 ? "map many" : "map"}
      style={{ "--worker-height": size * 0.8 + "px" } as React.CSSProperties}
      role="group"
      aria-label="Services"
    >
      <div className="compact">
        <button onClick={() => inspect("Queue")}>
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
              {worker(i)} · {e ? statusAt(i) + " " + pid(e.pid) : statusAt(i)}
            </button>
          ))}
        </div>
        <button className="violet" onClick={() => inspect("Merchant")}>
          <Database />
          Ledger · {gate ? "Lock held" : s.ledger.length + " recorded"}
        </button>
        <button className="blue" onClick={() => inspect("Provider")}>
          <Wallet />
          Provider · {s.paid.length} settled
        </button>
      </div>
      <svg
        viewBox={"0 0 920 " + size}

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
          () => inspect("Queue"),
          scope === "Queue",
        )}
        {Array.from({ length: n }, (_, i) =>
          node(
            304,
            at(i),
            174,
            worker(i),
            active[i]
              ? statusAt(i) === "Draining"
                ? "Draining"
                : "Active " + pid(active[i]!.pid)
              : statusAt(i),
            "worker",
            Boxes,
            () => {
              const e =
                active[i] ??
                r.events.findLast((v) => v.worker === i && v.end <= t) ??
                r.events.find((v) => v.worker === i);
              if (e) pick(e);
            },
            scope === "Details" && selected?.worker === i,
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
          () => inspect("Merchant"),
          scope === "Merchant",
        )}
        {node(
          788,
          y,
          112,
          "Provider",
          s.paid.length + " settled",
          "provider",
          Wallet,
          () => inspect("Provider"),
          scope === "Provider",
        )}
      </svg>
    </div>
  );
}
const Tracks = memo(
  function Tracks({
    zoom = 1,
    filter = -1,
    marks = [],
    start = 0,
    r,
    n,
    end,
    selected,
    pick,
  }: {
    zoom?: number;
    filter?: number;
    marks?: number[];
    start?: number;
    r: Run | StockRun;
    n: number;
    end: number;
    selected?: Span | StockEvent;
    pick: (i: number) => void;
  }) {
    const [expanded, expand] = useState<Span["worker"] | "stock" | null>(null);
    const release = "release" in r ? r.release : 0;
    const rows: (Span["worker"] | "stock")[] = lanes(n);
    if ("domain" in r) rows[n] = "stock";
    const label = (e: Span | StockEvent) =>
      "order" in e ? orderName(e.order) : pid(e.pid);
    const text = (e: Span | StockEvent) =>
      "order" in e ? e.action : actions[e.action];
    const lanesByWorker = useMemo(() => {
      const grouped = new Map<
        Span["worker"] | "stock",
        (Span | StockEvent)[][]
      >();
      const compact = r.events.length > 240 && zoom === 1 && filter < 0;
      const bin = (v: number) => Math.floor((v * 20) / end);
      for (const e of r.events) {
        if (filter >= 0 && ("order" in e ? e.order : e.pid) !== filter)
          continue;
        let groups = grouped.get(e.worker);
        if (!groups) {
          groups = [];
          grouped.set(e.worker, groups);
        }
        const last = groups.at(-1);
        if (compact && last && bin(last[0].start) === bin(e.start))
          last.push(e);
        else groups.push([e]);
      }
      return grouped;
    }, [r, end, zoom, filter]);
    const ticks = Math.ceil(5 * zoom);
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
          {Array.from({ length: ticks + 1 }, (_, i) => (
            <span key={i} style={{ left: (i * 100) / ticks + "%" }}>
              {fmt(
                (i * end) / ticks,
                end / ticks < 1 ? 2 : end / ticks < 10 ? 1 : 0,
              )}
            </span>
          ))}
        </div>
        <div
          className="release"
          style={{
            display: release <= start ? "none" : undefined,
            left: pct(start),
            width: pct(Math.min(end, release) - start),
          }}
          title={"Lock released at " + stamp(release)}
        />
        {rows.map((l) => (
          <div className={"lane" + (l === expanded ? " expanded" : "")} key={l}>
            <span>
              <button
                className="expand"
                aria-label={"Expand " + worker(l)}
                aria-pressed={l === expanded}
                onClick={() => expand(l === expanded ? null : l)}
              >
                {worker(l)} {l === expanded ? "−" : "+"}
              </button>
            </span>
            {lanesByWorker.get(l)?.map((group) => {
              const e = group[0];
              if (group.length > 1) {
                const tail = group[group.length - 1];
                const focused = selected && group.includes(selected);
                const description =
                  group.length +
                  " events · " +
                  stamp(e.start) +
                  " to " +
                  stamp(tail.end) +
                  " · inspect #" +
                  e.id +
                  (focused && selected ? " · selected #" + selected.id : "");
                return (
                  <button
                    className={
                      "bar cluster" +
                      (focused ? " selected" : "") +
                      (group.some((v) => marks.includes(v.id)) ? " marked" : "")
                    }
                    key={e.id}
                    aria-label={description}
                    title={description}
                    tabIndex={-1}
                    style={{
                      left: pct(e.start),
                      width: pct(tail.end - e.start),
                    }}
                    onClick={() => pick(e.id)}
                  >
                    <span>×{group.length}</span>
                  </button>
                );
              }
              return (
                <button
                  key={e.id}
                  title={
                    "#" +
                    e.id +
                    " · " +
                    label(e) +
                    " · " +
                    text(e) +
                    " · " +
                    stamp(e.end)
                  }
                  aria-label={"Event " + e.id + " " + label(e) + " " + text(e)}
                  className={
                    "bar " +
                    ("order" in e ? stockTone(e) : tone(e)) +
                    (e === selected
                      ? " selected"
                      : selected && label(e) === label(selected)
                        ? " related"
                        : "") +
                    (marks.includes(e.id) ? " marked" : "")
                  }
                  tabIndex={-1}
                  style={{
                    left: pct(e.start),
                    width: e.start === e.end ? "3px" : pct(e.end - e.start),
                  }}
                  onClick={() => pick(e.id)}
                >
                  <span>{label(e)}</span>
                </button>
              );
            })}{" "}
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
    a.zoom === b.zoom &&
    a.filter === b.filter &&
    a.marks === b.marks &&
    a.r === b.r &&
    a.end === b.end &&
    a.selected === b.selected &&
    a.n === b.n,
);
export function Timeline<T extends Span | StockEvent>({
  zoom = 1,
  filter,
  marks,
  start,
  r,
  n,
  end,
  t,
  selected,
  pick,
  slider,
}: { end: number; slider: React.ReactNode } & Omit<
  GraphProps,
  "r" | "selected" | "pick"
> & {
    r: (Run | StockRun) & { events: T[] };
    selected: T | undefined;
    pick: (e: T) => void;
  }) {
  return (
    <div
      className="timeline"
      style={
        {
          width: zoom > 1 ? "calc(" + zoom * 100 + "% - 138px)" : undefined,
          "--grid": 100 / (5 * zoom) + "%",
        } as React.CSSProperties
      }
    >
      <Tracks
        {...{
          r,
          n,
          end,
          selected,
          pick: (i: number) => pick(r.events[i] as T),
          zoom,
          filter,
          marks,
          start,
        }}
      />
      <div className="needle" style={{ left: (100 * t) / end + "%" }} />
      {slider}
    </div>
  );
}

function Inspector({
  filter = -1,
  r,
  t,
  w,
  selected: e,
  pick,
  tab,
  set,
  large,
  resize,
}: {
  large: boolean;
  resize: (v: boolean) => void;
  w: Trace;
  tab: string;
  set: (v: string) => void;
} & GraphProps) {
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
  const events = useMemo(
    () => r.events.filter((q) => filter < 0 || q.pid === filter),
    [r, filter],
  );
  const jobs = w.jobs.filter((j) => filter < 0 || j.id === filter);
  const list = tab === "Payments" ? jobs : events;
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (tab !== "Events" && tab !== "Payments") return;
    const i =
      tab === "Events"
        ? events.findIndex((q) => q === e)
        : jobs.findIndex((q) => q.id === e?.pid);
    O(i < 0 ? 0 : Math.floor(i / 100) * 100);
  }, [e, tab, filter]);
  useLayoutEffect(() => {
    const area = scroll.current,
      item = area?.querySelector<HTMLElement>(".row[aria-pressed=true]");
    if (!item || !area) return;
    const y =
      item.getBoundingClientRect().top -
      area.getBoundingClientRect().top +
      area.scrollTop;
    if (
      y < area.scrollTop ||
      y + item.offsetHeight > area.scrollTop + area.clientHeight
    )
      area.scrollTop = y - area.clientHeight / 2 + item.offsetHeight / 2;
  }, [e, tab, offset, filter]);
  const component = ["Queue", "Merchant", "Provider"].includes(tab);
  const waiting = r.events.filter(
    (q) =>
      q.worker !== "provider" &&
      q.start > t &&
      Math.min(
        q.start,
        Math.max(q.due ?? 0, q.parent == null ? 0 : r.events[q.parent].end),
      ) <= t,
  );

  const start = Math.min(offset, Math.floor((list.length - 1) / 100) * 100);
  return (
    <aside aria-label="Execution inspector" id="inspector" tabIndex={-1}>
      <div className="panelhead">
        <PanelRight />
        Inspector
        <span className="grow" />
        <code>{r.events.length} events</code>
        <button
          className="resize"
          onClick={() => resize(!large)}
          aria-pressed={large}
          aria-label="Wide inspector"
          title="Use wide inspector"
        >
          Wide
        </button>
        <a href="#timeline" className="jumpLink">
          Timeline ↑
        </a>
      </div>
      <div className="tabs" role="group" aria-label="Inspection view">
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
      <div
        className="inspectorContent"
        ref={scroll}
        tabIndex={0}
        role="region"
        aria-label={tab + " inspection"}
      >
        {component ? (
          <section>
            <h3>
              {tab} · {stamp(t)}
            </h3>
            {tab === "Queue" ? (
              <>
                {waiting.map((q) => (
                  <button className="row" key={q.id} onClick={() => pick(q)}>
                    {pid(q.pid)} · Delivery {q.delivery} · Starts{" "}
                    {stamp(q.start)}
                  </button>
                ))}
                {!waiting.length && <p>No waiting deliveries at this time.</p>}
              </>
            ) : (
              <>
                {(tab === "Merchant" ? s.ledger : s.paid).map((row) => {
                  const q = r.events.find(
                    (v) =>
                      v.pid === row[0] &&
                      (tab === "Provider"
                        ? v.worker === "provider"
                        : v.worker !== "provider" &&
                          (v.intended === "confirm" ||
                            v.intended === "refund" ||
                            v.action === "confirm" ||
                            v.action === "refund") &&
                          v.action !== "disconnect_before"),
                  );
                  return (
                    <button
                      key={row[0]}
                      className="row"
                      disabled={!q}
                      onClick={() => q && pick(q)}
                    >
                      {pid(row[0])} · {row.length === 5 ? row[2] : "settled"} ·{" "}
                      {stamp(row.length === 5 ? row[4] : row[2])}
                    </button>
                  );
                })}
                {!(tab === "Merchant" ? s.ledger : s.paid).length && (
                  <p>No writes at this time.</p>
                )}
              </>
            )}
            <p>Select a row to inspect the corresponding completion.</p>
          </section>
        ) : tab === "Details" ? (
          <>
            {e && p ? (
              <>
                <section>
                  <div className="eyebrow">
                    Selected event <code>#{e.id}</code>
                  </div>
                  <h2 className={e.lost_ack ? "amber" : tone(e)}>
                    <Activity />
                    {actions[e.action]}
                    {e.lost_ack ? " · ACK lost" : ""}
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
                    At {stamp(t)} <code>{pid(p.id)}</code>
                  </div>
                  <dl>
                    <dt>Arrival</dt>
                    <dd>{stamp(p.at)}</dd>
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
                          title={actions[q.action] + " · " + stamp(q.end)}
                          className={tone(q)}
                          key={q.id}
                          aria-pressed={q === e}
                          onClick={() => pick(q)}
                        >
                          #{q.id} {actions[q.action]}
                        </button>
                      ))}
                  </div>
                </section>
              </>
            ) : (
              <section>
                <h3>Inspect an execution</h3>
                <p>
                  Press Play or use the arrow keys to step through events.
                  Select a payment to follow its retries and disposition.
                </p>
                <p>Choose Guide on the timeline for a short investigation.</p>
              </section>
            )}
            <section className="finalAudit">
              <details open={t >= m.elapsed || status(m) !== "Passed"}>
                <summary>
                  Final audit · {stamp(m.elapsed)}{" "}
                  <span className={status(m) === "Passed" ? "mint" : "red"}>
                    {status(m)}
                  </span>
                </summary>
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
              </details>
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
              ? events.slice(start, start + 100).map((q) => (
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
              : jobs.slice(start, start + 100).map((j) => {
                  const end = r.events.findLast((q) => q.pid === j.id);
                  return (
                    <button
                      key={j.id}
                      className="row"
                      title="Jump to last payment event"
                      aria-pressed={j.id === e?.pid}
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
      </div>
    </aside>
  );
}
function PlaybackTools({
  r,
  w,
  selected,
  t,
  seek,
  pick,
  zoom,
  Z,
  filter,
  F,
  marks,
  M,
  plot,
  guide,
  guideStep,
  finished,
  after = 0,
  checkpoint,
  playing,
}: {
  r: Run;
  w: Trace;
  selected?: Span;
  t: number;
  seek: (t: number) => void;
  pick: (e: Span) => void;
  zoom: number;
  Z: (z: number) => void;
  filter: number;
  F: (n: number) => void;
  marks: number[];
  M: (m: number[]) => void;
  plot: React.RefObject<HTMLDivElement | null>;
  guide: () => void;
  guideStep: number;
  finished: boolean;
  after?: number;
  checkpoint?: (at: number) => void;
  playing: boolean;
}) {
  const step = (amount: number) =>
    plot.current?.scrollBy({ left: amount * plot.current.clientWidth * 0.55 });
  const last = r.events.findLast((e) => e.worker !== "provider");
  const bound =
    last && t <= last.end
      ? r.events.findLast(
          (e) => e.worker !== "provider" && e.end <= t && e.end > after,
        )
      : undefined;
  const focus = () => {
    if (!selected) return;
    Z(
      Math.min(
        128,
        Math.max(
          1,
          r.metrics.elapsed /
            Math.max(0.001, selected.end - selected.start) /
            4,
        ),
      ),
    );
    pick(selected);
  };
  return (
    <div className="playtools" role="group" aria-label="Timeline tools">
      <div className="zoom">
        <button
          title="Zoom out"
          aria-label="Zoom out"
          disabled={zoom <= 1}
          onClick={() => Z(Math.max(1, zoom / 2))}
        >
          −
        </button>
        <button
          title="Fit execution"
          aria-label="Fit execution"
          onClick={() => Z(1)}
        >
          {zoom === 1 ? "Fit" : fmt(zoom, 1) + "×"}
        </button>
        <button
          title="Zoom in"
          aria-label="Zoom in"
          disabled={zoom >= 128}
          onClick={() => Z(Math.min(128, zoom * 2))}
        >
          +
        </button>
        <button disabled={!selected} onClick={focus} title="Fit selected event">
          Focus
        </button>
        {zoom > 1 && (
          <>
            <button aria-label="Pan left" onClick={() => step(-1)}>
              ←
            </button>
            <button aria-label="Pan right" onClick={() => step(1)}>
              →
            </button>
          </>
        )}
      </div>
      <select
        aria-label="Filter payment"
        value={filter}
        onChange={(e) => F(+e.target.value)}
      >
        <option value={-1}>All payments</option>
        {w.jobs.map((j) => (
          <option key={j.id} value={j.id}>
            {pid(j.id)}
          </option>
        ))}
      </select>
      <select
        aria-label="Select event"
        value={selected?.id ?? -1}
        onChange={(e) => pick(r.events[+e.target.value])}
      >
        <option disabled value={-1}>
          Select event
        </option>
        {r.events
          .filter((v) => filter < 0 || v.pid === filter)
          .map((v) => (
            <option value={v.id} key={v.id}>
              #{v.id} · {pid(v.pid)} · {actions[v.action]} · {stamp(v.end)}
            </option>
          ))}
      </select>
      <button
        aria-label="Bookmark event"
        disabled={!selected}
        aria-pressed={!!selected && marks.includes(selected.id)}
        title="Toggle bookmark"
        onClick={() => {
          if (selected)
            M(
              marks.includes(selected.id)
                ? marks.filter((v) => v !== selected.id)
                : [...marks, selected.id],
            );
        }}
      >
        {" "}
        {selected && marks.includes(selected.id) ? "★" : "☆"}
      </button>
      {marks.length > 0 && (
        <select
          aria-label="Bookmarks"
          value=""
          onChange={(e) => pick(r.events[+e.target.value])}
        >
          <option value="" disabled>
            Saved ({marks.length})
          </option>
          {marks.map((id) => (
            <option key={id} value={id}>
              #{id} · {pid(r.events[id].pid)}
            </option>
          ))}
        </select>
      )}
      <span className="grow" />
      {checkpoint && (
        <button
          className="solid"
          title="Freeze after the latest completed worker batch"
          disabled={!bound || playing}
          onClick={() => {
            if (bound) {
              seek(bound.end);
              checkpoint(bound.end);
            }
          }}
        >
          Checkpoint{bound ? " · " + stamp(bound.end) : ""}
        </button>
      )}
      <button onClick={guide}>
        {finished ? "Finish" : guideStep ? "Next clue" : "Guide"}
      </button>
    </div>
  );
}
export function Execution({
  r,
  n,
  w,
  panel,
  open,
  initial = 0,
  after = 0,
  checkpoint,
  scopeId,
}: {
  r: Run;
  n: number;
  w: Trace;
  panel: boolean;
  open: () => void;
  initial?: number;
  after?: number;
  checkpoint?: (t: number) => void;
  scopeId: string;
}) {
  const [large, resize] = useViewState("large", false);
  const [compact, collapse] = useViewState("collapsed", false);
  const end = r.metrics.elapsed;
  const [tab, set] = useViewState("tab", "Details"),
    [index, J] = useViewState<number | null>("event", null);
  const [filter, F] = useViewState("payment", -1),
    [zoom, Z] = useViewState("zoom", 1),
    [guideStep, G] = useViewState("clue", 0);
  const plot = useRef<HTMLDivElement>(null);
  const markKey = "counterturn:bookmarks:" + scopeId;
  const [marks, save] = useState<number[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(markKey) ?? "[]");
      return raw.filter((v: number) => Number.isInteger(v) && r.events[v]);
    } catch {
      return [];
    }
  });
  function M(ids: number[]) {
    save(ids);
    try {
      localStorage.setItem(markKey, JSON.stringify(ids));
    } catch {
      /* Retain in memory. */
    }
  }
  const events = useMemo(
    () => (filter < 0 ? r.events : r.events.filter((q) => q.pid === filter)),
    [r, filter],
  );
  function move(d: number): number {
    const pos = selected ? events.indexOf(selected) : -1;
    const q =
      events[d > 0 ? pos + 1 : selected && selected.end < time ? pos : pos - 1];
    J(q?.id ?? null);
    return q?.end ?? (d < 0 ? 0 : end);
  }
  const { time, transport, slider, seek, playing } = usePlayer(
    end,
    initial,
    move,
  );
  const selected: Span | undefined =
    !playing &&
    index != null &&
    events.includes(r.events[index]) &&
    r.events[index].end === time
      ? r.events[index]
      : events.findLast((e) => e.end <= time);
  function pick(e: Span) {
    open();
    F((v) => (v === -1 || v === e.pid ? v : -1));
    J(e.id);
    seek(e.end);
    set("Details");
  }
  function filterTo(v: number) {
    F(v);
    set("Events");
    open();
    if (v >= 0) {
      const first = r.events.find((e) => e.pid === v);
      if (first) {
        seek(first.end);
        J(first.id);
      }
    }
  }
  const intro = [
    [
      r.events[0],
      "Follow the first worker completion. The inspector describes this event and the payment at the cursor.",
    ],
    [
      r.events.find((e) => e.action === "timeout"),
      "A worker timed out. Check the retry due time, then follow this delivery in the event chain.",
    ],
    [
      r.events.find((e) => e.lost_ack),
      "The worker lost an acknowledgement. Inspect the recorded disposition before inferring a second write.",
    ],
    [
      r.events.find((e) => e.worker === "provider" && e.parent != null),
      "The provider settled a refund. Select Parent to inspect the merchant disposition.",
    ],
  ] as const;
  const clues = intro.filter((q) => q[0]);
  function guide() {
    const clue = clues[guideStep];
    if (clue) {
      pick(clue[0]!);
      G(guideStep + 1);
    } else G(0);
  }
  const start = w.failure_start ?? 0;
  const props = {
    r,
    n,
    t: time,
    selected,
    pick,
    filter,
    marks,
    zoom,
    start,
    scope: tab,
  };
  const capacity = r.capacity?.findLast((row) => row[0] <= time);
  const s = snapshot(r, time);
  useLayoutEffect(() => {
    const host = plot.current,
      track = host?.querySelector<HTMLElement>(".timeline");
    if (!host || !track) return;
    const cursor = track.offsetLeft + (track.clientWidth * time) / end;
    if (zoom === 1) host.scrollLeft = 0;
    else if (
      !playing ||
      cursor < host.scrollLeft + 65 ||
      cursor > host.scrollLeft + host.clientWidth - 50
    )
      host.scrollLeft = cursor - host.clientWidth * 0.6;
    const lane =
      host.querySelector<HTMLElement>(".bar.selected")?.parentElement;
    if (
      lane &&
      lane.offsetTop + track.offsetTop + lane.clientHeight >
        host.scrollTop + host.clientHeight
    )
      host.scrollTop = lane.offsetTop - host.clientHeight / 2;
    else if (lane && lane.offsetTop < host.scrollTop)
      host.scrollTop = Math.max(0, lane.offsetTop - 34);
  }, [selected, zoom, time, playing]);
  return (
    <div
      className={
        "workspace" +
        (panel ? (large ? " large" : "") : " wide") +
        (compact ? " collapsed" : "")
      }
    >
      <div className="canvas">
        <div className="panelhead">
          <GitBranch />
          <button
            className="topologyToggle"
            aria-expanded={!compact}
            onClick={() => collapse(!compact)}
          >
            Service topology{" "}
            <span aria-hidden="true">{compact ? "＋" : "−"}</span>
          </button>
          <span className="grow" />
          <span
            className="hint"
            title="Dots show progress through recorded spans, not network transit times."
          >
            Span progress
          </span>
          <span
            className={time >= start && time < r.release ? "amber" : "mint"}
          >
            ●{" "}
            {r.release === 0
              ? "No outage"
              : time < start
                ? "Before outage"
                : time < r.release
                  ? "Lock held"
                  : "Lock released"}
          </span>
        </div>
        {!compact && (
          <Network
            {...props}
            inspect={(v) => {
              open();
              set(v);
            }}
          />
        )}
        <div className="strip" role="group" aria-label="Current payment state">
          <strong>Now · {stamp(time)}</strong>
          {capacity && (
            <span>
              Workers{" "}
              <b>
                {capacity[2]} effective · {capacity[1]} target
                {capacity[2] > capacity[1]
                  ? " · " + (capacity[2] - capacity[1]) + " draining"
                  : ""}
              </b>
            </span>
          )}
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
        <div className="panelhead timehead" id="timeline" tabIndex={-1}>
          <Timer />
          Timeline{" "}
          {panel && (
            <a className="jumpLink" href="#inspector">
              Inspector ↓
            </a>
          )}
          <span className="grow" />
          {transport}
        </div>
        <PlaybackTools
          {...{
            r,
            w,
            selected,
            t: time,
            seek,
            pick,
            zoom,
            Z,
            filter,
            F: filterTo,
            marks,
            M,
            plot,
            guide,
            guideStep,
            finished: guideStep === clues.length,
            after,
            checkpoint,
            playing,
          }}
        />
        {r.events.length > 240 && zoom === 1 && filter < 0 && (
          <div className="clusterHint">
            Grouped by start time · Zoom in for individual bars.
            {selected && (
              <label>
                Exact event
                <select
                  aria-label="Event in selected group"
                  value={selected.id}
                  onChange={(e) => pick(r.events[+e.target.value])}
                >
                  {r.events
                    .filter(
                      (q) =>
                        q.worker === selected.worker &&
                        Math.floor((q.start * 20) / end) ===
                          Math.floor((selected.start * 20) / end),
                    )
                    .map((q) => (
                      <option key={q.id} value={q.id}>
                        #{q.id} · {pid(q.pid)} · {stamp(q.end)}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>
        )}
        {guideStep > 0 && (
          <div className="guide">
            {guideStep} / {clues.length} · {clues[guideStep - 1][1]}
            <button onClick={() => G(0)}>Close</button>
          </div>
        )}
        <div
          ref={plot}
          className="plot"
          role="region"
          aria-label="Timeline lanes"
          tabIndex={0}
        >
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
      {panel && (
        <Inspector
          large={large}
          resize={resize}
          {...props}
          w={w}
          tab={tab}
          set={set}
        />
      )}
    </div>
  );
}
