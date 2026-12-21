// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import assert from "node:assert/strict";
import test from "node:test";
import { ConflictError } from "../../src/core/errors.js";
import { ShardTransitionFSM } from "../../src/core/transition/fsm.js";
import { InMemoryTransitionStore } from "../../src/core/transition/in_memory_transition_store.js";
import { TransitionStore } from "../../src/core/transition/transition_store.js";
import { ShardTransition } from "../../src/core/transition/types.js";
import { RedisLikeClient, RedisTransitionStore } from "../../src/adapters/redis_transition_store.js";
import { EscrowService } from "../../src/economy/escrow.js";
import { InMemoryEconomyLedger } from "../../src/economy/in_memory_ledger.js";
import { AssetOwnershipRecord } from "../../src/economy/types.js";

class FakeRedisClient implements RedisLikeClient {
  private readonly data = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.data.get(key) ?? null;
  }

  async set(
    key: string,
    value: string,
    options?: { NX?: boolean; EX?: number }
  ): Promise<"OK" | null> {
    if (options?.NX && this.data.has(key)) return null;
    this.data.set(key, value);
    return "OK";
  }

  async eval(
    _script: string,
    options: { keys: string[]; arguments: string[] }
  ): Promise<string> {
    if (options.arguments.length === 2) {
      const transitionKey = options.keys[0];
      const changeKey = options.keys[1];
      if (!transitionKey || !changeKey) return "UNSUPPORTED";
      const value = options.arguments[0];
      const transitionId = options.arguments[1];
      if (!value || !transitionId) return "UNSUPPORTED";
      if (this.data.has(transitionKey)) return "CONFLICT_TRANSITION";
      const existing = this.data.get(changeKey);
      if (existing && existing !== transitionId) return "CONFLICT_CHANGE";
      this.data.set(transitionKey, value);
      this.data.set(changeKey, transitionId);
      return "OK";
    }

    if (options.arguments.length === 3) {
      const transitionKey = options.keys[0];
      const changeKeys = options.keys.slice(1);
      if (!transitionKey) return "UNSUPPORTED";
      const expectedVersion = options.arguments[0];
      const transitionId = options.arguments[1];
      const value = options.arguments[2];
      if (!expectedVersion || !transitionId || !value) return "UNSUPPORTED";
      const raw = this.data.get(transitionKey);
      if (!raw) return "NOT_FOUND";
      const parsed = JSON.parse(raw) as { version: number };
      if (parsed.version !== Number(expectedVersion)) return "VERSION_MISMATCH";
      for (const changeKey of changeKeys) {
        const existing = this.data.get(changeKey);
        if (existing && existing !== transitionId) return "CONFLICT_CHANGE";
      }
      this.data.set(transitionKey, value);
      for (const changeKey of changeKeys) {
        this.data.set(changeKey, transitionId);
      }
      return "OK";
    }

    return "UNSUPPORTED";
  }

  async del(key: string): Promise<number> {
    return this.data.delete(key) ? 1 : 0;
  }
}

class FakeAudit {
  events: unknown[] = [];

  record(event: unknown): void {
    this.events.push(event);
  }
}

const storeFactories: Array<{
  name: string;
  create: () => TransitionStore;
}> = [
  {
    name: "in-memory",
    create: () => new InMemoryTransitionStore()
  },
  {
    name: "redis",
    create: () => new RedisTransitionStore(new FakeRedisClient())
  }
];

function createPreparedTransition(store: TransitionStore): ShardTransition {
  const now = new Date().toISOString();
  return {
    transition_id: store.generateId(),
    identity_id: "identity_1",
    from_shard: "shard_a",
    to_shard: "shard_b",
    protected_assets: ["asset_1"],
    status: "prepared",
    created_at: now,
    updated_at: now,
    change_id_prepare: `change_prepare_${Math.random().toString(16).slice(2)}`
  };
}

function createAssetRecord(ownerId: string, assetId: string): AssetOwnershipRecord {
  const now = new Date().toISOString();
  return {
    schema_version: "1.0.0",
    asset_id: assetId,
    asset_class: "item",
    scope: "global",
    owner: { owner_type: "player", owner_id: ownerId },
    state: { status: "active" },
    lifecycle: {
      created_at: now,
      origin: { origin_type: "mint" }
    },
    transfer_policy: {
      transferable: true,
      transfer_scope: "global",
      requires_escrow: true
    },
    integrity: {
      idempotency_key: `idemp_${assetId}`
    },
    audit: {
      change_log_ref: "audit",
      last_change_id: `seed_${assetId}`
    }
  };
}

