"""Replay and verify a saved synthetic branch, optionally narrowing the printed evidence."""

import argparse
import json
from pathlib import Path

from model import Run, Policy, digest
from reference import prescribed

parser = argparse.ArgumentParser()
parser.add_argument(
    "name",
    nargs="?",
    default="vulnerable",
    help="vulnerable, guarded or a key such as guard-6-24 in branches.json",
)
parser.add_argument("--pid", type=int)
parser.add_argument(
    "--results",
    type=Path,
    default=Path(__file__).resolve().parents[1] / ".local" / "evidence" / "rerun",
)
args = parser.parse_args()
small = args.name in ("vulnerable", "guarded")
data = json.loads(
    (args.results / ("witness.json" if small else "branches.json")).read_text()
)
options = data if small else data["branches"]
if args.name not in options:
    parser.error("Available branches: " + ", ".join(options))
expected = options[args.name]
prefix = Run(data["trace"]).advance(data["fork_ms"])
if not small and prefix.fingerprint() != data["checkpoint_sha256"]:
    raise SystemExit("Prefix divergence")
run = prefix.branch(Policy(**expected["policy"])).advance()
actual = dict(
    events=run.log,
    ledger=run.rows,
    policy=expected["policy"],
    sha256=run.fingerprint(),
    metrics=run.metrics(),
    sql=prescribed(run),
)
if digest(actual) != digest(expected):
    raise SystemExit("Saved evidence and replay differ")
print("Verified", args.name, actual["sha256"])
for e in run.log:
    if args.pid is None or e["pid"] == args.pid:
        print(json.dumps(e))
print(json.dumps(run.metrics(), indent=2))
