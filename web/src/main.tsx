/// <reference types="vite/client" />
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  SlidersHorizontal,
  GitFork,
  Bug,
  ChartNoAxesCombined,
  Sun,
  Moon,
  Keyboard,
  FolderOpen,
  Upload,
  X,
  PanelRight,
  Database,
} from "lucide-react";
import "@fontsource-variable/inter/index.css";
import "./style.css";
import "./refine.css";
import {
  LIMIT,
  parseExperiment,
  policies,
  clock,
  keys,
  modes,
  tag,
  type Experiment,
  type Mode,
  type Branch,
} from "./data";
import { Execution } from "./execution";
import { Compare, Validation } from "./analysis";
import { Failures } from "./failures";

import { Designer } from "./designer";
const views = ["Execution", "Compare", "Failures", "Validation", "Design"];
const icons = [Activity, GitFork, Bug, ChartNoAxesCombined, SlidersHorizontal];
async function read(path: string) {
  const r = await fetch("/api/" + path);
  if (!r.ok) throw Error("Could not read local evidence.");
  return r.text();
}
function App() {
  const [view, V] = useState(0),
    [light, L] = useState(false),
    [panel, P] = useState(true);
  const [x, Xp] = useState<Experiment>(),
    [name, N] = useState(""),
    [files, F] = useState<string[]>([]),
    [err, E] = useState(""),
    [busy, B] = useState(true);
  const [id, I] = useState(""),
    [mode, M] = useState<Mode>("observed");
  const dialog = useRef<HTMLDialogElement>(null),
    file = useRef<HTMLInputElement>(null);
  async function load(source: string, f?: File, initial = false) {
    B(true);
    E("");
    try {
      if (f && f.size > LIMIT) throw Error("File exceeds the 16 MiB limit.");
      const data = parseExperiment(
        await (f ? f.text() : read("run/" + encodeURIComponent(source))),
      );
      Xp(data);
      N(f ? "Import · " + f.name : source);
      I(
        (
          data.branches.find((b) => b.id === "race/305/jitter-4") ??
          data.branches[0]
        ).id,
      );
      M("observed");
      if (!initial) V(0);
    } catch (e) {
      E((e as Error).message);
    } finally {
      B(false);
    }
  }
  useEffect(() => {
    read("list")
      .then((t) => {
        const a: string[] = JSON.parse(t);
        F(a);
        if (a.length)
          void load(
            a.includes("durable-01") ? "durable-01" : a[0],
            undefined,
            true,
          );
        else B(false);
      })
      .catch(() => {
        E("Local evidence directory unavailable.");
        B(false);
      });
  }, []);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        dialog.current?.open ||
        (e.target as HTMLElement).matches("input,select,textarea")
      )
        return;
      if (e.key === "?") dialog.current?.showModal();
      if (/^[1-5]$/.test(e.key)) V(Number(e.key) - 1);
      if (e.key.toLowerCase() === "i") P((p) => !p);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const b = x?.branches.find((q) => q.id === id),
    w = x && b && x.checkpoints[b.checkpoint].workload;
  const same = x?.branches.filter((q) => q.checkpoint === b?.checkpoint) ?? [];
  function change(bs: Branch[]) {
    const pick = bs.find((q) => b && tag(q) === tag(b)) ?? bs[0];
    if (pick) I(pick.id);
  }
  const rule = (q: Branch) => x!.checkpoints[q.checkpoint].workload.rule;
  const seed = (q: Branch) => x!.checkpoints[q.checkpoint].workload.seed;
  return (
    <div
      className={light ? "app light" : "app"}
      onClickCapture={(e) => {
        if (e.detail > 0) (e.target as HTMLElement).closest("button")?.blur();
      }}
    >
      <header>
        <div className="brand">Counterturn</div>
        <nav>
          {views.map((v, i) => {
            const Icon = icons[i];
            return (
              <button
                key={v}
                aria-current={view === i ? "page" : undefined}
                onClick={() => V(i)}
              >
                <Icon />
                {v}
              </button>
            );
          })}
        </nav>
        <div className="tools">
          {view !== 4 && (
            <label className="file" title={name + (x ? " · " + x.id : "")}>
              <FolderOpen />
              <select
                disabled={busy || !files.length}
                aria-label="Experiment"
                value={name}
                onChange={(e) => load(e.target.value)}
              >
                {!files.includes(name) && (
                  <option value={name}>{name || "Experiment"}</option>
                )}
                {files.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          )}
          <input
            hidden
            ref={file}
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void load(f.name, f);
              e.target.value = "";
            }}
          />
          <button
            disabled={busy}
            title="Import experiment"
            aria-label="Import experiment"
            onClick={() => file.current?.click()}
          >
            <Upload />
          </button>
          <button
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            onClick={() => dialog.current?.showModal()}
          >
            <Keyboard />
          </button>
          <button
            aria-label="Change theme"
            title="Change theme"
            onClick={() => L(!light)}
          >
            {light ? <Moon /> : <Sun />}
          </button>
        </div>
      </header>
      {err && (
        <div className="alert" role="alert">
          {err} {x && "Previous evidence retained."}
          <button aria-label="Dismiss" onClick={() => E("")}>
            <X />
          </button>
        </div>
      )}
      {view === 4 ? (
        <Designer panel={panel} toggle={() => P(!panel)} open={() => P(true)} />
      ) : view === 2 ? (
        <Failures />
      ) : x && w && b ? (
        <main>
          <div className="toolbar">
            <label>
              Allocation
              <select
                aria-label="Allocation"
                value={w.rule}
                onChange={(e) => {
                  const a = x.branches.filter(
                    (q) => rule(q) === e.target.value,
                  );
                  const group = a.filter((q) => seed(q) === w.seed);
                  change(group.length ? group : a);
                }}
              >
                {[...new Set(x.branches.map(rule))]
                  .sort()
                  .reverse()
                  .map((k) => (
                    <option key={k} value={k}>
                      {k === "race" ? "Race" : "Priority"}
                    </option>
                  ))}
              </select>
            </label>
            {view !== 3 && (
              <label>
                Seed
                <select
                  aria-label="Seed"
                  value={w.seed}
                  onChange={(e) =>
                    change(
                      x.branches.filter(
                        (q) =>
                          rule(q) === w.rule &&
                          seed(q) === Number(e.target.value),
                      ),
                    )
                  }
                >
                  {[
                    ...new Set(
                      x.branches.filter((q) => rule(q) === w.rule).map(seed),
                    ),
                  ].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            )}
            {view === 0 && (
              <>
                <label>
                  Policy
                  <select
                    aria-label="Policy"
                    value={b.policy}
                    onChange={(e) => {
                      const a = same.filter((q) => q.policy === e.target.value);
                      I((a.find((q) => q.workers === b.workers) ?? a[0]).id);
                    }}
                  >
                    {[...new Set(same.map((q) => q.policy))].map((k) => (
                      <option key={k} value={k}>
                        {policies[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Workers
                  <select
                    aria-label="Workers"
                    value={b.workers}
                    onChange={(e) =>
                      I(
                        same.find(
                          (q) =>
                            q.policy === b.policy &&
                            q.workers === +e.target.value,
                        )!.id,
                      )
                    }
                  >
                    {same
                      .filter((q) => q.policy === b.policy)
                      .map((q) => (
                        <option key={q.id}>{q.workers}</option>
                      ))}
                  </select>
                </label>
              </>
            )}
            <span className="grow" />
            {view !== 3 ? (
              <>
                <span className="hint">
                  {mode === "observed" ? "Recorded" : "Simulated"} replay ·{" "}
                  {clock(mode)}
                </span>
                <label className="file">
                  <Database />
                  <select
                    aria-label="Execution source"
                    value={mode}
                    onChange={(e) => M(e.target.value as Mode)}
                  >
                    {keys.map((k) => (
                      <option value={k} key={k}>
                        {modes[k]}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <span className="hint">
                Independent PostgreSQL validation · All seeds
              </span>
            )}
            {view === 0 && (
              <button
                aria-label="Toggle inspector"
                title="Toggle inspector (I)"
                onClick={() => P(!panel)}
              >
                <PanelRight />
              </button>
            )}
          </div>
          {name.startsWith("Import ·") && (
            <div className="note">
              Browser import · Structure checked, provenance unverified
            </div>
          )}
          {view === 0 && b.policy === "aware" && (
            <div className="note">
              Controlled experiment only · Uses configured outage information.
              Production recovery is unvalidated.
            </div>
          )}
          {view === 0 ? (
            <Execution
              open={() => P(true)}
              key={id + mode + x.id}
              scopeId={id + mode + x.id}
              r={b.executions[mode]}
              n={b.workers}
              {...{ panel, w }}
            />
          ) : view === 1 ? (
            <Compare
              key={x.id + b.checkpoint + mode}
              {...{ b, same, mode, w }}
              choose={I}
            />
          ) : (
            <Validation key={w.rule + x.id} x={x} rule={w.rule} />
          )}
        </main>
      ) : (
        <section className="empty">
          <h2>{busy ? "Reading evidence…" : "Open a local experiment"}</h2>
          <p>
            Import a Counterturn v1 experiment JSON file up to 16 MiB. Files
            stay in this browser.
          </p>
          <button
            className="solid"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            Import JSON
          </button>
        </section>
      )}
      <dialog ref={dialog}>
        <h2>
          Keyboard shortcuts
          <button
            aria-label="Close shortcuts"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </h2>
        {[
          "1 – 5|Switch workspace",
          "Space / K|Play or pause",
          "← →|Previous or next event",
          "Home / End|Start or finish",
          "I|Toggle inspector",
          "?|Show shortcuts",
          "Esc|Close",
        ].map((s) => (
          <p key={s}>
            <kbd>{s.split("|")[0]}</kbd>
            {s.split("|")[1]}
          </p>
        ))}
      </dialog>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
