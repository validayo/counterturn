# Architecture and contracts

The workbench has two execution paths. Interactive runs use a deterministic calendar. Independent observations come from a separate PostgreSQL harness. An offline empirical clock can produce archived forecasts. It is absent from the interactive model selector.

```mermaid
flowchart TB
    subgraph Local[Local workbench]
        UI[React and TypeScript] -->|Bounded JSON| HTTP[Python loopback service]
        HTTP -->|Run or continue| Child[Isolated scenario process]
        HTTP -->|One handle per grid| Search[Bounded search process]
        Search --> Prefix[Reconstructed parent and checkpoint]
        Child --> Prefix
        Prefix --> Booking[Booking calendar]
        Prefix --> Stock[Inventory calendar]
        Booking --> Checks[Contract checks and metrics]
        Stock --> Checks
        Checks -->|Events and results| UI
    end
    subgraph Separate[Optional independent reference]
        SQL[Disposable PostgreSQL clusters] --> Recorded[Recorded observations]
        Frozen[Frozen forecasts] --> Scores[Paired scores]
        Recorded --> Scores
    end
    Scores -->|Read-only study file| UI
```

## What a checkpoint means

A seed and configuration materialize demand. The calendar orders completions and dispatch using virtual time and stable event ordering. A checkpoint captures a supported boundary after the completions and dispatch for that instant. It carries the accumulated state, ready and scheduled work, attempts already in service, resource state and prior history.

The workbench sends an ordered recipe. Each step identifies the parent, checkpoint, time, worker target and rule change. The server reconstructs the parent, freezes the cut and checks the supplied identities before continuing. An edited parent or stale checkpoint is rejected. A fingerprint is a reproducibility check, not proof that an imported observation is authentic.

- Existing attempts and scheduled retries keep their timing. Spent retries remain spent. Fixed delay is constant. Exponential delay doubles to a maximum of 480 ms. Jitter uses seeded draws within the corresponding cap.
- Added workers can take ready work at the boundary. Retiring workers finish active jobs and take no further claims. In-flight decisions can therefore differ from a run that started at the new capacity.
- Inventory holds retain their quantities and deadlines. Changes to reservation policy and lifetime apply prospectively.
- Up to four successive cuts are supported. Compare branches at equal virtual times. Event IDs and the first differing time need not identify the same business decision.

See [scenario reconstruction](../lab/scenario.py), [calendar primitives](../lab/engine.py), [booking execution](../lab/virtual.py) and [inventory execution](../lab/inventory.py).

## Booking

Each accepted payment has a known amount and slot. A valid disposition confirms or refunds it at most once. A slot may be confirmed once, before expiry. The race rule permits an eligible contender to win. Priority restricts the slot to its designated lowest payment ID. Expiry can leave a slot unclaimed. A lost acknowledgement is distinct from an unsuccessful commit. Duplicate delivery must not duplicate the business effect.

The [contract audit](../lab/contracts.py) checks identities, allocation, amounts, refund justification and settlement. The provider transfer and merchant acknowledgement are separate observations. Unresolved payments and unpaid obligations remain visible even when no safety rule was violated. A deadline-limited preview can also end while work is active. Neither an empty queue nor a safe ledger establishes successful recovery.

## Inventory

For each item, initial stock plus receipts equals free stock plus reserved units plus shipped units. Quantities must remain nonnegative and within each order's request. A shipment consumes a valid hold once, before cancellation or expiry. Release returns stock. A receipt can supply later demand. The audit maintains running reservation totals while checking the event journal. A safe run can still differ from the reference in which orders shipped.

## Search and comparison

A search independently reconstructs the selected prefix once, then evaluates an ordered grid. Each pull requests the next candidate from the same bounded process. No cache is shared across jobs. Cancellation terminates the child, closes its pipes and releases its slot. Already received rows remain usable. A partial frontier can change when more candidates are evaluated.

Booking rejects violations, incomplete reconciliation, missing objectives and missed outcome requirements. It minimizes p95, capacity time, busy time, attempts per delivery and recovery time. Inventory rejects unsafe or pending outcomes and candidates without shipment latency. It minimizes shipment p95, capacity time and empty-stock time while maximizing full orders and units shipped. A feasible candidate dominates another when it is at least as good on every objective and strictly better on one. The chart is a projection of this comparison. A frontier only describes the grid evaluated.

## Local boundary

The [HTTP service](../lab/workbench.py) listens on IPv4 loopback. It serves the built client, named replay exports, a fixed studies file, failure witnesses and synthetic execution endpoints. The browser may also open a local file without uploading it. Only use trusted, synthetic inputs.

The service checks host and origin, limits JSON requests to 2,048 bytes, bounds child output to 1 MiB and admits two workers at once. A grid has at most 24 candidates and a five-second lifetime including the time between pulls. Per-child memory is capped at 128 MiB. Large stress cases use a separate offline entry point.

There is no user authentication, tenant isolation or protection from a hostile local process. Keep it on loopback. Do not forward the port, feed it production data or attach it to production infrastructure.
