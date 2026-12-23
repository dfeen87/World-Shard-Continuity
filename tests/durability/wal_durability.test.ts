// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConflictError } from "../../src/core/errors.js";
import { ShardTransitionFSM } from "../../src/core/transition/fsm.js";
import { EscrowService } from "../../src/economy/escrow.js";
import { InMemoryEconomyLedger } from "../../src/economy/in_memory_ledger.js";
import {
  GENESIS_WAL_HASH,
  TAIL_QUARANTINE_ID,
  WalDurabilityLog,
  computeIntentHash,
  recoverFromLog,
  type WalEnvelope
} from "../../src/adapters/wal_durability.js";
import { WalTransitionStore } from "../../src/adapters/wal_transition_store.js";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "wsc-wal-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

test("Track A: append-only WAL chains SHA-256 hashes and replays deterministically", async () => {
  await withTempDir((dir) => {
    const logPath = join(dir, "wal.jsonl");
    const wal = WalDurabilityLog.open(logPath);

    const intent = { action: "transfer", asset: "aid_card_001", from: "p1", to: "p2" };
    const intentHash = computeIntentHash(intent);

    wal.recordPendingIntent({
      operation_id: "op_001",
      intent_hash: intentHash,
      bound_assets: ["aid_card_001"],
      state: "prepared",
      epoch: 1
    });

    wal.commitReceipt({
      receipt_id: "rcpt_001",
      operation_id: "op_001",
      intent_hash: intentHash,
      bound_assets: ["aid_card_001"],
      outcome: "confirmed",
      epoch: 1
    });

    const rawLines = readFileSync(logPath, "utf8").trim().split("\n");
    assert.equal(rawLines.length, 2);
    const e1 = JSON.parse(rawLines[0]!) as WalEnvelope;
    const e2 = JSON.parse(rawLines[1]!) as WalEnvelope;
    assert.equal(e1.seq, 1);
    assert.equal(e1.prev_hash, GENESIS_WAL_HASH);
    assert.equal(e2.seq, 2);
    assert.equal(e2.prev_hash, e1.entry_hash);

    // Deterministic restart recovery
    const r1 = recoverFromLog(logPath);
    const r2 = recoverFromLog(logPath);
    assert.equal(r1.integrityStatus, "clean");
    assert.equal(r1.quarantined, false);
    assert.equal(r1.validRecordsReplayed, 2);
    assert.equal(r1.pendingIntents.size, 0);
    assert.equal(r1.receipts.get("op_001")?.receipt_id, "rcpt_001");
    assert.equal(r1.lastValidHash, r2.lastValidHash);
    assert.deepEqual(r1.receipts.get("op_001"), r2.receipts.get("op_001"));
  });
});

