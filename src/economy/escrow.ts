// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { ConflictError, SecurityError } from "../core/errors.js";
import { newId } from "../core/ids.js";
import { nowIso } from "../core/time.js";
import { EconomyLedger } from "./ledger.js";
import { EscrowRecord } from "./types.js";

export class EscrowService {
  private escrows = new Map<string, EscrowRecord>();
  private assetToEscrow = new Map<string, string>();
  // Remember the actual hold identities, not only asset IDs: a later
  // operation can acquire the same asset after a partial release.
  private transitionToHolds = new Map<string, { ownerId: string; assetIds: string[]; escrowIds: string[] }>();

  constructor(private ledger: EconomyLedger) {}

  async lock(ownerId: string, assetIds: string[], changeId: string): Promise<EscrowRecord[]> {
    if (!ownerId) throw new SecurityError("Owner id required for escrow lock.");
    if (!changeId) throw new ConflictError("changeId required for escrow lock.");

    if (new Set(assetIds).size !== assetIds.length) {
      throw new ConflictError("Duplicate asset IDs in escrow request.");
    }
    const existing = this.transitionToHolds.get(changeId);
    if (existing) {
      const same = existing.ownerId === ownerId &&
        existing.assetIds.length === assetIds.length &&
        existing.assetIds.every(id => assetIds.includes(id));
      if (!same) throw new ConflictError("Escrow lock already recorded with different intent.", { change_id: changeId });
      return existing.escrowIds.map(id => {
        const record = this.escrows.get(id);
        if (!record) throw new ConflictError("Escrow record missing during replay.", { escrow_id: id });
        return record;
      });
    }

    const held: EscrowRecord[] = [];
    try {
      for (const assetId of assetIds) {
        held.push(await this.holdAsset(assetId, ownerId, changeId));
      }
      this.transitionToHolds.set(changeId, { ownerId, assetIds: [...assetIds], escrowIds: held.map(record => record.escrow_id) });
      return held;
    } catch (err) {
      await Promise.allSettled(
        held.map((escrow) => this.rollbackAsset(escrow.asset_id, changeId, "escrow lock failed"))
      );
      throw err;
    }
  }

  async release(ownerId: string, changeId: string, expectedAssets?: readonly string[]): Promise<EscrowRecord[]> {
    if (!ownerId) throw new SecurityError("Owner id required for escrow release.");
    if (!changeId) throw new ConflictError("changeId required for escrow release.");

    const intent = this.transitionToHolds.get(changeId);
    if (!intent) {
      if (expectedAssets?.length) throw new ConflictError("Expected escrow receipt unavailable; reconciliation required.");
      return [];
    }
    if (expectedAssets && (expectedAssets.length !== intent.assetIds.length ||
        new Set(expectedAssets).size !== expectedAssets.length ||
        !intent.assetIds.every(id => expectedAssets.includes(id)))) {
      throw new ConflictError("Escrow release asset intent does not match recorded holds.");
    }
    if (intent.ownerId !== ownerId) throw new SecurityError("Escrow owner does not match release intent.");
    const released: EscrowRecord[] = [];
    for (const id of intent.escrowIds) {
      const record = this.escrows.get(id);
      if (!record) throw new ConflictError("Escrow record missing during release.", { escrow_id: id });
      if (record.status !== "held") {
        released.push(record);
        continue;
      }
      if (this.assetToEscrow.get(record.asset_id) !== id) {
        throw new ConflictError("Escrow hold is no longer the recorded asset hold.", { escrow_id: id });
      }
      released.push(await this.releaseAsset(record.asset_id, changeId));
    }
    // Retain reference receipts for delayed and partial releases. They are
    // process-local; a durable receipt store and retention policy are future work.
    return released;
  }

  async holdAsset(assetId: string, ownerId: string, changeId: string): Promise<EscrowRecord> {
    // prevent double escrow
    if (this.assetToEscrow.has(assetId)) {
      throw new ConflictError("Asset already escrowed.", { asset_id: assetId, escrow_id: this.assetToEscrow.get(assetId) });
    }

    const asset = await this.ledger.get(assetId);
    if (!asset) throw new SecurityError("Cannot escrow non-existent asset.", { asset_id: assetId });
    if (asset.owner.owner_id !== ownerId) throw new SecurityError("Only the owner can escrow an asset.", { asset_id: assetId });

    await this.ledger.mutate(assetId, changeId, (cur) => {
      if (cur.state.status !== "active") {
        throw new ConflictError("Asset must be active to escrow.", { asset_id: assetId, status: cur.state.status });
      }
      return { ...cur, state: { ...cur.state, status: "escrow" } };
    });

    const escrow: EscrowRecord = {
      escrow_id: newId("tx", 16),
      asset_id: assetId,
      owner_id: ownerId,
      created_at: nowIso(),
      status: "held"
    };

    this.escrows.set(escrow.escrow_id, escrow);
    this.assetToEscrow.set(assetId, escrow.escrow_id);
    return escrow;
  }

  async releaseAsset(assetId: string, changeId: string): Promise<EscrowRecord> {
    const escrowId = this.assetToEscrow.get(assetId);
    if (!escrowId) throw new ConflictError("Asset not escrowed.", { asset_id: assetId });

    const escrow = this.escrows.get(escrowId)!;
    if (escrow.status !== "held") return escrow;

    await this.ledger.mutate(assetId, `${changeId}:release`, (cur) => {
      if (cur.state.status !== "escrow") return cur;
      return { ...cur, state: { ...cur.state, status: "active" } };
    });

    const next: EscrowRecord = { ...escrow, status: "released", released_at: nowIso() };
    this.escrows.set(escrowId, next);
    this.assetToEscrow.delete(assetId);
    return next;
  }

  async rollbackAsset(assetId: string, changeId: string, reason: string): Promise<EscrowRecord> {
    const escrowId = this.assetToEscrow.get(assetId);
    if (!escrowId) throw new ConflictError("Asset not escrowed.", { asset_id: assetId });

    const escrow = this.escrows.get(escrowId)!;
    if (escrow.status !== "held") return escrow;

    await this.ledger.mutate(assetId, `${changeId}:rollback`, (cur) => {
      // rollback to active; higher-level systems may apply additional repairs
      return { ...cur, state: { ...cur.state, status: "active", state_reason: reason } };
    });

    const next: EscrowRecord = { ...escrow, status: "rolled_back", released_at: nowIso() };
    this.escrows.set(escrowId, next);
    this.assetToEscrow.delete(assetId);
    return next;
  }
}
