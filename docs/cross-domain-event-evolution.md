# Cross-Domain Event Evolution

**Status:** Architectural proposal only, based on the [4.1.0 baseline audit](domain-architecture-baseline.md). No event, gateway, registry, schema, or replay implementation is changed in Phase 1.

## 1. Observed legacy model

The public [`UnifiedEvent`](../src/ontology/UnifiedEvent.ts) interface has `eventId`, `actorId`, numeric `timestamp`, `originShard`, `sourceDomain`, `originalEventType`, `payload` and `contextTags`. Both `LifeSimEvent` and `ActionSimEvent` accept an optional `eventId`; their translators preserve a supplied non-empty ID and normalize the respective fields and tags.

| Baseline evidence | Implication for expansion |
| --- | --- |
| `sourceDomain: "LifeSim" \| "ActionSim"` in `UnifiedEvent`; explicit `translateLifeSimEvent` and `translateActionSimEvent` functions. | The public TypeScript union is closed. The five additional [taxonomy IDs](../domains/DOMAIN_REGISTRY.md) are not supported event values. Widening the existing union can break exhaustive consumers even if existing serialized literals still parse. |
| Both translators synthesize a fallback from actor, timestamp and a `Math.random()` suffix when the caller omits an ID. They also choose domain-specific default origin shard strings. | Translating the same raw observation again need not preserve its event identity or provenance. The random suffix is not a durable unique occurrence reservation; neither timestamp nor equal payload proves the occurrence is the same. A default shard label is not evidence of authority. |
| The translators merge flexible payload/attribute records and preserve insertion order in tags; the envelope does not carry a payload contract version. | New-domain admission needs a defined typed payload, reserved envelope semantics, ordering and compatibility rules rather than relying on arbitrary payload fields. |
| [`HybridWorldShard`](../src/worldshards/hybrid/HybridWorldShard.ts) handles `LifeSim` explicitly and otherwise applies ActionSim semantics. Ingestion appends every event and increments the actor event count; there is no event-ID deduplication or typed third-domain admission. | An additional type cannot be supported by simply casting or widening the union. Repeated delivery can change the projection even with a supplied event ID. A domain label or generic payload must not confer permission to write durable state. |
| [`ProceduralMeshTranslator`](../src/assets/ProceduralMeshTranslator.ts) and [`InterShardGateway`](../src/gateway/InterShardGateway.ts) have closed source/target-domain choices. Gateway handoff uses process-local token mutation, asset projection, wall-clock time and a generated transition-event ID. | Event extensibility alone does not extend asset compatibility, identity authority, or transactional handoff. Asset mapping must remain separate from event admission and ownership. |
| [`HybridWorldShard.replay`](../src/worldshards/hybrid/HybridWorldShard.ts) processes the supplied array in order and hashes actor state (sorted actor IDs with JSON-serialized attributes). Step records include `eventId`; the state hash does not directly include the event ID. | The current reference can reproduce state for identical ordered, normalized inputs. Equal state hashes do not prove equal event identity, duplicate suppression or canonical serialization across different nested object orders. Do not claim deterministic raw translation without explicit occurrence identities. |

The [event normalization tests](../tests/hybrid/event_translation.test.ts) use explicit IDs. The [deterministic replay test](../tests/hybrid/deterministic_replay.test.ts) constructs a fixed sequence with explicit IDs, compares complete step hashes and final state across two replays, and exercises a bounded prefix. These tests passed at baseline; they do not establish repeatable fallback-ID generation, arbitrary event ordering, durable idempotency, or multi-domain dispatch.

The production-facing authority requirements remain those of the [identity](../contracts/identity-persistence.contract.md), [economy](../contracts/economy-persistence.contract.md) and [world transition](../contracts/world-transition.contract.md) contracts. A hybrid state projection is not a substitute for the transition FSM, authoritative owner record or settlement receipt.

## 2. Design decision: coexist with the legacy API

Keep the existing `UnifiedEvent`, both input interfaces, the translators, historical event IDs, public export names, both legacy domain literals, and existing replay interpretation unchanged. Treat that unversioned serialized shape as the legacy envelope; do not require a new field to read it. Do not transparently change `Math.random()` behavior in the old API or rewrite recorded identities.

Propose an opt-in, explicitly versioned successor envelope and adapter path in a later phase, with a distinct type/entry point (e.g. `VersionedDomainEvent`, illustrative only). Use the documentation IDs from the [registry](../domains/DOMAIN_REGISTRY.md) as logical identifiers for that future path after review. Keep `LifeSim` ↔ `life_simulation` and `ActionSim` ↔ `action_simulation` as explicit compatibility mappings, not aliases accepted indiscriminately by legacy functions.

| Proposed field/boundary | Required semantics |
| --- | --- |
| Envelope version, domain ID, event kind, payload contract version | Select an explicitly supported validator and reducer/projector for a particular version. Unknown/unsupported combinations are rejected or retained as unresolved evidence without persistent mutation. No default ActionSim interpretation. |
| Stable occurrence identity and producer namespace | Allocate/persist once at the authoritative producer before delivery. Bind to a specific occurrence independent of retries, transport, rendering or residency. Distinct occurrences with identical values remain distinct. |
| Actor binding, source authority and source world/shard | Resolve canonical `identity_id` and, where needed, the domain-local actor reference. Authenticate/authorize the source outside the envelope; a declared source label alone is not authority. |
| Recorded causal order/sequence and logical event time | Define ordering with scoped sequence, stable tie-breaking and policy for late/conflicting events. Keep source/occurrence time, arrival time and audit time separate; never use a new wall-clock timestamp as a replay input. |
| Versioned payload and context | Validate typed, bounded domain data and explicit references; retain only authorized fields. Define deterministic serialization for admitted payloads, including nested maps and ordered arrays. Context/tags are metadata, not permissions. |
| Causation and operation references | Link the observation to any transition, request, mutation and result/settlement receipt. The event ID does not replace `request_id` or `change_id`. |

