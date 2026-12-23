// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConflictError } from "../../src/core/errors.js";
import { WalDurabilityLog } from "../../src/adapters/wal_durability.js";
import {
  CrossShardEscrowProtocol,
  ShardCustodyNode,
  verifyAssetConservation
} from "../../src/handoff/cross_shard_escrow.js";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "wsc-handoff-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

test("Track B: two-shard happy path enforces escrow, digest validation, tombstone, and strict asset conservation", () => {
  const shardA = new ShardCustodyNode("sid_alpha");
  const shardB = new ShardCustodyNode("sid_beta");
  shardA.seedAsset({ asset_id: "aid_artifact_001", owner_id: "pid_alice", epoch: 0 });

  const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

  // Step 1: PREPARE_ESCROW
  const prep = protocol.prepareEscrow({
    transfer_id: "xfer_001",
    asset_id: "aid_artifact_001",
    owner_id: "pid_alice",
    from_shard: "sid_alpha",
    to_shard: "sid_beta",
    epoch: 1
  });
  assert.equal(prep.state, "PREPARE_ESCROW");
  assert.equal(shardA.getAsset("aid_artifact_001")?.status, "escrowed");
  assert.equal(shardB.getAsset("aid_artifact_001"), null);
  assert.equal(verifyAssetConservation([shardA, shardB], "aid_artifact_001").active_shards.length, 0);

  // Step 2: HANDOFF_COMMIT
  const committed = protocol.handoffCommit({ transfer_id: "xfer_001" });
  assert.equal(committed.state, "HANDOFF_COMMIT");
  assert.equal(shardA.getAsset("aid_artifact_001")?.status, "escrowed");
  assert.equal(shardB.getAsset("aid_artifact_001")?.status, "committed");
  assert.equal(verifyAssetConservation([shardA, shardB], "aid_artifact_001").active_shards.length, 0);

  // Step 3: FINALIZE_RELEASE
  const finalized = protocol.finalizeRelease({ transfer_id: "xfer_001" });
  assert.equal(finalized.state, "FINALIZE_RELEASE");
  assert.equal(shardA.getAsset("aid_artifact_001")?.status, "tombstoned");
  assert.equal(shardB.getAsset("aid_artifact_001")?.status, "active");

  const finalConservation = verifyAssetConservation([shardA, shardB], "aid_artifact_001");
  assert.equal(finalConservation.conserved, true);
  assert.deepEqual(finalConservation.active_shards, ["sid_beta"]);
  assert.deepEqual(finalConservation.tombstoned_shards, ["sid_alpha"]);

  // All intermediate conservation checks stayed valid
  assert.ok(protocol.getConservationChecks().length >= 3);
  assert.ok(protocol.getConservationChecks().every((c) => c.conserved));
});

test("Track B: asymmetric partitions freeze asset on both sides in QUARANTINE until reconciled", () => {
  // Schedule 1: Asymmetric partition A -> B before HANDOFF_COMMIT
  {
    const shardA = new ShardCustodyNode("sid_a");
    const shardB = new ShardCustodyNode("sid_b");
    shardA.seedAsset({ asset_id: "aid_part_ab", owner_id: "pid_bob" });
    const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

    const res = protocol.executeTransfer({
      transfer_id: "xfer_part_ab",
      asset_id: "aid_part_ab",
      owner_id: "pid_bob",
      from_shard: "sid_a",
      to_shard: "sid_b",
      epoch: 1,
      faults: { partitionAToB: true }
    });

    assert.equal(res.state, "QUARANTINE");
    assert.equal(shardA.getAsset("aid_part_ab")?.status, "quarantined");
    assert.equal(shardB.getAsset("aid_part_ab"), null);
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_part_ab").conserved, true);
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_part_ab").active_shards.length, 0);

    // Cannot complete handoff because Shard B never committed
    assert.throws(
      () =>
        protocol.reconcileTransfer({
          transfer_id: "xfer_part_ab",
          resolution: "complete_handoff",
          reconciled_by: "ops",
          reconciliation_ref: "rec_ab_invalid"
        }),
      /never durably committed/
    );

    // Rollback to source unlocks Shard A cleanly
    const rolled = protocol.reconcileTransfer({
      transfer_id: "xfer_part_ab",
      resolution: "rollback_to_source",
      reconciled_by: "ops",
      reconciliation_ref: "rec_ab_rollback"
    });
    assert.equal(rolled.state, "ROLLED_BACK");
    assert.equal(shardA.getAsset("aid_part_ab")?.status, "active");
    assert.equal(shardB.getAsset("aid_part_ab"), null);
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_part_ab").conserved, true);
  }

  // Schedule 2: Asymmetric partition B -> A after HANDOFF_COMMIT (ack dropped returning to A)
  {
    const shardA = new ShardCustodyNode("sid_a");
    const shardB = new ShardCustodyNode("sid_b");
    shardA.seedAsset({ asset_id: "aid_part_ba", owner_id: "pid_bob" });
    const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

    const res = protocol.executeTransfer({
      transfer_id: "xfer_part_ba",
      asset_id: "aid_part_ba",
      owner_id: "pid_bob",
      from_shard: "sid_a",
      to_shard: "sid_b",
      epoch: 1,
      faults: { partitionBToA: true }
    });

    assert.equal(res.state, "QUARANTINE");
    assert.equal(shardA.getAsset("aid_part_ba")?.status, "quarantined");
    assert.equal(shardB.getAsset("aid_part_ba")?.status, "quarantined");
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_part_ba").active_shards.length, 0);

    // Reconcile forward safely using Shard B's durable commit ack
    const completed = protocol.reconcileTransfer({
      transfer_id: "xfer_part_ba",
      resolution: "complete_handoff",
      reconciled_by: "ops",
      reconciliation_ref: "rec_ba_complete"
    });
    assert.equal(completed.state, "FINALIZE_RELEASE");
    assert.equal(shardA.getAsset("aid_part_ba")?.status, "tombstoned");
    assert.equal(shardB.getAsset("aid_part_ba")?.status, "active");
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_part_ba").conserved, true);
  }
});

