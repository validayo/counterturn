# Counterturn

Counterturn is a local engineering workbench for branching deterministic simulations, testing recovery strategies, and comparing predicted outcomes against independently executed systems.

[![Two booking timelines at the same checkpoint. One run exhausted its retries. The other reconciled 48 refunds.](media/refund-comparison.png)](https://validayo.github.io/counterturn/watch/#demo)

[Watch the 64-second demonstration](https://validayo.github.io/counterturn/watch/#demo) · [Follow the technical walkthrough](https://validayo.github.io/counterturn/watch/#technical)

Download the original videos ([demo](https://github.com/validayo/counterturn/releases/download/v0.1.0/demo.mp4) · [walkthrough](https://github.com/validayo/counterturn/releases/download/v0.1.0/technical.mp4)) or the English captions for the [demonstration](https://github.com/validayo/counterturn/releases/download/v0.1.0/demo.vtt) and [walkthrough](https://github.com/validayo/counterturn/releases/download/v0.1.0/technical.vtt)

## Start with a failure

A booking service loses database access for 500 ms. Its workers use all their retries in 360 ms. Return to the first timeout, keep the same retry budget and space out the remaining attempts. All 48 payments reconcile, but every reservation has expired. Recovery meant issuing refunds.

Use the workbench to inspect events, fork a running workload and compare branches on the same clock. Try different worker counts, retry delays and reservation rules. A bounded search separates rejected runs from the remaining trade-offs. The Validation workspace shows independently recorded evidence alongside its original forecast.

## Quick start

Use a maintained Python installation and Node.js 22.20 with npm. The synthetic path was checked with Python 3.12, 3.13 and 3.14. From the repository root, run

```sh
npm --prefix web ci
npm --prefix web run build
python lab/workbench.py
```

On Linux, use `python3` if needed. On Windows PowerShell, use `npm.cmd` if script execution is restricted. Open `localhost:4173` in a browser. In a clean checkout, the first screen offers an import. Choose **New experiment → Retry pressure → Run experiment**. Synthetic experiments need no database, account, archived run or Python package installation.

Run `python examples/verify.py` from the root to reproduce both branches and check the archived figures. For the comparison table, choose **Validation → Open studies** and select [study.json](examples/study.json). The top-level experiment importer uses a different format.

## How it fits together

```mermaid
flowchart LR
    Browser[React workbench] -->|Synthetic inputs| Local[Loopback Python service]
    Local --> Worker[Bounded child process]
    Worker --> Calendar[Virtual event calendar]
    Calendar --> Audit[Booking or inventory checks]
    Audit -->|Results| Browser
    SQL[Separate PostgreSQL runs] --> Evidence[Archived observations]
    Evidence -->|Read only| Browser
```

## What the experiments established

In a held-out booking study, all 48 complete timing comparisons were within 20% of the observed p95. Only 25 of those 48 matched winners and financial outcomes exactly. Two of 20 required prediction groups failed. **No policy qualified for recommendation.**

In a separate inventory test, all 24 independently timed runs preserved the checked safety and completion conditions. Only four matched the simulated final state exactly.

[Recalculate the principal counts](docs/evidence.md#recalculate-the-results) from the included case table.

These are synthetic, bounded experiments. Archived evidence applies to its recorded conditions. A custom branch has no independent validation. Keep the service on loopback and use synthetic inputs only. This experimental workbench is unsuitable for production use. macOS and live screen-reader interaction remain unverified. No WCAG conformance is claimed.

## Further reading

- [Operate the workbench and run the tests](docs/guide.md)
- [Reproduce the three case studies](docs/cases.md)
- [Execution semantics, contracts and trust boundaries](docs/architecture.md)
- [Study design, negative findings and performance](docs/evidence.md)
- [Third-party notices](THIRD-PARTY-NOTICES.txt)

## License

Copyright (c) 2026 Ayodeji Adigun.

The [MIT License](LICENSE) covers the original Counterturn source, tests, documentation, synthetic examples and evidence, illustrations, recordings and captions owned by the copyright holder. [Third-party components](THIRD-PARTY-NOTICES.txt) retain their own licenses. The grant excludes private archives and grants no trademark rights. Preliminary name screening does not establish trademark clearance.
