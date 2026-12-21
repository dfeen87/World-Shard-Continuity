# Domain Architecture Foundation — Phase 0 Baseline Audit

**Audit date:** 2026-11-28. This is a point-in-time engineering record for the documentation-only Phase 1, not a production or scale certification.

For the later, separately dated reproduction and release gates, see the [December 21 qualification follow-up](domain-release-qualification.md). The November record below is preserved.

## Verified baseline and reference

| Item | Observed evidence |
| --- | --- |
| WSC repository and baseline | [`dfeen87/World-Shard-Continuity` main, `ba7ee2177d1e388b2992e242ab4e9aa04cfdf2f5`](https://github.com/dfeen87/World-Shard-Continuity/commit/ba7ee2177d1e388b2992e242ab4e9aa04cfdf2f5), merge of PR #28. Clean checkout synchronized with remote `main` before edits. |
| Package and lockfile | [`package.json`](../package.json): `world-shard-continuity` 4.1.0, private ESM package, `dist/index.js` and `dist/index.d.ts`. [`package-lock.json`](../package-lock.json): version 4.1.0, lockfileVersion 3. |
| Schemas | Five registered JSON schemas; player identity, asset ownership and world shard fixtures use `schema_version` 1.0.0. Economic event and transition outcome shapes are separate schemas without a `schema_version` field. |
| Hosted baseline CI | On this exact SHA, both `main` push workflows succeeded: [CI / build-test](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/36314905418) and [Continuity Validation / validate-continuity](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/36314905354). The same SHA's [v4.1.0 CI run](https://github.com/dfeen87/World-Shard-Continuity/actions/runs/36314916761) also succeeded. |
| Outstanding PRs | Open pull request list was empty at audit time. The latest integrated PR was [#28](https://github.com/dfeen87/World-Shard-Continuity/pull/28). |
| Architectural reference | [`dfeen87/AILEE-Trust-Layer` main, `c3bb40a5807760e8d094ed5b001f7fb2042daee7`](https://github.com/dfeen87/AILEE-Trust-Layer/commit/c3bb40a5807760e8d094ed5b001f7fb2042daee7), inspected read-only. |

## Inventory and authority boundaries

The baseline has 108 tracked files. Existing modules are retained in place; the proposed [domain directory](../domains/README.md) is a navigation/specification layer and does not replace any of them.

| Surface | Baseline behavior and constraints |
| --- | --- |
| [Contracts](../contracts/) and [design guidance](../docs/) | Identity is independent of worlds; ownership is authoritative; transitions follow a staged lifecycle with escrow and idempotency; narrative is a separate layer. These specify intended guarantees, not a blanket claim of enforcement. Five [reference architectures](../reference-architectures/) cover airport, instance, matchmaking, vehicle/vessel and sunsetting. |
| [Index](../src/index.ts) | Re-exports core errors/IDs/audit/schema registry, identity/store types, economy/escrow, transition FSM/stores, Redis transition adapter, shard/expansion interfaces and hybrid ontology/token/mesh/gateway/shard/orchestrator. The hybrid gateway's `TransitionRequest` is distinct from controller request types; [`executeTransition`](../src/transitions/executeTransition.ts) and controller routing are module-level entry points, not root-index exports. |
| [Identity](../src/identity/) and [economy](../src/economy/) | Process-local identity/ownership stores, last-change-id mutation tracking, ownership references, escrow holds/releases and game-only currency deltas. `GlobalAssetIdentityService` is an interface, not a service. No complete distributed authorization, provenance, durable idempotency ledger or multi-record settlement implementation. |
| [Core lifecycle](../src/core/transition/) and [controllers](../src/transitions/) | `ShardTransitionFSM` governs prepared/committed/confirmed/rolled_back; router handles begin/confirm/rollback and begin request TTL lookup. Default registry supports instance gate and matchmaking only. Vehicle/vessel controller exists but is not registered by default; airport is guidance plus a direct FSM example. |
| [Persistence adapter](../src/adapters/redis_transition_store.ts) | Redis-like transition store with versioned atomic update protocol and change-ID lookups; tests/simulations use an in-process fake client, not a live Redis deployment. The separate [Redis request-idempotency adapter](../src/transitions/requestIdempotencyStore.redis.ts) is a skeleton (`peek` unimplemented). |
| [Hybrid ontology](../src/ontology/UnifiedEvent.ts), [mesh](../src/assets/ProceduralMeshTranslator.ts), [token](../src/identity/CrossShardIdentityToken.ts), [gateway](../src/gateway/InterShardGateway.ts), [hybrid shard](../src/worldshards/hybrid/HybridWorldShard.ts), [orchestrator](../src/simulation/ShardOrchestrator.ts) | LifeSim/ActionSim event normalization, asset representations/fallbacks, actor migration record and snapshot hash, ordered bounded in-memory replay and shared logical-clock coordination. Not a transactional substitute for the FSM or ownership ledger. |
| [World](../src/world/) | Shard metadata and expansion/retirement plan types and invariants only. No implemented topology lifecycle, routing or retirement service. |
| [Schemas](../schemas/), [validation/explorer](../src/continuity/), [CLI](../src/cli/), [viewer](../tools/viewer/) | AJV registry for five schemas; fixture scanning/validation, search and relationship graph cover three fixture categories. Check selected IDs/references/dependency order and structure, not a production authoritative store or domain-specific records. Viewer is a static graph tool, not gameplay. |
| [Tests](../tests/), [examples](../src/examples/) and [adversarial harness](../sim/adversarial/README.md) | 12 test files across continuity, transition-store contracts, economy and hybrid. The four `sim:all` examples and fixture validation are part of CI; additional legacy examples and a fail-fast adversarial runner are outside it. |

The observed AILEE organization separates domain packages under `ailee/domains/` from shared core interfaces and adapters, with focused tests in `tests/`. Its [domain governance guide](https://github.com/dfeen87/AILEE-Trust-Layer/blob/c3bb40a5807760e8d094ed5b001f7fb2042daee7/docs/DOMAIN_GOVERNANCE.md) distinguishes implementation, configured dependencies, external responsibilities and future work; representative [domain documentation](https://github.com/dfeen87/AILEE-Trust-Layer/tree/c3bb40a5807760e8d094ed5b001f7fb2042daee7/ailee/domains/health_safety) separates specification, implementation, threat model, benchmark methodology and observed results. Its [CI](https://github.com/dfeen87/AILEE-Trust-Layer/blob/c3bb40a5807760e8d094ed5b001f7fb2042daee7/.github/workflows/ci.yml) runs shared tests and focused governance validation. WSC adopts that separation, explicit evidence language and staged validation practices. It does not import AILEE code, dependencies, or governance algorithms, or reorganize WSC's existing runtime to match another language's package layout.

## Baseline verification (before tracked-file edits)

The hosted workflows use Node.js 20. The supported-major local reproduction used Node **20.20.2**, npm **11.19.1**, with the temporary Node executable selected outside the repository (`npm exec --yes --package=node@20.20.2`). No dependency or lockfile changes were made.

| Command/check | Observed result on baseline |
| --- | --- |
| `npm ci` | PASS, 26 packages installed from the lockfile. |
| `npm run ci` | PASS: typecheck and clean build; 3/3 fixtures; 4/4 configured simulations (instance, matchmaking, instance request idempotency/TTL, matchmaking request idempotency); 35/35 tests (9 continuity, 10 store contract, 2 economy, 14 hybrid). |
| `npm run validate -- --root examples/fixtures --json` | PASS: 3 scanned and parsed entries, 0 errors, 0 warnings. Equivalent to the separate continuity-validation workflow after build. |
| `node --loader ts-node/esm/transpile-only sim/adversarial/index.ts` | FAIL (exit 1): aborts at the in-memory Duplicate Storm (escrow conflict, `Asset must be active to escrow.`). Not part of current CI. |
| Existing adversarial scenarios invoked independently for each existing store factory | 4/8 PASS, 4/8 FAIL; see matrix below. This diagnostic uses unchanged exported scenario functions, allowing all cases to run despite the fail-fast runner. |
| `node dist/examples/simulate_instance_idempotency.js` / `node dist/examples/simulate_matchmaking_idempotency.js` | Both PASS. These are additional legacy examples outside `sim:all`. |
| `node dist/examples/simulate_airport_transition.js` | FAIL (exit 1): happy path and destination rollback complete, then a stale assertion expects duplicate prepare to throw rather than reuse the recorded transition. |
| Baseline Markdown link inventory | 25 Markdown files, 56 repository-local links (including heading anchors), 0 broken links. Existing navigation listed three outdated source paths as inline code; these are relevant navigation corrections in Phase 1. |
| Built API snapshot | 29 runtime exports from `dist/index.js`; hashed all generated `.d.ts` and `.js` files for post-change comparison. Public types and source files must remain byte-identical. |

An initial run using the executor default Node **24.22.3**/npm 11.19.1 passed install, typecheck, build, fixtures and the four simulations, then failed in a native V8 bytecode assertion while loading `tests/contracts/transition_store.contract.test.ts` (25 passing tests and one failed test-file process reported). This was observed on unchanged `main`; the Node 20 CI-major run passed all 35 tests. Do not infer a source-code test regression from that Node 24 process crash. npm's environment-config warning and Node's experimental loader warning are non-failing diagnostics on the supported-major run.

### Independent existing adversarial scenario observations

| Existing scenario | In-memory | Fake-Redis adapter |
| --- | --- | --- |
| Duplicate Storm | FAIL — escrow conflict | FAIL — escrow conflict |
| Partial Confirmation Failure | PASS | PASS |
| Delayed Replay | FAIL — commit reports already committed state conflict | FAIL — commit reports already committed state conflict |
| Update Contention | PASS | PASS |

These are baseline contract/recovery gaps in the existing harness, not new domain tests. The primary runner stops at the first failure. The passing cases do not establish distributed transaction safety. Phase 1 does not change tests or remediate these failures.

To reproduce the complete scenario matrix on the supported Node major without changing the fail-fast runner, invoke its existing synthetic scenarios with fresh state per case (after `npm ci`):

```sh
node --loader ts-node/esm/transpile-only --input-type=module <<'JS'
import { scenarios, storeFactories } from './sim/adversarial/scenarios.ts';
let passed = 0, failed = 0;
for (const factory of storeFactories) {
  for (const scenario of scenarios) {
    try {
      await scenario.run(factory);
      console.log('PASS', factory.name, scenario.name);
      passed++;
    } catch (error) {
      console.log('FAIL', factory.name, scenario.name, error.message);
      failed++;
    }
  }
}
console.log({ passed, failed });
process.exitCode = failed ? 1 : 0;
JS
```

For build compatibility, record `Object.keys(await import('./dist/index.js')).sort()` under Node ESM after a clean build, and compare the hashes of every generated declaration and JavaScript file with the baseline. This comparison complements the Git diff of source, package and schema files.

## Deferred architectural concerns (separate from Phase 1)

| Finding | Disposition |
| --- | --- |
| Closed LifeSim/ActionSim source union and random fallback event IDs, additional binary domain dispatch/translation boundaries | Verified by code inspection. Keep the public API intact and review the [backward-compatible event evolution proposal](cross-domain-event-evolution.md) before extending event semantics. |
| Replay applies all supplied events in order; event IDs are not durable admission/deduplication receipts, and the state hash does not canonicalize arbitrary nested payloads. | Limit claims to the fixed ordered normalized reference and pinned state. Define explicit occurrence, order, validation, serialization and operation receipts in a later phase. |
| Adversarial concurrent prepare and delayed commit replay fail in both existing stores; separate airport example has a stale expectation. | Review the shared FSM, escrow and store idempotency/recovery contracts and repair with regression evidence in a dedicated runtime PR. Review the airport example against current intended semantics separately. |
| Hybrid token/gateway uses mutable process-local records, clock-generated metadata and a handoff path separate from the authoritative FSM; translation is not transactional ownership transfer. | Keep it as a bounded reference. Before relying on it for new domains, bind canonical identities/assets and logical time explicitly, validate authority/compatibility and establish recoverable handoff semantics. |
| Request reuse depends on TTL/storage; identity/economy stores record only the last change; outcome application is sequential after FSM confirmation and currently covers currency only. | Durable operation receipts, authorization, transactional multi-record settlement and recovery are prerequisites for reward, trade and progression adapters. No claim of atomic end-to-end finalization from the current reference. |
| Topology, global asset identity and world expansion are interfaces/guidance; the fixture CLI covers a limited dataset and three categories. | Implement/validate only when there is a reviewed concrete domain requirement. No production routing, high-scale, live Redis, or deployment evidence established here. |
| Developer navigation referenced stale `executeTransition` and base-controller/context paths. | Correct the paths in the [navigation guide](how-to-read-this-repo.md) as in-scope documentation work. No source movement. |

## Phase 1 boundary

The domain standard, registry, template and seven specifications document purpose, contracts, state/authority, invariants, failure modes, verification plans and interoperability. All seven are D1 (Specified), with existing LifeSim/ActionSim executable slices explicitly mapped. Non-legacy domains have shared references or guidance, not operational implementations. No new runtime domain registry or executable adapter, schema/API/version change, dependency, game engine, monetization capability, gameplay logic or release is part of Phase 1. See the [roadmap](future-roadmap.md) for the proposed next gates.
