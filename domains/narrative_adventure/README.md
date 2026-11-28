# Narrative Adventure

- **Domain ID:** `narrative_adventure`
- **Maturity:** D1 — Specified
- **Claim scope:** Canonical player story history, quest outcomes, branch decisions and versioned narrative projections across worlds.

## 1. Purpose and intended application

Preserve meaningful story progression in original adventures that span sessions, instances and worlds. A player can experience different narrative presentations without resetting their canonical timeline or changing who owns an asset, which world is authoritative, or whether a transition is confirmed.

## 2. Current implementation maturity

**Existing guidance:** [Narrative Timeline Layering](../../docs/narrative-timeline-layering.md) defines a canonical per-identity timeline, world projections, isolated instance narrative, forward-only updates and confirmation-aware failure handling.

**Verified shared reference:** The fixture validator tests generic dependency and timeline-order checks; hybrid replay tests fixed ordered action/life events. Neither implements a quest system, branching-story interpreter or durable narrative timeline. D1 extends the existing guidance; D2 requires a domain-specific canonical state/projection adapter. See the [registry](../DOMAIN_REGISTRY.md) and [baseline evidence](../../docs/domain-architecture-baseline.md).

## 3. Existing reusable infrastructure

- [Identity contract](../../contracts/identity-persistence.contract.md) and [player identity schema](../../schemas/player-identity.schema.json) anchor a player's canonical narrative without making a timeline part of the identity authority itself.
- [Narrative timeline guidance](../../docs/narrative-timeline-layering.md) separates continuity, narrative and presentation layers; [world transition contract](../../contracts/world-transition.contract.md) and [FSM](../../src/core/transition/fsm.ts) define confirmation and rollback boundaries.
- [Continuity validator](../../src/continuity/validator.ts) supports generic dependency references and chronological checks where available; [validator-rule tests](../../tests/continuity/validator.rules.test.ts) are finite fixture checks, not validation of narrative branches.
- [Hybrid replay](../../src/worldshards/hybrid/HybridWorldShard.ts) and [logical-time orchestration](../../src/simulation/ShardOrchestrator.ts) are reference mechanisms for ordered state reconstruction. No narrative event source is accepted by the current typed ontology.

## 4. Domain-specific responsibilities

Proposed logical contracts (not new schema fields or exports):

| Record/operation | Continuity responsibility |
| --- | --- |
| Canonical timeline | Key by `identity_id` and a stable story/timeline reference; keep timeline/rule/content version, admitted decisions, completed arcs and ordered event history. Advance monotonically through validated operations. |
| Quest completion | Stable quest/content reference, prerequisite evidence, identity, accepted completion/event ID and operation change ID. Record the completion once for the declared quest instance/repeatability policy; any proposed reward requires an independent authorized settlement. |
| Branch decision | Stable decision/branch-point ID, compatible predecessor and permitted outcome. Commit an explicit player decision once; retain chosen path and support intentionally parallel arcs without contradictory exclusive branch states. |
| Narrative projection | Derived world/instance view from the canonical timeline and compatible content version; local flashbacks, previews and alternate viewpoints cannot rewrite canonical history. |
| Transition-linked progress | Bind proposed advancement to the relevant confirmed transition and prior timeline version if it depends on a handoff; a world entry alone is not a story update. |

## 5. Explicit non-goals

No quest/content authoring engine, branching logic engine, dialogue or cutscene system, NPC behavior, story design, narrative rewinds of canonical history, gameplay balance, reward design, identity issuance, ownership authority, economy implementation or monetization.

## 6. State and authority boundaries

| State | Authority and write boundary |
| --- | --- |
| Identity, assets, economic records and transition state | Shared authorities; narrative state consumes scoped references and may submit a separate eligible proposal. It cannot bypass their contracts. |
| Canonical decisions, quest completion, branches and timeline versions | Proposed narrative authority; validates prerequisites/branch policy, identity and event/operation binding before committing. |
| Story content, quest definitions and compatibility mappings | Host content authority supplies versioned definitions and explicit mappings. A changed definition does not erase existing decisions. |
| Instance override, dialogue, scene state, flashback or projected world appearance | World/presentation authority; derived or transient. No direct write to the canonical timeline. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants) and the existing narrative guidance:

