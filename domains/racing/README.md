# Racing

- **Domain ID:** `racing`
- **Maturity:** D1 — Specified
- **Claim scope:** Persistent vehicle ownership, approved customization, garage state, race results and championship progression across regions/events.

## 1. Purpose and intended application

Support original racing games and vehicle collections where the garage and earned competition history survive session, track, region and content changes. Continuity concerns authoritative ownership and accepted race results, not vehicle physics or race simulation.

## 2. Current implementation maturity

**Existing shared reference/shape:** The ownership schema has a `vehicle` class; hybrid asset tests exercise an ActionSim vehicle-to-LifeSim display mapping. A generic vehicle/vessel controller and travel pattern exist, but the controller is not registered by default and is not a racing adapter. Generic transitions and ledger operations have bounded test coverage.

**Proposed/unimplemented:** Garage, customization, race participation/result, championship and cross-event continuity contracts and adapters. D2 requires those responsibilities as executable reference behavior. See the [registry](../DOMAIN_REGISTRY.md) and [baseline evidence](../../docs/domain-architecture-baseline.md).

## 3. Existing reusable infrastructure

- [Asset ownership schema](../../schemas/asset-ownership.schema.json) supports vehicle type, state attributes, scope, condition, provenance and transfer policy; [global asset identity](../../src/identity/global_asset_identity.ts) describes a placeholder stable asset service.
- [Mesh translator](../../src/assets/ProceduralMeshTranslator.ts) maps an ActionSim vehicle to a LifeSim display item. [Asset tests](../../tests/hybrid/asset_translation.test.ts) verify this representation, not vehicle ownership or tuning validation.
- [Vehicle/vessel controller](../../src/transitions/vehicle_vessel/vehicle_vessel_controller.ts) and [travel pattern](../../reference-architectures/vehicle-or-vessel-transition.md) describe shared transit. The [default registry](../../src/transitions/createDefaultRegistry.ts) only registers instance/matchmaking controllers.
- [Instance and matchmaking patterns](../../reference-architectures/matchmaking-queue-transition.md), [transition FSM](../../src/core/transition/fsm.ts), [game-only economic events](../../src/economy/economic_events.ts), escrow and world/shard metadata may support future race handoff and result reconciliation. They do not define race results or garage operations.

## 4. Domain-specific responsibilities

Proposed logical contracts (not runtime types):

| Record/operation | Continuity responsibility |
| --- | --- |
| Vehicle and garage | One immutable asset ID per owned vehicle, with versioned model/content reference; garage entries and counts are owner-scoped projections of canonical records, not additional assets. |
| Customization | Persist the approved configuration/version bound to that vehicle ID and compatible component references. Validate ownership, permitted changes, content version and operation ID; a preview or temporary race setup is not an authoritative modification or component grant. |
| Race result settlement | Bind stable event/race ID, participant/identity, admitted vehicle/config version, result ID, authoritative finalized outcome, policy and effect IDs. Commit authorized game-only rewards and racing progress once through their respective authorities. |
| Championship | Maintain a versioned participant/series record and admitted result IDs. Update progress only from eligible finalized race results under pinned championship rules; preserve history across events and seasons. |
| Region/event transition | Resolve source and target, vehicle eligibility, compatible configuration and persistent result/checkpoint references; protect transferable assets and publish the confirmed handoff once. |

## 5. Explicit non-goals

No driving physics, handling/tuning formulas, performance balancing, vehicle art or licensed models, track content, live race adjudication, ranking/reward formula, car marketplace, real-money purchase, pricing, networking or engine dependency.

## 6. State and authority boundaries

| State | Authority and write boundary |
| --- | --- |
| Canonical identity, vehicle, component ownership/entitlements | Shared identity and ownership authorities. Racing proposes eligible mutations without creating an alternative ledger. |
| Approved customization and garage preferences | Proposed domain configuration authority, bound to current canonical vehicle/version and permitted scope. An ownership-backed garage view is derived from the ledger. |
| Live position, lap timing, provisional standings, temporary wear or setup | Race authority; transient until it emits an authorized final outcome or approved persistent change. |
| Finalized results and championship records | Race authority supplies verified result evidence; proposed racing progression authority owns admitted result/progress records. Shared economy authority owns approved game-only asset/currency effects. |
| Event admission and region/world handoff | Continuity transition authority; target readiness and asset/config eligibility precede confirmation. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants):

