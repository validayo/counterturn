import { useState, useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight, FileUp, Database } from "lucide-react";

type Pair = [number, number];
type Sample = {
  id: string;
  split: "Calibration" | "Development" | "Evaluation";
  session: "Cold" | "Warm" | "Dispatch" | "Replay";
  model: string;
  conditions: string;
  required: boolean;
  comparable: boolean;
  safe: boolean;
  complete: boolean;
  verdict: string;
  differences: string;
  timing: Pair | null;
  primary: Pair | null;
  secondary: Pair | null;
  outstanding: Pair | null;
  detail: string;
};
type Study = {
  id: string;
  title: string;
  source: string;
  domain: "booking" | "inventory";
  scope: string;
  reason: string;
  rows: Sample[];
};
const MAX = 4 * 1024 * 1024;
function check(value: unknown): asserts value {
  if (!value)
    throw Error(
      "Unsupported or malformed study. Choose a Counterturn studies v1 file.",
    );
}
function parse(text: string): Study[] {
  check(text.length <= MAX);
  const data = JSON.parse(text);
  const words = (v: unknown, n = 320) =>
    typeof v === "string" &&
    v.trim().length > 0 &&
    v.length <= n &&
    !/[\u0000-\u001f\u007f\u202a-\u202e]/.test(v);
  const schema = (v: object, names: string) =>
    v && Object.keys(v).sort().join(" ") === names.split(" ").sort().join(" ");
  const pair = (p: unknown, time = false) =>
    p === null ||
    (Array.isArray(p) &&
      p.length === 2 &&
      p.every(
        (v) =>
          Number.isFinite(v) &&
          v >= 0 &&
          v <= 1e9 &&
          (time || Number.isSafeInteger(v)),
      ));
  check(
    schema(data, "format studies") &&
      data.format === "counterturn.studies/1" &&
      Array.isArray(data.studies) &&
      data.studies.length > 0 &&
      data.studies.length <= 16,
  );
  const ids = new Set<string>();
  for (const study of data.studies as Study[]) {
    check(
      schema(study, "id title source domain scope reason rows") &&
        words(study.id, 50) &&
        words(study.title, 96) &&
        words(study.scope) &&
        words(study.reason) &&
        typeof study.source === "string" &&
        /^[0-9a-f]{40}$/.test(study.source) &&
        ["booking", "inventory"].includes(study.domain) &&
        !ids.has(study.id),
    );
    ids.add(study.id);
    check(
      Array.isArray(study.rows) &&
        study.rows.length &&
        study.rows.length <= 2000,
    );
    const seen = new Set<string>();
    for (const r of study.rows) {
      check(
        schema(
          r,
          "id split session model conditions required comparable safe complete verdict differences timing primary secondary outstanding detail",
        ) &&
          words(r.id, 80) &&
          words(r.model, 70) &&
          words(r.conditions) &&
          words(r.verdict) &&
          words(r.differences) &&
          words(r.detail),
      );
      check(
        ["Evaluation", "Calibration", "Development"].includes(r.split) &&
          (study.domain === "booking"
            ? ["Cold", "Warm"]
            : ["Dispatch", "Replay"]
          ).includes(r.session) &&
          [r.required, r.comparable, r.safe, r.complete].every(
            (v) => typeof v === "boolean",
          ) &&
          pair(r.timing, true) &&
          pair(r.primary) &&
          pair(r.secondary) &&
          pair(r.outstanding) &&
          (!r.comparable || !!(r.primary && r.secondary && r.outstanding)) &&
          (!r.required || r.split === "Evaluation"),
      );
      const key = JSON.stringify([r.model, r.id]);
      check(!seen.has(key));
      seen.add(key);
    }
  }
  return data.studies;
}

