# Domain Standard

**Status:** Phase 1 specification and contributor standard; no new runtime contract, API, or schema version.

All proposed domain implementations must preserve the existing [identity](../contracts/identity-persistence.contract.md), [economy](../contracts/economy-persistence.contract.md), [world transition](../contracts/world-transition.contract.md) and [shard transition](../docs/shard-transition.contract.md) contracts and [continuity principles](../docs/continuity-principles.md). This standard describes requirements for future work, not additional behavior asserted of the current runtime. If a domain requirement conflicts with a foundational contract, the foundational contract prevails and the design must be revised.

## 1. Domain and implementation boundaries

- `domains/<domain_id>/README.md` is the developer-facing specification. Use stable, lower-case snake_case IDs from the [registry](DOMAIN_REGISTRY.md). These are documentation identifiers, not values accepted by the current event or transition APIs.
- `src/` remains the existing shared implementation and public surface. Do not copy the identity store, ledger, escrow, transition FSM or replay machinery into each domain. Compose reviewed shared capabilities through their explicit interfaces.
- A later, separately reviewed `src/domains/<domain_id>/` adapter may validate domain evidence, translate it into authorized continuity operations and project results. Domain-specific code may depend on the shared layer, but the shared layer must not require a game, engine, or sibling adapter. A domain adapter does not acquire global write authority merely by importing an interface.
- A domain is a capability and state boundary, not a world or shard identifier. A hybrid application or world can compose domains, but each data type still has a single authoritative writer and explicit transfer rules.
- Gameplay rules, presentation, live physics, content, matchmaking algorithms, transport, authentication providers and production storage are host/integrator responsibilities. Original playable demonstrations may consume the runtime from independent projects; they must not become dependencies of it.

## 2. Shared continuity invariants

The following IDs make domain-specific requirements traceable. They summarize the existing contract intent; passing reference tests does not establish every property in a distributed deployment.

| ID | Required property for domain designs |
| --- | --- |
| WSC-01 | **Stable player identity.** Refer to the authoritative `identity_id`; a session, character, match, shard or domain-local ID cannot replace it. |
| WSC-02 | **Authoritative ownership.** A persistent asset has a stable identity, one authoritative ownership record, explicit scope, lifecycle, provenance and transfer policy. Representations are not ownership records. |
| WSC-03 | **Explicit authority.** Identify who can propose, validate, and commit each record; keep source authority until confirmed handoff. No client or destination assumes authority from a caller-supplied identifier or token alone. |
| WSC-04 | **Deterministic transitions and replay.** The same admitted records, ordering, initial state, rule/version inputs and controlled dependencies produce the same semantic result. Keep operational timestamps and generated identifiers distinct from semantic replay inputs. |
| WSC-05 | **Idempotent mutations.** Bind the request to one operation and each `change_id` to its specific mutation intent. Replay the recorded outcome for an identical intent; reject conflicting reuse. Event delivery, lifecycle mutations and settlement each require appropriate deduplication and recovery boundaries. |
| WSC-06 | **Auditability.** Preserve the record or reference, authoritative source, stable IDs, version, decision/outcome, ordering and transition/change identifiers. Audit and recovery evidence must outlive the transient session. Limit data to the authorized scope. |
| WSC-07 | **Economic integrity.** Only an authorized ledger/mint or reconciliation authority may create, consume, transfer or adjust game assets. Use transfer policy and reversible holds/escrow for protected transfers. Currency changes are game-only; deprecated `currency_delta` is never authoritative. |
| WSC-08 | **Safe failure and recovery.** Do not publish unconfirmed persistent effects. Follow prepared → committed → confirmed, with rollback permitted from prepared or committed as specified by the existing transition contract. Confirmed state is irreversible; reconcile a pending effect through the recorded operation or a new authorized, audited correction. No blind reset or regrant. |
| WSC-09 | **Backward compatibility.** Historical records, identities and interpretations remain readable. Version interfaces and policy separately; follow [versioning guidance](../docs/versioning-and-compatibility.md). Unsupported versions or capabilities require an explicit disposition, not lossy conversion. |
| WSC-10 | **Engine independence.** Engine objects, content names, handles, layout and transport do not define canonical identity or ownership. |
| WSC-11 | **Persistent versus transient state.** Domain/game state such as a match, instance, live simulation or preview is transient unless a contract explicitly admits a durable update. A transient failure cannot erase durable progress. |
| WSC-12 | **Inter-domain isolation.** Another domain's evidence can propose a change or request a scoped projection; it cannot directly mutate identity, another domain's canonical state, ownership, or economic authority. |
| WSC-13 | **No silent asset loss or duplication.** Distinguish new authorized grants and intentional audited consumption from retry/representation duplication. Preserve unsupported persistent records at their authority until an eligible mapping or migration is available. |

In WSC-05, an observation/event ID identifies an occurrence, `request_id` identifies a retryable operation (currently at the begin/request boundary), and `change_id` identifies an authoritative mutation. They are related by audit references, not interchangeable. TTL-limited request lookup, last-change tracking and a process-local event ledger are not a durable receipt history for arbitrary delayed retries.

## 3. Specify state and authority before implementation

