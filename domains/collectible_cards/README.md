# Collectible Cards

- **Domain ID:** `collectible_cards`
- **Maturity:** D2 — Executable Reference
- **Claim scope:** Persistent game-only card collections, provenance, deterministic seeded pack rewards, escrow-locked trades with bounded restart reconciliation, and cross-shard card transfer continuity.

## 1. Purpose and intended application

Support original digital card-collection games in which the player retains their legitimately owned card copies across sessions and worlds. A reward or transfer that is retried must not create an extra copy, while owning several legitimate copies of the same card must remain possible. The domain is game-only and monetization-neutral.

## 2. Current implementation maturity

**Verified D2 executable reference:** [`CollectibleCardDomain`](../../src/domains/collectible_cards/card_domain.ts) and [card types](../../src/domains/collectible_cards/types.ts) provide an executable reference implementation built strictly on top of the shared `InMemoryEconomyLedger`, `EscrowService`, and `ShardTransitionFSM`, combined with [Track A WAL durability](../../src/adapters/wal_durability.ts) (`WalDurabilityLog`, `WalTransitionStore`) and [Track B cross-shard escrow handoff](../../src/handoff/cross_shard_escrow.ts) (`ShardCustodyNode`, `CrossShardEscrowProtocol`). Verified by [domain qualification tests](../../tests/domains/collectible_cards.test.ts). See the [registry](../DOMAIN_REGISTRY.md) and [v4.3.0 qualification record](../../docs/v4.3.0-qualification.md).

**Corrective qualification:** Incomplete openings are frozen until recovery; rollback requires absence of durable consumption and grant evidence. Trade restart recovery and inventory checks are bounded local reference results, not atomic visibility across separately accessed runtime components.

**Remaining D3/D4 boundaries:** Local single-host WAL durability and simulated two-shard fencing-epoch protocol; no distributed atomic settlement across independent physical hosts, external authentication provider, or playable UI demonstration.

## 3. Existing reusable infrastructure

- [Asset ownership schema](../../schemas/asset-ownership.schema.json) and [types](../../src/economy/types.ts) provide `item`, `asset_type`, origin, owner, scope and integrity records. The card-specific relationship between definition and owned copy is not defined by the schema.
- [Global asset identity](../../src/identity/global_asset_identity.ts) is a placeholder for stable identity reservation and provenance; [identity schema](../../schemas/player-identity.schema.json) anchors owners.
- [Economy ledger](../../src/economy/ledger.ts), [in-memory ledger](../../src/economy/in_memory_ledger.ts) and [escrow service](../../src/economy/escrow.ts) are shared reference boundaries. The in-memory ledger uses last-change tracking; it is not a durable multi-record transaction service.
- [`applyEconomicEvents`](../../src/economy/economic_events.ts) handles game-only currency quantities. [Economy tests](../../tests/economy/economic_events.test.ts) verify repeated currency mutation and rejection of non-currency mutation through that path. It cannot mint or trade card copies.

## 4. Domain-specific responsibilities

Proposed logical contracts (not new schema fields or API types):

| Record/operation | Continuity responsibility |
| --- | --- |
| Card definition | A stable content-definition ID with versioned artwork/rule references, independent of any particular owned copy. Content versions must retain interpretation of historical copies. |
| Owned card copy | A stable unique canonical `asset_id` for each individual copy, with definition reference, owner, origin receipt and lifecycle. A collection is a projection of the authoritative records; it is not a second ledger. |
| Pack reward settlement | An authorized game-only pack/open operation has a stable operation ID, eligible pack reference and recorded reward manifest/version. Reserve or mint each granted copy ID once, linked to that receipt and reward line; apply pack consumption and grants as one recoverable consistent outcome. Retry reads the recorded manifest rather than recomputing the reward. |
| Direct transfer/trade | Bind explicit consent/authorization of both eligible participants, offered copy IDs, current ownership/version, transfer policy, a stable transfer ID and outcome. Use reversible holds until the approved exchange can commit consistently; retain the same copy IDs when ownership changes. |

The proposed reference scope uses one unique copy per ownership record. Multiple copy IDs can share a definition ID. They are legitimate only if separately authorized and traceable to distinct original issuance records or reward lines, with subsequent ownership transfers in each copy's provenance. Repeated delivery of one reward line or transfer receipt is not another copy. Any later fungible-stack design would need a separate quantity/identity and provenance contract.

## 5. Explicit non-goals

No card combat or deck rules, reward selection/odds, pack purchase or pricing, real-money transactions, payments, tokenization, external valuation, marketplaces, auctions, order books, trading venues, or compliance systems. Direct game-only trading here refers solely to continuity of an already-authorized ownership transfer, not a marketplace or economic product.

## 6. State and authority boundaries

| State | Authority and write boundary |
| --- | --- |
| Definition/content catalog | Host game content authority; supplies stable definition IDs and compatible historical versions. Does not own card copies. |
| Player identity and owned card/pack copy records | Shared identity and ownership authority; validate owner, lifecycle and eligibility, and authorize issuance, consumption and transfer. |
| Pack and transfer receipts, admitted manifest and recovery status | Proposed domain coordination authority; records authorized outcome/versions and requests authoritative ledger changes with stable IDs. Cannot grant cards directly from a client manifest. |
| Binder, collection count, deck selection, animation and previews | Derived/read-only projection or local game state; may show only authorized records, never serve as ownership truth. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants):