function createEscrowService(assetRecords: AssetOwnershipRecord[]): EscrowService {
  const ledger = new InMemoryEconomyLedger();
  assetRecords.forEach((record) => ledger.seed(record));
  return new EscrowService(ledger);
}

for (const factory of storeFactories) {
  test(`duplicate change_id does not create multiple transitions (${factory.name})`, async () => {
    const store = factory.create();
    const escrow = createEscrowService([createAssetRecord("identity_1", "asset_1")]);
    const fsm = new ShardTransitionFSM({
      transitions: store,
      escrow,
      audit: new FakeAudit()
    });

    const changeId = "change_prepare_dup";
    const first = await fsm.prepare("actor", "identity_1", "shard_a", "shard_b", ["asset_1"], changeId);
    const second = await fsm.prepare("actor", "identity_1", "shard_a", "shard_b", ["asset_1"], changeId);

    assert.equal(first.transition_id, second.transition_id);
  });

  test(`replaying the same request is deterministic (${factory.name})`, async () => {
    const store = factory.create();
    const escrow = createEscrowService([createAssetRecord("identity_1", "asset_1")]);
    const fsm = new ShardTransitionFSM({
      transitions: store,
      escrow,
      audit: new FakeAudit()
    });

    const prepared = await fsm.prepare("actor", "identity_1", "shard_a", "shard_b", ["asset_1"], "change_prepare");
    const committed = await fsm.commit("actor", prepared.transition_id, "change_commit");
    const replayed = await store.findByChangeId("change_commit");

    assert.ok(replayed);
    assert.equal(committed.transition_id, replayed.transition_id);
    assert.equal(committed.status, replayed.status);
    assert.equal(replayed.change_id_commit, "change_commit");
  });

  test(`update is atomic with concurrent updates (${factory.name})`, async () => {
    const store = factory.create();
    const transition = createPreparedTransition(store);
    await store.put(transition);

    const update1 = store.update(transition.transition_id, (cur) => ({
      ...cur,
      updated_at: "update_1"
    }));

    const update2 = store.update(transition.transition_id, (cur) => ({
      ...cur,
      updated_at: "update_2"
    }));

    await Promise.all([update1, update2]);
    const final = await store.get(transition.transition_id);

    assert.ok(final);
    assert.ok(final.updated_at === "update_1" || final.updated_at === "update_2");
  });

  test(`escrowed transitions cannot be finalized twice (${factory.name})`, async () => {
    const store = factory.create();
    const escrow = createEscrowService([createAssetRecord("identity_1", "asset_1")]);
    const fsm = new ShardTransitionFSM({
      transitions: store,
      escrow,
      audit: new FakeAudit()
    });

    const prepared = await fsm.prepare("actor", "identity_1", "shard_a", "shard_b", ["asset_1"], "prepare_once");
    await fsm.commit("actor", prepared.transition_id, "commit_once");
    await fsm.confirm("actor", prepared.transition_id, "confirm_once");

    await assert.rejects(
      () => fsm.confirm("actor", prepared.transition_id, "confirm_again"),
      (err) => err instanceof ConflictError
    );
  });

  test(`partial failures do not violate change_id invariants (${factory.name})`, async () => {
    const store = factory.create();
    const escrow = createEscrowService([
      createAssetRecord("identity_1", "asset_1"),
      createAssetRecord("identity_2", "asset_2")
    ]);
    const fsm = new ShardTransitionFSM({
      transitions: store,
      escrow,
      audit: new FakeAudit()
    });

    const first = await fsm.prepare("actor", "identity_1", "shard_a", "shard_b", ["asset_1"], "prepare_one");
    const second = await fsm.prepare("actor", "identity_2", "shard_a", "shard_c", ["asset_2"], "prepare_two");

    await fsm.commit("actor", first.transition_id, "commit_shared");

    await assert.rejects(
      () => fsm.commit("actor", second.transition_id, "commit_shared"),
      (err) => err instanceof ConflictError
    );
  });
}

