# Operating Counterturn

Start the service using the [quick start](../README.md). A fresh profile starts with no private runs, database or local study. The import prompt is optional.

## A first experiment

1. Choose **New experiment** or **Design**. **Browse examples** moves to the seeded configurations. Choose **Retry pressure**. A new name alone does not change the workload.
2. Use **Preview window** to inspect what is still waiting at a horizon. Set **Stop at (ms)** to 4000 and preview again. A drained queue can still leave unresolved payments.
3. Choose **Run experiment**. The final summary describes the whole run. The playhead and inspector describe the selected instant. Playback speed changes how quickly the view advances, without changing the underlying history.
4. Choose **Select event** to jump by ID. In a dense overview, **Exact event** selects a single member of the current group. Zoom in for individual bars. The event list and numerical summaries remain available when the bars are hard to distinguish.
5. Open **Checkpoint** at a supported worker boundary. Review active attempts and pending work. Name the branch, edit the future policy and choose **Run continuation**. Compare final outcomes and the synchronized histories. **Return to checkpoint** selects a saved cut. **Lineage** follows the ancestry. A branch can itself be a parent.
6. Open **Explore strategies** at a saved checkpoint. Keep the product of the candidate lists at 24 or fewer. Inspect rejection reasons and the numerical table before selecting the frontier. Cancelling keeps received rows and stops the child. Restart to evaluate the complete grid.
7. Open **Failures** to inspect the reduced slot conflict and retry-exhaustion witnesses. These are built-in examples. **Validation** is for archived comparisons. Neither workspace certifies a custom branch.

Use **Edit / history** to return to a configuration. Local history belongs to the current browser profile and origin. Keep the seed, configuration, ordered interventions and source revision when sharing a result. Clearing browser data can remove local work.

## Keyboard and narrow screens

| Keys | Action |
|---|---|
| Tab, Shift+Tab, Enter | Traverse controls, use the skip link and activate buttons |
| 1, 2, 3, 4, 5 | Execution, Compare, Failures, Validation, Design |
| K or Space | Play or pause when the player handles the key |
| Left or Right | Previous or next event |
| Home or End | First or last position in the active history |
| I | Toggle the execution inspector |
| ? or Esc | Open shortcuts or dismiss the dialog |

Inputs and selectors keep their native keys. Space activates a focused button. Single-key shortcuts can be disabled in the dialog. At high zoom, use the event selector, tables, labeled counts and inspector instead of relying on colour or bar width. The workbench is desktop-first. A narrow view may require scrolling inside a timeline. Automated checks do not establish full assistive-technology support.

## Two file formats

**Open studies** in Validation reads the included [one-case study](../examples/study.json). Its format is `counterturn.studies/1` and its limit is 4 MiB. Values are paired in forecast, observation order. The source field is a recorded claim. Opening a file does not authenticate its provenance.

The main **Import experiment** action reads a complete version-one replay up to 16 MiB. It will reject the small study file. Files chosen in the browser stay in that browser. A locally installed replay under `.local/evidence/<name>/experiment-v1.json` is also discoverable by the loopback server. Use a local server you control. Do not load customer records.

## Verification from a fresh checkout

The small examples require only Python. Run `python examples/verify.py` from the repository root. The first two examples execute the real simulation. The third recomputes metrics from a recorded pair.

### Optional PostgreSQL reference tests

The reference harness runs SQL transactions in disposable loopback clusters. It needs an unprivileged account, PostgreSQL server tools, the matching client and a maintained libpq. It creates its own data directory and never requires a connection to an existing service.

Use a new virtual environment. If replacing a setup that used psycopg-binary, create the environment in a fresh checkout. The pinned Psycopg 3.3.10 package uses the pure Python driver and loads libpq from the host. An older binary or C adapter left in a reused environment can change the implementation. Keep both the Python runtime and the PostgreSQL distribution patched. A command-line client version alone does not establish which library Python loaded.

**Windows x64.** Verified with Python 3.14.11 and the [PostgreSQL 18.7 Windows binaries](https://www.enterprisedb.com/download-postgresql-binaries). Use a maintained build with patched libraries. The tested 18.7-4 build and Python 3.14.11 both used OpenSSL 3.5.10. Keep the distribution intact. Point the first command at its bin directory and put it ahead of older installations. In PowerShell from the repository root, run

```powershell
$pg = (Resolve-Path 'C:\Program Files\PostgreSQL\18\bin').Path
python -m venv .venv
$env:Path = (Resolve-Path .venv/Scripts).Path + ";" + $pg + ";" + $env:Path
```

**Ubuntu 24.04.** Use the current security updates for the PostgreSQL 16 series and the distribution SSL packages. The Linux reference check used PostgreSQL 16.16 and Ubuntu's patched OpenSSL packages. From the repository root, run

```sh
sudo apt-get update
sudo apt-get install python3-venv postgresql-16 postgresql-client-16 libpq5 libssl3t64
export PATH="/usr/lib/postgresql/16/bin:$PATH"
python3 -m venv .venv
. .venv/bin/activate
```

The Ubuntu packages may start their own default service. Counterturn uses temporary clusters on separate ports. Run the remaining commands as an ordinary user. The standard library locates libpq through the system loader. A custom unpacked tree may also need its library search path and linker metadata configured.

**Both platforms.** Complete the [frontend build](../README.md#quick-start) first. The Python command below should report the Python driver and the intended libpq version, such as 180007 for 18.7 or 160016 for 16.16. If the adapter or version is unexpected, correct the environment before proceeding.

```sh
python -m pip install -r requirements.txt
python -m pip check
postgres --version
psql --version
python -c "import psycopg; print(psycopg.__version__, psycopg.pq.__impl__, psycopg.pq.version())"
ruff check lab tools
ruff format --check lab tools
python -B -m unittest discover -s lab -v
python -B tools/regression.py
python -B lab/trials.py browser-ci
python -B lab/export.py browser-ci
```

The last two commands create the disposable fixture that the frontend regression tests expect. Use an unused run name for subsequent runs and set the same name in the environment. Never overwrite a saved run. In a POSIX shell run

```sh
export COUNTERTURN_TEST_RUN=browser-ci
cd web
npx playwright install chromium --only-shell
npm test
npm run test:browser
```

In PowerShell use

```powershell
$env:COUNTERTURN_TEST_RUN = "browser-ci"
Set-Location web
npx.cmd playwright install chromium --only-shell
npm.cmd test
npm.cmd run test:browser
```

The browser suite starts its own local server on port 4174. Leave that port free. Linux may also need the system libraries required by Chromium. macOS remains untested. Generated fixtures stay local. These tests check compatibility and replay. They do not reproduce the wall-clock observations in the [archived study](evidence.md).
