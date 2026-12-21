// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { ConflictError, SecurityError } from "../core/errors.js";
import { newId } from "../core/ids.js";
import { nowIso } from "../core/time.js";
import { EconomyLedger } from "./ledger.js";
import { AssetOwnershipRecord, EscrowRecord } from "./types.js";

export class EscrowService {
  private escrows = new Map<string, EscrowRecord>();
  private assetToEscrow = new Map<string, string>();
  // Remember the actual hold identities, not only asset IDs: a later
  // operation can acquire the same asset after a partial release.
  private transitionToHolds = new Map<string, { ownerId: string; assetIds: string[]; escrowIds: string[] }>();

  // Quarantine an unobservable write or failed compensation for the reference
  // process lifetime. Clearing it requires external authoritative reconciliation.
  private unresolvedLocks = new Map<string, string[]>();

  constructor(private ledger: EconomyLedger) {}

  private reconciliationError(message: string, assetId?: string): ConflictError {
    return new ConflictError(message, { reconciliation_required: true, ...(assetId ? { asset_id: assetId } : {}) });
  }

  /**
   * Acknowledgement loss is not equivalent to a failed write. Validate an
   * observed exact marker, owner and state before treating it as applied.
   * This relies on the synchronous reference ledger contract; an arbitrary
   * remote ledger with deferred writes needs a durable receipt protocol.
   */
  private async mutateState(
    assetId: string, ownerId: string, changeId: string,
    from: "active" | "escrow", to: "active" | "escrow", reason?: string
  ): Promise<void> {
    const before = await this.ledger.get(assetId);
    if (!before) throw new SecurityError("Escrow asset unavailable.", { asset_id: assetId });
    if (before.owner.owner_id !== ownerId) throw new SecurityError("Escrow owner changed.", { asset_id: assetId });
    const applied = (value: AssetOwnershipRecord | null): boolean =>
      value !== null && value.asset_id === assetId && value.owner.owner_id === ownerId &&
      value.state.status === to && value.audit.last_change_id === changeId &&
      (reason === undefined || value.state.state_reason === reason);
    if (applied(before)) return;
    if (before.state.status !== from || before.audit.last_change_id === changeId) {
      throw new ConflictError(`Asset must be ${from} for escrow mutation.`, { asset_id: assetId, status: before.state.status });
    }
    try {
      const result = await this.ledger.mutate(assetId, changeId, cur => {
        if (cur.owner.owner_id !== ownerId) throw new SecurityError("Escrow owner changed.", { asset_id: assetId });
        if (cur.state.status !== from) throw new ConflictError(`Asset must be ${from} for escrow mutation.`, { asset_id: assetId, status: cur.state.status });
        return { ...cur, state: { ...cur.state, status: to, ...(reason === undefined ? {} : { state_reason: reason }) } };
      });
      if (!applied(result)) throw this.reconciliationError("Ledger response does not establish escrow mutation; reconciliation required.", assetId);
    } catch (error) {
      let observed: AssetOwnershipRecord | null;
      try { observed = await this.ledger.get(assetId); }
      catch { throw this.reconciliationError("Escrow write acknowledgement unobservable; reconciliation required.", assetId); }
      if (applied(observed)) return;
      // For the synchronous reference ledger only, an unchanged prestate
      // establishes that the mutation did not take effect.
      if (observed && observed.asset_id === before.asset_id &&
          observed.owner.owner_id === before.owner.owner_id && observed.state.status === before.state.status &&
          observed.audit.last_change_id === before.audit.last_change_id &&
          observed.integrity.version === before.integrity.version) throw error;
      throw this.reconciliationError("Escrow write outcome ambiguous; reconciliation required.", assetId);
    }
  }

  async lock(ownerId: string, assetIds: string[], changeId: string): Promise<EscrowRecord[]> {
    if (!ownerId) throw new SecurityError("Owner id required for escrow lock.");
    if (!changeId) throw new ConflictError("changeId required for escrow lock.");

    assetIds = [...assetIds];
    if (this.unresolvedLocks.has(changeId) || [...this.unresolvedLocks.values()].some(ids => ids.some(id => assetIds.includes(id)))) {
      throw this.reconciliationError("Unresolved escrow lock requires reconciliation.");
    }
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
        return structuredClone(record);
      });
    }

    const held: EscrowRecord[] = [];
    try {
      for (const assetId of assetIds) {
        held.push(await this.holdAsset(assetId, ownerId, changeId));
      }
      this.transitionToHolds.set(changeId, { ownerId, assetIds: [...assetIds], escrowIds: held.map(record => record.escrow_id) });
      return structuredClone(held);
    } catch (err) {
      const compensation = await Promise.allSettled(
        held.map((escrow) => this.rollbackAsset(escrow.asset_id, changeId, "escrow lock failed"))
      );
      if ((err instanceof ConflictError && err.details?.reconciliation_required === true) ||
          compensation.some(result => result.status === "rejected")) {
        this.unresolvedLocks.set(changeId, [...assetIds]);
        throw this.reconciliationError("Escrow hold or compensation unresolved; reconciliation required.");
      }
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
    return structuredClone(released);
  }

  async holdAsset(assetId: string, ownerId: string, changeId: string): Promise<EscrowRecord> {
    // prevent double escrow
    if (this.assetToEscrow.has(assetId)) {
      throw new ConflictError("Asset already escrowed.", { asset_id: assetId, escrow_id: this.assetToEscrow.get(assetId) });
    }

    await this.mutateState(assetId, ownerId, changeId, "active", "escrow");

    const escrow: EscrowRecord = {
      escrow_id: newId("tx", 16),
      asset_id: assetId,
      owner_id: ownerId,
      created_at: nowIso(),
      status: "held"
    };

    this.escrows.set(escrow.escrow_id, escrow);
    this.assetToEscrow.set(assetId, escrow.escrow_id);
    return structuredClone(escrow);
  }

  async releaseAsset(assetId: string, changeId: string): Promise<EscrowRecord> {
    const escrowId = this.assetToEscrow.get(assetId);
    if (!escrowId) throw new ConflictError("Asset not escrowed.", { asset_id: assetId });

    const escrow = this.escrows.get(escrowId)!;
    if (escrow.status !== "held") return structuredClone(escrow);

    await this.mutateState(assetId, escrow.owner_id, `${changeId}:release`, "escrow", "active");

    const next: EscrowRecord = { ...escrow, status: "released", released_at: nowIso() };
    this.escrows.set(escrowId, next);
    this.assetToEscrow.delete(assetId);
    return structuredClone(next);
  }

  async rollbackAsset(assetId: string, changeId: string, reason: string): Promise<EscrowRecord> {
    const escrowId = this.assetToEscrow.get(assetId);
    if (!escrowId) throw new ConflictError("Asset not escrowed.", { asset_id: assetId });

    const escrow = this.escrows.get(escrowId)!;
    if (escrow.status !== "held") return structuredClone(escrow);

    await this.mutateState(assetId, escrow.owner_id, `${changeId}:rollback`, "escrow", "active", reason);

    const next: EscrowRecord = { ...escrow, status: "rolled_back", released_at: nowIso() };
    this.escrows.set(escrowId, next);
    this.assetToEscrow.delete(assetId);
    return structuredClone(next);
  }
}
