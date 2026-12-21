# Domain Registry

**Status:** Documentation registry for Phase 1; not a runtime registry, package manifest, routing table or permission list.

This registry is the single developer-facing index of domain identifiers and maturity. The entries below follow the [domain standard](DOMAIN_STANDARD.md) and refer to repository evidence at the [4.1.0 audit baseline](../docs/domain-architecture-baseline.md). The specifications complete the D1 gate; no domain satisfies the complete D2 gate for its declared responsibilities. Existing executable slices are listed precisely so developers can reuse them without assuming full implementations.

| Domain ID and specification | Existing event label | Maturity | Existing capability/evidence | Missing for D2 |
| --- | --- | --- | --- | --- |
| [life_simulation](life_simulation/README.md) | `LifeSim` | **D1** | Event normalization, hybrid actor attributes, asset projections and token migration; [hybrid tests](../tests/hybrid/). Common identity/profile and property records exist. | Durable relationship/environment and personal-state contracts, authoritative ownership and identity binding, safe migration adapter. |
| [action_simulation](action_simulation/README.md) | `ActionSim` | **D1** | Action event normalization, bounded ordered replay, asset projections and shared-clock coordination; [hybrid tests](../tests/hybrid/). | Durable equipment and character contracts, replay/delivery admission and authoritative transition adapter. |
| [tactical_multiplayer](tactical_multiplayer/README.md) | None | **D1** | Shared matchmaking controller and [match transition](../src/examples/simulate_matchmaking_transition.ts)/[request retry](../src/examples/simulate_request_idempotency_matchmaking.ts) examples. | Match authority and reconnect contract, contribution and progression records, durable once-only settlement and loadout adapter. |
| [open_world](open_world/README.md) | None | **D1** | World/shard fixtures, [validator tests](../tests/continuity/), generic transitions, expansion/metadata interfaces and migration guidance. | Discovery and regional-state adapter, property authority mapping, executable expansion/drain/archive workflow. |
| [collectible_cards](collectible_cards/README.md) | None | **D1** | Stable asset record shape, escrow and currency-only [ledger tests](../tests/economy/). No card-specific code. | Card-definition/copy identity and provenance contracts, reward receipts, authorized transfer and interrupted exchange recovery. |
| [racing](racing/README.md) | None | **D1** | Vehicle ownership class, hybrid vehicle projection, generic transition references. [Vehicle controller](../src/transitions/vehicle_vessel/vehicle_vessel_controller.ts) exists but is not in the default registry. | Garage and customization records, authoritative race settlement, championship state and region/event adapter. |
| [narrative_adventure](narrative_adventure/README.md) | None | **D1** | [Narrative timeline guidance](../docs/narrative-timeline-layering.md), fixture dependency-order checking and hybrid replay substrate. | Canonical story decision/quest records, branch and timeline policy, isolated projection and confirmation-aware update adapter. |

Life Simulation and Action Simulation have the strongest domain-specific executable evidence, but their current translation and replay models are process-local reference slices, not durable end-to-end life or action continuity implementations. All other entries have shared infrastructure or guidance, not executable application domains. D1 indicates specification completeness, not equivalent implementation coverage.

## Identifier and composition policy

- Reserve the canonical documentation IDs above. Never reuse an ID for unrelated semantics or use display names as durable identifiers.
- The two legacy `UnifiedEvent.sourceDomain` literals stay exactly `LifeSim` and `ActionSim`. The mapping is descriptive. The other five IDs must not be passed to the existing translators or gateway as though supported. See the [event evolution proposal](../docs/cross-domain-event-evolution.md).
- A hybrid shard may host several capabilities. It does not introduce another canonical identity, multiply assets, or grant any domain write authority over another. Transition kinds (e.g. `matchmaking_queue`) and shard lifecycle states are independent of this taxonomy.
- A new entry or maturity change requires the [domain template](DOMAIN_TEMPLATE.md), an explicit cross-domain compatibility assessment, and reviewed evidence. A future executable registry or new event version requires a separate implementation decision.

For roadmap sequencing and original integration demonstrations, see the [future roadmap](../docs/future-roadmap.md).