- **NA-01 (WSC-01/04/05/06/09):** One authoritative timeline per identity for the declared story scope. Accepted decisions/completions are versioned, auditable and idempotent; canonical history advances forward only.
- **NA-02 (WSC-03/04/09/11):** Validate prerequisites and mutually exclusive branches before commit. Parallel arcs and non-linear discovery are permitted only under explicit policy; a local projection is never canonical history.
- **NA-03 (WSC-03/07/08/12/13):** No narrative flag or quest completion directly mints, consumes, transfers or unlocks an authoritative asset/entitlement, changes economic state or confers world authority. Submit a distinct authorized operation under the corresponding contract.
- **NA-04 (WSC-05/08/11):** Transitions neither implicitly advance nor reset narrative state. If story advancement is tied to a confirmed transition, an interrupted/unconfirmed transition exposes no partial canonical story effect; recovery uses the recorded intent.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Repeat completion or conflicting branch decision | Return existing receipt for matching intent or refuse contradictory/stale update; retain the confirmed timeline and explicit branch history. |
| Content version no longer maps a completed quest or branch | Preserve canonical decision IDs/history and record the unsupported projection; require reviewed mapping rather than resetting progression. |
| Instance or world handoff fails before confirmation | Discard or hold the transient projection and pending story intent; retain the prior confirmed timeline. |
| Confirmed progression or paired reward acknowledgement is interrupted | Reconcile from the accepted timeline/operation and independent reward receipt under their respective authorities; never re-complete a quest or undo confirmed history to recreate a reward. Do not show partial linked outcomes as completed. |

## 9. Proposed validation strategy

Future synthetic tests use an original versioned story graph, fixed decision/completion IDs, ordered inputs and independent reward/transition evidence. Generic dependency tests do not prove these cases.

| Cases | Assertions |
| --- | --- |
| Valid prerequisite/branch, duplicate completion, invalid or conflicting branch (NA-01/02) | Exactly one accepted forward update; denied/conflicting input leaves canonical state intact. |
| Ordered replay of parallel arcs, split worlds and old content-version mapping (NA-01/02) | Same semantic timeline and decision receipts; no incompatible projection rewrites history. |
| Project flashback in one instance and a different context in another (NA-02/04) | No canonical mutation or leaking local state into another instance. |
| Quest reward proposal with or without authoritative grant/economic evidence (NA-03) | No direct identity/ownership/economy write from narrative; only independently authorized effects reconcile once. |
| Interruption before/after confirmation and delayed replay (NA-04/03) | Prior timeline or one consistent final admitted effect, no implicit advancement or partial final story/reward state, auditable resolution. |

## 10. Cross-domain interoperability requirements

Narrative Adventure may consume confirmed world transition, discovery or match/race outcome references and produce read-only story projections for Life Simulation, Action Simulation or Open World. The receiving domain decides how to render them; the canonical timeline and foundational identity, ownership, economy and transition authorities remain independent. Require explicit capability, source and version bindings; do not conflate narrative time with shard-authority lifecycle or event delivery order. Unsupported branch/content mappings preserve history at the narrative authority rather than imposing an alternative timeline.

## 11. Future implementation milestones

- D2: define a versioned timeline, decision/completion admission and projection contract; implement a bounded adapter with explicit transition-aware persistence and independent reward proposals.
- D3: validate branch/prerequisite consistency, replay, projection isolation, interrupted transition recovery and separation from asset/economy authority.
- D4: demonstrate an original narrative adventure spanning two worlds in which a confirmed story choice persists through migration, both worlds project it appropriately, and no unauthorized asset or economy effect occurs.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts and guidance: [narrative timeline layering](../../docs/narrative-timeline-layering.md), [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md), [shard transition](../../docs/shard-transition.contract.md).
- Schemas: [player identity](../../schemas/player-identity.schema.json), [asset ownership](../../schemas/asset-ownership.schema.json), [world shard](../../schemas/world-shard.schema.json), [transition outcome](../../schemas/transition-outcome.schema.json). No narrative schema exists.
- Runtime: [continuity validator](../../src/continuity/validator.ts), [unified event](../../src/ontology/UnifiedEvent.ts), [hybrid replay](../../src/worldshards/hybrid/HybridWorldShard.ts), [transition FSM](../../src/core/transition/fsm.ts).
- Existing evidence: [validator rules](../../tests/continuity/validator.rules.test.ts), [deterministic replay](../../tests/hybrid/deterministic_replay.test.ts), [CLI integration](../../tests/continuity/validate.cli.integration.test.ts), [transition-store contracts](../../tests/contracts/transition_store.contract.test.ts). No canonical narrative or branching-state tests exist.
