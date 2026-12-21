# Phase 2A — Shared Reference Lifecycle Integrity

**2026-12-21.** Follow-up to [Phase 1's release qualification record](domain-release-qualification.md), based on its checkpoint `a4354c288888930b68752ee81e155d84fbc96c0e`. This is a bounded reference implementation and qualification, not a release, distributed transaction protocol, or domain adapter.

The subsequent [Phase 2A.1 reconciliation](lifecycle-reconciliation.md) records additional corrections and tests; this Phase 2A checkpoint remains a historical record.

## Implementation boundary

- A process-local FIFO operation queue is shared by FSM instances using the **same TransitionStore object**. The reference assumes a common escrow authority and operations that do not re-enter the FSM from its store or audit callbacks. The queue serializes admission, escrow work, mutation and audit; it is not a cross-process lock or a performance claim.
- Change IDs bind to their lifecycle operation and transition. Prepare explicitly compares identity, source, destination and the distinct protected-asset set (asset permutation is immaterial). Different operations and conflicting intents are rejected. The rollback reason is stored in the existing optional `failure_reason` field. Historical rollback records without a recorded reason cannot establish same-intent reason equality and fail closed on replay. Existing successful operation replays return the current recorded transition, not an invented historical snapshot.
- Lifecycle guards run inside the atomic store-update callback as well as before external effects. In-memory change-ID uniqueness and store update identity checks provide additional protection; the Redis adapter retains its CAS loop. External callers must not mutate lifecycle records directly.
- Process-local pending operation records retain a chosen prepare ID and terminal intent across tested store failures and pending audit delivery. Other lifecycle operations and FSM prepares for the same affected assets are blocked while the operation is unresolved. Retry the original change ID; do not create a replacement operation to bypass a pending receipt.
- Escrow release is bound to the original hold identities and expected asset set. Partial release recovery skips the actual released holds rather than releasing a newer hold on the same asset. Missing protected-asset receipts and owner/asset mismatches fail closed. Retained receipts consume memory and have no durable retention policy yet.
- `confirmWithDisposition` is an additive method used by the existing orchestration entry point to distinguish a new confirmation from a replay. A confirm replay containing a caller-supplied outcome is rejected, rather than repeating economic events or accepting new reward instructions. Recovery of interrupted economic settlement requires a separate durable receipt protocol. An exact lifecycle replay without an outcome can return the current status.

No schema/contract versions, package version, dependencies, root export names, existing event union or domain maturity levels are intentionally changed. Correcting the former contradictory or conflicting behavior implements the existing lifecycle contract rather than adding new transition states.

## Red-to-green verification

The original Phase 1 checkpoint reproduced 4/8 legacy adversarial case failures and three additional lifecycle violations on each store path. New tests for exact/conflicting retries, confirm/rollback races and the existing adversarial scenarios were run **before implementation**: 14/28 focused tests failed on the original runtime. The same initial focused suite passed after the core correction. Further partial multi-asset release fault tests initially failed on both stores, then passed after the original-hold receipt fix.

| Evidence | Qualified behavior |
| --- | --- |
| Existing adversarial reference matrix (also registered in normal `npm test`) | Duplicate Storm with 25 concurrent prepares/10 commits, pre-confirmation interruption, delayed replay, update contention; each on in-memory and fake Redis. Extra audit and change-ID assertions check exactly one prepare and commit in the storm. |
| Transition contract tests | Conflicting identity/destination/assets; cross-phase ID reuse; exact terminal retries; altered rollback reason; both confirm/rollback orderings (including two FSM instances sharing one store); stale-state mutation guard. |
| Fault injection | Before/after prepare persistence, before/after terminal persistence, audit failure before delivery, partial multi-asset release, missing escrow receipt, later asset reservation failure, distinct prepares contending for one asset. Assertions cover stored state, accepted/rejected results, asset status, change-ID binding and audit count. |
| Independent finite-state oracle | Eight command choices, all ordered length-three histories, two stores: 1,024 histories / 3,072 prefix operation comparisons. Oracle derives acceptance, status, receipt and audit count independently of implementation data; each rejected command must leave state and audit unchanged. Empty protected-asset sets isolate lifecycle logic. |
| Economic boundary | Confirm once, advance ledger last-change marker with a different event, reject both same and changed outcome on confirm replay without increasing currency. |
| Airport example | Exact duplicate prepare reuses the recorded transition and preserves the hold; altered destination is rejected. Added to configured `sim:all`. |

### Commands

```sh
npm ci
npm run ci
npm run sim:adversarial
npm run validate -- --root examples/fixtures --json
```

Final local run (macOS, Node 20.20.2): typecheck/build PASS, 3/3 fixtures, 5/5 configured simulations, 76/76 tests (35 original + 41 added), standalone adversarial runner 8/8 PASS, continuity validator 3 entries / zero errors / zero warnings, 29 root exports. Node 24.3.0 focused and standard test checks were also used during development. Hosted qualification is tracked separately on the exact proposed runtime PR commit.

The qualification uses synthetic fixtures. The "redis" test label denotes an in-process fake Redis adapter client, not a live Redis instance. The adversarial runner remains fail-fast; the test-suite registration executes each case as a separate test.

## Remaining obligations

- The same-process pending records and escrow snapshots are not durable. No multi-process/distributed locking, crash-resilient atomic hold + lifecycle + audit transaction, live Redis deployment, or cross-store recovery proof is provided.
- A partially released hold can be visible through direct lower-level access before terminal state persists. The reference FSM blocks new operations for those assets while pending, but arbitrary external ledger or store writers are outside this guarantee. A production authority must make partial effects recoverable and prevent publication until confirmation.
- Ambiguous ledger mutation/compensation failures, process restart, store unavailability, and lost audit acknowledgements after delivery still require durable reconciliation and an idempotent audit sink/outbox. Audit retry is not exactly-once delivery under ambiguous sink acknowledgement.
- Existing request_id TTL admission and general economy ledger last-change tracking are not durable exactly-once settlement. No authentication, actor authorization, real-money capability, or seven-domain executable implementation is added.
- All seven application specifications remain D1. Keep Phase 2B/domain adapter design, production settlement and wider recovery qualification separate. Versioning/release decisions require maintainer approval and final integrated evidence.

The corrections are intended to satisfy the observed reference lifecycle and adversarial gates, not establish unrestricted continuity for all world states or deployments.