const show = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? "+" : "") + show(n);
const distinct = (v: string[]) => [...new Set(v)];
function Evidence({ study }: { study: Study }) {
  const stock = study.domain === "inventory";
  const splits = distinct(study.rows.map((v) => v.split)).sort(
    (a, b) => Number(b === "Evaluation") - Number(a === "Evaluation"),
  );
  const [split, change] = useState(splits[0]),
    [session, group] = useState(""),
    [model, variant] = useState(""),
    [id, choose] = useState("");
  const subset = study.rows.filter((r) => r.split === split);
  const sessions = distinct(subset.map((v) => v.session));
  const stratum = sessions.includes(session) ? session : sessions[0];
  const samples = subset.filter((r) => r.session === stratum);
  const models = distinct(samples.map((v) => v.model));
  const selected = models.includes(model) ? model : models[0];
  const rows = samples.filter((r) => r.model === selected);
  const idx = Math.max(
      0,
      rows.findIndex((v) => v.id === id),
    ),
    r = rows[idx];
  const required = rows.filter((v) => v.required);
  const eligible = rows.filter(
    (v) => v.comparable && v.safe && v.complete && (stock || v.timing),
  );
  const timing = r.timing;
  const error = timing ? timing[0] - timing[1] : null;
  const metric = (title: string, p: Pair | null, unit = "") => (
    <tr>
      <th scope="row">{title}</th>
      {p ? (
        <>
          <td data-label="Predicted">
            {show(p[0])}
            {unit}
          </td>
          <td data-label="Observed">
            {show(p[1])}
            {unit}
          </td>
          <td data-label="Delta">
            {signed(p[0] - p[1])}
            {unit}
          </td>
        </>
      ) : (
        <td colSpan={3}>Unavailable</td>
      )}
    </tr>
  );
  return (
    <main className="validation research">
      <div className="panelhead">
        <Database />
        {study.title}
        <span className="grow" />
        <span className="amber">Recommendation withheld</span>
      </div>
      <section className="studyMeta">
        <p>{study.scope}</p>
        <details>
          <summary>Source commit · {study.source.slice(0, 10)}</summary>
          <code>{study.source}</code>
        </details>
      </section>
      <div className="eFilters">
        {(
          [
            ["Study phase", splits, split, change],
            ["Session", sessions, stratum, group],
            ["Forecast", models, selected, variant],
          ] as const
        ).map(([name, options, value, set]) => (
          <label key={name}>
            {name}
            <select value={value} onChange={(e) => set(e.target.value)}>
              {options.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="outcomeLine">
        <b>{rows.length} observations</b>
        <span>{required.length} required</span>
        <span>
          {eligible.length}{" "}
          {stock ? "complete comparisons" : "eligible timing pairs"}
        </span>
        <span>
          {rows.filter((x) => !x.required && x.split === "Evaluation").length}{" "}
          excluded controls
        </span>
      </div>
      <div className="caseChoose">
        <label>
          Individual case
          <select value={r.id} onChange={(e) => choose(e.target.value)}>
            {rows.map((x, i) => (
              <option key={x.id} value={x.id}>
                {i + 1} · {x.id} · {x.verdict}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-label="Previous case"
          disabled={!idx}
          onClick={() => choose(rows[idx - 1].id)}
        >
          <ChevronLeft />
        </button>
        <button
          aria-label="Next case"
          disabled={idx === rows.length - 1}
          onClick={() => choose(rows[idx + 1].id)}
        >
          <ChevronRight />
        </button>
      </div>
      <div className="evidenceBody">
        <section>
          <h2 role="status">
            {r.id} · {r.verdict}
          </h2>
          <p>{r.conditions}</p>
          <div className="eFlags">
            <b>
              {r.split !== "Evaluation"
                ? r.split
                : r.required
                  ? "Required case"
                  : "Excluded control"}
            </b>
            <span>{r.comparable ? "Comparable" : "Not comparable"}</span>
            <span>
              {r.safe ? "Safety checks passed" : "Safety unverified or failed"}
            </span>
            <span>
              {r.complete ? "Both complete" : "Incomplete or unavailable"}
            </span>
          </div>
          <table>
            <caption>Case values · Δ is predicted minus observed</caption>
            <thead>
              <tr>
                <th scope="col">Measure</th>
                <th scope="col">Predicted</th>
                <th scope="col">Observed</th>
                <th scope="col">Δ</th>
              </tr>
            </thead>
            <tbody>
              {!stock && metric("p95 (ms)", timing)}
              {metric(stock ? "Units shipped" : "Confirmed", r.primary)}
              {metric(stock ? "Expired" : "Settled (¢)", r.secondary)}
              {metric(stock ? "Pending orders" : "Unresolved", r.outstanding)}
            </tbody>
          </table>
          {!stock && (
            <p>
              {timing && error !== null ? (
                <>
                  {show(Math.abs(error))} ms absolute error
                  {timing[1] > 0
                    ? " · " + show((Math.abs(error) / timing[1]) * 100) + "%"
                    : ""}
                  {!eligible.includes(r) ? " · descriptive only" : ""}
                </>
              ) : (
                "No paired latency sample"
              )}
            </p>
          )}
        </section>
        <aside>
          <section>
            <h3>{stock ? "Order allocation" : "Slot allocation"}</h3>
            <p>{r.differences}</p>
            <p>{r.detail}</p>
          </section>
          <section>
            <h3>Why abstain?</h3>
            <p>{study.reason}</p>
            <p>Offline evidence only. Custom branches remain simulations.</p>
          </section>
        </aside>
      </div>
    </main>
  );
}
export function useStudies(active: boolean) {
  const [files, set] = useState<Study[]>([]),
    [pick, P] = useState(""),
    [state, update] = useState(""),
    [error, E] = useState(""),
    [loading, L] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [accepted, accept] = useState(0);
  const revision = useRef(0);
  const current = files.find((x) => x.id === pick);
  async function open(f?: File) {
    const n = ++revision.current;
    E("");
    L(true);
    try {
      let body: string;
      if (f) {
        check(f.size <= MAX);
        body = await f.text();
      } else {
        const response = await fetch("/api/studies", {
          signal: AbortSignal.timeout(6000),
        });
        if (response.status === 404) {
          if (files.length) throw Error();
          update("No local study file");
          return;
        }
        check(
          response.ok && Number(response.headers.get("content-length")) <= MAX,
        );
        body = await response.text();
      }
      const records = parse(body);
      if (n === revision.current) {
        accept(n);
        set(records);
        P(f ? records[0].id : "");
        update(
          f
            ? "Browser import · provenance unverified"
            : "Local archive · read only",
        );
      }
    } catch {
      if (n === revision.current)
        E(
          "Could not load studies v1. Check the format and 4 MiB limit." +
            (files.length ? " Previous evidence retained." : ""),
        );
    } finally {
      if (n === revision.current) L(false);
    }
  }
  useEffect(() => {
    if (active && !revision.current) void open();
  }, [active]);
  return {
    selected: current?.title,
    content: current ? (
      <Evidence key={accepted + ":" + current.id} study={current} />
    ) : null,
    selector: (
      <div className="studySelector">
        <label>
          Validation study
          <select
            disabled={loading}
            value={pick}
            onChange={(e) => P(e.target.value)}
          >
            <option value="">Booking replay · original archive</option>
            {files.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        <span role="status">{loading ? "Loading evidence…" : state}</span>
        <input
          ref={input}
          type="file"
          accept=".json"
          aria-label="Study file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void open(f);
            e.target.value = "";
          }}
        />
        <button disabled={loading} onClick={() => input.current?.click()}>
          <FileUp />
          Open studies
        </button>
        {(error ||
          state.startsWith("Browser") ||
          state.startsWith("No local")) && (
          <button disabled={loading} onClick={() => void open()}>
            Reload archive
          </button>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
    ),
  };
}
