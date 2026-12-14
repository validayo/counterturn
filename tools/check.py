"""Scan actual index blobs including forced additions, without printing their contents."""

from hashlib import sha256
import re
import subprocess
import sys


def git(*args, data=None):
    return subprocess.run(
        ["git", *args], input=data, stdout=subprocess.PIPE, check=True
    ).stdout


denied = re.compile(
    r"(?i)(^|/)(?:\.?(?:codex|claude|gemini|chatgpt|agents?|copilot|cursor)"
    r"(?:[._-](?:handoff|notes?|prompt|session|memory|tasks?|plan|context|settings|transcript|instructions))?"
    r"(?:\.[^/]*)?|\.local-notes|(?:private[-_])?(?:handoff|transcript|internal[-_]prompt|"
    r"implementation[-_]plan|session[-_]export|conversation|agent[-_]memory)(?:[-_.].*)?|"
    r"(?:credentials|service[-_]account|private[-_]key|access[-_]token|api[-_]key).*|\.env(?!\.example$).*)($|/)"
)
patterns = {
    "key": r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY|(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[\w]{25,}|github_pat_[\w]{30,}|(?:sk|rk)_(?:live|test)_[\w]{12,}|sk-[\w-]{24,}|xox[baprs]-[\w-]{12,}",
    "credential": r"""(?i)(?:password|secret|api[_-]?key|access[_-]?token)\s*['"]?\s*[:=]\s*['"][^'"\s]{6,}['"]|://[^/\s]+:[^/\s]+@""",
    "local path": r"(?i)[a-z]:[\\/]+(?:users|documents and settings)[\\/]|/(?:Users|home)/[\w.-]+/",
    "private URL": r"(?i)https?://(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|[^/\s]*\.(?:internal|local)\b|(?:chatgpt|claude)\.com/)",
    "personal data": r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?i:\b(?:customer[_]email|billing[_]address|card[_]number|phone[_]number)\b)",
    "conversation": r"(?im)^(?:\[?(?:system|assistant|developer|user)\]?: |# (?:private plan|agent handoff)|<\|im_start\|>)",
}


# Only the four reviewed screenshots may contain binary data.
SCREENSHOTS = {
    "media/inventory-comparison.png": "bb7dfab04ebefe85f90761c396eaabc274661b3b8a67f6109a39e41b0324d345",
    "media/priority-disagreement.png": "d065f7a34fffe508cba6f0cd7ad0f17703d65a74c7387129d728aff6e5dab15f",
    "media/refund-comparison.png": "9818848581a512a1eda89e9418319ea3925cf9a05b8b2f2cad810041217ddfa9",
    "media/strategy-frontier.png": "38b7d37924d0f9005ea6d3aca81c3504e06548c4c5a5ceefb36b368501619431",
}


def inspect(name, blob):
    if name in SCREENSHOTS:
        if sha256(blob).hexdigest() != SCREENSHOTS[name]:
            return ["unrecognized screenshot content"]
        return []
    # One historical SHA-256 fixture for the synthetic worker checkpoint.
    if (
        name == ".gitleaksignore"
        and blob
        != b"43528e6b7c20a8abc86e9813ca3bca15cb11a37b:lab/test_lineage.py:generic-api-key:44\n"
    ):
        return ["unexpected scanner exception"]
    if denied.search(name) or b"\0" in blob:
        return ["private name or binary"]
    text = blob.decode("utf-8")
    return [label for label, pattern in patterns.items() if re.search(pattern, text)]


BASE = frozenset(
    """.gitattributes .gitignore .githooks/pre-commit .githooks/pre-push .github/workflows/verify.yml lab/benchmark.py lab/model.py lab/reference.py lab/replay.py lab/sensitivity.py lab/test_lab.py tools/check.py tools/regression.py""".split()
)
REQUIRED = BASE | frozenset(
    """lab/cluster.py lab/contracts.py lab/workloads.py lab/merchant.py lab/merchant.sql lab/test_merchant.py requirements.txt lab/engine.py lab/virtual.py lab/trials.py lab/test_virtual.py lab/evaluation.py lab/export.py lab/test_evaluation.py""".split()
)


REQUIRED |= frozenset("""lab/workbench.py lab/test_workbench.py""".split())


REQUIRED |= frozenset(
    """web/index.html web/package.json web/package-lock.json web/tsconfig.json web/playwright.config.ts web/src/data.ts web/src/player.tsx web/src/execution.tsx web/src/analysis.tsx web/src/failures.tsx web/src/main.tsx web/src/style.css web/tests/data.test.ts web/tests/workbench.spec.ts""".split()
)


