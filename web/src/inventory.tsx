import { useViewState } from "./ui";
import { Boxes, GitFork, Timer } from "lucide-react";
import {
  type StockRun,
  type StockTrace,
  type StockEvent,
  orderName,
  stamp,
  workerStatus,
} from "./data";
import { Timeline } from "./execution";
import { nearest, usePlayer } from "./player";

export function stockSummary(r: StockRun) {
  const m = r.metrics;
  return (
    (m.violations.length
      ? "Violation"
      : m.pending.length
        ? "Pending"
        : "Drained") +
    " · " +
    m.fulfilled +
    " full · " +
    m.partial +
    " partial · " +
    m.units +
    "/" +
    m.requested +
    " units"
  );
}
function stockAt(r: StockRun, w: StockTrace, t: number) {
  const last = r.events.findLast((e) => e.end <= t);
  const free = last?.free ?? w.initial,
    shipped = last?.shipped ?? [0, 0, 0];
  const received = w.initial.map(
    (n, i) => n + (w.arrival <= t ? w.receipt[i] : 0),
  );
  return {
    free,
    shipped,
    received,
    held: received.map((n, i) => n - free[i] - shipped[i]),
  };
}
const items = ["A", "B", "C"];
const vector = (v: number[]) =>
  v
    .map((n, i) => items[i] + " × " + n)
    .filter((_, i) => v[i])
    .join(" · ") || "None";
