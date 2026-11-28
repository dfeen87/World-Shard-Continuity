# World Shard Continuity — Game Domains

**Design down. Prove up. Preserve continuity. Play forward.**

Start here when designing continuity for a game or simulation. A domain describes an application-specific persistence problem, not a separate engine, server, world, or package. One game can compose multiple domains; one domain can span many worlds and shards.

The seven initial domains are a taxonomy and a specification foundation. They are not seven operational game implementations. The existing TypeScript runtime remains under [`src/`](../src/), with its [public entry point](../src/index.ts) unchanged.

## Choose a domain

| If your application needs… | Start here |
| --- | --- |
| Long-lived social interactions, homes and relationships | [Life Simulation](life_simulation/README.md) |
| Portable character state, action events and equipment | [Action Simulation](action_simulation/README.md) |
| Match reconnection, loadouts and persistent team contributions | [Tactical Multiplayer](tactical_multiplayer/README.md) |
| Exploration, discoveries, regional travel and world evolution | [Open World](open_world/README.md) |
| Card collections, reward provenance and safe ownership transfers | [Collectible Cards](collectible_cards/README.md) |
| Vehicle collections, customization and championship results | [Racing](racing/README.md) |
| Durable story decisions and coherent timeline projections | [Narrative Adventure](narrative_adventure/README.md) |

The [domain registry](DOMAIN_REGISTRY.md) records the current D0–D4 maturity, existing evidence and remaining implementation gates for each domain. The [domain standard](DOMAIN_STANDARD.md) defines the shared invariants and how claims are assessed. Use the [specification template](DOMAIN_TEMPLATE.md) when contributing a domain.

## Architecture at a glance

| Layer | Location | Responsibility |
| --- | --- | --- |
| Application-facing specifications | [`domains/`](README.md) | Describe domain-owned state, authority boundaries, invariants, failure scenarios and acceptance criteria. No runtime code in Phase 1. |
| Normative contracts | [`contracts/`](../contracts/) and the [shard transition contract](../docs/shard-transition.contract.md) | Define identity, ownership, economy and transition requirements that all domains must preserve. |
| Interoperability records | [`schemas/`](../schemas/) | Define existing persistent records and game-only economic/transition outcome shapes. A schema-valid record alone is not authorization. |
| Shared executable references | [`src/`](../src/) | Identity and ownership stores, escrow, transition lifecycle, controllers, validation, and the existing LifeSim/ActionSim hybrid model. |
| Verification | [`tests/`](../tests/), [`src/examples/`](../src/examples/), [`sim/adversarial/`](../sim/adversarial/) | Establish the bounded behavior actually exercised by reference tests and simulations. |
| Host game or simulator | Outside the shared runtime | Owns gameplay, engine integration, transport, authenticated observations, and deployment-specific authority and storage. |

The proposed dependency direction is from domain adapters into shared continuity contracts and services, never from the shared runtime into a particular game. Domain-to-domain interaction should use explicitly authorized, versioned records and projections rather than direct writes into another domain's state. A future `src/domains/` may contain opt-in executable adapters following a separate design and validation review; no such directory or runtime registry is introduced here.

The existing hybrid shard is a shared composition example, not an eighth domain. Its `LifeSim` and `ActionSim` event and asset representations remain intact. Read the [cross-domain event evolution proposal](../docs/cross-domain-event-evolution.md) before attempting to extend the event model.

## Recommended adoption path

1. Select a domain and check its registry maturity. Read its implementation evidence and non-goals.
2. Read the [domain standard](DOMAIN_STANDARD.md), the relevant contracts and the [developer navigation guide](../docs/how-to-read-this-repo.md).
3. Map your application's durable records to the identity, ownership and transition boundaries. Keep gameplay and transient state outside those authorities.
4. Run the existing checks on Node.js 20 (`npm ci`, `npm run ci`, and `npm run validate -- --root examples/fixtures --json`). Review the [baseline audit](../docs/domain-architecture-baseline.md) for limitations and the separate adversarial verification record.
5. Propose narrowly scoped domain contracts and acceptance cases before writing an adapter. Use [contribution guidance](../CONTRIBUTING.md) and the [roadmap](../docs/future-roadmap.md) to plan the next phase.

Passing the shared reference checks does not establish domain-wide correctness, production readiness, or distributed durability. Maturity must be earned with evidence specific to the declared domain scope.
