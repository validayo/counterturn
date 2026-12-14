# Evidence and limitations

The simulator answers a conditional question. Given these synthetic inputs, this clock and this intervention, what happens next? Estimating what an independent scheduler will do is a separate question.

The original study used Windows 11, Python 3.13.9, Psycopg 3.2.9 with its binary adapter and a PostgreSQL 18.3 server. The later [reference setup](guide.md#optional-postgresql-reference-tests) was checked against the engineering tests. It did not generate or replace the historical observations. Independent execution provided measurements against which forecasts could be scored. The overall predictive test failed.

## A prospective booking study

The experiment kept calibration (seeds 901 and 902), development (911) and evaluation (931 and 932) separate. The 24 calibration observations supplied cold and warm phase samples. Development used 12 observations to compare two empirical alternatives. A constant-cost simulation remained a descriptive control. The mean development loss combined allocation disagreement, refund error and timing error, with a separate penalty for invalid comparisons. Loss was 0.166 for marginal sampling and 0.101 for the selected transaction-boundary clock.

The offline model separates decision, durable commit and worker return. It releases modeled slot ownership at commit, preserves related timing phases in sample blocks and distinguishes timeout detection from rollback. It cannot fully capture operating-system scheduling or the interactions between SQL locks and worker admission.

Inputs, marker plans, fitted parameters, selection, thresholds and all forecast paths were fixed before evaluation. The two held-out seeds each ran under six conditions, two session types and three independently scheduled repetitions, giving 72 PostgreSQL observations. Cold used fresh connections. Warm used priming and reset. Neither denotes a machine-wide cache state. Every repeat of a setting used the same forecasts.

| Required conditions | Exact business outcomes | Prediction groups passing |
|---|---:|---:|
| Race, no outage | 1/12 | 4/4 |
| Race, 90 ms outage | 2/12 | 4/4 |
| Priority, no outage | 12/12 | 4/4 |
| Priority, 90 ms outage | 10/12 | 2/4 |
| Deliberately infeasible, zero retries | 12/12 incomplete states predicted | 4/4 |

A group is one seed, condition and session with three observations. Safety, comparability and progress must agree across all repeats. Each complete primary p95 must be within 20% of its reference. Priority requires exact outcomes. For complete race groups, nine model draws and three observations were compared using mean per-slot total variation up to 0.25, mean confirmation difference up to one and mean settled-refund difference up to 10% of accepted value. These are finite sample comparisons. Individual slot distances reached 0.667 even where the group passed.

Twelve additional observations used an impossible intervention marker. All missed it as intended. They are excluded from success counts. A correctly predicted zero-retry failure still fails recovery. All 20 required groups had to pass before any strategy could qualify. **18 passed. No policy qualified.** An earlier, stricter complete-recovery study also failed at 12 of 50 required cases. Its cases and scoring rules are separate.

## How close was timing?

| Selected forecast | Cold | Warm |
|---|---:|---:|
| Median absolute relative p95 error | 7.51% | 2.75% |
| Mean signed p95 error | +22.00 ms | +8.79 ms |
| Complete pairs within 20% | 24/24 | 24/24 |
| Observations within the nine-draw range | 15/24 | 10/24 |

Only 25 of the 48 complete predictions matched both the winners and financial outcome. The range across draws is a sensitivity diagnostic. It has no promised statistical coverage. Three repeats per setting, fixed execution order and a single host limit inference. Do not extrapolate the timing figures to another installation.

For the [warm counterexample](cases.md), run `python examples/verify.py`. All 16 payments arrived together. Reconciliation latency uses the decision time for a confirmation and the recorded transfer time for a refund. The p95 is the nearest-rank observation. Absolute relative error divides the absolute difference by observed p95. The recorded pair comes from source revision `7712ffc02ac63df88ebcc281b42ada6be361bab8`. The sample is deliberately a failed prediction. Its files contain enough information to verify that comparison, without the complete study population.

## Inventory

A set of 52 checks reused recorded schedules. That tests consistency given a schedule. Twelve earlier dispatch probes and a subsequent 24-run investigation let SQL run on its own clock. The latter used two seeds, two arrival gaps, three capacity plans and two repetitions at eight wall milliseconds per tick.

All 24 runs completed with the checked safety conditions intact. Only four matched order status, quantities, deadlines and final free stock. The model predicted 156 shipped units across the panel and the reference shipped 120. No simulation result in the [example](cases.md) establishes independent scheduling accuracy.

## Local performance and stress

These measurements describe bounded experiments on a Windows desktop. They are not service-level targets. The search measurements used one warmup and three samples per grid. The reported nearest-rank p95 is the maximum of the three samples.

| Interactive search | Median | p95 |
|---|---:|---:|
| 18 booking candidates | 313.3 ms | 316.6 ms |
| 12 inventory candidates | 252.0 ms | 268.7 ms |

All 48 checked root, nested and inventory candidate rows matched the individual reconstruction path. In eight active cancellation probes, the median time from close to admission-slot release was 2.32 ms. UI timing and process termination are distinct. The dense overview displayed 160 bars for 576 individually selectable events.

A separate offline stress harness counted calendar entries, recorded transitions and business completions independently. At the largest completed business tiers it measured

| Path | Entries processed | Journal rows | Dispositions or shipments | Median process time |
|---|---:|---:|---:|---:|
| Booking | 99,999 | 49,999 | 33,333 | 1,919 ms |
| Inventory | 101,924 | 51,922 | 23,079 | 1,865 ms |
| Calendar only | 1,000,000 | — | — | 3,879 ms |

The original large inventory attempt timed out. Incrementally maintaining reservation totals improved audit cost. The optimized result appears above. The resource budget ruled out escalating either business workload to a million entries. Calendar-only measurements do not measure transactions.

To inspect the counters on a smaller workload, run `python lab/stress.py booking 1000 scale` or `python lab/stress.py inventory 1000 scale`. The target is approximate. A child has a 512 MiB memory limit and the parent imposes an 18-second deadline. Timings depend on hardware, instrumentation and host load. Treat errors or skipped tiers as missing measurements.

## Recalculate the results

[validation.csv](../examples/validation.csv) contains the 72 held-out booking observations for the selected model and 24 independently timed inventory observations. It excludes calibration, model selection, raw traces and personal data. Blank cells indicate unavailable or inapplicable values. The original booking forecast is paired with each of the three observations for its condition.

- **Booking.** The case ID encodes seed, condition, session and repeat. Use `required=1` to exclude the 12 missed-marker controls. Keep the 12 zero-retry observations for group scoring and exclude them from complete-pair timing. Use forecast minus observed for signed bias. The low and high bounds come from the nine forecast draws.
- **Winners.** Eight characters correspond to slots 0 through 7. A means the even payment ID, B its odd successor and x no winner. The two cents columns give settled refunds. An exact match also requires agreement across the full money ledger and reconciliation state, recorded as `financial_match` and `progress_match`.
- **Group results.** Count a group once. Its pass and eligibility flags repeat on each row. For complete race groups the supplied mean total variation, confirmation gap and settled-refund fraction summarize the original draw comparisons. The table supports checking scores and thresholds. It does not contain every draw or the full ledger needed to reconstruct each summary.
- **Inventory.** The case ID encodes seed, gap, target and repeat. The units columns count shipped units. The exact flag compares the full final state. Equal units alone do not imply an exact match.

Run this with Python from the repository root.

```python
import csv, statistics
from pathlib import Path

with Path("examples/validation.csv").open(encoding="utf-8", newline="") as f:
    rows = list(csv.DictReader(f))
book = [r for r in rows if r["required"] == "1"]
pairs = [r for r in book if r["complete"] == "1"]
inventory = [r for r in rows if r["domain"] == "inventory"]
groups = {r["group"]: r for r in book}


def error(row):
    return abs(float(row["forecast_ms"]) / float(row["observed_ms"]) - 1)


print("Within 20%", sum(error(r) <= 0.20 for r in pairs), "of", len(pairs))
print("Exact business outcomes", sum(int(r["exact"]) for r in pairs))
print("Groups passing", sum(int(r["group_pass"]) for r in groups.values()), "of", len(groups))
print("Eligible", sum(int(r["eligible"]) for r in groups.values()))
for session in ("cold", "warm"):
    sample = [r for r in pairs if session in r["group"]]
    print(session, "median error", round(100 * statistics.median(map(error, sample)), 2))
print("Exact inventory states", sum(int(r["exact"]) for r in inventory), "of", len(inventory))
print("Units", *(sum(int(r[key]) for r in inventory) for key in ("forecast_units", "observed_units")))
```

The expected counts are 48 of 48 within timing tolerance, 25 exact business outcomes, 18 of 20 required groups passing, zero eligible groups and four exact inventory outcomes out of 24. The units totals are 156 predicted and 120 observed.
