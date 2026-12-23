// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConflictError, SecurityError } from "../../src/core/errors.js";
import { CollectibleCardDomain } from "../../src/domains/collectible_cards/card_domain.js";
import type { CardDefinition } from "../../src/domains/collectible_cards/types.js";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "wsc-cards-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

const SAMPLE_DEFS: CardDefinition[] = [
  { card_def_id: "cdef_phoenix_01", name: "Solar Phoenix", set_id: "set_alpha", rarity: "mythic", catalog_version: "1.0.0" },
  { card_def_id: "cdef_golem_02", name: "Basalt Golem", set_id: "set_alpha", rarity: "rare", catalog_version: "1.0.0" },
  { card_def_id: "cdef_wisp_03", name: "Aether Wisp", set_id: "set_alpha", rarity: "common", catalog_version: "1.0.0" },
  { card_def_id: "cdef_sentinel_04", name: "Shard Sentinel", set_id: "set_alpha", rarity: "uncommon", catalog_version: "1.0.0" }
];

function setupDomain(walDir?: string): CollectibleCardDomain {
  const domain = CollectibleCardDomain.create({
    ...(walDir ? { walDir } : {}),
    shardIds: ["sid_alpha", "sid_beta", "sid_gamma"]
  });
  for (const def of SAMPLE_DEFS) {
    domain.registerDefinition(def);
  }
  return domain;
}

test("Track C (CC-01/CC-04): card ownership ledger separates definition vs copy IDs and protects derived projections", () => {
  const domain = setupDomain();

  const c1 = domain.mintCardCopy({
    operation_id: "op_mint_1",
    card_instance_id: "aid_card_copy_000000001",
    card_def_id: "cdef_phoenix_01",
    owner_id: "pid_alice_00000001",
    shard_id: "sid_alpha",
    recorded_at: "2026-12-23T00:00:00.000Z"
  });
  const c2 = domain.mintCardCopy({
    operation_id: "op_mint_2",
    card_instance_id: "aid_card_copy_000000002",
    card_def_id: "cdef_phoenix_01",
    owner_id: "pid_alice_00000001",
    shard_id: "sid_alpha",
    recorded_at: "2026-12-23T00:00:01.000Z"
  });

  assert.notEqual(c1.card_instance_id, c2.card_instance_id);
  assert.equal(c1.card_def_id, c2.card_def_id);

  // Derived projection shows 2 legitimate copies of cdef_phoenix_01
  const proj = domain.getPlayerCollection("pid_alice_00000001");
  assert.equal(proj.total_active_cards, 2);
  assert.equal(proj.counts_by_definition["cdef_phoenix_01"], 2);

  // Mutating returned projection copy cannot mutate authoritative ledger
  proj.cards[0]!.owner_id = "pid_attacker_999999";
  assert.equal(domain.getCard("aid_card_copy_000000001")?.owner_id, "pid_alice_00000001");

  const supply = domain.verifyTotalSupplyConservation();
  assert.equal(supply.conserved, true);
  assert.equal(supply.total_minted, 2);
  assert.equal(supply.active_count, 2);
});

