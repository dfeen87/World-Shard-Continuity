# Action Simulation

- **Domain ID:** `action_simulation`
- **Maturity:** D1 — Specified
- **Claim scope:** Continuity of admitted action events, portable character state, equipment and simulation handoffs.

## 1. Purpose and intended application

Preserve relevant character and asset state across action-oriented simulations and instances, including deterministic reconstruction of accepted events. Live movement, physics and moment-to-moment gameplay remain engine responsibilities; an observation is not a persistent mutation by default.

## 2. Current implementation maturity

**Verified reference:** The two-domain ontology translates `ActionSimEvent` into `UnifiedEvent`; the hybrid shard folds action payloads into actor attributes, supports bounded replay and participates in shared logical-clock coordination. Mesh translation and identity/gateway tests cover reference handoffs and representations.

**Proposed/unimplemented:** A durable character/checkpoint contract, equipment state tied to canonical ownership, authoritative action admission, durable replay receipts and confirmation-aware simulation migration. D2 requires those domain responsibilities, not merely event normalization and process-local replay. See the [registry](../DOMAIN_REGISTRY.md) and [baseline evidence](../../docs/domain-architecture-baseline.md).

## 3. Existing reusable infrastructure

- [`ActionSimEvent` and `translateActionSimEvent`](../../src/ontology/UnifiedEvent.ts) carry action type, physics payload, optional location and target. [Event tests](../../tests/hybrid/event_translation.test.ts) verify explicit-ID normalization.
- [`HybridWorldShard.replay`](../../src/worldshards/hybrid/HybridWorldShard.ts) applies an ordered sequence to isolated actor states, with step and final SHA-256 state hashes, and optional `maxEvents`. [Replay tests](../../tests/hybrid/deterministic_replay.test.ts) compare fixed normalized inputs and partial replay. It does not deduplicate delivery or sort causal order for the caller.
- [`ShardOrchestrator`](../../src/simulation/ShardOrchestrator.ts) coordinates registered shards on a logical clock; [tests](../../tests/hybrid/shard_orchestrator.test.ts) cover coordinated stepping and non-finite clock rejection, not deterministic distributed physics.
- [Ownership records](../../schemas/asset-ownership.schema.json) express asset scope, condition, provenance and transfer policy. [Mesh projections](../../src/assets/ProceduralMeshTranslator.ts) preserve representation IDs, including vehicle/decor mappings; they do not prove transfer eligibility.
- The shared [transition FSM](../../src/core/transition/fsm.ts), [instance gate controller](../../src/transitions/instance_gate/instance_gate_controller.ts) and hybrid gateway are reusable references for admission and handoff. No action-specific transition authority exists yet.

## 4. Domain-specific responsibilities

Proposed logical contracts (not exported types):

| Record/operation | Continuity responsibility |
| --- | --- |
| Admitted action event | Stable occurrence ID, canonical actor binding, authoritative source, type, logical order/time, payload version and allowed persistent effect. Validate the observation before committing it; bind any resulting mutation to a distinct stable change ID. |
| Character checkpoint | Key by canonical identity plus a stable character/profile reference if multiple characters are supported. Record a version, accepted event boundary and durable state; keep instance-only physics/temporary effects outside it. |
| Equipment state | Reference authoritative owned asset IDs, eligible slots and permitted persistent condition changes; equipment selection is a projection, not a grant or ownership change. |
| Simulation transition | Bind source and target, checkpoint/version, protected assets, policy compatibility and stable operation ID; preserve checkpoint and asset identity on confirmed handoff or rollback. |

## 5. Explicit non-goals

No physics solver, real-time action synchronization, game controls, behavior trees, equipment design, balancing, simulation rendering, networking, anti-cheat product, pricing or monetization. WSC does not decide whether a live gameplay action occurred; the authorized game simulation supplies that evidence.

## 6. State and authority boundaries

| State | Authority and write boundary |
| --- | --- |
| Live positions, physics, effects and current instance simulation | Local game authority; transient and not independently authoritative for persistent records. |
| Accepted action history and durable character checkpoint | Proposed domain authority; require versioned validated input and stable event/operation identity. |
| Equipment ownership and persistent condition | Shared ownership/ledger authority; the domain proposes permitted changes against current version and policy. |
| Player identity and residency | Shared identity and transition authorities; simulation tokens/character references cannot replace them. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants):

