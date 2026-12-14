"""Run both built-in simulations and check the archived observation with Python alone."""

from pathlib import Path
import json
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(Path.cwd() / "lab"))


def check(condition, message):
    if not condition:
        raise ValueError(message)


def compare(request, expected_hash, keys):
    from scenario import run

    original = run(dict(request, path=[]))
    branch = run(request)
    check(branch["id"] == expected_hash, "Branch fingerprint changed")
    for result in (original, branch):
        metrics = result["run"]["metrics"]
        check(not metrics["violations"], "Contract violation")
        print(result["id"][:12], {k: metrics[k] for k in keys})
    return original["run"]["metrics"], branch["run"]["metrics"]


def archive_figure(records):
    from model import percentile

    paid = {i: (amount, time) for i, amount, time in records["paid"]}
    check(len(paid) == len(records["paid"]), "Duplicate settlement")
    latencies, ids, slots, refunds = [], set(), set(), set()
    accepted = 0
    for i, slot, action, cents, decision in records["ledger"]:
        check(i not in ids and slot == i // 2, "Invalid payment")
        accepted += cents
        ids.add(i)
        if action == "confirm":
            check(slot not in slots and decision < 260 and i % 2 == 0, "Invalid winner")
            slots.add(slot)
            latencies.append(decision)
        else:
            check(action == "refund" and paid[i][0] == cents, "Refund mismatch")
            refunds.add(i)
            latencies.append(paid[i][1])
    check(
        ids == set(range(16)) and refunds == paid.keys() and accepted == 48000,
        "Unexpected totals",
    )
    # All payments arrived at time zero in this particular cohort.
    return percentile(latencies, 95), len(slots), sum(c for c, _ in paid.values())


def main():
    data = json.loads((HERE / "branches.json").read_bytes())
    a, b = compare(
        **data["booking"], keys=["reconciled", "confirmed", "settled", "elapsed"]
    )
    check(
        len(a["unresolved"]) == 48
        and b["reconciled"] == b["settled"] == 48
        and b["confirmed"] == 0,
        "Booking result changed",
    )
    a, b = compare(
        **data["inventory"], keys=["fulfilled", "partial", "units", "expired"]
    )
    check(
        (a["fulfilled"], a["units"], b["fulfilled"], b["partial"], b["units"])
        == (1, 3, 11, 2, 26),
        "Stock result changed",
    )
    pair = json.loads((HERE / "dispositions.json").read_bytes())
    row = json.loads((HERE / "study.json").read_bytes())["studies"][0]["rows"][0]
    check(row["id"] == pair["case"] == "931-3-warm-0", "Case mismatch")
    for index, name in enumerate(["forecast", "observed"]):
        values = archive_figure(pair[name])
        check(
            values == tuple(row[k][index] for k in ("timing", "primary", "secondary")),
            "Archived measurement mismatch",
        )
        print(name, "p95 ms, confirmations, refunds in cents", values)
    f, o = row["timing"]
    print(f"Absolute relative p95 error {abs(f / o - 1):.3%}")
    print("The prediction gate failed. No recovery policy was eligible.")


if __name__ == "__main__":
    main()