REQUIRED |= frozenset("""lab/scenario.py lab/test_scenario.py""".split())


REQUIRED |= frozenset(
    """web/src/designer.tsx web/src/tokens.css web/src/ui.tsx""".split()
)


REQUIRED |= frozenset("""lab/test_lineage.py""".split())


REQUIRED |= frozenset(
    """lab/exploration.py lab/resources.py lab/test_exploration.py""".split()
)


REQUIRED |= frozenset("""web/src/strategies.tsx""".split())


REQUIRED |= {".gitleaksignore"}


REQUIRED |= frozenset("""lab/test_accounting.py""".split())


REQUIRED |= frozenset("""lab/finite.py lab/test_finite.py""".split())


REQUIRED |= frozenset("""lab/inventory.py""".split())


REQUIRED |= frozenset("""lab/inventory_sql.py lab/test_inventory.py""".split())


REQUIRED |= frozenset("""web/src/inventory.tsx""".split())


REQUIRED |= frozenset("""lab/stress.py lab/test_stress.py""".split())


REQUIRED |= frozenset(
    """lab/searches.py lab/search_worker.py lab/test_search.py""".split()
)


REQUIRED |= frozenset("""lab/timing.py lab/test_timing.py""".split())


REQUIRED |= frozenset("""lab/stock_reference.py lab/test_stock_reference.py""".split())


REQUIRED |= frozenset("""lab/transactions.py lab/test_transactions.py""".split())


REQUIRED |= frozenset("""web/src/studies.tsx""".split())


REQUIRED |= frozenset(
    {
        "LICENSE",
        "README.md",
        "THIRD-PARTY-NOTICES.txt",
        "docs/architecture.md",
        "docs/cases.md",
        "docs/evidence.md",
        "docs/guide.md",
        "examples/branches.json",
        "examples/dispositions.json",
        "examples/study.json",
        "examples/validation.csv",
        "examples/verify.py",
    }
)
REQUIRED |= SCREENSHOTS.keys()


def publishable(path):
    return path in REQUIRED


def check_tree(revision):
    # A new branch includes previously published ancestors. Retired files
    # must match their reviewed blob exactly and still pass content checks.
    retired = {"web/src/refine.css": "361dbad408435eda4d821cd362152bf653c222d6"}
    paths = set()
    for entry in git("ls-tree", "-r", "-z", revision).split(b"\0")[:-1]:
        meta, name = entry.decode().split("\t", 1)
        mode, kind, oid = meta.split()
        paths.add(name)
        if (
            kind != "blob"
            or mode not in ("100644", "100755")
            or not (
                publishable(name) or (mode == "100644" and retired.get(name) == oid)
            )
            or inspect(name, git("cat-file", "blob", oid))
        ):
            sys.exit("Blocked unsafe commit path: " + name)
    if not BASE.issubset(paths):
        sys.exit("Missing required files in outgoing history")


def outgoing():
    for line in sys.stdin:
        local, oid, remote, previous = line.split()
        if set(oid) == {"0"}:
            sys.exit("Ref deletion requires separate review")
        args = [oid]
        if set(previous) != {"0"}:
            args.append("^" + previous)
        for commit in git("rev-list", *args).decode().splitlines():
            check_tree(commit)


def main():
    ignored = git("ls-files", "-ci", "--exclude-standard", "-z").split(b"\0")
    problems = [(p.decode(), "tracked ignored file") for p in ignored if p]
    entries = git("ls-files", "--stage", "-z").split(b"\0")[:-1]
    tracked = set()
    for entry in entries:
        meta, path = entry.decode().split("\t", 1)
        tracked.add(path)
        if not publishable(path):
            problems.append((path, "publication hold"))
        mode, oid, stage = meta.split()
        if mode not in ("100644", "100755") or stage != "0":
            problems.append((path, "non-regular file or conflict"))
            continue
        for reason in inspect(path, git("cat-file", "blob", oid)):
            problems.append((path, reason))
    problems.extend(
        (p, "missing required artifact") for p in sorted(REQUIRED - tracked)
    )
    print(f"Checked {len(entries)} indexed files. Findings: {len(problems)}")
    for path, reason in problems:
        print(path, reason)
    if problems:
        sys.exit(1)


if __name__ == "__main__":
    main()
    if "--outgoing" in sys.argv:
        outgoing()