function Ledger({ r, w, t }: { r: StockRun; w: StockTrace; t: number }) {
  const { free, held, shipped, received } = stockAt(r, w, t);
  const states: string[] = w.orders.map(() => "scheduled");
  for (const e of r.events) {
    if (e.end > t) break;
    if (e.order >= 0) states[e.order] = e.status;
  }
  const count = (...names: string[]) =>
    states.filter((s) => names.includes(s)).length;

  return (
    <div className="stockLedger">
      <div className="panelhead">
        <Boxes />
        Inventory · {stamp(t)}
        <span className="grow" />
        <span className="hint">
          {w.arrival > t ? "Receipt due " : "Received "}
          {stamp(w.arrival)}
        </span>
      </div>
      <div className="stockRows">
        {items.map((sku, i) => (
          <div key={sku}>
            <strong>SKU {sku}</strong>
            <div className="quantity" aria-hidden="true">
              {[free, held, shipped].map((values, k) => (
                <i
                  key={k}
                  style={{ width: (values[i] * 100) / received[i] + "%" }}
                />
              ))}
            </div>
            <span>
              <b>{free[i]}</b> available · {held[i]} held · {shipped[i]} shipped
            </span>
          </div>
        ))}
      </div>
      <div className="outcomeLine flowCounts">
        <b>Orders</b>
        <span>{count("scheduled")} scheduled</span>
        <span>{count("reserved")} held</span>
        <span>{count("fulfilled", "partial")} shipped</span>
        <span>{count("expired", "cancelled")} released</span>
        <span>{count("shortage")} short</span>
      </div>
      <div className="strip">
        {Array.from({ length: r.metrics.peak_workers }, (_, i) => (
          <span key={i}>
            W{i + 1} <b>{workerStatus(r, t, i)}</b>
          </span>
        ))}
      </div>
    </div>
  );
}
function eventText(e: StockEvent) {
  return (
    "#" +
    e.id +
    " · " +
    orderName(e.order) +
    " · " +
    e.action +
    " · " +
    stamp(e.end)
  );
}
export function StockViewer({
  r,
  w,
  base,
  initial,
  after = 0,
  checkpoint,
  panel = true,
}: {
  r: StockRun;
  w: StockTrace;
  base?: StockRun;
  initial: number;
  after?: number;
  checkpoint?: (t: number) => void;
  panel?: boolean;
}) {
  const runs = base ? [base, r] : [r];
  const end = Math.max(...runs.map((v) => v.metrics.elapsed));
  const times = runs
    .flatMap((v) => v.events.map((e) => e.end))
    .sort((a, b) => a - b);
  const { time, slider, transport, seek, playing } = usePlayer(
    end,
    initial,
    (d): number => nearest(times, time, d, end),
  );
  const [focus, setFocus] = useViewState("focus", "both");
  const [event, setEvent] = useViewState<number | null>("orderEvent", null);
  const [left, setLeft] = useViewState<number | null>("leftEvent", null);
  const current = event == null ? undefined : r.events[event];
  const selected =
    current?.end === time ? current : r.events.findLast((e) => e.end <= time);
  const order =
    selected && selected.order >= 0 ? w.orders[selected.order] : undefined;
  const last = r.events.findLast((e) => e.worker !== "stock");
  const cut =
    last && time <= last.end
      ? r.events.findLast(
          (e) => e.worker !== "stock" && e.end <= time && e.end > after,
        )
      : undefined;
  function pick(e: StockEvent) {
    setEvent(e.id);
    seek(e.end);
  }
  function plot(run: StockRun, i: number) {
    const letter = i === 0 ? "A" : "B";
    const choose =
      base && i === 0
        ? (e: StockEvent) => {
            setLeft(e.id);
            seek(e.end);
          }
        : pick;
    const prior = left == null ? undefined : run.events[left];
    const active =
      base && i === 0
        ? prior?.end === time
          ? prior
          : run.events.findLast((e) => e.end <= time)
        : selected;
    const m = run.metrics;
    return (
      <div key={i} className="stockPlot">
        <Ledger r={run} w={w} t={time} />
        <div className="playtools">
          <label>
            {base ? letter : "Event"}{" "}
            <select
              aria-label={
                base ? "Inspect " + letter + " event" : "Select event"
              }
              value={active?.id ?? ""}
              onChange={(e) => choose(run.events[+e.target.value])}
            >
              <option value="" disabled>
                Choose event
              </option>
              {run.events.map((e) => (
                <option value={e.id} key={e.id}>
                  {eventText(e)}
                </option>
              ))}
            </select>
          </label>
          {!base && checkpoint && (
            <button
              disabled={!cut || playing}
              onClick={() => {
                if (cut) {
                  pick(cut);
                  checkpoint(cut.end);
                }
              }}
            >
              <GitFork />
              Checkpoint{cut ? " · " + stamp(cut.end) : ""}
            </button>
          )}
        </div>
        <div className="stockTimeline">
          <Timeline<StockEvent>
            r={run}
            n={m.peak_workers}
            end={end}
            t={time}
            slider={slider}
            selected={active}
            pick={choose}
          />
        </div>
        <div className="legend">
          <span>Stock events · arrivals, releases and receipts</span>
          <span>Workers · shipment or stale attempt</span>
        </div>
        {base && (
          <p data-testid="cursor">
            {stamp(time)} · {active ? eventText(active) : "Waiting"}
          </p>
        )}
      </div>
    );
  }
  const header = (
    <div className="synced">
      <span>
        <Timer />
        {base ? "Synchronized replay" : "Fulfilment timeline"}
      </span>
      {base && (
        <select
          aria-label="Visible timelines"
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
        >
          <option value="both">Both timelines</option>
          <option value="0">Focus A</option>
          <option value="1">Focus B</option>
        </select>
      )}
      {transport}
    </div>
  );
  if (base) {
    const changed = r.state.orders
      .map((o, i) =>
        o.status !== base.state.orders[i].status ||
        o.units.join() != base.state.orders[i].units.join()
          ? i
          : -1,
      )
      .filter((i) => i >= 0);
    return (
      <>
        <div className="outcomes">
          {runs.map((run, i) => (
            <div key={i}>
              <b className={i ? "violet" : "mint"}>
                {i ? "B" : "A"} · {stockSummary(run)}
              </b>
              <span>
                {run.metrics.expired} expired · {run.metrics.cancelled}{" "}
                cancelled · {run.metrics.shortage} shortages
              </span>
              <span>
                {run.metrics.p95 == null
                  ? "No shipments"
                  : stamp(run.metrics.p95) + " shipped p95"}{" "}
                · {run.metrics.capacity_ms} worker-ms · {run.metrics.empty_ms}{" "}
                empty SKU-ms
              </span>
            </div>
          ))}
        </div>
        {header}
        <div className={"duo plots" + (focus === "both" ? "" : " stacked")}>
          {runs.map((run, i) =>
            focus === "both" || focus === String(i) ? plot(run, i) : null,
          )}
        </div>
        <section className="impact">
          <strong>{changed.length} changed order outcomes</strong>
          {changed.map((i) => (
            <button
              key={i}
              onClick={() =>
                seek(
                  r.events.findLast(
                    (e) => e.order === i && e.action !== "stale",
                  )!.end,
                )
              }
            >
              {orderName(i)} · {base.state.orders[i].status} →{" "}
              {r.state.orders[i].status}
            </button>
          ))}
        </section>
      </>
    );
  }
  const m = r.metrics;
  return (
    <>
      <div className="runhint">
        Final simulation · {stockSummary(r)} · {m.expired} expired ·{" "}
        {m.cancelled} cancelled · {m.shortage} shortages · {m.pending.length}{" "}
        pending · {m.violations.length} violations
      </div>
      {header}
      <div className={"workspace stockWorkspace" + (panel ? "" : " wide")}>
        <div className="canvas">
          {plot(r, 0)}
          <div className="stockOrders">
            <h3>Order status at {stamp(time)}</h3>
            <div>
              {w.orders.map((o) => {
                const e = r.events.findLast(
                  (v) =>
                    v.order === o.id && v.end <= time && v.action !== "stale",
                );
                return (
                  <button
                    key={o.id}
                    disabled={!e}
                    aria-pressed={order?.id === o.id}
                    onClick={() => e && pick(e)}
                  >
                    {orderName(o.id)} · {e?.status ?? "scheduled"}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        {panel && (
          <aside
            className="stockDetail"
            id="inspector"
            tabIndex={-1}
            aria-label="Inventory inspector"
          >
            <div className="panelhead">
              <Boxes />
              Inspector
            </div>
            <section>
              <h3>{selected ? eventText(selected) : "Select an event"}</h3>
              {order && selected ? (
                <>
                  <p>Demand · {vector(order.need)}</p>
                  <p>Allocated · {vector(selected.units)}</p>
                  <p>
                    Arrival {stamp(order.at)} ·{" "}
                    {selected.rule === "partial"
                      ? "Partial allowed"
                      : "Complete only"}
                  </p>
                  <p>
                    Deadline ·{" "}
                    {selected.deadline == null
                      ? "No reservation"
                      : stamp(selected.deadline)}
                  </p>
                  <p>
                    {selected.duplicate ? "Duplicate message · " : ""}
                    {selected.action === "stale"
                      ? "Reservation already closed. No additional stock moved."
                      : "Order state · " + selected.status}
                  </p>
                  <h3>Order history</h3>
                  {r.events
                    .filter((e) => e.order === order.id)
                    .map((e) => (
                      <button
                        key={e.id}
                        aria-pressed={e === selected}
                        onClick={() => pick(e)}
                      >
                        #{e.id} · {e.action} · {stamp(e.end)}
                      </button>
                    ))}
                </>
              ) : (
                <p>
                  Receipt · {vector(w.receipt)} at {stamp(w.arrival)}
                </p>
              )}
            </section>
            <section>
              <h3>Final stock audit</h3>
              <p>
                {m.violations.join(", ") ||
                  "Conservation and order checks passed"}
              </p>
              <p>
                {m.busy} busy / {m.capacity_ms} worker-ms · {m.queue_peak} peak
                queue
              </p>
              <p>
                Use a worker completion to change future allocation and
                capacity.
              </p>
            </section>
          </aside>
        )}
      </div>
    </>
  );
}
