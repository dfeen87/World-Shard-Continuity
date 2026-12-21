// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.
import { ConflictError } from "../errors.js";
import type { ShardTransition } from "./types.js";

const fields = ["change_id_prepare", "change_id_commit", "change_id_confirm", "change_id_rollback"] as const;

/** A stored mutation identifier may not identify two operations. */
export function transitionChangeIds(record: ShardTransition): string[] {
  if (!record.change_id_prepare) throw new ConflictError("Prepare change ID is required.");
  const ids = fields.map(field => record[field]).filter((id): id is string => Boolean(id));
  if (new Set(ids).size !== ids.length) throw new ConflictError("Change ID cannot identify multiple operations.");
  return ids;
}

/** Lower-level updates may not change the admitted intent or discard receipts. */
export function assertRetainedIntent(before: ShardTransition, after: ShardTransition): void {
  if (before.transition_id !== after.transition_id ||
      before.identity_id !== after.identity_id ||
      before.from_shard !== after.from_shard ||
      before.to_shard !== after.to_shard ||
      before.created_at !== after.created_at ||
      before.protected_assets.length !== after.protected_assets.length ||
      before.protected_assets.some((asset, index) => after.protected_assets[index] !== asset)) {
    throw new ConflictError("Recorded transition intent is immutable.");
  }
  for (const field of fields) {
    if (before[field] !== undefined && before[field] !== after[field]) {
      throw new ConflictError("Recorded change ID is immutable.", { field });
    }
  }
  if (before.change_id_rollback !== undefined && after.failure_reason !== before.failure_reason) {
    throw new ConflictError("Recorded rollback reason is immutable.");
  }
}
