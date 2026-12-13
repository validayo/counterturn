"""Offline empirical timing inputs for finite booking studies only."""

from math import isfinite
from random import Random


def fit(records, session):
    samples = {
        key: [] for key in ("admission", "timeout", "duplicate", "write", "provider")
    }
    for row in records:
        if row["split"] != "calibration" or row["session"] != session:
            raise ValueError("Mixed or non-calibration data")
        trace, raw = row["trace"], row["observed"]
        if raw["clock"] != "wall_ms" or raw["deadline_missed"]:
            raise ValueError("Expected complete reference clock")
        jobs = {job["id"]: job for job in trace["jobs"]}
        for e in raw["events"]:
            t = e["phases"]
            end = e["end"]
            if not all(isfinite(v) and 0 <= v <= end for v in t.values()):
                raise ValueError("Invalid timestamp")
            if e["worker"] == "provider":
                samples["provider"].append(max(1, round(end - t["request"])))
                continue
            service = jobs[e["pid"]]["service"]
            samples["admission"].append(
                max(0, round(t["gate"] - t["request"] - service))
            )
            if e["action"] == "timeout":
                samples["timeout"].append(max(0, round(end - t["gate"] - 4)))
            else:
                duplicate = e["action"] == "noop"
                nominal = 0 if duplicate else trace["lock_ms"]
                samples["duplicate" if duplicate else "write"].append(
                    max(0, round(end - t["available"] - nominal))
                )
    if not all(samples.values()):
        raise ValueError("Insufficient action coverage")
    return samples


class Empirical:
    """Keyed draws keep common attempt costs stable across branches and cuts."""

    def __init__(self, samples, seed, draw):
        self.samples = samples
        self.key = f"{seed}:{draw}"

    def draw(self, kind, delivery, attempt):
        return Random(f"{self.key}:{kind}:{delivery}:{attempt}").choice(
            self.samples[kind]
        )