for (const factory of storeFactories) {
  function setup(assetRecords: AssetOwnershipRecord[] = []) {
    const store = factory.create();
    const ledger = new InMemoryEconomyLedger();
    assetRecords.forEach(record => ledger.seed(record));
    const audit = new FakeAudit();
    const escrow = new EscrowService(ledger);
    return { store, ledger, audit, escrow, fsm: new ShardTransitionFSM({ transitions: store, escrow, audit }) };
  }

  test(`prepare retries bind identity, destination and asset set (${factory.name})`, async () => {
    const { fsm, audit, ledger, store } = setup([createAssetRecord("p1", "asset_1"), createAssetRecord("p1", "asset_2")]);
    const t = await fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "prepare");
    for (const args of [
      ["p2", "A", "B", ["asset_1"]],
      ["p1", "C", "B", ["asset_1"]],
      ["p1", "A", "C", ["asset_1"]],
      ["p1", "A", "B", ["asset_2"]]
    ] as const) {
      await assert.rejects(() => fsm.prepare("actor", args[0], args[1], args[2], [...args[3]], "prepare"), ConflictError);
    }
    assert.equal((await store.findByChangeId("prepare"))?.transition_id, t.transition_id);
    assert.equal((await ledger.get("asset_1"))?.state.status, "escrow");
    assert.equal((await ledger.get("asset_2"))?.state.status, "active");
    assert.equal(audit.events.length, 1);
  });

  test(`change IDs cannot cross lifecycle operations and terminal replays are exact (${factory.name})`, async () => {
    const { fsm, store, audit } = setup();
    const t = await fsm.prepare("actor", "p1", "A", "B", [], "prepare");
    await assert.rejects(() => fsm.commit("actor", t.transition_id, "prepare"), ConflictError);
    assert.equal((await store.get(t.transition_id))?.status, "prepared");
    await fsm.commit("actor", t.transition_id, "commit");
    await assert.rejects(() => fsm.confirm("actor", t.transition_id, "commit"), ConflictError);
    await fsm.confirm("actor", t.transition_id, "confirm");
    assert.equal((await fsm.commit("actor", t.transition_id, "commit")).status, "confirmed");
    assert.equal((await fsm.confirm("actor", t.transition_id, "confirm")).status, "confirmed");
    await assert.rejects(() => fsm.rollback("actor", t.transition_id, "confirm", "why"), ConflictError);
    assert.deepEqual(audit.events.map(e => (e as {type:string}).type),
      ["transition.prepared", "transition.committed", "transition.confirmed"]);
  });

  for (const first of ["confirm", "rollback"] as const) {
    test(`competing terminal operations have one winner: ${first} first (${factory.name})`, async () => {
      const { fsm, audit, ledger, store, escrow } = setup([createAssetRecord("p1", "asset_1")]);
      const otherFsm = new ShardTransitionFSM({ transitions: store, escrow, audit });
      const t = await fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "prepare");
      await fsm.commit("actor", t.transition_id, "commit");
      const confirm = () => fsm.confirm("actor", t.transition_id, "confirm");
      const rollback = () => otherFsm.rollback("actor", t.transition_id, "rollback", "failure");
      const outcomes = await Promise.allSettled(first === "confirm" ? [confirm(), rollback()] : [rollback(), confirm()]);
      assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1);
      const rejected = outcomes.find(o => o.status === "rejected");
      assert.ok(rejected && rejected.status === "rejected" && rejected.reason instanceof ConflictError);
      const final = await store.get(t.transition_id);
      assert.equal(final?.status, first === "confirm" ? "confirmed" : "rolled_back");
      assert.equal((await ledger.get("asset_1"))?.state.status, "active");
      const terminal = audit.events.map(e => (e as {type:string}).type)
        .filter(type => type === "transition.confirmed" || type === "transition.rolled_back");
      assert.deepEqual(terminal, [first === "confirm" ? "transition.confirmed" : "transition.rolled_back"]);
    });
  }

  test(`rollback replay rejects altered reason and fresh change ID (${factory.name})`, async () => {
    const { fsm, audit } = setup();
    const t = await fsm.prepare("actor", "p1", "A", "B", [], "prepare");
    await fsm.rollback("actor", t.transition_id, "rollback", "failure");
    assert.equal((await fsm.rollback("actor", t.transition_id, "rollback", "failure")).status, "rolled_back");
    await assert.rejects(() => fsm.rollback("actor", t.transition_id, "rollback", "changed"), ConflictError);
    await assert.rejects(() => fsm.rollback("actor", t.transition_id, "new-rollback", "failure"), ConflictError);
    assert.equal(audit.events.length, 2);
  });
}

