// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { randomUUID } from "node:crypto";
import { ConflictError, NotFoundError } from "../core/errors.js";
import type { TransitionStore } from "../core/transition/transition_store.js";
import type { ShardTransition } from "../core/transition/types.js";
import { assertRetainedIntent, transitionChangeIds } from "../core/transition/store_integrity.js";
import { WalDurabilityLog, type WalRecoveryResult } from "./wal_durability.js";

/**
 * Restart-durable TransitionStore backed by Track A's hash-chained WAL adapter.
 *
 * Guarantees:
 * - Every put/update is durably appended and fsynced to the WAL before returning.
 * - Startup replays the WAL deterministically via `recoverFromLog`.
 * - Any asset or transition quarantined in the WAL remains fail-closed across restarts.
 */
export class WalTransitionStore implements TransitionStore {
  private constructor(private readonly wal: WalDurabilityLog) {}

  static open(
    logPath: string,
    options?: { fsync?: boolean; quarantineInFlightOnRestart?: boolean }
  ): WalTransitionStore {
    const wal = WalDurabilityLog.open(logPath, options);
    return new WalTransitionStore(wal);
  }

  static fromWal(wal: WalDurabilityLog): WalTransitionStore {
    return new WalTransitionStore(wal);
  }

  getWal(): WalDurabilityLog {
    return this.wal;
  }

  getRecoveryReport(): WalRecoveryResult {
    return this.wal.getRecoveryReport();
  }

  async get(id: string): Promise<ShardTransition | null> {
    const record = this.wal.getTransitionMap().get(id);
    return record ? structuredClone(record) : null;
  }

  async put(t: ShardTransition): Promise<void> {
    const transitions = this.wal.getTransitionMap();
    if (transitions.has(t.transition_id)) {
      throw new ConflictError("Transition exists.", { transition_id: t.transition_id });
    }
    this.assertQuarantineClear(t.transition_id, t.protected_assets);
    this.assertChangeIds(t);
    this.wal.appendTransitionPut(t);
  }

  async update(
    id: string,
    fn: (cur: ShardTransition) => ShardTransition
  ): Promise<ShardTransition> {
    const transitions = this.wal.getTransitionMap();
    const cur = transitions.get(id);
    if (!cur) {
      throw new NotFoundError("Transition not found.", { transition_id: id });
    }
    this.assertQuarantineClear(id, cur.protected_assets);

    const next = fn(structuredClone(cur));
    assertRetainedIntent(cur, next);
    this.assertChangeIds(next);
    this.wal.appendTransitionUpdate(next);
    return structuredClone(next);
  }

  async findByChangeId(changeId: string): Promise<ShardTransition | null> {
    for (const transition of this.wal.getTransitionMap().values()) {
      if (
        transition.change_id_prepare === changeId ||
        transition.change_id_commit === changeId ||
        transition.change_id_confirm === changeId ||
        transition.change_id_rollback === changeId
      ) {
        return structuredClone(transition);
      }
    }
    return null;
  }

  generateId(): string {
    return `tr_${randomUUID()}`;
  }

  private assertQuarantineClear(transitionId: string, assets: readonly string[]): void {
    if (this.wal.isLogQuarantined()) {
      throw new ConflictError("WAL is quarantined; explicit reconciliation required.", {
        reconciliation_required: true,
        quarantined: true
      });
    }
    if (this.wal.isOperationQuarantined(transitionId)) {
      throw new ConflictError("Transition is quarantined across restart until explicitly reconciled.", {
        transition_id: transitionId,
        reconciliation_required: true,
        quarantined: true
      });
    }
    for (const assetId of assets) {
      if (this.wal.isAssetQuarantined(assetId)) {
        throw new ConflictError("Protected asset is quarantined across restart until explicitly reconciled.", {
          asset_id: assetId,
          reconciliation_required: true,
          quarantined: true
        });
      }
    }
  }

  private assertChangeIds(next: ShardTransition): void {
    const ids = transitionChangeIds(next);
    for (const other of this.wal.getTransitionMap().values()) {
      if (other.transition_id === next.transition_id) continue;
      const used = [
        other.change_id_prepare,
        other.change_id_commit,
        other.change_id_confirm,
        other.change_id_rollback
      ];
      if (ids.some((id) => used.includes(id))) {
        throw new ConflictError("Change ID already used for another transition.");
      }
    }
  }
}