test("Track C (CC-02): deterministic pack opening uses caller seed with zero hidden randomness and survives replay storms", async () => {
  const d1 = setupDomain();
  const d2 = setupDomain();
  const pool = SAMPLE_DEFS.map((d) => d.card_def_id);

  d1.grantPack({
    pack_id: "pack_001",
    owner_id: "pid_alice_00000001",
    shard_id: "sid_alpha",
    card_count: 5,
    candidate_def_ids: pool
  });
  d2.grantPack({
    pack_id: "pack_001",
    owner_id: "pid_alice_00000001",
    shard_id: "sid_alpha",
    card_count: 5,
    candidate_def_ids: pool
  });

  // 25 concurrent replay storm on d1 with identical operation_id & seed
  const storm = await Promise.all(
    Array.from({ length: 25 }, () =>
      d1.openPack({
        operation_id: "op_pack_open_001",
        pack_id: "pack_001",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        seed: "deterministic-seed-42",
        opened_at: "2026-12-23T01:00:00.000Z"
      })
    )
  );

  const nonReplayed = storm.filter((r) => !r.replayed);
  const replayed = storm.filter((r) => r.replayed);
  assert.equal(nonReplayed.length, 1);
  assert.equal(replayed.length, 24);
  assert.equal(d1.verifyTotalSupplyConservation().total_minted, 5);

  // Independent instance d2 with same seed MUST produce identical cards & IDs
  const r2 = await d2.openPack({
    operation_id: "op_pack_open_001",
    pack_id: "pack_001",
    owner_id: "pid_alice_00000001",
    shard_id: "sid_alpha",
    seed: "deterministic-seed-42",
    opened_at: "2026-12-23T01:00:00.000Z"
  });
  assert.deepEqual(
    storm[0]!.granted_cards.map((c) => [c.card_instance_id, c.card_def_id]),
    r2.granted_cards.map((c) => [c.card_instance_id, c.card_def_id])
  );

  // Conflicting seed with same operation_id MUST reject
  await assert.rejects(
    () =>
      d1.openPack({
        operation_id: "op_pack_open_001",
        pack_id: "pack_001",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        seed: "different-seed-99"
      }),
    ConflictError
  );

  // Re-opening consumed pack with new operation_id MUST reject
  await assert.rejects(
    () =>
      d1.openPack({
        operation_id: "op_pack_open_002",
        pack_id: "pack_001",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        seed: "deterministic-seed-42"
      }),
    /not active/
  );
  assert.equal(d1.verifyTotalSupplyConservation().conserved, true);
});

