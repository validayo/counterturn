# Three reproducible cases

From the repository root, run `python examples/verify.py`. It checks two deterministic branch fingerprints and recomputes a pair of recorded measurements. The same inputs are available through the workbench. Times in the first two cases use the simulation clock.

## 1 · A refund is a form of recovery

**Question** · Can a slower retry policy finish work that faster retries abandon?

1. In Design choose **Retry pressure**, then **Run experiment**. The seeded workload has 48 payments, eight workers, an initial 500 ms outage, duplicate deliveries and acknowledgement loss.
2. In **Select event**, choose event 0, the timeout at 5 ms. Choose **Checkpoint**. Eight attempts remain active.
3. Name the continuation. Keep eight workers, select **Exponential**, set **Retry budget** to **5** and **Base delay** to **60** ms. Choose **Run continuation**. The budget matters because the continuation form can start at a different value.

| Outcome | Fixed 1 ms | Exponential from 60 ms |
|---|---:|---:|
| Attempts | 576 | 472 |
| Reconciled payments | 0 | 48 |
| Settled refunds | 0 | 48 |
| Confirmations | 0 | 0 |
| End of execution | 360 ms | 1,024 ms |

The fixed policy exhausts all deliveries before service returns. Backoff leaves opportunities after recovery. The 150 ms reservation deadline still elapsed during the outage. The longer run resolves every financial obligation without keeping a single booking. The short run has no meaningful completion p95.

**Try a stricter goal.** Return to the original 5 ms checkpoint and open **Explore strategies**. Enter worker counts 2, 4, 6 and 8, budgets 3 and 5 and delay 60. Keep all three policies. This yields 24 candidates, 14 feasible under the default requirements. Require at least one confirmation and the expired reservations become decisive.

![The numerical strategy table and the filtered frontier](../media/strategy-frontier.png)

## 2 · Change future reservations while preserving existing holds

Choose **New experiment → Inventory allocation → Run experiment**. The seed is 73. Sixteen orders request 33 units across three items. Choose event 4 at 8 ms and take a checkpoint. Set **Worker target** to 4, **Future allocation** to **Allow partial shipment** and **New lifetime** to 40 ms. Run the continuation.

| Simulated outcome | Two workers, complete orders, 13 ms | Four workers, partial allowed, 40 ms |
|---|---:|---:|
| Full orders | 1 | 11 |
| Partial orders | 0 | 2 |
| Units shipped | 3 | 26 |
| Expired orders | 14 | 0 |
| Cancelled orders | 1 | 1 |
| Orders with insufficient stock | 0 | 2 |
| Shipment p95 | 8 ms | 14 ms |

Existing holds keep their original deadlines and quantities. The continuation ships more units even though p95 among shipped orders increases. Three inputs changed together, so the run cannot establish which change caused the improvement. Independent inventory testing used different seeds and matched only four of 24 final states.

![The inventory branch ships 26 units instead of three](../media/inventory-comparison.png)

## 3 · A close latency forecast with a different winner

In **Validation → Open studies**, select [study.json](../examples/study.json). The warm case `931-3-warm-0` used priority allocation, 16 simultaneous payments, a 90 ms outage and a two-to-four-to-one worker plan.

| Metric | Frozen forecast | PostgreSQL observation | Forecast minus observed |
|---|---:|---:|---:|
| Reconciliation p95 | 504.67 ms | 505.92 ms | −1.25 ms |
| Confirmations | 6 | 7 | −1 |
| Synthetic refunds | $240.11 | $205.40 | +$34.71 |

Payment 4 was eligible for slot 2 until 260 ms. The database decided at 256.33 ms. The model decided at 281.68 ms and refunded the payment. The p95 of 16 observations is the slowest observation under nearest-rank scoring. It cannot tell you whether a specific earlier payment beat its deadline.

The [recorded dispositions](../examples/dispositions.json) give each side's ledger rows as payment ID, slot, decision, cents and decision time. Transfer rows give payment ID, cents and settlement time. The verifier checks the counts, amounts and p95 from these records. It does not rerun the database or regenerate the fitted clock. This case belongs to one of two failed priority groups in the [full study](evidence.md). The overall gate failed and zero policies qualified.

![The validation table identifies the changed slot and the refund error](../media/priority-disagreement.png)
