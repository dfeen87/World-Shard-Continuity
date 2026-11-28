# Domain Specification Template

Replace the prompts below with concrete, scoped requirements. Follow the [domain standard](DOMAIN_STANDARD.md); update the [domain registry](DOMAIN_REGISTRY.md) in the same change. Use repository-relative links to actual files and clearly distinguish verified reference behavior, existing guidance and proposed or unimplemented work. Do not copy shared runtime modules.

- **Domain ID:** `<stable_snake_case_id>`
- **Maturity:** D0 — Proposed (select the evidenced level; complete the D1 gate before promotion)
- **Claim scope:** `<declared continuity scope and implementation limits>`

## 1. Purpose and intended application

What must remain continuous? Which game/simulation contexts benefit? Define the domain boundary without engine assumptions.

## 2. Current implementation maturity

State the D0–D4 level, the evidence and why the next gate has not been met. List verified executable slices separately from proposed or missing functionality.

## 3. Existing reusable infrastructure

Identify relevant shared contracts, runtime interfaces, fixtures and tests. State the behavior actually verified and what the shared reference does not implement.

## 4. Domain-specific responsibilities

Describe proposed logical records, stable keys, version/ordering, admitted commands or evidence, preconditions, authority-owned outcomes and audit references. Names are illustrative until a real contract is approved.

## 5. Explicit non-goals

Identify out-of-scope game rules, engine/UI/networking, monetization and authority responsibilities. Do not add competing implementations of shared services.

## 6. State and authority boundaries

List persistent state, its authoritative owner and admissible write paths; contrast transient/local projections and external dependencies. Explain which operations are proposals and which authority commits changes.

## 7. Continuity invariants

Map stable domain invariant IDs to WSC-01 through WSC-13 as applicable. State the expected safety properties and their preconditions, keeping foundational contracts intact.

## 8. Failure and recovery scenarios

For interrupted operations, retry/conflict, missing authority or unsupported transitions, specify expected outcome, retained state, rollback/recovery, and evidence. Never silently reset or duplicate assets.

## 9. Proposed validation strategy

Specify fixed inputs and expected results for normal operations, invariants, duplicate/late/conflicting delivery, failure/recovery, replay and isolation. Map cases to invariants. Mark planned tests explicitly; record executed evidence only when available.

## 10. Cross-domain interoperability requirements

Describe allowed references, compatible projections and authorized operations across domains. Define eligibility, policy/version checks, unsupported mapping behavior and authority isolation.

## 11. Future implementation milestones

Define the concrete next D2, D3 and D4 gates and prerequisites. No promise of release, scale or production readiness.

## 12. Relevant contracts, schemas, source files, and tests

Link the authoritative contracts, reusable schemas, exact source modules and relevant existing tests/simulations. Mark placeholders and missing adapters; point to the baseline record where appropriate.