- **CC-01 (WSC-02/06/09/13):** Definition IDs and copy IDs are distinct. Each copy has one current owner, stable identity and an auditable issuance/transfer history. Two authorized copies of one definition remain two distinct records.
- **CC-02 (WSC-03/05/07/13):** An authorized pack receipt and reward line can create only its recorded copy once; a matching retry returns the same outcome. Two distinct authorized rewards may legitimately issue the same definition.
- **CC-03 (WSC-03/05/07/08):** An approved direct trade changes ownership of exactly the eligible held copies, once, without changing their IDs or unauthorized supply. Before confirmation, cancellation releases holds; after confirmation only an authorized correction can change ownership again.
- **CC-04 (WSC-04/06/11/12):** Derived collection counts reflect committed ownership, not animations, selections, another domain's event, or partially applied operations. Replay of the same accepted ordered records yields the same ownership and receipt state.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Reward acknowledgement lost or request repeated after reconnect | Recover the pending/completed receipt and its immutable granted-copy list; do not create a second pack opening or grant. |
| Same operation ID with conflicting manifest, unknown definition or ineligible pack | Reject or hold for authoritative review; retain pack and collection until a valid outcome exists. |
| Trade interrupted before confirmation, counterparty withdraws, or ownership version changes | Cancel or resume the original pending transfer under policy; release holds on rollback and preserve original owners. No half-exchange becomes final. |
| Interruption after an authoritative commit | Reconcile remaining receipt/projection effects from the recorded operation; do not restore consumed packs, recreate existing copies or blindly reverse a confirmed transfer. |

## 9. Proposed validation strategy

Future synthetic cases use versioned original definitions, fixed player IDs and predetermined authorized reward manifests (no odds or real-money behavior). No card-specific case has been executed in Phase 1.

| Cases | Assertions |
| --- | --- |
| Grant two copies of one definition in distinct authorized reward lines; repeat one line (CC-01/02) | Exactly two distinct immutable copy IDs with provenance, not one collapsed card or a third copy. |
| Matching pack replay, delayed replay after subsequent grants, conflicting manifest and ineligible pack (CC-02/04) | Same recorded grants and consumption once; conflicting/unadmitted outcomes leave collection unchanged; deterministic recovery. |
| Valid transfer, stale owner, unapproved participant, already held or non-transferable copy (CC-01/03) | Same IDs, authorized owner changes exactly once, no added supply or partial trade on refusal. |
| Failure between hold, consumption/grant/transfer commitment and receipt publication (CC-02/03/04) | Either prior confirmed state or one consistent final outcome with the same copy IDs; explicit recovery evidence, no lost or duplicated cards. |
| Replay and cross-domain collection projection (CC-04) | Collection view rebuilds from authoritative records; unrelated domain events cannot mint, consume or transfer copies. |

## 10. Cross-domain interoperability requirements

Life Simulation or Open World may display a collection; Narrative Adventure may reference an authorized game-only reward outcome. Neither may mint card copies, change owner or treat a display count as a ledger mutation. Explicitly bind copy/definition identity, catalog version, owner and eligible scope; preserve unsupported cards and provenance with the canonical owner when migrating. A pack or trade requires its own typed contract and receipt, not a generic ActionSim event or currency delta.

## 11. Future implementation milestones

- D2 (**Completed in v4.3.0**): Executable [`CollectibleCardDomain`](../../src/domains/collectible_cards/card_domain.ts) adapter with definition/copy separation (`CC-01`), deterministic caller-seeded pack opening (`CC-02`), escrow-locked trades with bounded restart reconciliation with lost-ack quarantine & restart recovery (`CC-03`), cross-shard transfers via Track B fencing epochs, and derived read-only collection views (`CC-04`).
- D3: expand cross-domain isolation checks and hosted multi-node qualification before reliance.
- D4: demonstrate an original card-collection prototype that rebuilds the same collection after reconnect, preserves legitimate duplicate copies and recovers an authorized interrupted reward or transfer.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts: [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md), [continuity principles](../../docs/continuity-principles.md).
- Schemas: [player identity](../../schemas/player-identity.schema.json), [asset ownership](../../schemas/asset-ownership.schema.json), [economic event](../../schemas/economic-event.schema.json), [transition outcome](../../schemas/transition-outcome.schema.json).
- Executable domain & shared layers: [card domain](../../src/domains/collectible_cards/card_domain.ts), [card types](../../src/domains/collectible_cards/types.ts), [WAL durability](../../src/adapters/wal_durability.ts), [WAL transition store](../../src/adapters/wal_transition_store.ts), [cross-shard escrow](../../src/handoff/cross_shard_escrow.ts), [ledger](../../src/economy/ledger.ts), [in-memory ledger](../../src/economy/in_memory_ledger.ts), [escrow](../../src/economy/escrow.ts), [FSM](../../src/core/transition/fsm.ts).
- Existing evidence: [Collectible Cards tests](../../tests/domains/collectible_cards.test.ts), [WAL durability tests](../../tests/durability/wal_durability.test.ts), [cross-shard handoff tests](../../tests/handoff/cross_shard_escrow.test.ts), [economy tests](../../tests/economy/economic_events.test.ts), [transition-store contracts](../../tests/contracts/transition_store.contract.test.ts).
