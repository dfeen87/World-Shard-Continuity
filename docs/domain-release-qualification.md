# Domain Architecture — Release Qualification Gate

**Follow-up:** 2026-12-21. **Scope:** PR #29, Phase 1 documentation-only. **Disposition:** Phase 1 architecture review can proceed; runtime continuity qualification and publication of the next release remain pending. This record supplements, rather than replaces, the [November baseline audit](domain-architecture-baseline.md).

For subsequent bounded runtime corrections and qualification, see [Phase 2A — Shared Reference Lifecycle Integrity](shared-lifecycle-qualification.md). The witnesses below describe the original Phase 1 checkpoint.

## Verified checkpoint

- Audited feature HEAD `b45cc58e724b89567196d7b7e3c56e84b7d7bbad`, one commit ahead of current remote main `ba7ee2177d1e388b2992e242ab4e9aa04cfdf2f5` at inspection; no source, contract, schema, package, workflow or test changes in the existing Phase 1 diff.
- The exact feature head's hosted [CI](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/46142748672) and [Continuity Validation](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/46142748723) were independently retrieved and reported successful.
- Fresh local macOS run on Node 24.3.0 / npm 11.4.2: lockfile install (26 packages), typecheck, build, all three fixtures, all four configured simulations, and 35/35 tests passed. The separate fixture CLI reported three parsed entries, zero errors and zero warnings. Additionally repeated the full standard suite and separate continuity validator using Node 20.20.2 (same major as hosted CI): 35/35 tests, 3/3 fixtures, 4/4 simulations, typecheck/build and continuity validator passed. Neither local environment replaces hosted qualification on a future integrated commit.
- Re-ran every existing adversarial scenario for both reference stores; 4/8 passed and 4/8 failed, matching the November audit. The separate airport example still fails its outdated duplicate-prepare assertion. Neither diagnostic is part of the current normal CI gate.

| Scenario | In-memory | Fake-Redis adapter |
| --- | --- | --- |
| Duplicate Storm | FAIL — asset must be active to escrow | FAIL — asset must be active to escrow |
| Partial Confirmation Failure | PASS (failure before confirmation starts) | PASS (failure before confirmation starts) |
| Delayed Replay | FAIL — cannot commit in committed state | FAIL — cannot commit in committed state |
| Update Contention | PASS | PASS |

The passing partial-confirmation case does not cover interruption between escrow release, status persistence and audit delivery. The fake Redis adapter does not exercise a real Redis service or distributed workers.

## Additional witnessed contract violations

Three small probes used the existing FSM, fresh store/escrow objects, an in-memory audit sink and empty protected-asset lists. Each witness was observed on both the in-memory and simulated Redis paths (six failing property/store cases), under Node 24.3.0 and again under Node 20.20.2. These probes isolate state and change-ID behavior from asset transfer.

| ID | Required property | Actual observation, both stores | Risk |
| --- | --- | --- | --- |
| RQ-01 | Same mutation ID must be bound to the same intent (WSC-05). | A second prepare with a different identity and destination but the first prepare's ID returned the original transition rather than rejecting conflicting reuse. | Incorrect association of an operation with another identity or destination; not evidence of authenticated access or actual data exposure. |
| RQ-02 | A mutation ID is bound to one lifecycle operation (WSC-05). | Commit invoked with its own transition's prepare change ID returned successfully with status still `prepared`. | An operation can appear accepted without completing the requested lifecycle step. |
| RQ-03 | Confirmation and rollback must be mutually exclusive terminal outcomes (WSC-03, WSC-08). | Concurrent confirm and rollback both fulfilled; one returned `confirmed`, one `rolled_back`. Final stored state was `rolled_back`, with both terminal audit events recorded. | Violates confirmed-state irreversibility and produces contradictory authority evidence. |

Code inspection: the FSM checks lifecycle state before awaiting other operations, and its update callback then writes a new status without rechecking the current state. Redis version retries reapply that same callback. Prepare reads the change ID before acquiring escrow and persisting the record; a found record is returned without checking the requested intent. Commit checks state before resolving same-operation replay, and later checks only the transition ID when a change ID already exists.

These are bounded reference-runtime observations, not deployment exploits or proof of every possible schedule.

## Reproduce new witnesses

Run from the repository root after a lockfile install. The script prints actual outcomes instead of altering or repairing the implementation.