- **RC-01 (WSC-01/02/09/13):** Vehicle IDs/ownership survive garage rebuild, region changes and content upgrades; an imported model, showcase or borrowed temporary vehicle is not an owned copy.
- **RC-02 (WSC-03/05/11/12):** Persist only authorized compatible customization for the specific vehicle/version. Preview, spectator view and another domain cannot modify vehicle or component ownership.
- **RC-03 (WSC-04/05/06/07/08):** Settle an authoritative race result once per eligible participant and effect; championship records retain the exact admitted result references, and interrupted settlement has a consistent recoverable outcome.
- **RC-04 (WSC-03/08/09/13):** Handoffs protect eligible vehicle assets and preserve confirmed garage/configuration/progression records. Unsupported target content is explicit and never silently deletes or duplicates a vehicle or upgrade.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Customization interrupted or version no longer supported | Keep last confirmed configuration; resume original authorized change or decline with explicit incompatibility. Do not remove the owned vehicle/component record. |
| Disconnect before race finalization or incomplete result evidence | Preserve garage and prior championship state. Await eligible authoritative result or record cancellation without granting a reward. |
| Duplicate, delayed or conflicting race result | Return recorded result/settlement receipt for matching evidence; reject conflicting reuse and require an audited correction for a superseding authorized outcome. |
| Cross-region/event handoff fails or target cannot render the car | Resolve original transition; before confirmation restore source/holds, after confirmation reconcile the receipt. Preserve source asset and approved configuration or offer a scoped compatible projection. |

## 9. Proposed validation strategy

Future cases use synthetic vehicle IDs, fixed configuration snapshots, stable result IDs and pinned event/series versions; generic asset projection tests are not race validation.

| Cases | Assertions |
| --- | --- |
| Garage rebuild, two separately owned vehicles of one model, world migration (RC-01/04) | Correct distinct IDs/counts and unchanged ownership/provenance. |
| Approved customization, duplicate delivery, stale version, incompatible or unowned component (RC-02) | Same approved final configuration on retry; rejected or preview-only changes leave durable state/ownership unchanged. |
| Eligible finalized result versus cancellation, unsupported authority or wrong vehicle/participant (RC-03) | Only eligible final result advances progress/settles; trace all accepted result and award references. |
| Duplicate/late/conflicting result across events, failure during settlement and ordered replay (RC-03) | Once-only consistent championship/reward state and repeatable semantic replay with the same policy and log. |
| Target readiness failure, unsupported content and independent domain projection (RC-04/02) | Resolve escrow/authority, preserve garage records, no unauthorized target-side customization or asset grant. |

## 10. Cross-domain interoperability requirements

Open World may host event/region travel; Life Simulation may show the vehicle via an eligible display projection. Action Simulation may provide validated action evidence, but a generic action or vehicle movement event is not a finalized race result. Use stable vehicle and identity bindings, configuration/content versions, authority-approved result references and transfer policy. If a domain cannot interpret a vehicle or configuration, retain the canonical records; never change tuning, condition, ownership or championship progress merely to render the asset.

## 11. Future implementation milestones

- D2: define vehicle/configuration, garage view, result/settlement and championship contracts; implement a bounded adapter for confirmed race effects and event handoffs.
- D3: validate garage/ownership scope, customization version, result admission, delayed settlement and migration recovery; exercise deterministic results and domain isolation.
- D4: demonstrate an original vehicle-collection and racing prototype preserving a customized car and championship result across two events/regions and a reconnect.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts: [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md), [vehicle/vessel pattern](../../reference-architectures/vehicle-or-vessel-transition.md).
- Schemas: [asset ownership](../../schemas/asset-ownership.schema.json), [player identity](../../schemas/player-identity.schema.json), [world shard](../../schemas/world-shard.schema.json), [transition outcome](../../schemas/transition-outcome.schema.json), [economic event](../../schemas/economic-event.schema.json).
- Runtime: [mesh translator](../../src/assets/ProceduralMeshTranslator.ts), [vehicle controller](../../src/transitions/vehicle_vessel/vehicle_vessel_controller.ts), [default registry](../../src/transitions/createDefaultRegistry.ts), [ledger](../../src/economy/ledger.ts), [world metadata](../../src/world/shard_metadata.ts).
- Existing evidence: [asset translation](../../tests/hybrid/asset_translation.test.ts), [matchmaking example](../../src/examples/simulate_matchmaking_transition.ts), [economy tests](../../tests/economy/economic_events.test.ts), [transition-store contracts](../../tests/contracts/transition_store.contract.test.ts). No garage, customization, race or championship validation suite exists.
