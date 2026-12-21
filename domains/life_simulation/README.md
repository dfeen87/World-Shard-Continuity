# Life Simulation

- **Domain ID:** `life_simulation`
- **Maturity:** D1 — Specified
- **Claim scope:** Persistent identity, social/environmental state, personal assets and migration across life-simulation worlds.

## 1. Purpose and intended application

Preserve the player and their long-lived relationships, home, belongings and meaningful interactions as sessions, worlds, content and engines change. The domain covers continuity of those records, not simulation of daily life itself.

## 2. Current implementation maturity

**Verified reference:** LifeSim events can be normalized into `UnifiedEvent`, applied to a hybrid actor projection, replayed with fixed ordered events, and translated between the two legacy simulation representations. The hybrid tests exercise these slices, including identity token migration.

**Proposed/unimplemented:** Durable relationship and environment records, personal-state admission, authority binding between hybrid actors and player identities, and a transactional life-world migration adapter. These are necessary for D2; the process-local hybrid model is not a complete life-simulation domain. See the [registry](../DOMAIN_REGISTRY.md) and [baseline evidence](../../docs/domain-architecture-baseline.md).

## 3. Existing reusable infrastructure

- [Player identity](../../src/identity/types.ts) and [identity store](../../src/identity/store.ts) represent stable identities, profiles, scopes, entitlements and optional friends/groups. The shape does not implement a relationship service or authentication.
- [`translateLifeSimEvent`](../../src/ontology/UnifiedEvent.ts) normalizes interactions, target, location and attributes; [event tests](../../tests/hybrid/event_translation.test.ts) cover an explicit-ID translation.
- [`HybridWorldShard`](../../src/worldshards/hybrid/HybridWorldShard.ts) maintains actor attributes, recent interaction labels and event counts. Its [replay tests](../../tests/hybrid/deterministic_replay.test.ts) establish bounded ordered replay, not durable social state or duplicate suppression.
- [Asset ownership](../../schemas/asset-ownership.schema.json) supports property/item classes and scoped ownership. [Mesh translation](../../src/assets/ProceduralMeshTranslator.ts) maps home objects and character representations, including an explicit fallback, in [asset tests](../../tests/hybrid/asset_translation.test.ts).
- [Identity tokens](../../src/identity/CrossShardIdentityToken.ts), the [gateway](../../src/gateway/InterShardGateway.ts), shared transition FSM and escrow provide a migration reference and a separate authoritative transition pattern. The gateway alone is not transactional ownership transfer.

## 4. Domain-specific responsibilities

Proposed logical contracts (not exported types or new schema fields):

| Record/operation | Continuity responsibility |
| --- | --- |
| Personal state | Version a durable life-state record keyed by `identity_id`; admit a validated environmental or social outcome with a stable event/change reference and explicit allowed attributes. Session mood or position is not automatically durable. |
| Relationship state | Maintain a stable relationship reference, participant identity IDs, relationship kind, version and visibility/consent policy. An approved relationship command records the authorized change and respects both participants' scopes. |
| Home and belongings | Reference immutable ownership `asset_id` values, residence/scope and content mapping. A home view or inventory snapshot is rebuilt from authoritative records, not a second ownership ledger. |
| Migration request | Identify player, source/destination, eligible asset references, compatible personal/relationship-state versions and operation identity. Publish a scoped destination projection only after the continuity authority confirms the handoff. |

## 5. Explicit non-goals

No NPC AI, activity schedules, social scoring, relationship mechanics, housing construction, simulation balance, physics, identity provider, engine, UI, monetization or marketplace. Do not globally persist every interaction or every local attribute.

## 6. State and authority boundaries

| State | Authority and write boundary |
| --- | --- |
| Identity, profile, scopes and entitlements | Shared identity authority; Life Simulation reads scoped values and submits authorized mutation requests. |
| Durable personal state and relationships | Proposed domain authority; accepts verified interaction/evidence and versioned relationship commands, not client display values or another domain's attributes. |
| Property and portable items | Shared ownership/economy authority; Life Simulation references existing assets and may propose eligible, audited operations. |
| Local environmental interactions, simulation clock, avatar pose and presentation | World/session authority; transient until a permitted domain outcome is confirmed. |
| Cross-world residency | Continuity transition authority; preserve canonical identity, protect assets and prevent premature target authority. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants):