for (const factory of storeFactories) {
  for (const afterWrite of [false, true]) {
    test(`prepare persistence interruption preserves one hold and one ID (after=${afterWrite}, ${factory.name})`, async () => {
      const store = factory.create();
      const ledger = new InMemoryEconomyLedger();
      ledger.seed(createAssetRecord("p1", "asset_1"));
      const audit = new FakeAudit();
      const fsm = new ShardTransitionFSM({ transitions: store, escrow: new EscrowService(ledger), audit });
      const put = store.put.bind(store);
      let assigned = "";
      let fail = true;
      store.put = async t => {
        if (fail) {
          fail = false;
          assigned = t.transition_id;
          if (afterWrite) await put(t);
          throw new Error("injected put interruption");
        }
        return put(t);
      };
      const prepare = () => fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "prepare");
      await assert.rejects(prepare, /injected put interruption/);
      assert.equal((await ledger.get("asset_1"))?.state.status, "escrow");
      await assert.rejects(() => fsm.prepare("actor", "p1", "A", "C", ["asset_1"], "prepare"), ConflictError);
      const t = await prepare();
      assert.equal(t.transition_id, assigned);
      assert.equal((await store.findByChangeId("prepare"))?.transition_id, assigned);
      assert.equal(audit.events.length, 1);
    });

    test(`terminal persistence interruption reserves the winner (after=${afterWrite}, ${factory.name})`, async () => {
      const store = factory.create();
      const ledger = new InMemoryEconomyLedger();
      ledger.seed(createAssetRecord("p1", "asset_1"));
      const audit = new FakeAudit();
      const fsm = new ShardTransitionFSM({ transitions: store, escrow: new EscrowService(ledger), audit });
      const t = await fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "prepare");
      await fsm.commit("actor", t.transition_id, "commit");
      const update = store.update.bind(store);
      let fail = true;
      store.update = async (id, fn) => {
        if (fail) {
          fail = false;
          if (afterWrite) await update(id, fn);
          throw new Error("injected update interruption");
        }
        return update(id, fn);
      };
      const confirm = () => fsm.confirm("actor", t.transition_id, "confirm");
      await assert.rejects(confirm, /injected update interruption/);
      await assert.rejects(() => fsm.rollback("actor", t.transition_id, "rollback", "failure"), ConflictError);
      assert.equal((await confirm()).status, "confirmed");
      assert.equal((await ledger.get("asset_1"))?.state.status, "active");
      assert.deepEqual(audit.events.map(e => (e as {type:string}).type),
        ["transition.prepared", "transition.committed", "transition.confirmed"]);
    });
  }

  test(`audit failure before delivery resumes original event (${factory.name})`, async () => {
    const store = factory.create();
    const audit = new FakeAudit();
    const record = audit.record.bind(audit);
    let fail = true;
    audit.record = event => {
      if (fail && (event as {type:string}).type === "transition.confirmed") {
        fail = false;
        throw new Error("sink unavailable");
      }
      record(event);
    };
    const fsm = new ShardTransitionFSM({ transitions: store, escrow: createEscrowService([]), audit });
    const t = await fsm.prepare("actor", "p1", "A", "B", [], "prepare");
    await fsm.commit("actor", t.transition_id, "commit");
    await assert.rejects(() => fsm.confirm("actor", t.transition_id, "confirm"), /sink unavailable/);
    assert.equal((await store.get(t.transition_id))?.status, "confirmed");
    await assert.rejects(() => fsm.rollback("actor", t.transition_id, "rollback", "failure"), ConflictError);
    await fsm.confirm("actor", t.transition_id, "confirm");
    assert.deepEqual(audit.events.map(e => (e as {type:string}).type),
      ["transition.prepared", "transition.committed", "transition.confirmed"]);
  });

  test(`partial multi-asset release resumes without touching an already released asset (${factory.name})`, async () => {
    const store = factory.create();
    const ledger = new InMemoryEconomyLedger();
    ledger.seed(createAssetRecord("p1", "asset_1"));
    ledger.seed(createAssetRecord("p1", "asset_2"));
    const escrow = new EscrowService(ledger);
    const audit = new FakeAudit();
    const fsm = new ShardTransitionFSM({ transitions: store, escrow, audit });
    const t = await fsm.prepare("actor", "p1", "A", "B", ["asset_1", "asset_2"], "prepare");
    await fsm.commit("actor", t.transition_id, "commit");
    const mutate = ledger.mutate.bind(ledger);
    let fail = true;
    ledger.mutate = async (id, change, fn) => {
      if (fail && id === "asset_2" && change.endsWith(":release")) {
        fail = false;
        throw new Error("injected release interruption");
      }
      return mutate(id, change, fn);
    };
    await assert.rejects(() => fsm.confirm("actor", t.transition_id, "confirm"), /injected release interruption/);
    assert.equal((await ledger.get("asset_1"))?.state.status, "active");
    assert.equal((await ledger.get("asset_2"))?.state.status, "escrow");
    await assert.rejects(() => fsm.rollback("actor", t.transition_id, "rollback", "failure"), ConflictError);
    await assert.rejects(() => fsm.prepare("actor", "p1", "A", "C", ["asset_1"], "newer_prepare"), ConflictError);
    // Lower-level external escrow callers are outside the FSM admission
    // boundary. Even then, recovery must not touch a different hold.
    await escrow.lock("p1", ["asset_1"], "newer_hold");
    await fsm.confirm("actor", t.transition_id, "confirm");
    assert.equal((await ledger.get("asset_1"))?.state.status, "escrow");
    assert.equal((await ledger.get("asset_2"))?.state.status, "active");
    await escrow.release("p1", "newer_hold");
    assert.equal((await ledger.get("asset_1"))?.state.status, "active");
  });

  test(`distinct prepares for one protected asset yield one hold (${factory.name})`, async () => {
    const store = factory.create();
    const ledger = new InMemoryEconomyLedger();
    ledger.seed(createAssetRecord("p1", "asset_1"));
    const audit = new FakeAudit();
    const fsm = new ShardTransitionFSM({ transitions: store, escrow: new EscrowService(ledger), audit });
    const results = await Promise.allSettled([
      fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "first"),
      fsm.prepare("actor", "p1", "A", "C", ["asset_1"], "second")
    ]);
    assert.equal(results.filter(o => o.status === "fulfilled").length, 1);
    assert.equal((await store.findByChangeId("second")), null);
    assert.equal((await ledger.get("asset_1"))?.state.status, "escrow");
    assert.equal(audit.events.length, 1);
  });
}

