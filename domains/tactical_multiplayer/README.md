# Tactical Multiplayer

- **Domain ID:** `tactical_multiplayer`
- **Maturity:** D1 — Specified
- **Claim scope:** Fictional match-based game continuity, participation, contributions, loadouts, progression and game-only outcome reconciliation.

## 1. Purpose and intended application

Support original team-based, objective-oriented multiplayer games in which transient matches may be created and retired independently of player identity, class progress and persistent loadouts. Joining, disconnecting and returning to a hub should not duplicate participation or erase confirmed progress.

## 2. Current implementation maturity

**Verified shared reference:** The existing matchmaking controller and simulations cover a generic match transition, escrow protection, confirmation, a game-only currency delta and repeated begin-request lookup. There is no tactical-specific event translator, match result authority, reconnection protocol, progression or settlement adapter. D1 describes those contracts; D2 requires a domain-specific executable reference. See the [registry](../DOMAIN_REGISTRY.md) and [baseline evidence](../../docs/domain-architecture-baseline.md).

## 3. Existing reusable infrastructure

- [Matchmaking queue pattern](../../reference-architectures/matchmaking-queue-transition.md) describes queue → match → reintegration boundaries; [`MatchmakingController`](../../src/transitions/matchmaking/matchmaking_controller.ts) is registered by [`createDefaultRegistry`](../../src/transitions/createDefaultRegistry.ts) and prepares/commits a generic transition.
- [`executeTransition`](../../src/transitions/executeTransition.ts) and the [request idempotency store](../../src/transitions/requestIdempotencyStore.ts) illustrate stable begin-request lookup; [matchmaking simulations](../../src/examples/simulate_matchmaking_transition.ts) and [request retry](../../src/examples/simulate_request_idempotency_matchmaking.ts) exercise shared behavior, not reconnection or unique match-result settlement.
- [Identity](../../schemas/player-identity.schema.json), [ownership](../../schemas/asset-ownership.schema.json) and [escrow](../../src/economy/escrow.ts) can support persistent loadout references.
- [`TransitionOutcome`](../../schemas/transition-outcome.schema.json) describes outcome/asset references; [`applyEconomicEvents`](../../src/economy/economic_events.ts) applies authorized game-only currency deltas. `granted_assets`/`consumed_assets` alone do not perform item grants or consumption. Atomic result settlement and durable award receipts remain unimplemented.

## 4. Domain-specific responsibilities

Proposed logical contracts (not runtime types):

| Record/operation | Continuity responsibility |
| --- | --- |
| Match and participation | A stable match ID and roster/participation key (`match_id`, `identity_id`), class/team binding, policy/content version and connection epoch. Authorized rejoin resumes the existing participation, not a second participant or match. |
| Persistent player and class progression | Versioned records keyed by player and stable class/progression track. Store accepted progress changes and contributing result IDs; horizontal progression records authorized unlocked options and capabilities without prescribing numerical strength or balance. |
| Team contribution | Authoritative match-produced contribution facts (e.g. objective assists or support), keyed to participation and unique event/result references. Persist only eligible finalized facts; no client-reported counters become canonical. |
| Persistent loadout | Versioned, class-scoped selections referencing eligible owned equipment/entitlements. Verify ownership and policy on selection and admission; a temporary match loadout is not a grant. |
| Final result and settlement | Match authority issues a final versioned result, bound to match/roster and a unique result ID. Admit recipient-specific reward/progression intents with stable change IDs under independent persistence authorities; record completion once and reconcile interrupted work from the same receipt. Conflicting final results require authorized review; never overwrite silently. |

## 5. Explicit non-goals

No real-world tactics, game mechanics, networking/reconnect transport, matchmaking algorithm, input simulation, anti-cheat implementation, scoring formulas, rank balance, class design, purchase systems, monetization or protected game content.

## 6. State and authority boundaries

| Transient match state | Persistent state and authority |
| --- | --- |
| Connections, local positions, active objectives, temporary equipment/effects, provisional score | Match authority validates participation and emits an eligible final outcome; none of these fields is player-global truth by itself. |
| Roster membership and reconnect lease while a match is open | Match authority owns versioned participation and rejoin eligibility; canonical identity is always resolved by the identity authority. A final participation/result reference survives match retirement. |
| Match contribution counters and interim rewards | Proposed domain progression authority owns finalized contribution history, class/player progress and admission receipts. |
| Match loadout view | Persistent loadout selections are the proposed domain authority's records; actual equipment/entitlement ownership belongs to shared authorities. |
| Provisional match outcome | Only the designated match authority may finalize the result; shared ownership/economic authority and domain progression authority commit approved effects under a recorded settlement operation. |

## 7. Continuity invariants