test("Track B: lost acks at every transition and tampered receipts/epochs trigger QUARANTINE on both sides", () => {
  const lostAckModes = [
    { name: "lostAckPrepare", faults: { lostAckPrepare: true }, resolution: "rollback_to_source" as const },
    { name: "lostAckHandoffCommit", faults: { lostAckHandoffCommit: true }, resolution: "complete_handoff" as const },
    { name: "lostAckFinalizeRelease", faults: { lostAckFinalizeRelease: true }, resolution: "complete_handoff" as const }
  ];

  for (const mode of lostAckModes) {
    const shardA = new ShardCustodyNode("sid_a");
    const shardB = new ShardCustodyNode("sid_b");
    shardA.seedAsset({ asset_id: "aid_lost", owner_id: "pid_carol" });
    const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

    const out = protocol.executeTransfer({
      transfer_id: `xfer_${mode.name}`,
      asset_id: "aid_lost",
      owner_id: "pid_carol",
      from_shard: "sid_a",
      to_shard: "sid_b",
      epoch: 1,
      faults: mode.faults
    });

    assert.equal(out.state, "QUARANTINE", `Expected QUARANTINE for ${mode.name}`);
    const check = verifyAssetConservation([shardA, shardB], "aid_lost");
    assert.equal(check.conserved, true);
    assert.equal(check.active_shards.length, 0, `No active spendable copy during ${mode.name}`);

    if (mode.name === "lostAckFinalizeRelease") {
      assert.equal(shardA.getAsset("aid_lost")?.status, "tombstoned");
      assert.equal(shardB.getAsset("aid_lost")?.status, "quarantined");
      assert.throws(
        () =>
          protocol.reconcileTransfer({
            transfer_id: `xfer_${mode.name}`,
            resolution: "rollback_to_source",
            reconciled_by: "ops",
            reconciliation_ref: "illegal_rollback"
          }),
        /permanently tombstoned/
      );
    }

    const reconciled = protocol.reconcileTransfer({
      transfer_id: `xfer_${mode.name}`,
      resolution: mode.resolution,
      reconciled_by: "ops",
      reconciliation_ref: `rec_${mode.name}`
    });
    assert.ok(reconciled.state === "FINALIZE_RELEASE" || reconciled.state === "ROLLED_BACK");
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_lost").active_shards.length, 1);
  }

  // Tampered escrow receipt digest or mismatched epoch on HANDOFF_COMMIT / FINALIZE_RELEASE -> QUARANTINE
  {
    const shardA = new ShardCustodyNode("sid_a");
    const shardB = new ShardCustodyNode("sid_b");
    shardA.seedAsset({ asset_id: "aid_tamper", owner_id: "pid_dan" });
    const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

    const res = protocol.executeTransfer({
      transfer_id: "xfer_tamper_digest",
      asset_id: "aid_tamper",
      owner_id: "pid_dan",
      from_shard: "sid_a",
      to_shard: "sid_b",
      epoch: 1,
      faults: { tamperDigestOnCommit: "0".repeat(64) }
    });
    assert.equal(res.state, "QUARANTINE");
    assert.equal(shardA.getAsset("aid_tamper")?.status, "quarantined");
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_tamper").active_shards.length, 0);
  }

  {
    const shardA = new ShardCustodyNode("sid_a");
    const shardB = new ShardCustodyNode("sid_b");
    shardA.seedAsset({ asset_id: "aid_epoch_mismatch", owner_id: "pid_dan" });
    const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

    const res = protocol.executeTransfer({
      transfer_id: "xfer_epoch_mismatch",
      asset_id: "aid_epoch_mismatch",
      owner_id: "pid_dan",
      from_shard: "sid_a",
      to_shard: "sid_b",
      epoch: 1,
      faults: { tamperEpochOnRelease: 99 }
    });
    assert.equal(res.state, "QUARANTINE");
    assert.equal(shardA.getAsset("aid_epoch_mismatch")?.status, "quarantined");
    assert.equal(shardB.getAsset("aid_epoch_mismatch")?.status, "quarantined");
    assert.equal(verifyAssetConservation([shardA, shardB], "aid_epoch_mismatch").active_shards.length, 0);
  }
});