```sh
node --loader ts-node/esm/transpile-only --input-type=module <<'JS'
import { storeFactories } from './sim/adversarial/scenarios.ts';
import { ShardTransitionFSM } from './src/core/transition/fsm.ts';
import { EscrowService } from './src/economy/escrow.ts';
import { InMemoryEconomyLedger } from './src/economy/in_memory_ledger.ts';

for (const factory of storeFactories) {
  const fresh = () => {
    const store = factory.create(), events = [];
    return {
      store, events,
      fsm: new ShardTransitionFSM({
        transitions: store,
        escrow: new EscrowService(new InMemoryEconomyLedger()),
        audit: { record: async e => events.push(e) }
      })
    };
  };
  let { fsm, store, events } = fresh();
  let t = await fsm.prepare('test', 'p1', 'A', 'B', [], 'prep');
  const conflict = await fsm.prepare('test', 'p2', 'A', 'C', [], 'prep')
    .then(x => ({ accepted: true, identity: x.identity_id, to: x.to_shard }),
          e => ({ accepted: false, error: e.message }));
  const phase = await fsm.commit('test', t.transition_id, 'prep')
    .then(x => ({ accepted: true, status: x.status }),
          e => ({ accepted: false, error: e.message }));
  console.log(JSON.stringify({ store: factory.name, conflict, phase }));

  ({ fsm, store, events } = fresh());
  t = await fsm.prepare('test', 'p1', 'A', 'B', [], 'prep');
  await fsm.commit('test', t.transition_id, 'commit');
  const outcomes = await Promise.allSettled([
    fsm.confirm('test', t.transition_id, 'confirm'),
    fsm.rollback('test', t.transition_id, 'rollback', 'failure')
  ]);
  console.log(JSON.stringify({
    store: factory.name,
    outcomes: outcomes.map(o => o.status === 'fulfilled'
      ? { accepted: true, status: o.value.status }
      : { accepted: false, error: o.reason.message }),
    final: (await store.get(t.transition_id)).status,
    audit: events.map(e => e.type)
  }));
}
JS
```

## Phase 2A acceptance gates (proposed, not executed)

| Gate | Required evidence before promoting shared continuity claims |
| --- | --- |
| G1 — intent-bound receipts | Identical prepare/commit/confirm/rollback retries reuse the correct disposition, including delayed retries; cross-operation or changed identity/destination/assets/reason reuse is rejected without writes. Establish policy for historical IDs and compatible callers. |
| G2 — one legal lifecycle winner | Force stale reads and competing confirm/rollback, commit/rollback, duplicate or conflicting writes on both store paths; exactly one competing terminal operation wins, no illegal successor, one corresponding semantic audit outcome. Recheck state within authoritative atomic mutation. |
| G3 — escrow and recovery | Race duplicate prepare and distinct operation IDs for the same protected asset; assert one valid hold, no orphaned hold or transition, no double grant or release. Inject interruption before/after hold, persist, release and audit; recover or explicitly report an unresolved operation. Do not equate local serialization with distributed atomicity. |
| G4 — permanent regression | Include all existing adversarial cases and new counterexamples in automated tests; verify rejection causes and durable state/audit/ownership postconditions, including negative controls. Fix the separate stale airport expectation only against the actual contract. |
| G5 — compatibility and claims | Preserve historical identity and schema meanings, existing legal transitions and root exports; check package/lock and compatibility fixtures. Qualify reference-store results explicitly; leave live Redis, cross-process durability, production deployment and domain-specific D2–D4 promotion as separate obligations unless independently tested. |

## Release recommendation

The repository's [versioning policy](versioning-and-compatibility.md) permits a minor release for additive documentation and reference architecture expansion. **4.2.0** is a proposed eventual version for the domain architecture plus any separately reviewed, backward-compatible runtime corrections. No version assignment or release is made here. A change to normative transition semantics requires compatibility review and the appropriate version under that policy.

Do not describe the seven D1 specifications as operational domains or claim comprehensive continuity, replay safety, atomic settlement, or production readiness. Recommend completing Phase 2A and verifying the final integrated commit before publishing the next release. If Phase 1 is accepted independently, it is only an architecture specification checkpoint, and the runtime findings remain open. Do not change Phase 1 runtime, schemas, dependencies or version metadata to manufacture a green result.

No merge, tag, release, new domain implementation or runtime change is authorized by this record.
