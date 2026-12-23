# World-Shard Continuity

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/dfeen87/World-Shard-Continuity/actions/workflows/ci.yml/badge.svg)](https://github.com/dfeen87/World-Shard-Continuity/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-4.3.0-blue.svg)
![Node.js](https://img.shields.io/badge/Node.js-20%20(CI)-339933.svg)

A reference architecture and execution model for identity-safe, asset-safe, long-lived game worlds.

This repository defines how players, assets, and economies move safely and deterministically across worlds, shards, instances, matches, and migrations — without resets, duplication, or trust erosion.

**It is not a game engine.**  
**It is not a backend framework.**  
**It is the missing continuity layer beneath modern online games.**

## Table of Contents

- [At a Glance](#at-a-glance)
- [Game Domains](#game-domains)
- [What's New in 4.3.0](#whats-new-in-430)
- [Why This Exists](#why-this-exists)
- [What This Repo Provides](#what-this-repo-provides)
- [What This Repo Intentionally Does NOT Include](#what-this-repo-intentionally-does-not-include)
- [Why These Omissions Are Intentional](#why-these-omissions-are-intentional)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Getting Started (Fast Path)](#getting-started-fast-path)
- [Command Reference](#command-reference)
- [Continuity Validation](#continuity-validation)
- [Continuity Search](#continuity-search)
- [Relationship Graph Export](#relationship-graph-export)
- [Hybrid World-Shard Continuity](#hybrid-world-shard-continuity)
- [Project Structure](#project-structure)
- [Related Contracts](#related-contracts)
- [API Documentation](#api-documentation)
- [Who This Is For](#who-this-is-for)
- [Contributing](#contributing)
- [Continuous Integration](#continuous-integration)
- [Versioning Philosophy](#versioning-philosophy)
- [Troubleshooting](#troubleshooting)
- [Acknowledgements](#acknowledgements)
- [License](#license)
- [Enterprise Consulting & Integration](#enterprise-consulting--integration)
- [Final Note](#final-note)

## At a Glance

| Need | Start here | Reference evidence |
|---|---|---|
| Design continuity for a particular game domain | [Domain directory](domains/README.md) and [maturity registry](domains/DOMAIN_REGISTRY.md) | Specifications and linked existing reference tests; see each domain's scope |
| Design a safe world or shard handoff | [`contracts/world-transition.contract.md`](contracts/world-transition.contract.md) and [`reference-architectures/`](reference-architectures/) | `npm run sim:all` |
| Preserve identity and ownership | [`contracts/identity-persistence.contract.md`](contracts/identity-persistence.contract.md) and [`contracts/economy-persistence.contract.md`](contracts/economy-persistence.contract.md) | `npm run test` |
| Validate continuity records | [`schemas/`](schemas/) and [`docs/schema-usage-and-adaptation.md`](docs/schema-usage-and-adaptation.md) | `npm run validate -- --root examples/fixtures` |
| Search or visualize fixture relationships | `src/continuity/` and `tools/viewer/` | `npm run search -- <query>` / `npm run graph -- --out continuity-graph.json` |
| Reconcile events across simulation domains | `src/ontology/`, `src/gateway/`, and `src/worldshards/hybrid/` | Hybrid contract tests under `tests/hybrid/` |

The Markdown contracts define the required guarantees, the TypeScript reference implements selected behaviors, and tests and simulations establish their bounded coverage. The [release qualification gate](docs/domain-release-qualification.md) records the historical runtime gaps, including competing terminal lifecycle outcomes; green standard CI alone was not evidence that these were resolved. See the [Phase 2A reference qualification](docs/shared-lifecycle-qualification.md) for the bounded corrections, additional regressions and remaining recovery limitations, and the [Phase 2A.1 reconciliation](docs/lifecycle-reconciliation.md) for the isolation, conservation, acknowledgement and schedule evidence. New readers should follow [`docs/how-to-read-this-repo.md`](docs/how-to-read-this-repo.md) before adapting the patterns.

## Game Domains

The root [`domains/`](domains/README.md) directory organizes continuity requirements by application: Life Simulation, Action Simulation, Tactical Multiplayer, Open World, Collectible Cards, Racing, and Narrative Adventure.

At Phase 1, all seven were **D1 — Specified** under the [domain maturity standard](domains/DOMAIN_STANDARD.md). In **4.3.0**, **Collectible Cards** is promoted to **D2 — Executable Reference** on top of the shared lifecycle, Track A WAL durability (`src/adapters/wal_durability.ts`), and Track B two-shard handoff (`src/handoff/cross_shard_escrow.ts`), while the other six domains remain **D1 — Specified** (Life Simulation and Action Simulation also retain their process-local hybrid slices). The [registry](domains/DOMAIN_REGISTRY.md) identifies each domain's current capabilities, evidence and missing implementation. A reference implementation is not an operational game or production-readiness claim.

- [Domain standard](domains/DOMAIN_STANDARD.md): shared invariants, authority, maturity and validation gates.
- [Domain template](domains/DOMAIN_TEMPLATE.md): consistent contribution and evidence requirements.
- [Baseline audit](docs/domain-architecture-baseline.md): exact repository evidence, validation results and deferred runtime concerns.
- [Cross-domain event evolution](docs/cross-domain-event-evolution.md): a backward-compatible proposal for extending the existing two-domain ontology.
- [Future roadmap](docs/future-roadmap.md): staged adapter validation and independent original playable demonstrations.

Phase 1 added documentation around the existing `src/` runtime without changing the then-current 4.1.0 package, schemas or APIs. Phases 2A and 2A.1 subsequently qualified corrections to the shared reference lifecycle. Future executable adapters may be introduced under `src/domains/` only after separate contract and compatibility review. Domains may compose within a game or world without overriding the shared identity, ownership, economic or transition authorities.

## What's New in 4.3.0

Version **4.3.0 — Restart-Durable Handoff & Collectible Cards (D2)** builds on 4.2.0 across three sequenced tracks while preserving all 29 root exports, `1.0.0` fixture schemas, normative contracts, and zero added dependencies:

- **Track A (WAL Durability):** append-only `fsyncSync`-aware JSONL WAL (`WalDurabilityLog`) with SHA-256 hash chaining, deterministic startup recovery (`recoverFromLog(...)`), torn-tail/tamper quarantine, cross-restart quarantine of ambiguous/in-flight ops, conflicting `operation_id` rejection, and `WalTransitionStore`.
- **Track B (Cross-Shard Escrow & Handoff):** two-shard transfer state machine (`PREPARE_ESCROW` → `HANDOFF_COMMIT` → `FINALIZE_RELEASE` \| `QUARANTINE`) with monotonic fencing epochs, escrow receipt digests, asset conservation enforcement, and Track A WAL restart recovery.
- **Track C (`Collectible Cards` D2):** executable D2 reference module (`CollectibleCardDomain`) featuring unique card copy ownership, deterministic caller-seeded pack opening, escrow-locked trades with bounded restart reconciliation, and Track B cross-shard transfers, while the remaining six domains remain `D1 — Specified`.

See the [release changelog](CHANGELOG.md) and [v4.3.0 qualification record](docs/v4.3.0-qualification.md) for verified test counts, conservation assertions, and remaining boundaries.

### Previous release: 4.2.0

Version **4.2.0 — Governed World Continuity** brings the seven documented game-domain specifications together with a strengthened and qualified shared reference lifecycle:

- intent-bound operation receipts, legal lifecycle transitions and bounded same-process serialization;
- detached snapshots of authoritative records, immutable historical receipts and atomic Redis store indexing;
- acknowledgement-aware escrow recovery, fail-closed reconciliation and explicit audit-delivery uncertainty;
- deterministic contention schedules, independent finite-state reference comparisons and asset-conservation checks;
- expanded regression and adversarial coverage, plus an isolated real Redis store test in hosted CI.

In 4.2.0, all seven domains remained D1 (Specified). See [Phase 2A qualification](docs/shared-lifecycle-qualification.md) and [Phase 2A.1 reconciliation](docs/lifecycle-reconciliation.md) for the historical evidence and limitations.

### Previous release: 4.1.0

Version **4.1.0** makes the repository's hybrid continuity capabilities easier to discover and operate:

- documents the unified LifeSim/ActionSim event model and deterministic replay surface;
- highlights cross-shard identity migration, asset translation, gateway handoff, and shard orchestration;
- aligns setup guidance with the Node.js 20 CI baseline;
- adds a task-oriented capability map and a complete npm command reference;
- clarifies the distinction between package version, independently versioned schemas, and world content versions.

The 4.1.0 release is additive: the `1.0.0` fixture schema versions remain unchanged.

## Why This Exists

Modern games already support:

* multiple worlds
* instancing
* matchmaking
* live updates
* migrations

What they don't consistently support is **continuity**.

Across the industry, players lose:

* progress during transitions
* assets during crashes
* trust during resets
* confidence during retries

Those failures are not caused by graphics, networking, or scale —  
they are caused by **unclear authority boundaries** and **non-idempotent transitions**.

This repository exists to solve that problem at the architectural level.

## What This Repo Provides

### 1. Transition Reference Architectures

Engine-agnostic reference patterns for major player transitions:

* **Airport Terminal Transition** — Scheduled, diegetic world travel
* **Instance Gate Transition** — Short-lived, scoped instancing (dungeons, interiors, missions)
* **Vehicle / Vessel Transition** — Time-based, shared, interruptible transit (ships, trains, aircraft)
* **Matchmaking Queue Transition** — Stateless queues → authoritative matches → safe reintegration
* **World Sunsetting & Migration** — Retiring worlds without player loss or economic damage

Each architecture defines:

* authority boundaries
* lifecycle states
* failure modes
* security considerations
* acceptance tests

### 2. Executable Continuity Engine

A real execution model, not pseudocode:

* Authoritative transition FSM
* Escrow-based asset protection
* Idempotent lifecycle mutations
* Audit-first design
* Explicit begin / confirm / rollback semantics

The reference exposes lifecycle behavior under the covered retry and failure scenarios. Deployment-specific authority, persistence and recovery must meet the contracts independently.

### 3. Controllers & Routing

* Transition controllers per pattern
* A registry-based router (no switch statements)
* A unified `executeTransition()` API
* Hooks for telemetry and policy enforcement

The controller registry separates routing from individual transition implementations. Distributed scaling remains a deployment and validation concern.

### 4. Multi-Layer Idempotency (This Matters)

This repo implements three independent idempotency layers:

| Layer | Purpose |
|-------|---------|
| `request_id` | Client retry safety |
| `change_id` | Server mutation idempotency |
| Escrow | Economic anti-duplication |

Plus:

* TTL-bound idempotency storage
* GC / sweep support
* replay metrics
* persistence adapter skeletons

Retries are first-class design concerns. The existing request cache, mutation and escrow references cover selected cases; see the [baseline audit](docs/domain-architecture-baseline.md) for unresolved concurrency and delayed-replay cases.

### 5. Evidence via Simulation

The runnable shared simulations demonstrate specific continuity behaviors.

Runnable simulations show:

* instance transitions
* matchmaking transitions
* retry safety
* idempotent replays
* escrow lock / release behavior
* TTL expiration

To exercise the quick reference simulations:

```bash
npm ci
npm run build
npm run sim:quick
```

## What This Repo Intentionally Does NOT Include

This is just as important as what is included.

### ❌ No Game Engine Code

This repo is engine-agnostic by design.  
Unity, Unreal, custom engines — all can adopt this layer.

### ❌ No Networking Stack

Transport protocols change.  
Continuity rules do not.

### ❌ No Database Assumptions

In-memory stores are used for clarity.  
Production teams can substitute Redis, Spanner, DynamoDB, etc.

### ❌ No Client UI

Continuity is a server-side contract problem.  
UX flows are intentionally left to product teams.

### ❌ No Monetization Logic

This repo protects economies — it does not design them.

### ❌ No "Metaverse" Abstractions

No speculative claims.  
No virtual real estate promises.  
Only enforceable guarantees.

## Why These Omissions Are Intentional

Including those concerns would:

* couple the architecture to short-lived tech choices
* reduce portability
* dilute correctness guarantees
* turn a reference into a framework

This repo is designed to age well.

## Prerequisites

Before you begin, ensure you have the following installed:

- **Node.js 20** (the CI baseline; the code targets ES2022)
- **npm 9** or newer
- A Unix-like environment (Linux, macOS, WSL on Windows)

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/dfeen87/World-Shard-Continuity.git
cd World-Shard-Continuity
npm ci
npm run build
```

## Getting Started (Fast Path)

Run simulations to see retry-safe transitions in action:

```bash
npm run sim:all     # five configured transition/idempotency simulations
```

To run all CI checks locally:

```bash
npm run ci
```

## Command Reference

All runtime commands consume compiled output, so run `npm run build` first (or use `npm run ci`, which builds automatically).

| Command | Purpose |
|---|---|
| `npm run typecheck` | Type-check TypeScript without emitting files. |
| `npm run build` | Remove `dist/` and compile source plus declarations. |
| `npm run validate -- --root <path>` | Validate continuity JSON and cross-record references. |
| `npm run search -- <query>` | Search indexed continuity entities. |
| `npm run graph -- --out <file>` | Export the continuity relationship graph. |
| `npm run fixtures:validate` | Validate the repository's example fixtures. |
| `npm run sim:quick` | Run the request-idempotency simulations. |
| `npm run sim:all` | Run instance, matchmaking, idempotency and airport simulations. |
| `npm run sim:adversarial` | Run all eight reference adversarial case/store pairs independently of the test suite. |
| `npm run sim:redis-smoke` | Run optional actual Redis store integration using a fresh socket-only instance (POSIX, installed Redis binaries required). |
| `npm test` | Run the Node.js contract and unit tests. |
| `npm run ci` | Run the complete local CI sequence. |

The [adversarial harness](sim/adversarial/README.md) is available as a standalone command and each scenario/store pair also runs through the standard test suite. Historical failures are retained in the [baseline audit](docs/domain-architecture-baseline.md); the [Phase 2A qualification](docs/shared-lifecycle-qualification.md) records corrected scope and evidence.

## Continuity Validation

Run continuity data validation locally:

```bash
npm run build
npm run validate -- --root examples/fixtures
```

Machine-readable output:

```bash
npm run validate -- --root examples/fixtures --json
```

### Exit Codes

- `0` = no validation errors
- `1` = validation errors found
- `2` = fatal execution error (usage/runtime exception)

### Output Interpretation

The validator reports grouped results for:

- duplicate IDs
- missing required fields
- broken references
- timeline ordering violations
- schema violations
- parse errors
- warnings (for skipped/unknown folders)

### Consistency Checks (Current Coverage)

Continuity data fixtures live under:

- `examples/fixtures/player-identity/*.json`
- `examples/fixtures/asset-ownership/*.json`
- `examples/fixtures/world-shard/*.json`

Primary identifiers indexed by the validator:

- player: `identity_id`
- asset: `asset_id`
- world-shard: `shard.shard_id`
- world (for references): `world.world_id`

Reference checks currently include:

- asset owner player lookup: `owner.owner_id` when `owner.owner_type=player`
- `world_ref`, `shard_ref`, and `lifecycle.origin.origin_world_ref`
- generic dependency arrays when present: `predecessors`, `dependencies`, `depends_on`

Timeline date fields used for ordering checks:

- player: `created_at` / `updated_at`
- asset: `lifecycle.created_at` / `lifecycle.updated_at`
- world-shard: `health.last_heartbeat_at` / `audit.last_changed_at`

### Add New Rules

Add or extend rule functions in:

- `src/continuity/validator.ts`

Recommended pattern:

1. implement a pure rule function that returns `ValidationIssue[]`
2. add rule invocation in `validateContinuityData()`
3. add unit tests under `tests/continuity/`
4. add/update CLI integration tests if output/exit behavior changes

## Continuity Search

Search continuity entities (players, assets, worlds, shards) across fixture JSON content:

```bash
npm run build
npm run search -- TestPilot
```

Filter by type, shard/era, tags, and request JSON output:

```bash
npm run search -- --query AirportCase --type asset --json
npm run search -- --type shard --tag global_authoritative
npm run search -- --query DemoWorld --shard sid_DemoShard001
```

Supported search filters:

- `--type <player|asset|world|shard|entry>` (repeat or comma-separated)
- `--shard <shard_id>`
- `--era <era_id>` (when present in data)
- `--tag <tag>` (repeat or comma-separated)
- `--json` for structured output

## Relationship Graph Export

Export continuity entities and relationships as a graph:

```bash
npm run build
npm run graph -- --out continuity-graph.json
```

Optional Graphviz DOT export:

```bash
npm run graph -- --out continuity-graph.json --dot continuity-graph.dot
```

### Graph JSON Schema

Top-level:

- `rootPath` (string): scanned fixtures root
- `generatedAt` (ISO timestamp)
- `nodes` (array)
- `edges` (array)

Node fields:

- `stableId` (string, stable): `<entityType>:<entityId>`
- `entityType`: `player | asset | world | shard | entry`
- `entityId` (string)
- `schema`: `player-identity | asset-ownership | world-shard`
- `filePath` (string)
- `label` (string)
- `shard` (string | undefined)
- `era` (string | undefined)
- `tags` (string[])

Edge fields:

- `edgeId` (string, stable): `<source>|<target>|<relationship>|<path>`
- `source` (node `stableId`)
- `target` (node `stableId`)
- `relationship` (e.g. `owned_by`, `originated_in_world`, `part_of_world`)
- `path` (source field path)
- `filePath` (source file)

### Tiny Static Viewer (Optional)

Open `tools/viewer/index.html` in a browser and load an exported `continuity-graph.json` file to:

- list nodes
- search/filter nodes
- inspect connected edges for a selected node

## Hybrid World-Shard Continuity

The hybrid modules model continuity between `LifeSim` and `ActionSim` domains without coupling the core contracts to a game engine:

- `UnifiedEvent` normalizes LifeSim/ActionSim events into a shared envelope.
- `CrossShardIdentityToken` carries a stable actor identity and records migrations.
- `ProceduralMeshTranslator` maps supported asset categories and applies explicit fallbacks for unknown categories.
- `InterShardGateway` validates identity/source state, translates assets, hashes the target snapshot, and records the handoff.
- `HybridWorldShard` maintains actor state and supports bounded, deterministic event replay with per-step hashes.
- `ShardOrchestrator` advances registered shards on a shared logical clock.

These modules are reference implementations. The gateway uses in-memory ledgers and process-local objects, separate from the authoritative transition FSM. The event model accepts only `LifeSim` and `ActionSim`; use explicit event IDs for reproducible translation and fixed ordered inputs for replay. Existing ingestion does not establish durable event deduplication or ownership authority. Production adopters must provide durable authority, authentication, transactional persistence, and transport appropriate to their environment. See [cross-domain event evolution](docs/cross-domain-event-evolution.md) for the deferred extension and retry-safety concerns.

### Minimal Deterministic Replay

```ts
import { HybridWorldShard, translateLifeSimEvent } from "world-shard-continuity";

const events = [
  translateLifeSimEvent({
    eventId: "evt-1",
    actorId: "player-42",
    interactionType: "entered_home",
    timestamp: 1,
    originShard: "life-1",
    attributes: { mood: "focused" },
  }),
];

const replay = HybridWorldShard.replay(events);
console.log(replay.replayedCount, replay.finalStateHash);
```

For executable expectations, see the focused tests under [`tests/hybrid/`](tests/hybrid/).

## Project Structure

```
World-Shard-Continuity/
├── .github/workflows/         # CI and fixture validation workflows
├── contracts/              # Formal continuity contracts
│   ├── economy-persistence.contract.md
│   ├── identity-persistence.contract.md
│   └── world-transition.contract.md
├── domains/                # Application specifications (documentation only)
│   ├── README.md
│   ├── DOMAIN_STANDARD.md
│   ├── DOMAIN_REGISTRY.md
│   ├── DOMAIN_TEMPLATE.md
│   ├── life_simulation/README.md
│   ├── action_simulation/README.md
│   ├── tactical_multiplayer/README.md
│   ├── open_world/README.md
│   ├── collectible_cards/README.md
│   ├── racing/README.md
│   └── narrative_adventure/README.md
├── docs/                   # Architecture and design documentation
│   ├── design-principles.md
│   ├── how-to-read-this-repo.md
│   ├── identity-and-asset-continuity.md
│   ├── economy-continuity.md
│   ├── domain-architecture-baseline.md
│   ├── cross-domain-event-evolution.md
│   ├── future-roadmap.md
│   └── narrative-timeline-layering.md
├── examples/               # Example fixtures and demonstrations
│   ├── fixtures/
│   │   ├── asset-ownership/
│   │   ├── player-identity/
│   │   └── world-shard/
│   └── engine-agnostic.md
├── reference-architectures/ # Engine-agnostic transition patterns
│   ├── airport-terminal-transition.md
│   ├── instance-gate-transition.md
│   ├── matchmaking-queue-transition.md
│   ├── vehicle-or-vessel-transition.md
│   └── world-sunsetting-migration.md
├── schemas/                # JSON schemas for persistence
│   ├── asset-ownership.schema.json
│   ├── economic-event.schema.json
│   ├── player-identity.schema.json
│   ├── transition-outcome.schema.json
│   └── world-shard.schema.json
├── src/                    # Core implementation
│   ├── continuity/         # Validation, search indexing, graph building
│   ├── core/               # Transition state machine and shared primitives
│   ├── domains/            # Opt-in domain reference adapters (collectible_cards D2)
│   ├── handoff/            # Two-shard fencing-epoch escrow & handoff protocol
│   ├── transitions/        # Controllers, routing, request idempotency
│   ├── economy/            # Ledger, escrow, and economic events
│   ├── identity/           # Identity persistence and cross-shard tokens
│   ├── ontology/           # Cross-domain unified event model
│   ├── assets/             # Domain asset representations
│   ├── gateway/            # Hybrid inter-shard handoff
│   ├── world/              # Metadata and expansion contract placeholders
│   ├── worldshards/hybrid/ # Deterministic hybrid shard and replay
│   ├── simulation/         # Shared-clock shard orchestration
│   ├── cli/                # validate/search/graph commands
│   ├── examples/           # runnable transition/idempotency demos
│   └── adapters/           # Persistence adapters (Redis & restart-durable WAL)
├── sim/adversarial/        # Adversarial simulation scenarios
├── tools/viewer/           # Static graph viewer
└── tests/                  # Continuity, contract, economy, and hybrid tests

```

For a complete guide on how to navigate this repository, see [docs/how-to-read-this-repo.md](docs/how-to-read-this-repo.md).

## Related Contracts

This repository includes formal contracts and guidance documents that define
system-level guarantees beyond individual transition patterns.

- **[Identity Persistence Contract](contracts/identity-persistence.contract.md)** —
  Defines globally stable identity, authority, validated mutations and scoped recovery.

- **World Transition Contract**  
  (`contracts/world-transition.contract.md`)  
  Defines authoritative rules for identity, asset, and economy continuity across
  distinct worlds and authority domains.

- **Economy Persistence Contract**  
  (`contracts/economy-persistence.contract.md`)  
  Defines durability, escrow, settlement, and idempotency guarantees required to
  preserve economic integrity across shard, instance, and world transitions.

- **Narrative Timeline Layering**  
  (`docs/narrative-timeline-layering.md`)  
  Describes how narrative state can be layered on top of shard and world continuity
  without violating authority boundaries or persistence guarantees.

The identity, economy and transition contracts are normative. The narrative document provides layering guidance that must preserve those requirements. Domain specifications apply these principles without altering the contracts.

## API Documentation

### Core Concepts

- **[Design Principles](docs/design-principles.md)** - Foundational architectural principles
- **[Problem Space](docs/problem-space.md)** - Understanding continuity challenges
- **[How to Read This Repo](docs/how-to-read-this-repo.md)** - Navigation guide
- **[Domain Architecture](domains/README.md)** - Application boundaries, maturity and existing evidence
- **[Future Roadmap](docs/future-roadmap.md)** - Proposed implementation and demonstration milestones
- **[Versioning & Compatibility](docs/versioning-and-compatibility.md)** - Evolution and compatibility rules

### Continuity Layers

- **[Identity & Asset Continuity](docs/identity-and-asset-continuity.md)** - Player and asset persistence
- **[Economy Continuity](docs/economy-continuity.md)** - Economic integrity guarantees
- **[Narrative Timeline Layering](docs/narrative-timeline-layering.md)** - Story state management

### Transition Patterns

- **[Shard Transition Patterns](docs/shard-transition-patterns.md)** - Overview of transition types
- **[Airport Terminal Transition](reference-architectures/airport-terminal-transition.md)** - Scheduled world travel
- **[Instance Gate Transition](reference-architectures/instance-gate-transition.md)** - Dungeons and instances
- **[Matchmaking Queue Transition](reference-architectures/matchmaking-queue-transition.md)** - Queue-based matches
- **[Vehicle/Vessel Transition](reference-architectures/vehicle-or-vessel-transition.md)** - Shared transit
- **[World Sunsetting & Migration](reference-architectures/world-sunsetting-migration.md)** - Safe world retirement

### Schemas

See the [schemas/](schemas/) directory for JSON schema definitions of persistent structures.

## Who This Is For

* Backend / platform engineers
* Live-ops teams
* Game studios building long-lived worlds
* Researchers studying online system continuity
* Anyone tired of "just reset it" as a solution

## Contributing

Contributions are welcome! This project values:

- **Correctness over features** - Precision and determinism are paramount
- **Clarity over cleverness** - Code should be auditable and understandable
- **Contracts over code** - Guarantees must be explicit and enforceable

### How to Contribute

1. **Read the documentation** - Start with [docs/how-to-read-this-repo.md](docs/how-to-read-this-repo.md) and select a [domain](domains/README.md) when applicable.
2. **Understand the contracts** - Review the normative contracts in [contracts/](contracts/)
3. **Establish a baseline** - Synchronize `main`, run the existing checks and separately record any pre-existing failures
4. **Keep changes minimal** - Surgical precision over sweeping refactors
5. **Update documentation** - Use the [domain template](domains/DOMAIN_TEMPLATE.md), evidence and registry when proposing or promoting a domain; follow [CONTRIBUTING.md](CONTRIBUTING.md) for scope and review requirements.

### Before Submitting

```bash
npm ci
npm run ci
npm run validate -- --root examples/fixtures --json
```

Questions or proposals? Open an issue to discuss before implementing.

## Continuous Integration

The [CI workflow](.github/workflows/ci.yml) uses Node.js 20 and runs type-check, clean build, fixture validation, the five configured `sim:all` simulations and the test suite (including adversarial scenarios). Run `npm ci` followed by `npm run ci` to reproduce that sequence from the locked dependency graph. The separate [Continuity Validation workflow](.github/workflows/continuity-validation.yml) builds and runs `npm run validate -- --root examples/fixtures --json`. CI additionally runs the disposable actual Redis store smoke after the reference tests. No existing Redis endpoint is used. The standalone adversarial runner provides another way to exercise the same synthetic scenario pairs; see the [Phase 2A qualification](docs/shared-lifecycle-qualification.md) and historical [audit](docs/domain-architecture-baseline.md). Shared CI does not by itself establish D3 domain maturity.

## Versioning Philosophy

The repository package version is **4.3.0** and follows semantic versioning. Contract, fixture-schema, protocol, and world-content versions are separate compatibility boundaries; upgrading the package does not silently rewrite those versions.

Minor releases are additive and preserve established continuity guarantees. Breaking changes to a normative contract require a major release. For the full policy, including reader/writer expectations and migration rules, see [`docs/versioning-and-compatibility.md`](docs/versioning-and-compatibility.md).

## Troubleshooting

### Common Issues

**Build fails with TypeScript errors**
```bash
npm run clean
npm install
npm run build
```

**Simulations don't run**
- Ensure you've run `npm run build` first
- Check that Node.js version is 20 or higher: `node --version`

**Tests fail unexpectedly**
- Run `npm run clean && npm run build` to ensure fresh build
- Check that all dependencies are installed: `npm install`

**Need help?**
- Review [docs/how-to-read-this-repo.md](docs/how-to-read-this-repo.md) for guidance
- Check existing issues in the repository
- Open a new issue with detailed reproduction steps

---

## Acknowledgements

I would like to acknowledge **Microsoft Copilot**, **Anthropic Claude**, and **OpenAI ChatGPT** for their meaningful assistance in refining concepts, improving clarity, and strengthening the overall quality of this work.

## License

This repository is licensed under the **[MIT License](LICENSE)**.

Copyright (c) Don Michael Feeney Jr.

---

## Enterprise Consulting & Integration
This architecture is available under the MIT License. If your organization requires custom scaling, proprietary integration, or dedicated technical consulting to deploy these models at an enterprise level, please reach out at: dfeen87@gmail.com

## Final Note

This project is not about features.

**It is about player trust.**

Once lost, trust is nearly impossible to regain.  
Continuity — done correctly — preserves it.

---

**World-Shard Continuity**  
*A calm foundation for worlds that are meant to last.*