- **AS-01 (WSC-01/03/12):** Every admitted persistent action is bound to a canonical identity, character and authorized simulation; unrelated or unsupported domain observations cannot mutate the checkpoint.
- **AS-02 (WSC-04/05/06):** Distinct occurrences retain distinct event IDs; repeated delivery of the same occurrence cannot repeat a durable effect. A pinned ordered admitted log reconstructs the same semantic checkpoints and audit references.
- **AS-03 (WSC-02/07/11/13):** Equipment references never grant ownership; transient condition/effects are discarded or reconciled only under explicit authority. Unsupported representations preserve the original asset.
- **AS-04 (WSC-08/09):** Failed simulation handoff retains the last confirmed checkpoint; target authority and persistent changes require confirmed transition and compatible policy/version.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Duplicate or delayed action delivery | Resolve existing receipt or apply only as allowed by the declared causal order; never increment durable progress twice. |
| Character checkpoint is stale or action evidence unsupported | Reject or retain a pending record; do not overwrite current checkpoint or reinterpret it as another action. |
| Equipment missing, held or incompatible with target | Withhold selection/transfer; preserve canonical ownership and provide an explicit mapping disposition. |
| Instance fails before confirmation or after an acknowledged handoff | Before confirmation recover source checkpoint and held assets; after confirmation reload target receipt and reconcile idempotently without rollback. |

## 9. Proposed validation strategy

Planned domain cases use fixed synthetic ordered events, identities, initial checkpoint, asset versions and rule version. They extend, rather than replace, the current hybrid tests.

| Cases | Assertions |
| --- | --- |
| Admitted action versus wrong identity, domain or feature version (AS-01) | One authorized checkpoint update; no mutation from unadmitted evidence. |
| Independent translation with explicit IDs, duplicate/late/conflicting delivery, bounded replay (AS-02) | Stable occurrence and receipt IDs, no duplicate effects, same semantic state hashes for the same admitted sequence; ordering conflicts are explicit. |
| Equip owned versus unowned/held/unsupported assets and transient condition changes (AS-03) | Stable asset IDs and unchanged ownership; only approved persistent deltas pass ledger authority. |
| Interrupt transition before/after confirmation and retry; replay across compatible worlds (AS-04) | Durable checkpoint and protected assets recover consistently, exactly one authority and traceable outcome. |

## 10. Cross-domain interoperability requirements

The current LifeSim/ActionSim gateway may project an action asset into a life-world display or map a life-world object to an action representation. The target does not inherit ownership, permissions or durable action effects from the mesh. Tactical Multiplayer may consume finalized match evidence and Racing may consume race outcomes, but neither may treat a generic action log as a settlement or progression result. Bind canonical identities and assets, negotiate capabilities and contract versions, and preserve unsupported records at their owner. See the [event evolution proposal](../../docs/cross-domain-event-evolution.md) for the closed union and fallback-ID limitations of current translation.

## 11. Future implementation milestones

- D2: specify a versioned action-admission/checkpoint contract and equipment reference policy; implement a bounded adapter with stable IDs and explicit transition bindings.
- D3: validate replay receipts, causal ordering, authority isolation, equipment continuity, interrupted checkpoint/transition recovery and shared retry contracts.
- D4: demonstrate an original instance-to-hub integration that retains character/equipment state and reconstructs the confirmed checkpoint from a recorded action log.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts: [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md), [shard transition](../../docs/shard-transition.contract.md).
- Schemas: [player identity](../../schemas/player-identity.schema.json), [asset ownership](../../schemas/asset-ownership.schema.json), [transition outcome](../../schemas/transition-outcome.schema.json).
- Runtime: [unified event](../../src/ontology/UnifiedEvent.ts), [hybrid shard](../../src/worldshards/hybrid/HybridWorldShard.ts), [orchestrator](../../src/simulation/ShardOrchestrator.ts), [mesh translator](../../src/assets/ProceduralMeshTranslator.ts), [gateway](../../src/gateway/InterShardGateway.ts), [transition routing](../../src/transitions/executeTransition.ts).
- Existing evidence: [event translation](../../tests/hybrid/event_translation.test.ts), [deterministic replay](../../tests/hybrid/deterministic_replay.test.ts), [asset translation](../../tests/hybrid/asset_translation.test.ts), [orchestrator](../../tests/hybrid/shard_orchestrator.test.ts), [instance simulation](../../src/examples/simulate_instance_gate_transition.ts). Domain-specific durable checkpoint and equipment tests are unimplemented.