test("Track C (CC-03): atomic trade rejects replay storms and concurrent trade contention with zero card duplication", async () => {
  await withTempDir(async (dir) => {
    const domain = setupDomain(dir);

    domain.mintCardCopy({
      operation_id: "m_a1",
      card_instance_id: "aid_card_alice_00000001",
      card_def_id: "cdef_phoenix_01",
      owner_id: "pid_alice_00000001",
      shard_id: "sid_alpha"
    });
    domain.mintCardCopy({
      operation_id: "m_b1",
      card_instance_id: "aid_card_bob_0000000002",
      card_def_id: "cdef_golem_02",
      owner_id: "pid_bob_0000000002",
      shard_id: "sid_alpha"
    });
    domain.mintCardCopy({
      operation_id: "m_c1",
      card_instance_id: "aid_card_carol_00000003",
      card_def_id: "cdef_wisp_03",
      owner_id: "pid_carol_00000003",
      shard_id: "sid_alpha"
    });
    domain.mintCardCopy({
      operation_id: "m_nt",
      card_instance_id: "aid_card_locked_0000004",
      card_def_id: "cdef_sentinel_04",
      owner_id: "pid_alice_00000001",
      shard_id: "sid_alpha",
      transferable: false
    });

    // Reject unauthorized or non-transferable trades without mutating state
    await assert.rejects(
      () =>
        domain.executeTrade({
          operation_id: "op_unauth_trade",
          shard_id: "sid_alpha",
          party_a: { player_id: "pid_alice_00000001", offered_card_ids: ["aid_card_alice_00000001"], authorized: true },
          party_b: { player_id: "pid_bob_0000000002", offered_card_ids: ["aid_card_bob_0000000002"], authorized: false }
        }),
      SecurityError
    );
    await assert.rejects(
      () =>
        domain.executeTrade({
          operation_id: "op_nontransfer_trade",
          shard_id: "sid_alpha",
          party_a: { player_id: "pid_alice_00000001", offered_card_ids: ["aid_card_locked_0000004"], authorized: true },
          party_b: { player_id: "pid_bob_0000000002", offered_card_ids: ["aid_card_bob_0000000002"], authorized: true }
        }),
      /non-transferable/
    );

    // Concurrent contention + replay storm:
    // 10 identical calls for Trade 1 (Alice's card <-> Bob's card)
    // + 5 contending calls for Trade 2 (Alice's same card <-> Carol's card)
    const trade1Calls = Array.from({ length: 10 }, () =>
      domain.executeTrade({
        operation_id: "op_trade_ab_001",
        shard_id: "sid_alpha",
        party_a: {
          player_id: "pid_alice_00000001",
          offered_card_ids: ["aid_card_alice_00000001"],
          authorized: true
        },
        party_b: {
          player_id: "pid_bob_0000000002",
          offered_card_ids: ["aid_card_bob_0000000002"],
          authorized: true
        }
      })
    );
    const trade2Calls = Array.from({ length: 5 }, (_, idx) =>
      domain.executeTrade({
        operation_id: `op_trade_ac_contend_${idx}`,
        shard_id: "sid_alpha",
        party_a: {
          player_id: "pid_alice_00000001",
          offered_card_ids: ["aid_card_alice_00000001"],
          authorized: true
        },
        party_b: {
          player_id: "pid_carol_00000003",
          offered_card_ids: ["aid_card_carol_00000003"],
          authorized: true
        }
      })
    );

    const settled1 = await Promise.allSettled(trade1Calls);
    const settled2 = await Promise.allSettled(trade2Calls);

    assert.ok(settled1.every((r) => r.status === "fulfilled"));
    const t1Receipts = settled1.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof domain.executeTrade>>>).value);
    assert.equal(t1Receipts.filter((r) => !r.replayed).length, 1);
    assert.equal(t1Receipts.filter((r) => r.replayed).length, 9);

    assert.ok(settled2.every((r) => r.status === "rejected"), "All contending trades for spent card MUST reject");

    // Verify exact ownership, preserved copy IDs, and conserved total supply
    assert.equal(domain.getCard("aid_card_alice_00000001")?.owner_id, "pid_bob_0000000002");
    assert.equal(domain.getCard("aid_card_bob_0000000002")?.owner_id, "pid_alice_00000001");
    assert.equal(domain.getCard("aid_card_carol_00000003")?.owner_id, "pid_carol_00000003");
    assert.equal(domain.getCard("aid_card_alice_00000001")?.provenance.length, 2);

    const supply = domain.verifyTotalSupplyConservation();
    assert.equal(supply.conserved, true);
    assert.equal(supply.total_minted, 4);
    assert.equal(supply.active_count, 4);
  });
});

