# Contributing

Thank you for contributing to World Shard Continuity. This repository focuses on engine-agnostic continuity contracts, reference architectures, and safety patterns for long-lived worlds.

## Scope Guardrails

Contributions must keep this project focused on the continuity layer only.

Do not add:

- real-money systems;
- pricing, valuation, exchange-rate, or revenue logic;
- marketplaces, auctions, trading venues, or order books;
- payment rails, checkout flows, wallet integrations, or financial settlement systems;
- compliance logic such as tax, KYC, AML, sanctions, chargebacks, or reporting;
- game-specific mechanics, balancing rules, reward formulas, quests, or progression systems.

Acceptable contributions should stay within continuity concerns such as identity stability, ownership records, transition safety, shard metadata, idempotency, deterministic replay, auditability, escrow-style safety, and future-proof contracts.

Proposed domain specifications may describe continuity of game-only results, ownership transfers, progression or quest records; they must not define gameplay rules, reward formulas, commercial trading venues or financial transactions. An authorized direct in-game asset transfer or result reconciliation is a continuity concern only. Use original content and assets for any future demonstrations, separate from the shared runtime.

## Contributing a domain

1. Start with the [domain directory](domains/README.md) and [registry](domains/DOMAIN_REGISTRY.md). A domain is an application capability, not a separate core runtime.
2. Use the [domain template](domains/DOMAIN_TEMPLATE.md) and [standard](domains/DOMAIN_STANDARD.md). Describe authority, stable record identities, persistent/transient state, invariants, failure/recovery, interoperability and proposed tests. Link actual source and test evidence and distinguish implemented slices from proposed capabilities.
3. Preserve the [normative contracts](contracts/), existing schemas and public API. Do not add a runtime registry, new domain discriminator, speculative adapter, or duplicate shared implementation just to register a specification. Review [cross-domain event evolution](docs/cross-domain-event-evolution.md) for future expansion.
4. Update the specification and maturity registry together, with evidence for every promotion. Future executable domain work can be reviewed under `src/domains/`; it must depend on shared continuity boundaries, not a sibling domain's private state or a game engine.

## Verification and review

- Record a clean, synchronized baseline commit, package/lockfile version and hosted CI state before changes. On Node.js 20, run `npm ci`, `npm run ci` and `npm run validate -- --root examples/fixtures --json` before and after changes as applicable.
- Run relevant additional existing workflows/scenarios, including the [adversarial harness](sim/adversarial/README.md) where applicable; report actual results, including pre-existing failures. The [Phase 1 baseline audit](docs/domain-architecture-baseline.md) distinguishes normal CI from additional validation.
- For documentation changes, check repository-local links, all specification sections, registry maturity and the full diff. Verify that unchanged contracts, schema versions, source, package metadata and exports have not drifted.
- For future executable work, include domain-specific contract, failure/recovery, deterministic replay and isolation tests with pinned evidence and expected outcomes. Do not weaken shared tests or silently address unrelated defects in a specification PR.
- Use a dedicated feature branch and pull request with scope, compatibility, actual verification and known limitations. Do not treat a green shared test suite as domain-wide validation or release approval.