for (const factory of storeFactories) {
  test(`missing protected-asset receipt cannot finalize a transition (${factory.name})`, async () => {
    const store = factory.create();
    const audit = new FakeAudit();
    const fsm = new ShardTransitionFSM({ transitions: store, escrow: createEscrowService([createAssetRecord("p1", "asset_1")]), audit });
    const t = await fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "prepare");
    await fsm.commit("actor", t.transition_id, "commit");
    const disconnected = new ShardTransitionFSM({ transitions: store, escrow: createEscrowService([]), audit });
    await assert.rejects(() => disconnected.confirm("actor", t.transition_id, "confirm"), /receipt unavailable/);
    assert.equal((await store.get(t.transition_id))?.status, "committed");
    assert.equal(audit.events.length, 2);
    // Original same-ID retry can reconcile using the actual escrow authority.
    await fsm.confirm("actor", t.transition_id, "confirm");
    assert.equal((await store.get(t.transition_id))?.status, "confirmed");
  });

  test(`failed later asset reservation compensates the earlier hold (${factory.name})`, async () => {
    const store = factory.create();
    const ledger = new InMemoryEconomyLedger();
    ledger.seed(createAssetRecord("p1", "asset_1"));
    const audit = new FakeAudit();
    const fsm = new ShardTransitionFSM({ transitions: store, escrow: new EscrowService(ledger), audit });
    await assert.rejects(() => fsm.prepare("actor", "p1", "A", "B", ["asset_1", "missing"], "failed"));
    assert.equal((await ledger.get("asset_1"))?.state.status, "active");
    assert.equal(await store.findByChangeId("failed"), null);
    assert.equal(audit.events.length, 0);
    await fsm.prepare("actor", "p1", "A", "B", ["asset_1"], "next");
    assert.equal((await ledger.get("asset_1"))?.state.status, "escrow");
  });

  test(`commit update rechecks fresh authoritative state inside the callback (${factory.name})`, async () => {
    const store = factory.create();
    const audit = new FakeAudit();
    const fsm = new ShardTransitionFSM({ transitions: store, escrow: createEscrowService([]), audit });
    const t = await fsm.prepare("actor", "p1", "A", "B", [], "prepare");
    const update = store.update.bind(store);
    let injected = false;
    // Simulate a write that occurs after the FSM's admission read. Direct
    // writes are not a supported API for normal lifecycle mutation.
    store.update = async (id, fn) => {
      if (!injected) {
        injected = true;
        await update(id, cur => ({ ...cur, status: "rolled_back", change_id_rollback: "external_rollback", failure_reason: "failure" }));
      }
      return update(id, fn);
    };
    await assert.rejects(() => fsm.commit("actor", t.transition_id, "commit"), ConflictError);
    assert.equal((await store.get(t.transition_id))?.status, "rolled_back");
    assert.equal(await store.findByChangeId("commit"), null);
    assert.equal(audit.events.length, 1);
  });
}

