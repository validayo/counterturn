"""Regenerate deterministic fixtures in temporary storage."""

import argparse
from hashlib import sha256
import subprocess
import sys
from tempfile import TemporaryDirectory
from pathlib import Path

root = Path(__file__).resolve().parents[1]
expected = {
    "runs": "f26c1b12b6342adb8234c26abc65e4ee05854c7e39458880abc4442c0f92f8cc",
    "branches": "80de3aedc8292f17820d53b14aa35cc6270016b6f60a28398e60c99745df55ba",
    "witness": "9bfd8a90d00c65e88638b672d2de949baa7ddffc426813694cd17fbb5b2fa746",
    "summary": "499495b6734f11bf6b52a5b223e21ac3d153e17506fed10a16ae6616a9c4ac66",
}
parser = argparse.ArgumentParser()
parser.add_argument("--recorded", type=Path)
args = parser.parse_args()
with TemporaryDirectory() as folder:
    tmp = Path(folder)

    def run(*cmd):
        subprocess.run(
            [sys.executable, "-B", *cmd],
            cwd=root / "lab",
            check=True,
            stdout=subprocess.DEVNULL,
        )

    run("benchmark.py", "--out", folder)
    for case in ("vulnerable", "guarded", "guard-6-1", "guard-6-24"):
        run("replay.py", case, "--results", folder)
    if args.recorded:
        run(
            "sensitivity.py",
            str(args.recorded.resolve()),
            "--out",
            str(tmp / "sensitivity.json"),
        )
        expected["sensitivity"] = (
            "22ddd416f529eb5951eaa2a3088a932451de98fba3d7c1444adccb4b3976954a"
        )
    for name, h in expected.items():
        if sha256((tmp / (name + ".json")).read_bytes()).hexdigest() != h:
            raise SystemExit("Regression in " + name)
    print(len(expected), "deterministic artifact checks passed")
