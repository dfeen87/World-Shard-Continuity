// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import assert from "node:assert/strict";
import test from "node:test";
import { applyEconomicEvents } from "../../src/economy/economic_events.js";
import { InMemoryEconomyLedger } from "../../src/economy/in_memory_ledger.js";
import type { AssetOwnershipRecord } from "../../src/economy/types.js";

function asset(asset_id: string, asset_class: AssetOwnershipRecord["asset_class"], quantity: number): AssetOwnershipRecord {
  return {
    schema_version: "1.0.0",
    asset_id,
    asset_class,
    scope: "global",
    owner: { owner_type: "player", owner_id: "pid_test_player" },
    state: { status: "active", quantity },
    lifecycle: { created_at: new Date().toISOString(), origin: { origin_type: "grant", origin_ref: "test" } },
    transfer_policy: { transferable: false, transfer_scope: "none", requires_escrow: false },
    integrity: { idempotency_key: `idem_${asset_id}`, version: 1 },
    audit: { change_log_ref: "memory://audit", last_change_id: "seed" }
  };
}

test("economic events mutate game-only currency through the ledger idempotently", async () => {
  const ledger = new InMemoryEconomyLedger();
  ledger.seed(asset("aid_currency_test_001", "currency", 10));

  const event = {
    asset_id: "aid_currency_test_001",
    amount: 5,
    reason: "test_reward",
    change_id: "chg_reward_001",
    timestamp: Date.now()
  };

  await applyEconomicEvents(ledger, [event]);
  await applyEconomicEvents(ledger, [event]);

  const after = await ledger.get(event.asset_id);
  assert.equal(after?.state.quantity, 15);
  assert.equal(after?.audit.last_change_id, event.change_id);
});

test("economic events reject non-currency asset mutation", async () => {
  const ledger = new InMemoryEconomyLedger();
  ledger.seed(asset("aid_item_test_001", "item", 1));

  await assert.rejects(
    applyEconomicEvents(ledger, [{
      asset_id: "aid_item_test_001",
      amount: 5,
      reason: "invalid_reward",
      change_id: "chg_invalid_001",
      timestamp: Date.now()
    }]),
    /currency assets/
  );
});

test("confirmation replay cannot submit a new or repeated economic outcome", async () => {
  const { ShardTransitionFSM } = await import("../../src/core/transition/fsm.js");
  const { InMemoryTransitionStore } = await import("../../src/core/transition/in_memory_transition_store.js");
  const { EscrowService } = await import("../../src/economy/escrow.js");
  const { InMemoryIdentityStore } = await import("../../src/identity/in_memory_store.js");
  const { InMemoryRequestIdempotencyStore } = await import("../../src/transitions/requestIdempotencyStore.js");
  const { createDefaultRegistry } = await import("../../src/transitions/createDefaultRegistry.js");
  const { executeTransition } = await import("../../src/transitions/executeTransition.js");
  const ledger = new InMemoryEconomyLedger();
  ledger.seed(asset("currency", "currency", 10));
  const fsm = new ShardTransitionFSM({ transitions: new InMemoryTransitionStore(), escrow: new EscrowService(ledger), audit: { record() {} } });
  const ctx = { fsm, ledger, identityStore: new InMemoryIdentityStore(), actor: "test" };
  const registry = createDefaultRegistry(ctx);
  const idempotency = new InMemoryRequestIdempotencyStore();
  const t = await fsm.prepare("test", "pid_test_player", "A", "B", [], "prepare");
  await fsm.commit("test", t.transition_id, "commit");
  const reward = { asset_id: "currency", amount: 5, reason: "reward", change_id: "reward", timestamp: 0 };
  const input = {
    action: "confirm" as const, kind: "instance_gate" as const,
    transition_id: t.transition_id, change_id: "confirm",
    outcome: { success: true, economic_events: [reward] }
  };
  await executeTransition(ctx, registry, idempotency, input);
  assert.equal((await ledger.get("currency"))?.state.quantity, 15);
  // Move the ledger's last-change marker, to ensure a vacuous last-ID check
  // cannot hide an erroneous second application of the first reward.
  await applyEconomicEvents(ledger, [{ ...reward, amount: 1, change_id: "other" }]);
  await assert.rejects(() => executeTransition(ctx, registry, idempotency, input), /separate reconciliation/);
  await assert.rejects(() => executeTransition(ctx, registry, idempotency, {
    ...input, outcome: { success: true, economic_events: [{ ...reward, change_id: "new_reward" }] }
  }), /separate reconciliation/);
  assert.equal((await ledger.get("currency"))?.state.quantity, 16);
});
