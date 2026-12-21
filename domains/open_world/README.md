# Open World

- **Domain ID:** `open_world`
- **Maturity:** D1 — Specified
- **Claim scope:** Durable exploration and property records, regional transitions, world expansion and retirement.

## 1. Purpose and intended application

Support persistent exploration across independently deployable regions, worlds and shards, so discoveries and eligible property outlive a region's server, content version or topology. Coordinate expansion and retirement without forcing a player reset or treating regional residency as identity.

## 2. Current implementation maturity

**Verified shared reference:** Identity, asset and world fixtures validate; the continuity CLI detects selected duplicate IDs, broken references and timeline-order violations, and the explorer indexes/graphs fixture relationships. Generic instance and matchmaking transition simulations exercise the shared lifecycle.

**Existing shape/guidance:** `ShardMetadataRegistry`, `WorldExpansionPlan` and the world-sunsetting pattern describe lifecycle and migration boundaries. These interfaces are not an operational registry, routing service or expansion orchestrator.

**Proposed/unimplemented:** Discovery persistence, regional-state and property mapping, expansion/drain/archive orchestration and confirmation-aware retirement migration. D2 requires an executable adapter for those responsibilities. See the [registry](../DOMAIN_REGISTRY.md) and [baseline evidence](../../docs/domain-architecture-baseline.md).

## 3. Existing reusable infrastructure

- [World shard schema](../../schemas/world-shard.schema.json) describes world/shard IDs, content version, region, runtime/transition capabilities and operational status. [Shard metadata](../../src/world/shard_metadata.ts) separately describes the proposed lifecycle `active`/`draining`/`retired`; these are not interchangeable status enums.
- [World expansion interfaces](../../src/world/world_expansion.ts) specify additions, predecessor references, replacements, draining open transitions and preserving history; no orchestration implementation exists.
- [Asset ownership](../../schemas/asset-ownership.schema.json) models property scope, owner, origin and transfer policy. [Global asset identity](../../src/identity/global_asset_identity.ts) defines placeholder stable-ID/residency contracts.
- [Continuity validator](../../src/continuity/validator.ts) and [explorer](../../src/continuity/explorer.ts) check and visualize the three supported fixture categories, not multi-region transactional persistence.
- [World sunsetting and migration](../../reference-architectures/world-sunsetting-migration.md), [world transition contract](../../contracts/world-transition.contract.md) and the [FSM](../../src/core/transition/fsm.ts) provide guidance and reference behavior for safe handoffs.

## 4. Domain-specific responsibilities

Proposed logical contracts (not runtime types):

| Record/operation | Continuity responsibility |
| --- | --- |
| Persistent discovery | Key by player and stable discovery reference (independent of mutable map coordinates); record origin world/content version, accepted evidence, progression state/version and change ID. Maintain explicit mappings when content moves or is retired. |
| Region/residency | Reference stable world/shard/region records and current authority, capability and version. A region view is routing metadata; moving within one authority need not be a world transfer, but crossing authority must follow the transition contract. |
| Property | Reference canonical ownership and policy; retain title/history independently of a loaded scene. Migration may project or remap eligible property, not rewrite its ID or silently discard a world-local asset. |
| Expansion and retirement | Version an operator-authorized plan with stable new IDs, predecessor/replacement references, compatibility assessment, migration manifest and archive references. Stop new admissions on draining shards; confirm/roll back open transitions and reconcile retained records before retirement. |

## 5. Explicit non-goals

No map generation or streaming, scene placement, routing/load balancing, game exploration rules, land valuation, real-money property rights, game economy design, matchmaking algorithms, engine integration or production control plane.

## 6. State and authority boundaries

| State | Authority and write boundary |
| --- | --- |
| Canonical player and asset records | Shared identity and ownership authorities. Open World proposes authorized property and migration changes. |
| Durable discoveries and domain exploration history | Proposed domain authority, keyed by player and stable discovery ID; admits only verified versioned discovery evidence. |
| Topology, version, region and lifecycle plan | Designated world/operations authority; proposed registry/orchestrator validates explicit plan versions, open-transition state and mappings. Topology does not grant asset/identity authority. |
| Player coordinates, streamed cells, spawned local objects and previews | Local world/engine state; transient unless explicitly admitted by a durable contract. |
| Residency and world handoff | Shared transition authority; destination readiness, scope and compatibility must be established before confirmation. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants):

