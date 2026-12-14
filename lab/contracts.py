"""Check evidence from either execution path without importing either executor."""

from collections import Counter
from itertools import permutations


def admissible(trace):
    # Closed cohort. A race permits no winner only if all candidates can expire.
    by_slot = {}
    for j in trace["jobs"]:
        by_slot.setdefault(j["slot"], []).append(j["id"])
    if trace["rule"] == "priority":
        return {s: {min(ids), None} for s, ids in by_slot.items()}
    return {s: set(ids) | {None} for s, ids in by_slot.items()}


def audit(trace, state):
    jobs = {j["id"]: j for j in trace["jobs"]}
    expected = {i: j["cents"] for i, j in jobs.items()}
    total = sum(expected.values())
    bad = set()
    if Counter(map(tuple, state["accepted"])) != Counter(expected.items()):
        bad.add("acceptance_mismatch")
    allowed = admissible(trace)
    effects = {}
    winners = {}
    held = owed = settled = 0
    for i, s, k, c, t in state["ledger"]:
        if i in effects:
            bad.add("multiple_dispositions")
        effects[i] = k
        if (
            i not in jobs
            or jobs[i]["slot"] != s
            or expected[i] != c
            or k not in ("confirm", "refund")
        ):
            bad.add("invalid_disposition")
            continue
        if t < jobs[i]["at"]:
            bad.add("premature")
        if k == "confirm":
            held += c
            if s in winners:
                bad.add("slot_conflict")
            if i not in allowed[s]:
                bad.add("allocation")
            winners[s] = i
            if t >= jobs[i]["expires"]:
                bad.add("expired")
    # A transfer needs a valid reason, not just a matching outbox row.
    winning_times = {s: t for i, s, k, c, t in state["ledger"] if k == "confirm"}
    decided_at = {i: t for i, s, k, c, t in state["ledger"]}
    for i, s, k, c, t in state["ledger"]:
        if (
            k == "refund"
            and i in allowed.get(s, set())
            and t < jobs[i]["expires"]
            and winning_times.get(s, float("inf")) > t
        ):
            bad.add("unjustified_refund")
    boxes = {}
    for i, c, ack in state["outbox"]:
        if i in boxes or effects.get(i) != "refund" or expected.get(i) != c:
            bad.add("invalid_outbox")
        boxes[i] = ack
    paid = set()
    for i, c, t in state["paid"]:
        if i in paid:
            bad.add("duplicate_settlement")
        if i not in boxes or effects.get(i) != "refund" or expected.get(i) != c:
            bad.add("unauthorized_refund")
        if t < decided_at.get(i, 0):
            bad.add("premature_settlement")
        paid.add(i)
        settled += c
    incomplete = set()
    pending = set(state["pending"])
    for i, c in expected.items():
        if i not in effects:
            if i not in pending:
                bad.add("silent_loss")
            incomplete.add(i)
        if effects.get(i) == "refund":
            if i not in boxes:
                bad.add("missing_obligation")
            if boxes.get(i) and i not in paid:
                bad.add("false_ack")
            if i not in paid:
                owed += c
            if not boxes.get(i) or i not in paid:
                incomplete.add(i)
    waiting = sum(c for i, c in expected.items() if i not in effects)
    if total != held + waiting + owed + settled:
        bad.add("conservation")
    return dict(
        violations=sorted(bad),
        unresolved=sorted(incomplete),
        confirmed=len(winners),
        settled=len(paid),
        winners=winners,
        reconciled=len(expected) - len(incomplete),
        cents=dict(
            accepted=total, pending=waiting, confirmed=held, owed=owed, settled=settled
        ),
    )


def orders():
    # All linear extensions of two read/write pairs on one free, unexpired slot.
    for order in permutations(("r0", "r1", "w0", "w1")):
        if all(order.index("r" + i) < order.index("w" + i) for i in "01"):
            yield order
