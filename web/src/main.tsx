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
  Plus,
  Database,
} from "lucide-react";
import "@fontsource-variable/inter/index.css";
import "./tokens.css";
import "./style.css";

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

import {
  Session,
  InspectorToggle,
  IconButton,
  focusWorkspace,
  editing,
  useShortcutSettings,
} from "./ui";
import { useStudies } from "./studies";
import { useDesigner } from "./designer";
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
  const { dialog, shortcuts, setShortcuts } = useShortcutSettings();
  const [options, optionsTo] = useState(false);
  const [custom, setCustom] = useState(false);
  const studio = useDesigner(
    view,
    (v) => {
      if (v !== 4) setCustom(true);
      navigate(v);
    },
    panel,
    () => P(true),
    () => P(!panel),
  );
  const studies = useStudies(view === 3);
  const synthetic = custom && !!studio.active && view < 2;
  function navigate(v: number) {
    V(v);
    focusWorkspace();
  }
  const file = useRef<HTMLInputElement>(null);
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
      if (!initial) {
        setCustom(false);
        navigate(0);
      }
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
      if (editing(e) || !shortcuts) return;
      if (e.key === "?") dialog.current?.showModal();
      if (/^[1-5]$/.test(e.key)) navigate(Number(e.key) - 1);
      if (view === 0 && e.key.toLowerCase() === "i") P((p) => !p);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [view, shortcuts]);
  const b = x?.branches.find((q) => q.id === id),
    w = x && b && x.checkpoints[b.checkpoint].workload;
  const same = x?.branches.filter((q) => q.checkpoint === b?.checkpoint) ?? [];
  function change(bs: Branch[]) {
    const pick = bs.find((q) => b && tag(q) === tag(b)) ?? bs[0];
    if (pick) I(pick.id);
  }
  const rule = (q: Branch) => x!.checkpoints[q.checkpoint].workload.rule;
  const seed = (q: Branch) => x!.checkpoints[q.checkpoint].workload.seed;
  const selection =
    view === 3 && studies.selected
      ? "offline"
      : view === 4
        ? "draft"
        : view === 2
          ? "witness"
          : synthetic
            ? "local:" + studio.active!.key
            : "study:" + name;
  function switchTo(value: string) {
    const key = value.slice(value.indexOf(":") + 1);
    if (value.startsWith("local:")) {
      const entry = studio.items.find((item) => item.key === key);
      if (studio.active?.key === key) {
        setCustom(true);
        navigate(0);
      } else if (entry) studio.run(entry);
    } else if (key === name) {
      setCustom(false);
      navigate(0);
    } else void load(key);
  }
  return (
    <div
      className={light ? "app light" : "app"}
      data-shortcuts={shortcuts ? "on" : "off"}
      onClickCapture={(e) => {
        if (e.detail > 0)
          (e.target as HTMLElement)
            .closest<HTMLButtonElement>(".transport button")
            ?.blur();
      }}
    >
      <a className="skip" href="#workspace">
        Skip to workspace
      </a>
      <header>
        <div className="brand">
          <svg
            aria-hidden="true"
            width="25"
            height="25"
            viewBox="0 0 26 26"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2.4"
          >
            <path d="M22 6H11a7 7 0 0 0 0 14h11m-4-4 4 4-4 4" />
            <path d="M13 2 9 6l4 4M10 13h11" />
          </svg>
          Counterturn
        </div>
        <label className="identity">
          <FolderOpen aria-hidden="true" />
          <select
            disabled={studio.busy || busy}
            aria-label="Experiment"
            value={selection}
            onChange={(e) => switchTo(e.target.value)}
          >
            {view === 3 && studies.selected && (
              <option value="offline" disabled>
                {studies.selected}
              </option>
            )}
            {view === 4 && (
              <option disabled value="draft">
                Design · {studio.draft.name || "Untitled"}
              </option>
            )}
            {view === 2 && (
              <option disabled value="witness">
                Failure witnesses
              </option>
            )}
            {!name && (
              <option value="study:" disabled>
                {busy ? "Loading…" : "Choose experiment"}
              </option>
            )}
            <optgroup label="Archived studies">
              {(name && !files.includes(name) ? [name, ...files] : files).map(
                (n) => (
                  <option value={"study:" + n} key={n}>
                    {n}
                  </option>
                ),
              )}
            </optgroup>
            {studio.items.length > 0 && (
              <optgroup label="Local experiments">
                {studio.items.map((item) => (
                  <option key={item.key} value={"local:" + item.key}>
                    {item.config.inventory ? "Inventory" : "Bookings"} ·{" "}
                    {item.name} · {item.config.seed}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <button
          className="create"
          disabled={studio.busy}
          aria-label="New experiment"
          title="Start a new configuration"
          onClick={studio.newExperiment}
        >
          <Plus />
          New <span>experiment</span>
        </button>
        <div className="tools">
          <input
            hidden
            ref={file}
            aria-label="Experiment file"
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void load(f.name, f);
              e.target.value = "";
            }}
          />
          <IconButton
            label="Import experiment"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            <Upload />
          </IconButton>
          <IconButton
            label="Keyboard shortcuts"
            onClick={() => dialog.current?.showModal()}
          >
            <Keyboard />
          </IconButton>
          <IconButton
            label="Change theme"
            aria-pressed={light}
            onClick={() => L(!light)}
          >
            {light ? <Moon /> : <Sun />}
          </IconButton>
        </div>
      </header>
      <div className="shell">
        {" "}
        <nav aria-label="Workspaces">
          {views.map((v, i) => {
            const Icon = icons[i];
            return (
              <button
                key={v}
                aria-current={view === i ? "page" : undefined}
                onClick={() => navigate(i)}
              >
                <Icon />
                {v}
              </button>
            );
          })}
        </nav>
        <div className="surface" id="workspace" tabIndex={-1}>
          <h1 className="sr" aria-live="polite">
            {views[view]} ·{" "}
            {view === 4
              ? studio.draft.name
              : view === 2
                ? "Witnesses"
                : synthetic
                  ? studio.active!.name
                  : view === 3 && studies.selected
                    ? studies.selected
                    : name}
          </h1>
          {busy && (
            <div className="loading" role="status">
              Reading evidence…
            </div>
          )}
          {!synthetic && view !== 4 && studio.busy && (
            <div role="status" className="loading">
              Computing locally…
            </div>
          )}
          {!synthetic && view !== 4 && studio.error && (
            <div role="alert" className="alert">
              {studio.error}
            </div>
          )}
          {err && (
            <div className="alert" role="alert">
              {err} {x && "Previous evidence retained."}
              <button aria-label="Dismiss" onClick={() => E("")}>
                <X />
              </button>
            </div>
          )}
          {view === 3 && studies.selector}
          {view === 3 && studies.content ? (
            studies.content
          ) : view === 4 || synthetic ? (
            studio.content
          ) : view === 2 ? (
            <Session owner={Failures}>
              <Failures />
            </Session>
          ) : x && w && b ? (
            <main>
              <div className={"toolbar archive" + (view === 3 ? " study" : "")}>
                <button
                  className="options"
                  aria-expanded={options}
                  onClick={() => optionsTo((v) => !v)}
                >
                  Run settings · {w.rule} · {w.seed} {options ? "−" : "+"}
                </button>
                <div className={"inputs" + (options ? " visible" : "")}>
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
                            x.branches
                              .filter((q) => rule(q) === w.rule)
                              .map(seed),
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
                            const a = same.filter(
                              (q) => q.policy === e.target.value,
                            );
                            I(
                              (a.find((q) => q.workers === b.workers) ?? a[0])
                                .id,
                            );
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
                </div>
                <span className="grow" />
                {view !== 3 ? (
                  <>
                    <span
                      className={mode === "observed" ? "observed" : "simulated"}
                    >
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
                    Archived study · Independent PostgreSQL validation · All
                    seeds
                  </span>
                )}
                {view === 0 && (
                  <InspectorToggle visible={panel} toggle={() => P(!panel)} />
                )}
              </div>
              {name.startsWith("Import ·") && (
                <div className="note">
                  Browser import · Structure checked, provenance unverified
                </div>
              )}
              {view === 0 && b.policy === "aware" && (
                <div className="note">
                  Controlled experiment only · Uses configured outage
                  information. Production recovery is unvalidated.
                </div>
              )}
              {view === 0 ? (
                <Session key={id + mode + x.id} owner={b.executions[mode]}>
                  <Execution
                    open={() => P(true)}
                    key={id + mode + x.id}
                    scopeId={id + mode + x.id}
                    r={b.executions[mode]}
                    n={b.workers}
                    {...{ panel, w }}
                  />
                </Session>
              ) : view === 1 ? (
                <Session
                  key={x.id + b.checkpoint + mode}
                  owner={x.checkpoints[b.checkpoint]}
                >
                  <Compare
                    key={x.id + b.checkpoint + mode}
                    {...{ b, same, mode, w }}
                    choose={I}
                  />
                </Session>
              ) : (
                <Session key={w.rule + x.id} owner={x.summary[w.rule]}>
                  <div className="note" role="note">
                    Archived booking study · {name || "Imported evidence"}. This
                    evidence applies only to its recorded workloads.
                    {custom && studio.active
                      ? " " + studio.active.name + " remains simulation only."
                      : ""}
                  </div>
                  <Validation x={x} rule={w.rule} />
                </Session>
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
        </div>
      </div>
      <dialog ref={dialog} aria-label="Keyboard shortcuts">
        <h2>
          Keyboard shortcuts
          <button
            aria-label="Close shortcuts"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </h2>
        <label>
          <input
            type="checkbox"
            checked={shortcuts}
            onChange={(e) => setShortcuts(e.target.checked)}
          />
          Single-key shortcuts
        </label>
        <p>
          Text fields and dropdowns use their native keys. Space activates a
          focused button.
        </p>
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