test("Track C: lost-ack trades remain quarantined across restart until explicitly reconciled", async () => {
  await withTempDir(async (dir) => {
    const faultCases = [
      { stage: "after_prepare" as const, resolution: "rollback_verified" as const, expectedOwnerA: "pid_alice_00000001", expectedOwnerB: "pid_bob_0000000002" },
      { stage: "lost_ack_confirm" as const, resolution: "commit_verified" as const, expectedOwnerA: "pid_bob_0000000002", expectedOwnerB: "pid_alice_00000001" }
    ];

    for (const fc of faultCases) {
      const caseDir = join(dir, fc.stage);
      {
        const domain = setupDomain(caseDir);
        domain.mintCardCopy({
          operation_id: "m_a",
          card_instance_id: "aid_card_q_00000000001",
          card_def_id: "cdef_phoenix_01",
          owner_id: "pid_alice_00000001",
          shard_id: "sid_alpha"
        });
        domain.mintCardCopy({
          operation_id: "m_b",
          card_instance_id: "aid_card_q_00000000002",
          card_def_id: "cdef_golem_02",
          owner_id: "pid_bob_0000000002",
          shard_id: "sid_alpha"
        });

        await assert.rejects(
          () =>
            domain.executeTrade({
              operation_id: `op_trade_${fc.stage}`,
              shard_id: "sid_alpha",
              party_a: {
                player_id: "pid_alice_00000001",
                offered_card_ids: ["aid_card_q_00000000001"],
                authorized: true
              },
              party_b: {
                player_id: "pid_bob_0000000002",
                offered_card_ids: ["aid_card_q_00000000002"],
                authorized: true
              },
              fault_stage: fc.stage
            }),
          (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
        );
      }

      // Restart from disk WALs
      const restarted = setupDomain(caseDir);
      assert.equal(restarted.getCard("aid_card_q_00000000001")?.lock_state, "quarantined");
      assert.equal(restarted.getCard("aid_card_q_00000000002")?.lock_state, "quarantined");
      assert.equal((await restarted.getLedger().get("aid_card_q_00000000001"))?.state.status, "locked");
      assert.equal(restarted.getShardNode("sid_alpha").getAsset("aid_card_q_00000000001")?.status, "quarantined");

      const midSupply = restarted.verifyTotalSupplyConservation();
      assert.equal(midSupply.conserved, true);
      assert.equal(midSupply.active_count, 0);
      assert.equal(midSupply.quarantined_count, 2);

      // Re-trading or transferring quarantined card across restart MUST fail closed
      await assert.rejects(
        () =>
          restarted.transferCardCrossShard({
            transfer_id: "op_bypass_quar",
            card_instance_id: "aid_card_q_00000000001",
            owner_id: "pid_alice_00000001",
            from_shard: "sid_alpha",
            to_shard: "sid_beta"
          }),
        (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
      );

      // Reconcile explicitly
      const reconciled = await restarted.reconcileTrade({
        operation_id: `op_trade_${fc.stage}`,
        resolution: fc.resolution,
        reconciled_by: "ops_card_admin",
        reconciliation_ref: `rec_${fc.stage}`
      });
      assert.equal(
        reconciled.status,
        fc.resolution === "commit_verified" ? "confirmed" : "rolled_back"
      );

      // Restart again to verify durable unlocked ownership
      const boot3 = setupDomain(caseDir);
      assert.equal(boot3.getCard("aid_card_q_00000000001")?.lock_state, "active");
      assert.equal(boot3.getCard("aid_card_q_00000000001")?.owner_id, fc.expectedOwnerA);
      assert.equal(boot3.getCard("aid_card_q_00000000002")?.owner_id, fc.expectedOwnerB);
      assert.equal(boot3.verifyTotalSupplyConservation().conserved, true);
      assert.equal(boot3.verifyTotalSupplyConservation().active_count, 2);
    }
  });
});

test("Track C: cross-shard card transfers exercise Track B and conserve exact total card supply under faults and restarts", async () => {
  await withTempDir(async (dir) => {
    const domain = setupDomain(dir);

    domain.mintCardCopy({
      operation_id: "m_x1",
      card_instance_id: "aid_card_travel_0000001",
      card_def_id: "cdef_phoenix_01",
      owner_id: "pid_alice_00000001",
      shard_id: "sid_alpha"
    });
    domain.mintCardCopy({
      operation_id: "m_x2",
      card_instance_id: "aid_card_anchor_0000002",
      card_def_id: "cdef_wisp_03",
      owner_id: "pid_alice_00000001",
      shard_id: "sid_alpha"
    });

    // Multi-shard hop: alpha -> beta -> gamma -> alpha
    const h1 = await domain.transferCardCrossShard({
      transfer_id: "xfer_card_1",
      card_instance_id: "aid_card_travel_0000001",
      owner_id: "pid_alice_00000001",
      from_shard: "sid_alpha",
      to_shard: "sid_beta"
    });
    assert.equal(h1.handoff.state, "FINALIZE_RELEASE");
    assert.equal(domain.getCard("aid_card_travel_0000001")?.shard_id, "sid_beta");
    assert.equal(domain.verifyTotalSupplyConservation().conserved, true);

    // Exact replay returns recorded receipt without moving or duplicating
    const h1Replay = await domain.transferCardCrossShard({
      transfer_id: "xfer_card_1",
      card_instance_id: "aid_card_travel_0000001",
      owner_id: "pid_alice_00000001",
      from_shard: "sid_alpha",
      to_shard: "sid_beta"
    });
    assert.equal(h1Replay.replayed, true);
    assert.equal(domain.verifyTotalSupplyConservation().conserved, true);

    const h2 = await domain.transferCardCrossShard({
      transfer_id: "xfer_card_2",
      card_instance_id: "aid_card_travel_0000001",
      owner_id: "pid_alice_00000001",
      from_shard: "sid_beta",
      to_shard: "sid_gamma"
    });
    assert.equal(h2.handoff.state, "FINALIZE_RELEASE");
    assert.equal(domain.getCard("aid_card_travel_0000001")?.shard_id, "sid_gamma");
    assert.equal(domain.verifyTotalSupplyConservation().conserved, true);

    // Lost ack during HANDOFF_COMMIT on gamma -> alpha freezes card across restart
    const h3Quar = await domain.transferCardCrossShard({
      transfer_id: "xfer_card_3_lost_ack",
      card_instance_id: "aid_card_travel_0000001",
      owner_id: "pid_alice_00000001",
      from_shard: "sid_gamma",
      to_shard: "sid_alpha",
      faults: { lostAckHandoffCommit: true }
    });
    assert.equal(h3Quar.handoff.state, "QUARANTINE");
    assert.equal(domain.verifyTotalSupplyConservation().conserved, true);
    assert.equal(domain.verifyTotalSupplyConservation().active_count, 1); // anchor only
    assert.equal(domain.verifyTotalSupplyConservation().quarantined_count, 1);

    // Restart from disk WALs
    const restarted = setupDomain(dir);
    assert.equal(restarted.getCard("aid_card_travel_0000001")?.lock_state, "quarantined");
    assert.equal(restarted.verifyTotalSupplyConservation().conserved, true);
    assert.equal(restarted.verifyTotalSupplyConservation().total_minted, 2);

    // Reconcile forward to complete handoff onto sid_alpha
    const rec = await restarted.reconcileCrossShardTransfer({
      transfer_id: "xfer_card_3_lost_ack",
      resolution: "complete_handoff",
      reconciled_by: "ops_card_admin",
      reconciliation_ref: "rec_xfer_card_3"
    });
    assert.equal(rec.handoff.state, "FINALIZE_RELEASE");
    assert.equal(restarted.getCard("aid_card_travel_0000001")?.shard_id, "sid_alpha");
    assert.equal(restarted.getCard("aid_card_travel_0000001")?.lock_state, "active");

    const finalSupply = restarted.verifyTotalSupplyConservation();
    assert.equal(finalSupply.conserved, true);
    assert.equal(finalSupply.total_minted, 2);
    assert.equal(finalSupply.active_count, 2);
    assert.ok(restarted.getHandoffProtocol().getConservationChecks().every((c) => c.conserved));
  });
});

test("Track C: lost-ack pack opening quarantines across restart until reconciled, and distinct seeds produce deterministic outcomes", async () => {
  await withTempDir(async (dir) => {
    const pool = SAMPLE_DEFS.map((d) => d.card_def_id);

    {
      const domain = setupDomain(dir);
      domain.grantPack({
        pack_id: "pack_lost_001",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        card_count: 3,
        candidate_def_ids: pool
      });
      domain.grantPack({
        pack_id: "pack_seed_a",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        card_count: 4,
        candidate_def_ids: pool
      });
      domain.grantPack({
        pack_id: "pack_seed_b",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        card_count: 4,
        candidate_def_ids: pool
      });

      await assert.rejects(
        () =>
          domain.openPack({
            operation_id: "op_pack_lost",
            pack_id: "pack_lost_001",
            owner_id: "pid_alice_00000001",
            shard_id: "sid_alpha",
            seed: "seed-lost-ack",
            simulate_lost_ack: true
          }),
        (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
      );

      // Distinct seeds on other unaffected packs still operate deterministically
      const rA = await domain.openPack({
        operation_id: "op_seed_a",
        pack_id: "pack_seed_a",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        seed: "seed-alpha"
      });
      const rB = await domain.openPack({
        operation_id: "op_seed_b",
        pack_id: "pack_seed_b",
        owner_id: "pid_alice_00000001",
        shard_id: "sid_alpha",
        seed: "seed-beta"
      });
      assert.notDeepEqual(
        rA.granted_cards.map((c) => c.card_instance_id),
        rB.granted_cards.map((c) => c.card_instance_id)
      );
    }

    // Restart: pack_lost_001 stays quarantined across restart
    const restarted = setupDomain(dir);
    assert.equal(restarted.getPack("pack_lost_001")?.status, "quarantined");
    assert.equal(restarted.verifyTotalSupplyConservation().total_minted, 8);
    assert.equal(restarted.verifyTotalSupplyConservation().conserved, true);

    await assert.rejects(
      () =>
        restarted.openPack({
          operation_id: "op_pack_lost",
          pack_id: "pack_lost_001",
          owner_id: "pid_alice_00000001",
          shard_id: "sid_alpha",
          seed: "seed-lost-ack"
        }),
      (err: unknown) => err instanceof ConflictError && err.details?.quarantined === true
    );

    // Explicitly reconcile pack_lost_001 as rollback_verified -> pack becomes active, fresh op opens cleanly
    const restoredPack = await restarted.reconcilePackOpen({
      operation_id: "op_pack_lost",
      reconciled_by: "ops_admin",
      reconciliation_ref: "rec_pack_001",
      resolution: "rollback_verified"
    });
    assert.equal(restoredPack.status, "active");

    const opened = await restarted.openPack({
      operation_id: "op_pack_recovered_002",
      pack_id: "pack_lost_001",
      owner_id: "pid_alice_00000001",
      shard_id: "sid_alpha",
      seed: "seed-lost-ack"
    });
    assert.equal(opened.granted_cards.length, 3);
    assert.equal(restarted.verifyTotalSupplyConservation().total_minted, 11);
    assert.equal(restarted.verifyTotalSupplyConservation().conserved, true);
  });
});

// Record actual durable prefixes at a chosen write boundary, then restore them
// after fault unwinding. This models a process crash, not merely a caught exception.
function prefixSnapshot(dir: string): Map<string, number> {
  return new Map(readdirSync(dir).filter(name => name.endsWith(".jsonl"))
    .map(name => [name, statSync(join(dir, name)).size]));
}
function restorePrefix(dir: string, snap: Map<string, number>): void {
  for (const name of readdirSync(dir).filter(n => n.endsWith(".jsonl"))) {
    if (snap.has(name)) truncateSync(join(dir, name), snap.get(name)!);
    else rmSync(join(dir, name));
  }
}

test("Track C: each persisted pack prefix remains withheld after restart", async () => {
  for (const namespace of ["cc_pack", "cc_minted_ids", "cc_card", "cc_pack_receipt"]) {
    await withTempDir(async dir => {
      const d = setupDomain(dir);
      const input = { operation_id: "op_cut_pack", pack_id: "pack_crash", owner_id: "alice",
        shard_id: "sid_alpha", seed: "cut" };
      d.grantPack({ ...input, card_count: 3, candidate_def_ids: [SAMPLE_DEFS[0]!.card_def_id] });
      let snapshot: Map<string, number> | undefined;
      d.getWal()!.setFaultHooks({ afterFsyncBeforeAck: envelope => {
        if (!snapshot && envelope.payload.kind === "checkpoint" &&
            envelope.payload.checkpoint.namespace === namespace) {
          snapshot = prefixSnapshot(dir);
          throw new Error("simulated process interruption");
        }
      } });
      await assert.rejects(d.openPack(input));
      assert.ok(snapshot, namespace);
      restorePrefix(dir, snapshot);
      const restarted = setupDomain(dir);
      assert.equal(restarted.getPack(input.pack_id)?.status, "quarantined", namespace);
      assert.equal(restarted.getPlayerCollection("alice").total_active_cards, 0, namespace);
      assert.ok(restarted.getShardNode("sid_alpha").listAssets().every(asset => asset.status !== "active"));
      await assert.rejects(restarted.reconcilePackOpen({ operation_id: input.operation_id, resolution: "rollback_verified",
        reconciled_by: "operator", reconciliation_ref: "insufficient" }), ConflictError);
      await assert.rejects(restarted.openPack({ ...input, operation_id: "different" }), ConflictError);
    });
  }
});

test("Track C: restart after first persisted trade ownership change can restore either verified resolution", async () => {
  for (const resolution of ["commit_verified", "rollback_verified"] as const) {
    await withTempDir(async dir => {
      const d = setupDomain(dir);
      for (const [id, owner] of [["card_a", "alice"], ["card_b", "bob"]] as const) {
        d.mintCardCopy({ operation_id: "mint_" + id, card_instance_id: id, owner_id: owner,
          shard_id: "sid_alpha", card_def_id: SAMPLE_DEFS[0]!.card_def_id });
      }
      let snapshot: Map<string, number> | undefined;
      d.getWal()!.setFaultHooks({ afterFsyncBeforeAck: envelope => {
        if (!snapshot && envelope.payload.kind === "checkpoint" &&
            envelope.payload.checkpoint.namespace === "cc_card" &&
            envelope.payload.checkpoint.data.owner_id === "bob" &&
            envelope.payload.checkpoint.record_id === "card_a") {
          snapshot = prefixSnapshot(dir);
          throw new Error("simulated process interruption");
        }
      } });
      await assert.rejects(d.executeTrade({ operation_id: "trade_partial", shard_id: "sid_alpha",
        party_a: { player_id: "alice", offered_card_ids: ["card_a"], authorized: true },
        party_b: { player_id: "bob", offered_card_ids: ["card_b"], authorized: true } }));
      assert.ok(snapshot);
      restorePrefix(dir, snapshot);
      const restarted = setupDomain(dir);
      assert.equal(restarted.getPlayerCollection("alice").total_active_cards, 0);
      assert.equal(restarted.getPlayerCollection("bob").total_active_cards, 0);
      await restarted.reconcileTrade({ operation_id: "trade_partial", resolution,
        reconciled_by: "operator", reconciliation_ref: "verified_fixture" });
      const recovered = setupDomain(dir);
      assert.equal(recovered.getCard("card_a")?.owner_id, resolution === "commit_verified" ? "bob" : "alice");
      assert.equal(recovered.getCard("card_b")?.owner_id, resolution === "commit_verified" ? "alice" : "bob");
      assert.equal(recovered.verifyTotalSupplyConservation().conserved, true);
    });
  }
});

test("Track C: independent inventory oracle rejects orphan custody and mismatched owner", async () => {
  const d = setupDomain();
  const card = d.mintCardCopy({ operation_id: "mint_a", card_instance_id: "card_a", owner_id: "alice",
    shard_id: "sid_alpha", card_def_id: SAMPLE_DEFS[0]!.card_def_id });
  assert.equal(d.verifyTotalSupplyConservation().conserved, true);
  d.getShardNode("sid_alpha").updateActiveOwner(card.card_instance_id, "alice", "bob");
  assert.equal(d.verifyTotalSupplyConservation().conserved, false);
  d.getShardNode("sid_alpha").updateActiveOwner(card.card_instance_id, "bob", "alice");
  assert.equal(d.verifyTotalSupplyConservation().conserved, true);
  d.getShardNode("sid_beta").seedAsset({ asset_id: "orphan", owner_id: "alice", epoch: 0 });
  assert.equal(d.verifyTotalSupplyConservation().conserved, false);
});