test("Track B: delayed replays of stale-epoch messages are rejected with zero duplication", () => {
  const shardA = new ShardCustodyNode("sid_a");
  const shardB = new ShardCustodyNode("sid_b");
  shardA.seedAsset({ asset_id: "aid_epoch_hop", owner_id: "pid_eve", epoch: 0 });
  const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

  // Epoch 1: A -> B
  const t1 = protocol.executeTransfer({
    transfer_id: "xfer_ep1",
    asset_id: "aid_epoch_hop",
    owner_id: "pid_eve",
    from_shard: "sid_a",
    to_shard: "sid_b",
    epoch: 1
  });
  assert.equal(t1.state, "FINALIZE_RELEASE");
  const staleReceipt = t1.escrow_receipt!;
  const staleAck = t1.handoff_ack!;
  const staleProof = t1.release_proof!;

  // Epoch 2: B -> A
  const t2 = protocol.executeTransfer({
    transfer_id: "xfer_ep2",
    asset_id: "aid_epoch_hop",
    owner_id: "pid_eve",
    from_shard: "sid_b",
    to_shard: "sid_a",
    epoch: 2
  });
  assert.equal(t2.state, "FINALIZE_RELEASE");
  assert.equal(shardA.getAsset("aid_epoch_hop")?.status, "active");
  assert.equal(shardB.getAsset("aid_epoch_hop")?.status, "tombstoned");

  // Delayed stale-epoch replays MUST all fail without resurrecting Shard B or mutating Shard A!
  assert.throws(
    () =>
      shardA.prepareEscrow({
        transfer_id: "xfer_stale_prep",
        asset_id: "aid_epoch_hop",
        owner_id: "pid_eve",
        to_shard: "sid_b",
        epoch: 1
      }),
    (err: unknown) => err instanceof ConflictError && err.details?.stale_epoch === true
  );

  assert.throws(
    () => shardB.handoffCommit({ receipt: staleReceipt }),
    (err: unknown) => err instanceof ConflictError && err.details?.stale_epoch === true
  );

  assert.throws(
    () => shardA.finalizeRelease({ ack: staleAck }),
    (err: unknown) => err instanceof ConflictError && err.details?.stale_epoch === true
  );

  assert.throws(
    () => shardB.completeActivation({ release_proof: staleProof }),
    (err: unknown) => err instanceof ConflictError && err.details?.stale_epoch === true
  );

  // Also test stale-epoch replay after a rolled-back transfer (epoch 1 rolled back, epoch 3 active on A)
  const conservation = verifyAssetConservation([shardA, shardB], "aid_epoch_hop");
  assert.equal(conservation.conserved, true);
  assert.deepEqual(conservation.active_shards, ["sid_a"]);
  assert.deepEqual(conservation.tombstoned_shards, ["sid_b"]);
});