- **LS-01 (WSC-01/03/11):** A new life-world session or avatar never creates a new canonical player identity. The current verified identity binding precedes hydration.
- **LS-02 (WSC-03/05/06/12):** A relationship change is explicitly authorized, versioned, visible only within its scope, and applied once; an interaction or projection cannot silently alter another identity's relationship record.
- **LS-03 (WSC-02/07/13):** Home and personal asset references survive migrations. Local rendering, unavailability or physical representation changes cannot mint, consume or change ownership.
- **LS-04 (WSC-04/05/08/09):** Replay uses admitted ordered records and pinned policy; failed or unsupported migration preserves the last confirmed durable state and history.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Reconnect or duplicate interaction submission | Recover the same identity and latest confirmed state; return the existing accepted outcome for a matching operation or reject conflict. |
| Relationship command has stale version, missing authorization or incompatible visibility | Reject/hold for authoritative review; retain the prior relationship and privacy scope. |
| Destination cannot render an owned home item | Retain the ownership record; present a permitted read-only representation or withhold the view. Do not silently discard it. |
| Migration interrupts after preparation but before confirmation | Roll back or resume the original transition; restore source authority and resolve protected holds. After confirmation reconcile from the durable receipt, never reset the player. |

## 9. Proposed validation strategy

The following cases are planned for the domain adapter, not executed by Phase 1. Use synthetic identities, versions, event IDs and a fixed ordered event log.

| Cases | Assertions |
| --- | --- |
| Authorized and denied relationship updates; wrong scope; replay and stale versions (LS-02) | Exactly one admitted update; denied/stale commands do not modify either participant's durable state; visibility applies on cross-world read. |
| Normal interaction, repeated delivery and ordered replay from the same initial state (LS-01/04) | Same identity, one durable mutation per accepted change, equal semantic state/receipt on replay. |
| Home/item migration, non-transferable or unrecognized representation (LS-03/04) | Stable IDs, retained original ownership, explicit fallback or refusal; no second asset. |
| Interrupted migration at each lifecycle boundary and recovery (LS-01/03/04) | One authority; final state/escrow and audit match the recorded outcome; no partial personal or relationship commit. |

## 10. Cross-domain interoperability requirements

LifeSim/ActionSim translation may project a home object into another representation; it must not turn representation changes into authoritative changes to home ownership or relationships. Open World may reference property and residency; Narrative Adventure may project story-dependent context, not change personal state or grant assets directly. Explicitly bind `actorId`/`globalActorId` to `identity_id` and representation `assetId` to `asset_id`; check scope, capability and version. If a target lacks support, retain the canonical record and use a compatible scoped projection or refuse the handoff. Follow the [event evolution proposal](../../docs/cross-domain-event-evolution.md).

## 11. Future implementation milestones

- D2: define/version personal and relationship contracts and a binding to canonical identities/assets; implement an opt-in adapter using the existing transition authority.
- D3: execute relationship authorization, replay, ownership, migration recovery and isolation suites, including relevant shared retry/escrow remediation.
- D4: demonstrate an original small life-world integration that preserves a relationship and a home asset across a world transition and reconnect, with reproducible evidence.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts: [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md).
- Schemas: [player identity](../../schemas/player-identity.schema.json), [asset ownership](../../schemas/asset-ownership.schema.json), [world shard](../../schemas/world-shard.schema.json).
- Runtime: [unified event](../../src/ontology/UnifiedEvent.ts), [hybrid shard](../../src/worldshards/hybrid/HybridWorldShard.ts), [identity token](../../src/identity/CrossShardIdentityToken.ts), [gateway](../../src/gateway/InterShardGateway.ts), [transition FSM](../../src/core/transition/fsm.ts).
- Existing evidence: [event translation](../../tests/hybrid/event_translation.test.ts), [asset translation](../../tests/hybrid/asset_translation.test.ts), [identity migration](../../tests/hybrid/identity_migration.test.ts), [inter-shard transition](../../tests/hybrid/inter_shard_transition.test.ts), [deterministic replay](../../tests/hybrid/deterministic_replay.test.ts). No life-specific durable relationship test suite exists.
