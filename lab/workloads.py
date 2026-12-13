"""Paired experimental inputs and public scheduling treatments."""

import random
from model import workload

POLICIES = ("bounded", "backoff", "jitter", "durable", "aware")
CAPACITIES = (2, 4)
CALIBRATION = (201, 202)
HOLDOUT = (301, 302, 303, 304, 305, 306)


def cohort(seed, rule="race"):
    r = random.Random(seed + 900)
    jobs = workload(seed, 12, False)["jobs"]
    for j in jobs:
        i = j["id"]
        j.update(
            at=(i // 2) * (1 if seed % 2 else 7) + r.randrange(0, 6),
            cents=r.randrange(100, 5000),
            expires=160 if seed % 2 else 230,
            service=r.randint(4, 10) if seed % 3 else r.choice([4, 6, 25]),
            duplicate=r.randint(0, 14)
            if r.random() < (0.6 if seed % 2 else 0.15)
            else None,
            drop_ack=(i == 1 or r.random() < (0.2 if seed % 2 else 0.05)),
        )
    return dict(
        seed=seed,
        jobs=jobs,
        rule=rule,
        outage_ms=(18, 45, 85)[seed % 3],
        lock_ms=(1 if seed % 2 else 6),
        disconnect=("before" if seed % 2 else "after"),
    )


def deliveries(trace):
    for j in trace["jobs"]:
        yield 2 * j["id"], j["id"], j["at"]
        if j["duplicate"] is not None:
            yield 2 * j["id"] + 1, j["id"], j["at"] + j["duplicate"]


def delay(policy, seed, delivery, attempt, remaining):
    if policy not in POLICIES:
        raise ValueError(policy)
    if policy == "aware":
        return max(5, remaining + 2)
    if policy == "durable":
        return 38
    if attempt >= 2:
        return 210
    if policy == "bounded":
        return 1
    ceiling = 15 * 2**attempt
    if policy == "jitter":
        return random.Random(seed * 100000 + delivery * 10 + attempt).randint(
            1, ceiling
        )
    return ceiling
