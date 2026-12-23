# Changelog

## [4.3.0] — Restart-Durable Handoff & Collectible Cards (D2)

Three-track continuity release built on top of `v4.2.0` (`cdee397`), adding restart-durable WAL records, a two-shard fencing-epoch escrow handoff protocol, and the first executable D2 domain reference (`collectible_cards`).

### Added

- **Track A — Restart-Durable Lifecycle & Reconciliation Records:** Append-only, `fsyncSync`-aware JSONL WAL (`WalDurabilityLog` in `src/adapters/wal_durability.ts`) with SHA-256 hash chaining per record, deterministic startup recovery (`recoverFromLog(...)`), torn-tail/tamper detection, cross-restart quarantine of in-flight/lost-ack operations, conflicting `operation_id` rejection, and `WalTransitionStore` (`src/adapters/wal_transition_store.ts`).
- **Track B — Cross-Shard Escrow & Handoff Protocol:** Two-shard state machine (`ShardCustodyNode` and `CrossShardEscrowProtocol` in `src/handoff/cross_shard_escrow.ts`) implementing `PREPARE_ESCROW`, `HANDOFF_COMMIT`, `FINALIZE_RELEASE`, and fail-closed `QUARANTINE` with monotonic fencing epochs, SHA-256 receipt/ack/release digests, strict asset conservation verification (`verifyAssetConservation`), and Track A WAL restart recovery.
- **Track C — Collectible Cards (`D1 → D2`):** Executable D2 reference adapter (`CollectibleCardDomain` in `src/domains/collectible_cards/card_domain.ts`, types in `src/domains/collectible_cards/types.ts`) over shared `InMemoryEconomyLedger`, `EscrowService`, and `ShardTransitionFSM` plus Track A/B durability and handoff: distinct card copy IDs (`CC-01`), caller-seeded deterministic pack opening (`CC-02`), escrow-locked player-to-player trades with bounded restart reconciliation (`CC-03`), cross-shard transfers, and derived read-only projections (`CC-04`).
- Updated [domain registry](domains/DOMAIN_REGISTRY.md) and [Collectible Cards specification](domains/collectible_cards/README.md) to **D2 — Executable Reference** while keeping the other 6 domains at **D1 — Specified**; recorded evidence in [v4.3.0 qualification](docs/v4.3.0-qualification.md).
- Added 25 adversarial qualification tests across `tests/durability/wal_durability.test.ts` (9), `tests/handoff/cross_shard_escrow.test.ts` (7), and `tests/domains/collectible_cards.test.ts` (9).

### Qualification and compatibility

- `131/131` automated tests (`106` v4.2.0 baseline + `25` Track A/B/C tests), `5/5` configured simulations, `8/8` standalone adversarial scenarios, `3/3` valid fixtures, and `0` continuity validation errors/warnings.
- Corrective coverage adds short-write and writer-lock checks, ambiguous append recovery, pack/trade crash-prefix reconciliation and an independent inventory/ownership check.
- Initial qualification recorded `23` explicit Track B conservation assertions + `21` explicit Track C supply-conservation assertions (`44` explicit assertions alongside per-step protocol checks and supply sweeps).
- Package and lockfile root metadata advance to `4.3.0`; `0` new npm dependencies added; all `29` root exports in `src/index.ts`, normative `contracts/`, `1.0.0` fixture `schemas/`, and `examples/` remain unchanged; strict decoupling from `AILEE-Trust-Layer` preserved.

### Boundaries and remaining work

- Cooperating local POSIX writers and simulated two-shard handoff schedules only; unresolved partial pack openings require forensic reconciliation, and atomic visibility across separate runtime components is not established; no distributed multi-host consensus, network transport, or production distributed atomic settlement.
- Remaining 6 domains remain honestly at `D1 — Specified`; Collectible Cards remains strictly game-only and monetization-neutral.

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
