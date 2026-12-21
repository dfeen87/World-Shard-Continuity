# Phase 2A.1 — Adversarial Scientific Reconciliation

**2026-12-21 | PR #30 follow-up.** Base: `c1d0b744590481e3a89381e2d9a6d35382b8c9c3`. This qualification extends the [Phase 2A reference lifecycle report](shared-lifecycle-qualification.md) and preserves the prior red evidence. No new gaming domain, runtime dependency, schema, package version, or distributed transaction protocol is introduced.

## Witness-driven corrections

The following defects were observed in incrementally staged tests before each correction, not inferred from the final pass count.

| Witness group | Red evidence | Correction |
| --- | --- | --- |
| Detached state and receipts | Four of 48 transition/ledger/escrow tests and the separate identity snapshot test failed. A returned in-memory transition could be modified to appear committed, bypassing a lifecycle guard. Asset and identity records and escrow receipt objects leaked mutable aliases. | Snapshot on input, read, callback working copy, persistence, replay and returned result for the in-memory stores; isolate Redis asynchronous input/result snapshots; copy escrow receipts. Derive ledger versions from stored state, reject changing asset/identity keys. |
| Acknowledgement and compensation | Eight of 56 transition tests failed (four new cases on each store). Lost ledger acknowledgement could strand a hold, failed compensation was not flagged, and mutable audit input could corrupt a pending event. | Resolve a write only when its observed marker, owner and state match the intended mutation; unchanged synchronous prestate indicates no write. Unknown or unobservable hold/compensation outcomes produce `reconciliation_required` and retain pending intent/affected assets. Copy audit events on delivery and flag unacknowledged delivery. |
| Historical records and receipt immutability | Three of 60 transition tests failed: completed Redis imports indexed only prepare ID and both stores allowed overwriting admitted intent/receipt fields via direct update. | Index all stored change IDs atomically in the Lua put; enforce retained intent and receipt keys in both adapters. A stale Redis index fails closed. Legacy rollback records lacking a reason remain readable but cannot establish reason replay. |
| Terminal expiry metadata | One of 68 transition tests failed because importing a confirmed record created a pending escrow expiry. | Route put through the terminal-aware expiry handler, so a terminal import does not create a pending hold marker. |

These red counts are individual checkpoints with differing suite sizes and must not be added into a single original-suite denominator.

## Forced schedules and independent conservation checks

- Existing bounded oracle (retained): 8 command choices, all length-three sequences, 2 reference stores = **1,024 histories and 3,072 prefix comparisons**. It independently predicts legal moves, replay acceptance, stored state and audit cardinality.
- Added deterministic pause gates **before state persistence**, **after persistence but before acknowledgement**, and **before audit delivery**. For each gate and store, run six predefined ordered pairs (confirm/rollback in both orders, same-ID confirm and rollback retries, and commit/rollback in both orders). This produces **36 forced schedules** (3 × 2 × 6), checking each expected acceptance vector/final state/audit count.
- Each schedule protects two synthetic assets with quantities 3 and 4. Direct ledger observations at the paused boundary and completion verify a total of seven units, original asset identifiers, same owner, active terminal asset state and exactly one hold/release version increment per asset. This is bounded conservation, not proof for every quantity, failure schedule, or external writer.
- The paused boundary may expose a lower-level partial release; the competing reference-FSM operation must still wait for the first operation's authority. No sleep-based scheduling or scalability measurements.
- Additional fault tests force loss of acknowledgement after a real reference ledger mutation, unavailable receipt reads and failed compensation. When exact receipt evidence is unavailable, the reference process quarantines the original lock and affected assets. It does not fabricate a failed/successful result, recycle the operation ID or automatically repair unreachable authority.
- A sink that accepts a terminal event and then fails acknowledgement can receive that **same event twice** on retry; a sink mutation cannot alter the retained event. The test asserts state/asset effects do not repeat and the original terminal event content is identical, not exactly-once delivery. A durable, idempotent sink remains required.

## Compatibility and actual Redis store smoke

The reference records are data-only structured-cloneable snapshots; APIs still return mutable *copies*, never authority references. No normative contract/schema or package/lock changes. `store_integrity` is internal and not added to root exports. Existing recorded operation IDs are immutable; historical records lacking evidence retain their original contents rather than synthesizing it.

The optional `npm run sim:redis-smoke` launches a private temporary Redis server with TCP and persistence disabled. It tests real Lua multi-receipt put/collision handling, terminal expiry behavior, and a forced shared-version CAS collision with two adapter objects. The hosted workflow runs it after the normal test suite, installing **system test-only** Redis binaries when absent. This adds no runtime or npm dependency. It does not exercise distributed escrow or prove multi-process FSM safety.

Local live Redis initiation was attempted: the sandbox refused the new Unix-socket bind (`Operation not permitted`). No local real-server result is claimed. The hosted smoke is a separate qualification requirement on the exact new PR commit. Reference tests use fake Redis clients. The first hosted attempt ([run 50856743334](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/50856743334)) installed Redis 8.0.5, started the isolated server and passed the reference suite, but stopped before Lua assertions because redis-cli returned a raw INFO banner even in JSON mode. The smoke now requests raw INFO output explicitly; the corrected run must independently pass the store assertions.

## Final local evidence

Node 20.20.2 on macOS, clean lockfile install: typecheck/build PASS, **106/106 tests** (30 added beyond the preceding 76-test checkpoint), **5/5 configured simulations**, **8/8 standalone reference adversarial cases**, **3/3 fixtures**, continuity CLI 3 parsed records with zero errors/warnings. The optional live smoke source also passed a separate strict TypeScript check. Compared sorted root export names with a fresh build of the exact base commit: all 29 names identical. Git comparison confirmed unchanged contracts, schemas, lockfile and root index; package remains 4.1.0. Hosted results are separate from these local measurements.

## Verification commands

```sh
npm ci
npm run ci
npm run sim:adversarial
npm run validate -- --root examples/fixtures --json
# Optional POSIX environment with redis-server and redis-cli installed:
npm run sim:redis-smoke
```

## Remaining boundaries

The guarantees are conditional on the same store-object FIFO, common escrow authority, non-reentrant callbacks and a synchronous reference ledger. Receipt reads are not a distributed commit proof; delayed remote writes require durable operation receipts. Quarantine state and replay receipts are process-local, lack persistence/retention, and an unresolved quarantine requires external reconciliation; there is deliberately no reset/regrant escape hatch. Redis expiry metadata remains a separate, non-atomic reference aid rather than an authority or automatic release trigger. No general multi-record atomic settlement, restart durability, production deployment, real-money ledger, live game, authorization provider or D2–D4 domain promotion is claimed. Keep PR #29/30 stacked for review and final integrated CI; no tag, release or merge in this phase.