In addition to all [shared invariants](../DOMAIN_STANDARD.md#2-shared-continuity-invariants):

- **TM-01 (WSC-01/03/11):** One canonical participation per identity per match; reconnect changes connection state, not identity or durable reward eligibility.
- **TM-02 (WSC-03/04/06/12):** Final results and team contribution evidence must bind to the authoritative match, roster, policy/version and eligible player; provisional/client-only results cannot settle.
- **TM-03 (WSC-05/07/08/13):** A finalized result and its recipient/effect IDs settle at most once. All approved game-only grants, currency and progression changes are recoverable as one consistent outcome; no partial award is exposed as final.
- **TM-04 (WSC-02/09/11):** Class progression and horizontally unlocked options persist independently of match lifetime; loadout references do not mint assets and must respect ownership and scope. A discarded or cancelled match cannot reset confirmed progress.

## 8. Failure and recovery scenarios

| Scenario | Required future outcome |
| --- | --- |
| Disconnect in an active match; reconnect attempt is stale/expired | Restore authorized existing participation or explicitly refuse rejoin. Never duplicate roster membership or lose previously confirmed progression. |
| Match cancellation, missing final result or inconsistent roster | Withhold settlement; retain participation/audit evidence and prior player state. A later authorized final outcome can be reconciled once. |
| Duplicate, delayed or conflicting final result | Return existing receipt for identical accepted result; reject conflicting reuse or resolve via an authorized correction linked to the original result. |
| Interruption during return transition or settlement | Recover original transition and pending settlement; prevent partial final reward visibility and repeat only uncommitted effects using stable IDs. Confirmed transitions are not rolled back. |

## 9. Proposed validation strategy

These are future tests using synthetic match IDs, roster identities, fixed results and policy versions, not claims about existing matchmaking tests.

| Cases | Assertions |
| --- | --- |
| Join/rejoin, simultaneous old/new connection, cancelled match (TM-01) | One participation, explicit eligibility, unchanged persistent player/asset state until authorized outcome. |
| Authorized final result with contributions, wrong participant, stale/unknown authority (TM-02) | Only finalized eligible facts admitted; all other cases leave progression and ledger unchanged; trace result origin. |
| Duplicate result, distinct results with identical values, conflict, failure before/after award persistence (TM-03) | Once-only effects per distinct result/recipient; recover same receipt and consistent balances/items/progression. |
| Persistent loadout and horizontal unlock across two matches and hub migration; unsupported equipment (TM-04) | Same identities/assets, preserved class options, no unauthorized grant; transient effects removed explicitly. |
| Repeat admitted ordered result stream and cross-domain mutation attempt (TM-02/03/04) | Deterministic semantic progression/reward state, no sibling-domain or global write outside designated authority. |

## 10. Cross-domain interoperability requirements

Action Simulation may provide validated action evidence to the match; a generic `ActionSimEvent` is neither a match result nor an ownership grant. Open World or Life Simulation may host the hub and render persistent loadouts, using read-only scoped references. Narrative Adventure may consume finalized contribution/progression references only under its own policy. New event types, capability negotiation and typed result adapters require a separate phase. Do not relabel tactical events as `ActionSim` to bypass current ontology limits.

## 11. Future implementation milestones

- D2: define match participation, authoritative result, loadout and progression contracts; implement bounded result admission and game-only settlement with durable operation receipts.
- D3: execute reconnect, result provenance, duplicate/late settlement, recovery, loadout and isolation suites; resolve relevant shared retry/atomicity gaps.
- D4: demonstrate an original, small objective-based multiplayer prototype with reconnect and once-only finalized contributions/rewards across two matches and a hub.

## 12. Relevant contracts, schemas, source files, and tests

- Contracts: [identity](../../contracts/identity-persistence.contract.md), [economy](../../contracts/economy-persistence.contract.md), [world transition](../../contracts/world-transition.contract.md), [matchmaking pattern](../../reference-architectures/matchmaking-queue-transition.md).
- Schemas: [player identity](../../schemas/player-identity.schema.json), [asset ownership](../../schemas/asset-ownership.schema.json), [world shard](../../schemas/world-shard.schema.json), [transition outcome](../../schemas/transition-outcome.schema.json), [economic event](../../schemas/economic-event.schema.json).
- Runtime: [matchmaking controller](../../src/transitions/matchmaking/matchmaking_controller.ts), [FSM](../../src/core/transition/fsm.ts), [routing](../../src/transitions/executeTransition.ts), [economic events](../../src/economy/economic_events.ts).
- Existing evidence: [match transition](../../src/examples/simulate_matchmaking_transition.ts), [request retry](../../src/examples/simulate_request_idempotency_matchmaking.ts), [economy tests](../../tests/economy/economic_events.test.ts), [transition store contract tests](../../tests/contracts/transition_store.contract.test.ts). No tactical match-result or progression test suite exists.