// Independent finite-state oracle: enumerate 8^3 histories per store, not
// just selected happy paths. No implementation status or receipt is used
// to decide the expected result. Every prefix is checked.
for (const factory of storeFactories) {
  test(`bounded lifecycle histories match independent oracle (${factory.name})`, async () => {
    const actions = [
      { op: "commit", id: "c", reason: "" },
      { op: "commit", id: "c2", reason: "" },
      { op: "confirm", id: "f", reason: "" },
      { op: "confirm", id: "f2", reason: "" },
      { op: "rollback", id: "r", reason: "failure" },
      { op: "rollback", id: "r2", reason: "failure" },
      { op: "rollback", id: "r", reason: "different" },
      { op: "commit", id: "p", reason: "" }
    ] as const;
    const legal: Record<string, Record<string, string>> = {
      prepared: { commit: "committed", rollback: "rolled_back" },
      committed: { confirm: "confirmed", rollback: "rolled_back" },
      confirmed: {},
      rolled_back: {}
    };
    let histories = 0, comparisons = 0;
    for (const a of actions) for (const b of actions) for (const c of actions) {
      const store = factory.create();
      const audit = new FakeAudit();
      const fsm = new ShardTransitionFSM({ transitions: store, escrow: createEscrowService([]), audit });
      const t = await fsm.prepare("actor", "p1", "A", "B", [], "p");
      let expectedStatus = "prepared";
      let expectedAuditCount = 1;
      const receipts = new Map<string, string>([["p", "prepare:"]]);
      for (const step of [a, b, c]) {
        const intent = `${step.op}:${step.reason}`;
        const receipt = receipts.get(step.id);
        const legalNext = legal[expectedStatus]?.[step.op];
        const admitted = receipt !== undefined ? receipt === intent : legalNext !== undefined;
        const actual = () => step.op === "commit" ? fsm.commit("actor", t.transition_id, step.id)
          : step.op === "confirm" ? fsm.confirm("actor", t.transition_id, step.id)
          : fsm.rollback("actor", t.transition_id, step.id, step.reason);
        const label = JSON.stringify([a, b, c]);
        if (admitted) {
          if (receipt === undefined) {
            expectedStatus = legalNext!;
            expectedAuditCount++;
            receipts.set(step.id, intent);
          }
          assert.equal((await actual()).status, expectedStatus, label);
          assert.equal((await store.findByChangeId(step.id))?.transition_id, t.transition_id, label);
        } else {
          await assert.rejects(actual, ConflictError, label);
          if (receipt === undefined) assert.equal(await store.findByChangeId(step.id), null, label);
        }
        assert.equal((await store.get(t.transition_id))?.status, expectedStatus, label);
        assert.equal(audit.events.length, expectedAuditCount, label);
        comparisons++;
      }
      histories++;
    }
    assert.equal(histories, 512);
    assert.equal(comparisons, 1536);
  });
}