Names, serialized fields, dispatch structure, versions and storage are design proposals requiring their own review. Phase 1 introduces only a documentation registry. A future explicit dispatch mechanism may bind supported `(domain, kind, payload version)` combinations to opt-in adapters under deployment policy; registration must not grant authority, add implicit cross-domain writes, or make the shared runtime depend on a specific game.

## 3. Occurrence identity, retries and deterministic interpretation

- **Identity versus content:** require an authoritative stable occurrence identifier (or derive a stable identity from a namespaced, durably assigned occurrence sequence). Retain it on every delivery and translation. Never deduplicate two legitimately distinct occurrences solely because their actor, timestamp, type and payload match; a content digest alone cannot distinguish them. A missing/ambiguous occurrence identity in the new strict path is an explicit rejection or unresolved record, without persistent effects.
- **Retry binding:** the new admission layer should durably associate the scoped occurrence ID with the canonical validated intent/version and its accepted or rejected disposition. Matching re-delivery returns the recorded result; conflicting reuse is rejected/held for review. Retain the binding for the required recovery/replay horizon, beyond a transient session or TTL cache when necessary.
- **Mutation boundary:** admission creates evidence, not authorization. Any identity mutation, asset movement, game-only settlement or domain progression must have its own stable operation/change identifiers and authoritative preconditions. Commit a recoverable consistent outcome; interrupted delivery or a partial acknowledgement resumes the original recorded operation rather than minting another effect.
- **Replay:** define the admitted order, initial snapshot and pinned reducer, policy, schema/content and hash versions. Canonicalize semantic data (including nested keys and finite numeric representations); preserve ordered arrays. Reject unsupported inputs without changing state. Keep operational clock/allocated IDs out of semantic equality unless recorded as inputs. Do not retrofit the new hash algorithm or ordering into historical legacy replay.

This staged design separates stable occurrence identity, event admission, deterministic projection and authoritative mutation. It addresses future domain expansion without asserting the present runtime already implements these safeguards.

## 4. Backward-compatible migration plan (future)

1. Freeze compatibility fixtures for both legacy translators, the public TypeScript source union, recorded event IDs, and ordered legacy replay outputs. Preserve existing legacy callers and stored records.
2. Specify the new envelope, stable identity, versioned payload validation, authority bindings, ordering/deduplication and hash semantics. Introduce a separate opt-in reader/writer interface only in a later implementation PR; keep the legacy reader/writer available.
3. Dual-read explicit legacy and successor records with version-specific interpretation. Adapt a legacy record only through a reviewed mapping that preserves its stored ID, raw/historical reference, original shard/type and chosen order. For historical fallback IDs, preserve the already-recorded values as opaque identities; do not retranslate raw input to regenerate them. If occurrence identity or duplicate history is ambiguous, retain the legacy record and require an explicit audited migration decision.
4. Admit successor records only where both producer and consumer support the negotiated envelope/payload contract and eligible authority. Unsupported consumers retain or decline the record; do not coerce unfamiliar domains into `LifeSim` or `ActionSim` or silently remove fields. Convert to legacy only for a separately validated lossless supported subset.
5. Preserve historical replay and independently validate version-specific replay plus cross-version projections. Any change to existing public behavior, deprecation or schema migration must follow [versioning and compatibility](versioning-and-compatibility.md). No old event ID, identity or ownership record is rewritten implicitly.

## 5. Acceptance gates for the next implementation phase

All of the cases below are proposed, not executed by Phase 1.

| Validation case | Required observation |
| --- | --- |
| Legacy source compatibility and historical reading/replay | Existing imports, literals, explicit-ID translation and replay traces unchanged; recorded fallback IDs remain readable. |
| Independent strict translations of one occurrence; two distinct occurrences with equal content | Same stable envelope/identity for the same input; distinct IDs for intentionally distinct occurrences. Missing occurrence ID is explicit, not randomized. |
| Duplicate and delayed delivery, conflicting identity reuse and restart after admission/settlement | Matching receipts and no extra durable effect; conflicting inputs do not mutate state; recovery uses the original operation. |
| Equal semantic payloads with nested key reordering; ordered/prefix replay and explicit tie/late policy | Stable canonical semantic hashes and state with pinned order/inputs; unsupported ordering cannot silently change recorded history. |
| Unknown domain/type/version and unsupported asset mapping | No fallback into another reducer or authoritative mutation; retain canonical records and explicit disposition. |
| Life/Action identity and asset mapping, one new domain, and mixed compatible/unsupported consumers | Validated canonical ID/ownership binding, domain isolation and version negotiation; no direct cross-domain writes or asset duplication. |
| Interrupted handoff and game-only result reconciliation | Explicit confirmation/rollback and recoverable receipts; no partial final effects or unauthorized grants. Relevant shared transition/escrow failures from the baseline audit must be addressed before claiming D3. |

Priority: first review shared retry, lifecycle and ownership recovery prerequisites; then choose one bounded domain adapter and prove the new event boundary. Avoid a seven-domain runtime rewrite.