test("Track A: mid-operation crash leaves in-flight operation and assets quarantined across restart", async () => {
  await withTempDir((dir) => {
    const logPath = join(dir, "crash.jsonl");
    const intentHash = computeIntentHash({ op: "trade", cards: ["aid_card_a", "aid_card_b"] });

    {
      const wal = WalDurabilityLog.open(logPath);
      wal.recordPendingIntent({
        operation_id: "op_crash_mid",
        intent_hash: intentHash,
        bound_assets: ["aid_card_a", "aid_card_b"],
        state: "escrow_locked",
        epoch: 1
      });
      // Simulated process crash before commitReceipt!
    }

    // Restart recovery
    const restarted = WalDurabilityLog.open(logPath);
    const report = restarted.getRecoveryReport();
    assert.equal(report.integrityStatus, "clean");
    assert.equal(report.quarantined, true);
    assert.equal(restarted.isOperationQuarantined("op_crash_mid"), true);
    assert.equal(restarted.isAssetQuarantined("aid_card_a"), true);
    assert.equal(restarted.isAssetQuarantined("aid_card_b"), true);

    // Attempting to reuse operation or touch quarantined assets MUST fail closed
    assert.throws(
      () =>
        restarted.admitOrReplay({
          operation_id: "op_crash_mid",
          intent_hash: intentHash,
          bound_assets: ["aid_card_a", "aid_card_b"],
          state: "escrow_locked",
          epoch: 1
        }),
      (err: unknown) =>
        err instanceof ConflictError && err.details?.reconciliation_required === true
    );

    assert.throws(
      () =>
        restarted.recordPendingIntent({
          operation_id: "op_other",
          intent_hash: computeIntentHash({ op: "other" }),
          bound_assets: ["aid_card_a"],
          state: "prepared",
          epoch: 2
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
    );

    // Explicit reconciliation clears quarantine safely and allows new operations (while blocking old op replay)
    restarted.reconcileQuarantine({
      operation_id: "op_crash_mid",
      reconciled_by: "ops_admin",
      reconciliation_ref: "ticket_001",
      resolution: "rollback_verified"
    });

    assert.equal(restarted.isOperationQuarantined("op_crash_mid"), false);
    assert.equal(restarted.isAssetQuarantined("aid_card_a"), false);
    assert.equal(restarted.isAssetQuarantined("aid_card_b"), false);

    // Delayed replay of reconciled/rolled-back op_crash_mid MUST stay rejected after another restart
    const restartedAgain = WalDurabilityLog.open(logPath);
    assert.equal(restartedAgain.isAssetQuarantined("aid_card_a"), false);
    assert.throws(
      () =>
        restartedAgain.admitOrReplay({
          operation_id: "op_crash_mid",
          intent_hash: intentHash,
          bound_assets: ["aid_card_a", "aid_card_b"],
          state: "escrow_locked",
          epoch: 1
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.already_reconciled === true
    );

    // Fresh operation_id on aid_card_a is now permitted
    restartedAgain.recordPendingIntent({
      operation_id: "op_fresh_002",
      intent_hash: computeIntentHash({ op: "fresh" }),
      bound_assets: ["aid_card_a"],
      state: "prepared",
      epoch: 2
    });
  });
});

test("Track A: torn trailing bytes stop replay and quarantine log and in-flight assets", async () => {
  await withTempDir((dir) => {
    const logPath = join(dir, "torn.jsonl");
    const intentHash1 = computeIntentHash({ op: "pack", id: 1 });
    const intentHash2 = computeIntentHash({ op: "trade", id: 2 });

    const wal = WalDurabilityLog.open(logPath);
    wal.recordPendingIntent({
      operation_id: "op_inflight_before_tear",
      intent_hash: intentHash1,
      bound_assets: ["aid_pack_1"],
      state: "prepared",
      epoch: 1
    });

    // Simulate torn tail write on the next operation
    wal.setFaultHooks({
      simulateTornWriteBytes: () => 29
    });

    assert.throws(
      () =>
        wal.recordPendingIntent({
          operation_id: "op_torn_write",
          intent_hash: intentHash2,
          bound_assets: ["aid_card_torn"],
          state: "prepared",
          epoch: 2
        }),
      ConflictError
    );

    // Also test direct raw byte truncation scenario on a copy/same log
    const rawBefore = readFileSync(logPath, "utf8");
    assert.ok(!rawBefore.endsWith("\n"), "Simulated torn write must leave partial line without newline");

    const recovered = WalDurabilityLog.open(logPath);
    const report = recovered.getRecoveryReport();
    assert.equal(report.integrityStatus, "torn_tail");
    assert.equal(report.quarantined, true);
    assert.equal(report.validRecordsReplayed, 1);
    assert.ok(report.corruption);
    assert.equal(report.corruption.lineNumber, 2);
    assert.equal(recovered.isLogQuarantined(), true);
    assert.equal(recovered.isAssetQuarantined("aid_pack_1"), true);
    assert.equal(recovered.isOperationQuarantined("op_inflight_before_tear"), true);
    assert.ok(recovered.getQuarantineLocks().some((l) => l.quarantine_id === TAIL_QUARANTINE_ID));

    // Appending onto a torn log must fail closed
    assert.throws(
      () =>
        recovered.recordPendingIntent({
          operation_id: "op_after_tear",
          intent_hash: computeIntentHash({ op: "after" }),
          bound_assets: ["aid_clean"],
          state: "prepared",
          epoch: 3
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.reconciliation_required === true
    );

    // Explicit tail reconciliation repairs only the unverified tail while preserving in-flight quarantine
    recovered.reconcileTornTail({
      reconciled_by: "ops_admin",
      reconciliation_ref: "tail_fix_001"
    });
    assert.equal(recovered.isLogQuarantined(), false);
    assert.equal(recovered.isAssetQuarantined("aid_pack_1"), true, "In-flight asset stays quarantined!");

    // Reconcile the in-flight op explicitly across another restart
    const restarted = WalDurabilityLog.open(logPath);
    assert.equal(restarted.isLogQuarantined(), false);
    assert.equal(restarted.isAssetQuarantined("aid_pack_1"), true);
    restarted.reconcileQuarantine({
      operation_id: "op_inflight_before_tear",
      reconciled_by: "ops_admin",
      reconciliation_ref: "op_fix_001",
      resolution: "rollback_verified"
    });
    assert.equal(restarted.isAssetQuarantined("aid_pack_1"), false);
  });
});

test("Track A: mid-log hash tampering or truncation stops and quarantines fail-closed", async () => {
  await withTempDir((dir) => {
    const logPath = join(dir, "tampered.jsonl");
    const wal = WalDurabilityLog.open(logPath);
    const h1 = computeIntentHash({ op: "op1" });
    const h2 = computeIntentHash({ op: "op2" });

    wal.recordPendingIntent({
      operation_id: "op_1",
      intent_hash: h1,
      bound_assets: ["aid_1"],
      state: "prepared",
      epoch: 1
    });
    wal.commitReceipt({
      receipt_id: "rcpt_1",
      operation_id: "op_1",
      intent_hash: h1,
      bound_assets: ["aid_1"],
      outcome: "confirmed",
      epoch: 1
    });
    wal.recordPendingIntent({
      operation_id: "op_2",
      intent_hash: h2,
      bound_assets: ["aid_2"],
      state: "prepared",
      epoch: 2
    });

    // Tamper line 1 (middle of the file) without updating hashes
    const lines = readFileSync(logPath, "utf8").trim().split("\n");
    const tamperedFirst = lines[0]!.replace("aid_1", "aid_X");
    writeFileSync(logPath, [tamperedFirst, lines[1], lines[2], ""].join("\n"), "utf8");

    const report = recoverFromLog(logPath);
    assert.equal(report.integrityStatus, "corrupted_chain");
    assert.equal(report.quarantined, true);
    assert.equal(report.validRecordsReplayed, 0);
    assert.equal(report.corruption?.lineNumber, 1);

    // Also verify truncation of last newline triggers torn_tail
    const log2 = join(dir, "truncated_mid_line.jsonl");
    const wal2 = WalDurabilityLog.open(log2);
    wal2.recordPendingIntent({
      operation_id: "op_a",
      intent_hash: h1,
      bound_assets: ["aid_a"],
      state: "prepared",
      epoch: 1
    });
    wal2.commitReceipt({
      receipt_id: "rcpt_a",
      operation_id: "op_a",
      intent_hash: h1,
      bound_assets: ["aid_a"],
      outcome: "confirmed",
      epoch: 1
    });
    const fullSize = readFileSync(log2).length;
    truncateSync(log2, fullSize - 12);

    const rTrunc = recoverFromLog(log2);
    assert.equal(rTrunc.integrityStatus, "torn_tail");
    assert.equal(rTrunc.quarantined, true);
    assert.equal(rTrunc.validRecordsReplayed, 1);
    assert.equal(rTrunc.quarantinedAssets.has("aid_a"), true);
  });
});

test("Track A: lost acknowledgement before restart keeps quarantine and rejects conflicting op reuse", async () => {
  await withTempDir((dir) => {
    const logPath = join(dir, "lost_ack.jsonl");
    const intentA = computeIntentHash({ action: "trade", card: "aid_c1", to: "player_b" });
    const intentB = computeIntentHash({ action: "trade", card: "aid_c1", to: "player_attacker" });

    {
      const wal = WalDurabilityLog.open(logPath);
      wal.recordPendingIntent({
        operation_id: "op_lost_ack",
        intent_hash: intentA,
        bound_assets: ["aid_c1"],
        state: "commit_sent",
        epoch: 1
      });
      // Explicit quarantine recorded after lost ack on downstream call
      wal.quarantineOperation({
        operation_id: "op_lost_ack",
        intent_hash: intentA,
        bound_assets: ["aid_c1"],
        reason: "Downstream ack lost during commit",
        stage: "commit",
        epoch: 1
      });
    }

    // Restart
    const restarted = WalDurabilityLog.open(logPath);
    assert.equal(restarted.isOperationQuarantined("op_lost_ack"), true);
    assert.equal(restarted.isAssetQuarantined("aid_c1"), true);

    // Conflicting operation_id reuse MUST be rejected
    assert.throws(
      () =>
        restarted.admitOrReplay({
          operation_id: "op_lost_ack",
          intent_hash: intentB,
          bound_assets: ["aid_c1"],
          state: "prepared",
          epoch: 1
        }),
      /Conflicting operation_id reuse/
    );

    // Same-intent retry while quarantined MUST stay rejected
    assert.throws(
      () =>
        restarted.admitOrReplay({
          operation_id: "op_lost_ack",
          intent_hash: intentA,
          bound_assets: ["aid_c1"],
          state: "commit_sent",
          epoch: 1
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
    );

    // Explicit reconciliation with verified receipt unlocks asset and persists immutable receipt
    restarted.reconcileQuarantine({
      operation_id: "op_lost_ack",
      reconciled_by: "reconciler_1",
      reconciliation_ref: "verify_001",
      resolution: "commit_verified",
      receipt: {
        receipt_id: "rcpt_lost_ack_verified",
        intent_hash: intentA,
        bound_assets: ["aid_c1"],
        outcome: "confirmed",
        epoch: 1
      }
    });

    // Restart again: asset unlocked, duplicate replay returns immutable receipt, conflicting reuse rejected
    const thirdBoot = WalDurabilityLog.open(logPath);
    assert.equal(thirdBoot.isAssetQuarantined("aid_c1"), false);
    assert.equal(thirdBoot.isOperationQuarantined("op_lost_ack"), false);

    const replay = thirdBoot.admitOrReplay({
      operation_id: "op_lost_ack",
      intent_hash: intentA,
      bound_assets: ["aid_c1"],
      state: "commit_sent",
      epoch: 1
    });
    assert.equal(replay.disposition, "replayed");
    assert.equal(replay.receipt.receipt_id, "rcpt_lost_ack_verified");

    // Duplicate recordPendingIntent MUST fail closed (no double execution)
    assert.throws(
      () =>
        thirdBoot.recordPendingIntent({
          operation_id: "op_lost_ack",
          intent_hash: intentA,
          bound_assets: ["aid_c1"],
          state: "commit_sent",
          epoch: 1
        }),
      /already completed/
    );

    // Conflicting operation_id reuse STILL rejected even after reconciliation
    assert.throws(
      () =>
        thirdBoot.admitOrReplay({
          operation_id: "op_lost_ack",
          intent_hash: intentB,
          bound_assets: ["aid_c1"],
          state: "prepared",
          epoch: 2
        }),
      /Conflicting operation_id reuse/
    );
  });
});

test("Track A: WalTransitionStore persists ShardTransitionFSM records and blocks quarantined assets across restart", async () => {
  await withTempDir(async (dir) => {
    const logPath = join(dir, "transitions.jsonl");

    const ledger1 = new InMemoryEconomyLedger();
    ledger1.seed({
      schema_version: "1.0.0",
      asset_id: "aid_tr_asset_001",
      asset_class: "item",
      scope: "global",
      owner: { owner_type: "player", owner_id: "pid_player_001" },
      state: { status: "active" },
      lifecycle: { created_at: "2026-12-23T00:00:00.000Z", origin: { origin_type: "mint" } },
      transfer_policy: { transferable: true, transfer_scope: "global", requires_escrow: true },
      integrity: { idempotency_key: "idemp_tr_1", version: 1 },
      audit: { change_log_ref: "audit", last_change_id: "seed_1" }
    });

    let transitionId = "";
    {
      const store = WalTransitionStore.open(logPath);
      const fsm = new ShardTransitionFSM({
        transitions: store,
        escrow: new EscrowService(ledger1),
        audit: { record() {} }
      });

      const prepared = await fsm.prepare(
        "actor",
        "pid_player_001",
        "sid_a",
        "sid_b",
        ["aid_tr_asset_001"],
        "chg_prep_1"
      );
      transitionId = prepared.transition_id;
      await fsm.commit("actor", transitionId, "chg_comm_1");
      await fsm.confirm("actor", transitionId, "chg_conf_1");
    }

    // Restart with fresh WalTransitionStore
    const store2 = WalTransitionStore.open(logPath);
    const recovered = await store2.get(transitionId);
    assert.ok(recovered);
    assert.equal(recovered.status, "confirmed");
    assert.equal((await store2.findByChangeId("chg_conf_1"))?.transition_id, transitionId);

    // Extra trailing junk line triggers torn_tail quarantine on WalTransitionStore
    appendFileSync(logPath, '{"seq":999,"torn":true', "utf8");
    const store3 = WalTransitionStore.open(logPath);
    assert.equal(store3.getRecoveryReport().integrityStatus, "torn_tail");
    await assert.rejects(
      () =>
        store3.put({
          transition_id: "tr_blocked",
          identity_id: "pid_player_001",
          from_shard: "sid_a",
          to_shard: "sid_b",
          created_at: "2026-12-23T00:00:00.000Z",
          updated_at: "2026-12-23T00:00:00.000Z",
          status: "prepared",
          protected_assets: ["aid_other"],
          change_id_prepare: "chg_blocked"
        }),
      /quarantined/
    );
  });
});

test("Track A: chunked writes complete a full verified record before acknowledgement", async () => {
  await withTempDir((dir) => {
    const path = join(dir, "chunked.jsonl");
    const wal = WalDurabilityLog.open(path, {
      faultHooks: { writeChunkLimit: () => 3 }
    });
    wal.recordPendingIntent({
      operation_id: "chunked", intent_hash: computeIntentHash({ chunked: true }),
      bound_assets: ["card_chunked"], state: "prepared", epoch: 1
    });
    assert.equal(wal.getRecoveryReport().validRecordsReplayed, 1);
    const recovered = recoverFromLog(path);
    assert.equal(recovered.integrityStatus, "clean");
    assert.equal(recovered.lastValidSeq, 1);
    assert.equal(recovered.pendingIntents.get("chunked")?.operation_id, "chunked");
  });
});

test("Track A: no-progress write and uncertain flush poison current handle until recovery", async () => {
  await withTempDir((dir) => {
    for (const kind of ["short", "flush"] as const) {
      const path = join(dir, kind + ".jsonl");
      let calls = 0;
      const wal = WalDurabilityLog.open(path, {
        faultHooks: kind === "short"
          ? { writeChunkLimit: () => ++calls === 1 ? 25 : 0 }
          : { beforeFsync: () => { throw new Error("injected flush failure"); } }
      });
      assert.throws(() => wal.recordPendingIntent({
        operation_id: "ambiguous", intent_hash: computeIntentHash({ kind }),
        bound_assets: ["card_uncertain"], state: "prepared", epoch: 1
      }), (err: unknown) => err instanceof ConflictError && err.details?.reconciliation_required === true);
      assert.equal(wal.isLogQuarantined(), true);
      const before = readFileSync(path);
      wal.setFaultHooks(undefined);
      assert.throws(() => wal.appendCheckpoint("checks", "later", { accepted: true }), ConflictError);
      assert.deepEqual(readFileSync(path), before);
      const recovered = recoverFromLog(path);
      if (kind === "short") {
        assert.equal(recovered.integrityStatus, "torn_tail");
      } else {
        assert.equal(recovered.integrityStatus, "clean");
        assert.equal(recovered.quarantinedAssets.has("card_uncertain"), true);
      }
    }
  });
});

test("Track A: competing writer lock and stale reopened handle cannot append", async () => {
  await withTempDir((dir) => {
    const path = join(dir, "writers.jsonl");
    const first = WalDurabilityLog.open(path);
    const stale = WalDurabilityLog.open(path);
    writeFileSync(path + ".writer-lock", "");
    assert.throws(() => first.appendCheckpoint("records", "blocked", {}), ConflictError);
    rmSync(path + ".writer-lock");
    first.appendCheckpoint("records", "winner", { owner: "a" });
    const before = readFileSync(path);
    assert.throws(() => stale.appendCheckpoint("records", "loser", {}), ConflictError);
    assert.deepEqual(readFileSync(path), before);
    const fresh = WalDurabilityLog.open(path);
    fresh.appendCheckpoint("records", "next", {});
    assert.equal(recoverFromLog(path).lastValidSeq, 2);
  });
});
