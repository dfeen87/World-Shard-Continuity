# How to Read This Repository

This repository is a **reference architecture and executable framework** for maintaining
world continuity across shards, instances, and system boundaries.

It is intentionally layered.

This document explains how to approach it without cognitive overload.

---

## What This Repository Is

- A set of **explicit continuity contracts**
- A **deterministic transition framework**
- A reference for **identity, asset, and economy persistence**
- Engine-agnostic by design

---

## What This Repository Is Not

- A full game engine
- A networking stack
- A cloud-specific implementation
- A complete product drop-in SDK

It provides **contract requirements and bounded reference behavior**, not a complete product or deployment guarantee.

---

## Recommended Reading Order

### 0. Choose a game domain (application entry point)

Start with the [domain directory](../domains/README.md), then the [registry](../domains/DOMAIN_REGISTRY.md) to select an application domain and understand its D0–D4 maturity. Each of the seven specifications follows the [domain standard](../domains/DOMAIN_STANDARD.md) and distinguishes verified reference slices from proposed behavior. Life Simulation and Action Simulation map existing hybrid code; the other domains use shared references or guidance only.

`domains/` contains specification Markdown, not executable packages. Shared code remains in `src/`. An application may compose domains, but each persistent record retains its authoritative owner.

### 1️⃣ Start Here (Conceptual)
Read first to understand intent:

- `docs/design-principles.md`
- `docs/problem-space.md`

These explain *why* the system exists.

---

### 2️⃣ Continuity Layers
Understand the core ideas:

- `docs/identity-and-asset-continuity.md`
- `docs/economy-continuity.md`
- `docs/narrative-timeline-layering.md`

These define what must never break.

---

### 3️⃣ Contracts
Define enforceable guarantees:

- `contracts/identity-persistence.contract.md`
- `contracts/economy-persistence.contract.md`
- `contracts/world-transition.contract.md`

Contracts are **normative**.

---

### 4️⃣ Schemas
Define persistent structure:

- `schemas/player-identity.schema.json`
- `schemas/asset-ownership.schema.json`
- `schemas/world-shard.schema.json`

Schemas define *what is stored* and *what must remain valid*.

---

### 5️⃣ Transition Patterns
See real movement between worlds:

- `docs/shard-transition-patterns.md`
- `reference-architectures/`

These show how transitions are composed safely.

---

### 6️⃣ Source Code (Executable Reference)

The public package barrel is [`src/index.ts`](../src/index.ts). The following are useful module-level entry points (not all are root-index exports):

| Need | Code location |
| --- | --- |
| Identity and ownership | [`src/identity/types.ts`](../src/identity/types.ts), [`src/identity/store.ts`](../src/identity/store.ts), [`src/economy/types.ts`](../src/economy/types.ts), [`src/economy/ledger.ts`](../src/economy/ledger.ts) |
| Authoritative lifecycle and protected assets | [`src/core/transition/fsm.ts`](../src/core/transition/fsm.ts), [`src/economy/escrow.ts`](../src/economy/escrow.ts) |
| Transition request routing | [`src/transitions/executeTransition.ts`](../src/transitions/executeTransition.ts), [`src/transitions/base/transition_controller.ts`](../src/transitions/base/transition_controller.ts), [`src/transitions/base/transition_context.ts`](../src/transitions/base/transition_context.ts) and [`src/transitions/createDefaultRegistry.ts`](../src/transitions/createDefaultRegistry.ts) |
| LifeSim/ActionSim normalization and replay | [`src/ontology/UnifiedEvent.ts`](../src/ontology/UnifiedEvent.ts), [`src/worldshards/hybrid/HybridWorldShard.ts`](../src/worldshards/hybrid/HybridWorldShard.ts), [`src/gateway/InterShardGateway.ts`](../src/gateway/InterShardGateway.ts) |
| World metadata and expansion interfaces | [`src/world/`](../src/world/) (placeholders, not an operational topology service) |
| Fixture validation, search and graph | [`src/continuity/`](../src/continuity/), [`src/cli/`](../src/cli/), [`tools/viewer/`](../tools/viewer/) |

The current controller registry and legacy hybrid model are different boundaries. Do not adapt a hybrid token or mesh projection as canonical ownership authority. Review the [cross-domain event proposal](cross-domain-event-evolution.md) before expanding the two legacy event labels.

---

### 7️⃣ Examples & Simulations

Used to validate behavior:
- `src/examples/`
- `examples/fixtures/`

Examples are illustrative, not authoritative.

On Node.js 20, `npm ci`, `npm run ci`, and `npm run validate -- --root examples/fixtures --json` exercise the shared baseline. The [adversarial harness](../sim/adversarial/README.md) has a standalone command, and its case/store pairs now run as CI tests. Consult the historical [baseline audit](domain-architecture-baseline.md) and [Phase 2A qualification](shared-lifecycle-qualification.md) for actual validation and remaining obligations; the domain-specific acceptance cases in `domains/` are proposed, not yet executed.

---

## If You Are a…

### Game Architect or Domain Developer
Focus on:
- [Your domain specification and maturity](../domains/DOMAIN_REGISTRY.md)
- Contracts
- Schemas
- Transition patterns

You may never need to run the code.

---

### Engine Developer
Focus on:
- `src/transitions/`
- `src/core/`
- Idempotency and time handling

The code is designed to be adapted.

---

### Infrastructure / Backend Engineer
Focus on:
- Request idempotency stores
- Audit surfaces
- Ledger semantics

Cloud specifics are intentionally abstracted.

---

### Evaluating Continuity Risk
Focus on:
- What is persisted
- What is immutable
- What is explicitly versioned

Assume anything undocumented is unsafe to rely on.

---

## Conceptual vs Enforceable

| Area | Status |
|----|----|
| Contracts | Normative requirements; implementations must meet them |
| Schemas | Structural constraints for records when validated; not proof of authorization |
| Transition logic | Executable reference with bounded test coverage |
| Domain specifications | D1 design and acceptance criteria; see individual existing evidence and missing capabilities |
| Reference architectures | Illustrative patterns |
| Examples and tests | Demonstration/evidence for the exercised scenarios only |

This distinction is intentional.

Use the [future roadmap](future-roadmap.md) and [contribution guide](../CONTRIBUTING.md) when advancing a domain beyond its current maturity.

---

## Final Note

This repository rewards **slow reading**.

It is designed to:
- Be audited
- Be adapted
- Outlive individual implementations

If something feels strict, it is protecting continuity.