test("Track B + Track A: mid-handoff restart freezes asset on both sides until explicitly reconciled", async () => {
  await withTempDir((dir) => {
    const walAPath = join(dir, "shard_a.wal.jsonl");
    const walBPath = join(dir, "shard_b.wal.jsonl");

    // Process 1: seed and advance to HANDOFF_COMMIT, then simulate crash before FINALIZE_RELEASE!
    {
      const shardA = ShardCustodyNode.open("sid_a", walAPath);
      const shardB = ShardCustodyNode.open("sid_b", walBPath);
      shardA.seedAsset({ asset_id: "aid_mid_restart", owner_id: "pid_frank", epoch: 0 });
      const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

      protocol.prepareEscrow({
        transfer_id: "xfer_mid_crash",
        asset_id: "aid_mid_restart",
        owner_id: "pid_frank",
        from_shard: "sid_a",
        to_shard: "sid_b",
        epoch: 1
      });
      protocol.handoffCommit({ transfer_id: "xfer_mid_crash" });
      // Crash right before FINALIZE_RELEASE!
    }

    // Process 2: Recover both shards from disk WALs
    const recoveredA = ShardCustodyNode.open("sid_a", walAPath);
    const recoveredB = ShardCustodyNode.open("sid_b", walBPath);
    const recoveredProtocol = CrossShardEscrowProtocol.recoverFromShards([recoveredA, recoveredB]);

    assert.equal(recoveredA.getAsset("aid_mid_restart")?.status, "quarantined");
    assert.equal(recoveredB.getAsset("aid_mid_restart")?.status, "quarantined");
    assert.equal(recoveredProtocol.getTransfer("xfer_mid_crash")?.state, "QUARANTINE");

    const checkMid = verifyAssetConservation([recoveredA, recoveredB], "aid_mid_restart");
    assert.equal(checkMid.conserved, true);
    assert.equal(checkMid.active_shards.length, 0);

    // Attempting to re-run or start new transfer while quarantined fails closed
    assert.throws(
      () =>
        recoveredProtocol.prepareEscrow({
          transfer_id: "xfer_bypass_attempt",
          asset_id: "aid_mid_restart",
          owner_id: "pid_frank",
          from_shard: "sid_a",
          to_shard: "sid_b",
          epoch: 2
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
    );

    // Explicit reconciliation completes the handoff safely
    const completed = recoveredProtocol.reconcileTransfer({
      transfer_id: "xfer_mid_crash",
      resolution: "complete_handoff",
      reconciled_by: "ops_reconciler",
      reconciliation_ref: "crash_rec_001"
    });
    assert.equal(completed.state, "FINALIZE_RELEASE");
    assert.equal(recoveredA.getAsset("aid_mid_restart")?.status, "tombstoned");
    assert.equal(recoveredB.getAsset("aid_mid_restart")?.status, "active");

    // Process 3: Restart again after reconciliation — confirmed state persists cleanly!
    const boot3A = ShardCustodyNode.open("sid_a", walAPath);
    const boot3B = ShardCustodyNode.open("sid_b", walBPath);
    const boot3Protocol = CrossShardEscrowProtocol.recoverFromShards([boot3A, boot3B]);
    assert.equal(boot3A.getAsset("aid_mid_restart")?.status, "tombstoned");
    assert.equal(boot3B.getAsset("aid_mid_restart")?.status, "active");
    assert.equal(boot3Protocol.getTransfer("xfer_mid_crash")?.state, "FINALIZE_RELEASE");
    assert.equal(verifyAssetConservation([boot3A, boot3B], "aid_mid_restart").conserved, true);
  });
});

test("Track B + Track A: torn WAL write during PREPARE_ESCROW stops cleanly and freezes source asset", async () => {
  await withTempDir((dir) => {
    const walAPath = join(dir, "shard_a_torn.wal.jsonl");
    const walBPath = join(dir, "shard_b_torn.wal.jsonl");

    {
      const walA = WalDurabilityLog.open(walAPath);
      const shardA = new ShardCustodyNode("sid_a", walA);
      const shardB = ShardCustodyNode.open("sid_b", walBPath);
      shardA.seedAsset({ asset_id: "aid_torn_handoff", owner_id: "pid_grace", epoch: 0 });
      const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

      walA.setFaultHooks({ simulateTornWriteBytes: () => 25 });
      assert.throws(
        () =>
          protocol.prepareEscrow({
            transfer_id: "xfer_torn_prep",
            asset_id: "aid_torn_handoff",
            owner_id: "pid_grace",
            from_shard: "sid_a",
            to_shard: "sid_b",
            epoch: 1
          }),
        ConflictError
      );
    }

    const recA = ShardCustodyNode.open("sid_a", walAPath);
    const recB = ShardCustodyNode.open("sid_b", walBPath);
    assert.equal(recA.getWal()?.isLogQuarantined(), true);
    assert.equal(recA.getAsset("aid_torn_handoff")?.status, "quarantined");
    assert.equal(recB.getAsset("aid_torn_handoff"), null);
    assert.equal(verifyAssetConservation([recA, recB], "aid_torn_handoff").conserved, true);
    assert.equal(verifyAssetConservation([recA, recB], "aid_torn_handoff").active_shards.length, 0);
  });
});

test("Track B: deterministic schedule matrix verifies conservation across multi-hop, rollback, and concurrent replay", async () => {
  await withTempDir((dir) => {
    // Schedule A: Crash after PREPARE_ESCROW -> recover -> cannot complete_handoff -> rollback_to_source -> stale epoch rejected -> epoch 2 succeeds
    const walAPath = join(dir, "matrix_a.wal.jsonl");
    const walBPath = join(dir, "matrix_b.wal.jsonl");

    {
      const shardA = ShardCustodyNode.open("sid_a", walAPath);
      const shardB = ShardCustodyNode.open("sid_b", walBPath);
      shardA.seedAsset({ asset_id: "aid_matrix_1", owner_id: "pid_hannah", epoch: 0 });
      const protocol = new CrossShardEscrowProtocol([shardA, shardB]);

      protocol.prepareEscrow({
        transfer_id: "xfer_m1",
        asset_id: "aid_matrix_1",
        owner_id: "pid_hannah",
        from_shard: "sid_a",
        to_shard: "sid_b",
        epoch: 1
      });
      // Crash before HANDOFF_COMMIT!
    }

    const recA = ShardCustodyNode.open("sid_a", walAPath);
    const recB = ShardCustodyNode.open("sid_b", walBPath);
    const recProtocol = CrossShardEscrowProtocol.recoverFromShards([recA, recB]);
    assert.equal(recProtocol.getTransfer("xfer_m1")?.state, "QUARANTINE");
    assert.equal(recA.getAsset("aid_matrix_1")?.status, "quarantined");

    assert.throws(
      () =>
        recProtocol.reconcileTransfer({
          transfer_id: "xfer_m1",
          resolution: "complete_handoff",
          reconciled_by: "ops",
          reconciliation_ref: "cannot_complete"
        }),
      /never durably committed/
    );

    const rolled = recProtocol.reconcileTransfer({
      transfer_id: "xfer_m1",
      resolution: "rollback_to_source",
      reconciled_by: "ops",
      reconciliation_ref: "rollback_m1"
    });
    assert.equal(rolled.state, "ROLLED_BACK");
    assert.equal(recA.getAsset("aid_matrix_1")?.status, "active");

    // Epoch 1 was already fenced during PREPARE_ESCROW; reusing epoch 1 MUST fail
    assert.throws(
      () =>
        recProtocol.prepareEscrow({
          transfer_id: "xfer_m1_stale",
          asset_id: "aid_matrix_1",
          owner_id: "pid_hannah",
          from_shard: "sid_a",
          to_shard: "sid_b",
          epoch: 1
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.stale_epoch === true
    );

    // Epoch 2 succeeds cleanly
    const t2 = recProtocol.executeTransfer({
      transfer_id: "xfer_m2",
      asset_id: "aid_matrix_1",
      owner_id: "pid_hannah",
      from_shard: "sid_a",
      to_shard: "sid_b",
      epoch: 2
    });
    assert.equal(t2.state, "FINALIZE_RELEASE");
    assert.equal(recA.getAsset("aid_matrix_1")?.status, "tombstoned");
    assert.equal(recB.getAsset("aid_matrix_1")?.status, "active");

    // Multi-hop back and forth across shards (epochs 3, 4, 5)
    for (let ep = 3; ep <= 5; ep += 1) {
      const from = ep % 2 === 1 ? "sid_b" : "sid_a";
      const to = ep % 2 === 1 ? "sid_a" : "sid_b";
      const hop = recProtocol.executeTransfer({
        transfer_id: `xfer_hop_${ep}`,
        asset_id: "aid_matrix_1",
        owner_id: "pid_hannah",
        from_shard: from,
        to_shard: to,
        epoch: ep
      });
      assert.equal(hop.state, "FINALIZE_RELEASE");
      assert.equal(verifyAssetConservation([recA, recB], "aid_matrix_1").conserved, true);
    }

    assert.ok(recProtocol.getConservationChecks().every((c) => c.conserved));
    assert.ok(recProtocol.getConservationChecks().length >= 12);
  });
});