- **OW-01 (WSC-01/02/09):** Player, property and persistent discovery keys remain stable across region splits, layout changes and engine/content upgrades. Never reuse a retired shard or discovery ID for unrelated semantics.
- **OW-02 (WSC-03/05/11/12):** Regional state and caches cannot acquire global authority. Cross-authority movement is explicit; a discovery is admitted once under its own policy, not once per region visit.
- **OW-03 (WSC-07/08/13):** Protect eligible assets during migration; record non-transferable or unmapped assets and preserve ownership/history according to policy. A failed handoff leaves the last confirmed state recoverable.
- **OW-04 (WSC-04/06/08/09):** A shard retires only after admissions stop, outstanding transitions resolve, required migrations reconcile and historical references remain resolvable. Expansion is additive and auditable.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Discovery delivery repeats or references retired content | Return existing receipt for matching evidence; resolve historical mapping or hold unknown content without resetting prior discoveries. |
| Region handoff unavailable or target capability stale | Keep source authority, restore held assets when rolled back, and resume from recorded transition only when compatible. |
| Property has incompatible target scope | Retain canonical ownership, archive or project only as explicitly allowed; report unresolved mappings before migration completes. |
| Expansion partially deployed, retirement requested with open transitions, or archive unavailable | Pause plan; reject premature retirement. Resume/rollback only pending steps from the same plan, preserve confirmed migration receipts and references. |

## 9. Proposed validation strategy

Future tests use fixed player/asset/discovery IDs, topology snapshots and plan versions. Existing three-category fixtures and validator tests do not establish these domain properties.

| Cases | Assertions |
| --- | --- |
| Revisit discovery, duplicate event, region split and content-version remap (OW-01/02) | Exactly one accepted discovery, stable original key and provenance, explicit incompatible version outcome. |
| Valid regional handoff, stale routing and denied property scope (OW-02/03) | One authority; no transfer without eligibility; property ownership and archive references retained. |
| Failure at prepared/committed boundaries and delayed retry (OW-03) | Escrow and residency recover without duplication or loss; confirmed outcomes are not reversed. |
| Additive expansion, drain with unresolved handoff, retirement and archive lookup (OW-04) | New stable shard IDs, refusal while open, deterministic plan recovery, historical references resolvable after retirement. |
| Replayed plan and unrelated domain writes (OW-01/02/04) | Same confirmed topology state and audit outcome from the fixed accepted operations; no unauthorized global record mutation. |

## 10. Cross-domain interoperability requirements

Open World can host Life Simulation homes, Racing events, Tactical Multiplayer instances and Narrative Adventure projections. It owns the regional/discovery boundary, not those domains' progression or the global ownership ledger. Resolve capability and content-version mappings explicitly; preserve local restrictions and historical identities. A story flag, race record or local scene object may reference a region or property but cannot confer ownership or allow movement to an unready shard. Unsupported domain state remains with its authority.

## 11. Future implementation milestones

- D2: specify discovery/remapping and topology plan records and implement a bounded state and lifecycle adapter, including archive lookup.
- D3: exercise expansion, interrupted migration, property scope, stale routing, reference integrity and retirement precondition suites, with shared retry guarantees resolved where used.
- D4: demonstrate an original small multi-region world expanded and retired while a player's discoveries and property remain resolvable and intact.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts: [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md), [sunsetting migration](../../reference-architectures/world-sunsetting-migration.md).
- Schemas: [world shard](../../schemas/world-shard.schema.json), [player identity](../../schemas/player-identity.schema.json), [asset ownership](../../schemas/asset-ownership.schema.json).
- Runtime and placeholders: [world expansion](../../src/world/world_expansion.ts), [shard metadata](../../src/world/shard_metadata.ts), [global asset identity](../../src/identity/global_asset_identity.ts), [validator](../../src/continuity/validator.ts), [FSM](../../src/core/transition/fsm.ts).
- Existing evidence: [fixture dataset](../../examples/fixtures/), [validator rules](../../tests/continuity/validator.rules.test.ts), [CLI integration](../../tests/continuity/validate.cli.integration.test.ts), [graph tests](../../tests/continuity/graph.builder.test.ts), [transition-store contracts](../../tests/contracts/transition_store.contract.test.ts). No discovery, expansion or retirement adapter tests exist.
