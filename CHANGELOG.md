# Changelog

## [4.2.0] — Governed World Continuity

Research milestone: domain architecture foundation, shared reference lifecycle integrity, and bounded adversarial qualification (PRs #29 and #30).

### Added

- Seven game-domain specifications, a common maturity standard, domain registry, contribution template, dependency-aware architecture guidance and release gates. All seven remain D1 (Specified).
- Independent reference oracle covering 1,024 length-three histories and 3,072 prefix comparisons across two reference stores.
- 36 deterministic contention schedules spanning three pause boundaries and two store paths, checking lifecycle outcomes, audit observations and bounded conservation of two protected assets.
- Permanent regression coverage of eight reference adversarial case/store pairs; an optional isolated real Redis store smoke, exercised in hosted CI.

### Corrected

- Bound lifecycle change IDs to their admitted operation and intent; reject conflicting reuse and invalid terminal transitions.
- Serialize competing FSM operations sharing the same store object; preserve pending operation identity and the original escrow hold during tested failures.
- Detach reference transition, identity, ledger and escrow records from caller mutations; preserve stored keys and system-controlled ledger versions.
- Reconcile lost ledger acknowledgements using exact observed receipts; retain affected assets and pending intent when the outcome or compensation cannot be established.
- Retain immutable historical receipts, index imported receipt IDs atomically in Redis, reject conflicting or stale indexes and avoid pending expiry metadata on terminal imports.
- Preserve audit events against sink mutation; report ambiguous delivery as unresolved and do not claim exactly-once delivery.
- Correct the airport example's replay assertions without weakening the lifecycle contract.

### Qualification and compatibility

The qualified Phase 2A.1 runtime checkpoint (`2a13cf94cea8943947e3c63608bf6c010e1b9e88`) recorded:

- 106/106 automated tests, five configured simulations, eight standalone adversarial cases, three valid fixtures, and zero continuity validation errors or warnings.
- Hosted [CI](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/50868517962) and [Continuity Validation](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/50868518071) success.
- Actual isolated Redis 8.0.5 store smoke: atomic historical receipt indexing, terminal metadata and conflict protection, and forced two-adapter Lua CAS contention with one observed version mismatch and no lost update.

The package and lockfile root metadata advance to 4.2.0; the resolved dependency graph, 29 root export names, contract files and 1.0.0 fixture schemas are unchanged. Corrective rejection of conflicting or ambiguous operations intentionally tightens enforcement of existing reference guarantees. A legacy rollback record without a reason is readable but cannot establish a reason-bound replay.

### Boundaries and remaining work

Reference FIFO authority, pending records and quarantine are process-local. Actual Redis tests cover the store scripts only, not cross-process lifecycle or escrow authority. Restart-durable recovery, atomic multi-record settlement, general distributed ownership enforcement, exactly-once audit and production/game deployment are not qualified. AILEE integration and D2–D4 domain promotion remain future work.

See [Phase 1 qualification](docs/domain-release-qualification.md), [Phase 2A reference qualification](docs/shared-lifecycle-qualification.md), and [Phase 2A.1 evidence reconciliation](docs/lifecycle-reconciliation.md) for historical failed tests, evidence scope and residual obligations.
