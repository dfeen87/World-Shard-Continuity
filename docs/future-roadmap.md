# Future Modules Roadmap

This roadmap lists possible future continuity modules without committing to implementation details. These placeholders are intentionally non-breaking, monetization-neutral, and game-logic-neutral.

Any future module should follow the continuity principles: global authority, idempotency, deterministic replay, escrow-based safety, shard-agnostic identity, and additive evolution.

## Domain architecture milestones

Phase 1 establishes the [seven-domain directory](../domains/README.md), [standard](../domains/DOMAIN_STANDARD.md), [registry](../domains/DOMAIN_REGISTRY.md) and specifications. They are D1, not seven executable domains. The package, contracts, schemas, runtime and legacy LifeSim/ActionSim interfaces remain unchanged. See the [baseline audit](domain-architecture-baseline.md) for historical evidence and the [release qualification gate](domain-release-qualification.md) for the December follow-up, witnessed lifecycle/intent violations and proposed Phase 2A acceptance criteria.

The [Phase 2A reference qualification](shared-lifecycle-qualification.md) records the separately scoped lifecycle fixes and remaining distributed recovery obligations. No domain is promoted by that work.

Proposed sequencing (each step requires separate review and acceptance):

| Milestone | Objective and exit condition |
| --- | --- |
| Phase 2A — Shared prerequisites | Review and resolve concurrent prepare, delayed lifecycle replay and settlement/recovery prerequisites in a separately scoped runtime change. Establish compatibility fixtures for legacy events and handoffs; agree on stable event identity, authority, typed payload/version and replay semantics from the [event evolution proposal](cross-domain-event-evolution.md). No silent changes to legacy public behavior. |
| Phase 2B — First bounded domain adapter | Select one scoped use case and define/version its executable contracts before implementation. For example, Collectible Cards provides a small game-only ownership and receipt problem with explicit duplicate-copy versus duplicate-operation semantics; Life/Action adapters can also mature their existing slices. Introduce opt-in `src/domains/<domain_id>/` only when needed. D2 requires the declared responsibilities, not a shared-core re-export. |
| Phase 3 — Domain validation | Execute that domain's contract and adversarial/recovery cases, deterministic replay and cross-domain isolation using pinned synthetic inputs, expected/actual outputs and existing CI. Resolve blocking shared and domain failures before D3 promotion. Expand to additional domains incrementally. |
| Phase 4 — Reproducible integration | Demonstrate one validated domain end to end in a small original playable or integration prototype. Document version, setup, scripted continuity scenarios, observed results and limitations before D4 promotion. |

These phases are proposals, not release or scale commitments. The documentation taxonomy is not an executable registry. No implementation is planned for all seven domains at once.

## Future original playable demonstrations

Playable prototypes may live in separate demonstration projects, consuming a pinned WSC runtime via explicitly reviewed boundaries. Keep engine dependencies, game logic, content, input/UI, and build assets in those projects; do not make them shared-runtime dependencies. No playable implementation is part of Phase 1.

| Potential application | Meaningful continuity demonstration |
| --- | --- |
| Original tactical objective-based multiplayer | Join, briefly disconnect/rejoin, record a finalized team contribution and return to the hub with one confirmed loadout/progression/reward outcome. |
| Original collectible-card game | Collect cards using predetermined game-only reward manifests; preserve two legitimate copies of one definition, retry one pack without an extra copy, recover an interrupted authorized transfer. |
| Original persistent racing/vehicle collection | Customize an owned vehicle, preserve garage identity and approved configuration across regions, accept a race result once and carry it into championship progress. |
| Original narrative adventure across worlds | Make a persistent branch/quest decision, change worlds and observe two compatible projections; prove that narrative does not mutate ownership or bypass a transition. |

Favor simple, engaging gameplay and small reproducible scenarios over breadth. Use original intellectual property, names, characters, art, audio and other assets; record their provenance and licensing. Do not reproduce proprietary games or protected content, or introduce real-money systems. Demonstrations establish only their exercised continuity guarantees, not production readiness.

## EconomicAuthorityService (Future)

Potential responsibility: define the authoritative boundary for game-only economic reconciliation records.

Placeholder notes:

- Must remain separate from pricing, payments, marketplaces, and compliance systems.
- Should route all game-only quantity changes through auditable, idempotent continuity records.
- Should not define balancing formulas, rewards, sinks, sources, or other game-specific economic rules.

## ShardRoutingService (Future)

Potential responsibility: resolve shard location and routing metadata for globally scoped continuity records.

Placeholder notes:

- Should not redefine global identity; it should only describe where records are currently served or resident.
- Should support shard splits, merges, failover, archival, and world expansion.
- Should make stale routing data detectable and recoverable.

## WorldExpansionOrchestrator (Future)

Potential responsibility: coordinate continuity-safe expansion from existing worlds into new worlds or shards.

Placeholder notes:

- Should preserve identity, ownership, and audit history through additive expansion.
- Should use deterministic, idempotent orchestration records for long-running operations.
- Should avoid embedding game-specific launch, quest, monetization, or progression logic.

## AssetMigrationService (Future)

Potential responsibility: coordinate safe movement of asset records between authorities, storage regions, or shard residency models.

Placeholder notes:

- Should prefer escrow or equivalent hold states for reversible multi-step movement.
- Should preserve stable asset IDs, schema versions, and audit trails.
- Should make migration retries safe and collision-resistant at high scale.
