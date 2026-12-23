// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { ConflictError, NotFoundError } from "../core/errors.js";
import { nowIso } from "../core/time.js";
import { EconomyLedger } from "./ledger.js";
import { AssetOwnershipRecord } from "./types.js";

export class InMemoryEconomyLedger implements EconomyLedger {
  private map = new Map<string, AssetOwnershipRecord>();

  seed(asset: AssetOwnershipRecord): void {
    if (this.map.has(asset.asset_id)) throw new ConflictError("Asset already exists.", { asset_id: asset.asset_id });
    this.map.set(asset.asset_id, structuredClone(asset));
  }

  /** Independent defensive-copy inventory for qualification and reconciliation. */
  snapshot(): AssetOwnershipRecord[] {
    return Array.from(this.map.values(), record => structuredClone(record));
  }

  async get(assetId: string): Promise<AssetOwnershipRecord | null> {
    const record = this.map.get(assetId);
    return record ? structuredClone(record) : null;
  }

  async mutate(
    assetId: string,
    changeId: string,
    fn: (cur: AssetOwnershipRecord) => AssetOwnershipRecord
  ): Promise<AssetOwnershipRecord> {
    const cur = this.map.get(assetId);
    if (!cur) throw new NotFoundError("Asset not found.", { asset_id: assetId });

    if (cur.audit.last_change_id === changeId) return structuredClone(cur); // idempotent

    const next = structuredClone(fn(structuredClone(cur)));
    if (next.asset_id !== assetId) throw new ConflictError("Asset ID is immutable.");
    next.lifecycle.updated_at = nowIso();
    next.audit.last_change_id = changeId;
    next.audit.last_changed_at = nowIso();

    // increment version defensively
    const currentVersion = cur.integrity.version ?? 0;
    next.integrity.version = currentVersion + 1;

    this.map.set(assetId, structuredClone(next));
    return structuredClone(next);
  }
}