For each proposed durable record, define its stable key, scope, owning authority, version and allowed changes. Distinguish authoritative state from a local cache or presentation. Define the command or evidence that can lead to a write, prerequisites (identity, scope, version, ownership and authorization), intended result, and outcome when any prerequisite is absent or contradictory.

Use the existing record shapes where their semantics fit. `PlayerIdentity.identity_id` and `AssetOwnershipRecord.asset_id` are canonical identity anchors. The hybrid model's `globalActorId`/`actorId` and `AssetDefinition.assetId` are reference representation identifiers; a future adapter must establish a validated binding to the canonical records. Do not infer that a hybrid token authenticates identity, or that a translated mesh proves ownership. `GlobalAssetIdentityService`, `ShardMetadataRegistry` and `WorldExpansionPlan` are interfaces or placeholders, not deployed services.

An authorized cross-domain handoff should validate both source and destination capability, policy and compatibility before transfer; protect eligible assets; commit and confirm through the continuity authority; and publish durable projections only after confirmation. A failed or unsupported mapping must retain the canonical record. A projection can change appearance or domain-local interpretation, not create a second asset, grant capabilities or reset the source record. Document any non-transferable effects and preserve historical references.

For game-only rewards and ownership operations, record the authoritative outcome before reconciliation. A settlement in these documents means application of an approved in-game result, not financial settlement. Do not add payments, real-money balances, external value, marketplaces, order books, pricing, odds, reward formulas, or game balancing. The current `applyEconomicEvents()` path handles game-only currency deltas; item minting, multi-asset exchange and durable atomic settlement are not implemented by that function.

## 4. Evidence language and maturity

Use these labels in each specification:

- **Verified reference:** a bounded behavior located in the current source and supported by an identified executed test/simulation. State the actual coverage and relevant assumptions. This is not verification of all inputs or deployments.
- **Existing shape/guidance:** a contract, schema, type, placeholder, or illustrative pattern; it may be reusable without executable domain enforcement.
- **Proposed:** a documented requirement, logical data record, policy, or acceptance case that has not been implemented as a domain contract adapter. Names used in a specification are illustrative unless linked to existing exports.
- **Unimplemented/external:** explicitly identify missing capabilities and responsibilities the integration must supply. Do not treat an external dependency or an undocumented assumption as satisfied.

Domain maturity is cumulative and assessed for the declared continuity scope, not for the number of source files or size of a commercial game.

| Level | Acceptance criteria |
| --- | --- |
| D0 — Proposed | Purpose, intended application and scope/non-goals are described. No executable claim. |
| D1 — Specified | All 12 sections of the [template](DOMAIN_TEMPLATE.md) are complete. Logical records and operations, authority, domain invariants, recovery, interoperability, evidence links, and validation criteria are explicit. Missing implementation is clearly marked. No schema/runtime implementation implied. |
| D2 — Implemented | The declared domain continuity responsibilities have a runnable reference implementation with documented entry points, supported inputs and outcomes, mapped invariants, tests and integration boundaries. A subset or generic shared service alone does not qualify the domain; any narrower reference scope must be explicit and reviewed. |
| D3 — Validated | Domain-specific contract tests, failure/adversarial scenarios, benign controls, deterministic replay and cross-domain isolation checks have run against a pinned executable implementation. Expected versus observed results and evidence are reproducible; blocking failures are resolved. Relevant shared-contract failures must be addressed or their exclusion justified with evidence. A green shared CI run alone does not qualify. |
| D4 — Demonstrated | D3 plus a reproducible original playable prototype or integration demonstration that exercises the declared continuity guarantees end to end, with setup, pinned inputs, results and limitations. Integration artifacts remain separate from the runtime. |

Update the registry and specification together on promotion. Record the reviewed commit, test commands, environment, and observed results. If evidence becomes invalid or a guarantee regresses, record the limitation and reassess maturity. D4 is not production certification, proof of arbitrary-scale behavior, or a claim of completeness beyond the demonstrated scope.

## 5. Validation and compatibility gates

1. Record the `main` baseline commit, package version, environment and CI state before changes. Distinguish baseline failures from introduced regressions.
2. Map each proposed domain invariant to positive, negative, replay/retry and failure/recovery cases. Include duplicate and delayed delivery, conflicting evidence/version, unsupported mappings, interrupted persistence and cross-domain write rejection wherever applicable. Use fixed synthetic fixtures with explicit identity, ordering, time and policy; assert durable state, recorded outcome, and absence of unauthorized effects.
3. At Phase 1, review all specification sections, evidence references, maturity claims and local links. No planned case is represented as executed. Preserve existing contracts, schemas, runtime and public exports.
4. Reproduce the shared checks on Node.js 20: `npm ci`, `npm run ci`, and `npm run validate -- --root examples/fixtures --json`. The existing [adversarial runner](../sim/adversarial/README.md) is separate from normal CI; record its results and any existing failures. Do not weaken or silently repair unrelated baseline failures in a specification PR.
5. Future executable changes must document compatibility, add domain-specific validation without weakening shared tests, and be reviewed on a feature branch. Domain implementations and new public exports require a separate phase. Use [CONTRIBUTING.md](../CONTRIBUTING.md) for the submission process.
