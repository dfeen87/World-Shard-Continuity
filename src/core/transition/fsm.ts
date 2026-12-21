// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import {
  createTransitionCommittedEvent,
  createTransitionConfirmedEvent,
  createTransitionPreparedEvent,
  createTransitionRolledBackEvent,
  type AuditEvent,
  type AuditSink
} from "../audit.js";
import type { TransitionStore } from "./transition_store.js";
import type { ShardTransition } from "./types.js";
import type { EscrowService } from "../../economy/escrow.js";
import { ConflictError, ValidationError } from "../errors.js";

type Operation = "prepare" | "commit" | "confirm" | "rollback";
type LifecycleOperation = Exclude<Operation, "prepare">;
const changeFields = {
  prepare: "change_id_prepare",
  commit: "change_id_commit",
  confirm: "change_id_confirm",
  rollback: "change_id_rollback"
} as const;

type Pending = {
  operation: Operation;
  changeId: string;
  transition: ShardTransition;
  event: AuditEvent;
  escrowReady: boolean;
  reason?: string;
};

type ReferenceScope = {
  tail: Promise<void>;
  pending: Map<string, Pending>;
};

// All FSMs sharing the *same store object* share a reference-operation queue
// and recovery records. This is intentionally not a distributed lock or a
// persistent transaction/outbox. Separate store objects/processes require a
// shared transactional authority, including escrow and audit.
const scopes = new WeakMap<TransitionStore, ReferenceScope>();

function referenceScope(store: TransitionStore): ReferenceScope {
  let scope = scopes.get(store);
  if (!scope) {
    scope = { tail: Promise.resolve(), pending: new Map() };
    scopes.set(store, scope);
  }
  return scope;
}

function sameAssets(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length &&
    new Set(b).size === b.length && a.every(id => b.includes(id));
}

function assertChangeId(changeId: string): void {
  if (!changeId) throw new ValidationError("change_id required.");
}

/**
 * Reference lifecycle: prepared -> committed -> confirmed, or rollback from
 * prepared/committed. Exact mutation replays return the current recorded
 * transition without repeating lifecycle effects. No replay grants authority
 * to the caller; external authentication and durable settlement are separate.
 */
export class ShardTransitionFSM {
  private readonly scope: ReferenceScope;

  constructor(private readonly deps: {
    transitions: TransitionStore;
    escrow: EscrowService;
    audit: AuditSink;
  }) {
    this.scope = referenceScope(deps.transitions);
  }

  /** Store access for queries; lifecycle writes must go through the FSM. */
  getStore(): TransitionStore {
    return this.deps.transitions;
  }

  private async serial<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.scope.tail;
    let unlock!: () => void;
    this.scope.tail = new Promise<void>(resolve => { unlock = resolve; });
    await previous;
    try {
      return await run();
    } finally {
      unlock();
    }
  }

  private assertOperation(record: ShardTransition, operation: Operation, changeId: string, transitionId?: string): void {
    if ((transitionId !== undefined && record.transition_id !== transitionId) ||
        record[changeFields[operation]] !== changeId ||
        (Object.keys(changeFields) as Operation[]).some(other =>
          other !== operation && record[changeFields[other]] === changeId)) {
      throw new ConflictError("Change ID is bound to a different transition or operation.", { change_id: changeId });
    }
  }

  private assertPrepareIntent(record: ShardTransition, identity: string, from: string, to: string, assets: readonly string[]): void {
    if (record.identity_id !== identity || record.from_shard !== from ||
        record.to_shard !== to || !sameAssets(record.protected_assets, assets)) {
      throw new ConflictError("Prepare change ID is bound to a different intent.");
    }
  }

  private matchesPending(pending: Pending, operation: Operation, transitionId?: string, reason?: string): void {
    if (pending.operation !== operation ||
        (transitionId !== undefined && pending.transition.transition_id !== transitionId) ||
        pending.reason !== reason) {
      throw new ConflictError("Change ID is reserved for a different pending operation.", { change_id: pending.changeId });
    }
  }

  private assertNoOtherPending(transitionId: string, changeId: string): void {
    for (const pending of this.scope.pending.values()) {
      if (pending.transition.transition_id === transitionId && pending.changeId !== changeId) {
        throw new ConflictError("Transition has an unresolved operation; retry its original change ID.", {
          transition_id: transitionId, change_id: pending.changeId
        });
      }
    }
  }

  private async auditPending(pending: Pending | undefined): Promise<void> {
    if (!pending) return;
    // Keep the same audit event on a failed acknowledgement. Exactly-once
    // delivery still requires an idempotent sink/durable outbox.
    try {
      // An observer must not mutate the retained event used for a retry.
      await this.deps.audit.record(structuredClone(pending.event));
    } catch (error) {
      throw new ConflictError(`Audit acknowledgement unconfirmed: ${error instanceof Error ? error.message : String(error)}`, {
        reconciliation_required: true, stage: "audit", change_id: pending.changeId,
        transition_id: pending.transition.transition_id
      });
    }
    this.scope.pending.delete(pending.changeId);
  }

  async prepare(
    actor: string, identity_id: string, from_shard: string, to_shard: string,
    protected_assets: string[], change_id: string
  ): Promise<ShardTransition> {
    if (!identity_id) throw new ValidationError("identity_id required.");
    if (!from_shard || !to_shard) throw new ValidationError("from_shard and to_shard required.");
    assertChangeId(change_id);
    const assets = [...protected_assets];
    if (new Set(assets).size !== assets.length || assets.some(id => !id)) {
      throw new ValidationError("Protected assets must contain distinct non-empty IDs.");
    }
    return this.serial(async () => {
      let pending = this.scope.pending.get(change_id);
      if (pending) {
        this.matchesPending(pending, "prepare");
        this.assertPrepareIntent(pending.transition, identity_id, from_shard, to_shard, assets);
      }
      const existing = await this.deps.transitions.findByChangeId(change_id);
      if (existing) {
        this.assertOperation(existing, "prepare", change_id);
        this.assertPrepareIntent(existing, identity_id, from_shard, to_shard, assets);
        if (pending && pending.transition.transition_id !== existing.transition_id) {
          throw new ConflictError("Pending prepare conflicts with persisted transition; reconciliation required.");
        }
        await this.auditPending(pending);
        return existing;
      }
      if (!pending) {
        // A failed terminal write can leave a partially released escrow.
        // Until its original operation is reconciled, do not admit another
        // reference-FSM prepare for any of that transition's assets.
        for (const unresolved of this.scope.pending.values()) {
          if (assets.some(id => unresolved.transition.protected_assets.includes(id))) {
            throw new ConflictError("Protected asset belongs to an unresolved operation.", {
              change_id: unresolved.changeId
            });
          }
        }
        const now = new Date().toISOString();
        const transition: ShardTransition = {
          transition_id: this.deps.transitions.generateId(), identity_id, from_shard, to_shard,
          protected_assets: assets, status: "prepared", created_at: now, updated_at: now,
          change_id_prepare: change_id
        };
        pending = {
          operation: "prepare", changeId: change_id, transition, escrowReady: false,
          event: createTransitionPreparedEvent({
            actor, transition_id: transition.transition_id, identity_id, from_shard, to_shard
          })
        };
        this.scope.pending.set(change_id, pending);
      }
      if (!pending.escrowReady) {
        try {
          await this.deps.escrow.lock(identity_id, assets, pending.transition.transition_id);
          pending.escrowReady = true;
        } catch (err) {
          // Drop only a known failed/compensated operation. Ambiguous holds
          // and failed compensation keep this intent and its assets reserved.
          if (!(err instanceof ConflictError && err.details?.reconciliation_required === true)) {
            this.scope.pending.delete(change_id);
          }
          throw err;
        }
      }
      // On put failure retain custody and the allocated identity, allowing a
      // same-intent retry to resolve whether the write took effect.
      await this.deps.transitions.put(pending.transition);
      await this.auditPending(pending);
      return pending.transition;
    });
  }

  async commit(actor: string, transition_id: string, change_id: string): Promise<ShardTransition> {
    return (await this.advance("commit", actor, transition_id, change_id)).transition;
  }

  async confirm(actor: string, transition_id: string, change_id: string): Promise<ShardTransition> {
    return (await this.confirmWithDisposition(actor, transition_id, change_id)).transition;
  }

  /** Distinguish a newly applied confirmation from a replay at the settlement boundary. */
  async confirmWithDisposition(actor: string, transition_id: string, change_id: string):
      Promise<{ transition: ShardTransition; applied: boolean }> {
    return this.advance("confirm", actor, transition_id, change_id);
  }

  async rollback(actor: string, transition_id: string, change_id: string, reason: string): Promise<ShardTransition> {
    if (typeof reason !== "string" || !reason) throw new ValidationError("Rollback reason required.");
    return (await this.advance("rollback", actor, transition_id, change_id, reason)).transition;
  }

  private assertLegal(operation: LifecycleOperation, current: ShardTransition): void {
    const legal = operation === "commit" ? current.status === "prepared"
      : operation === "confirm" ? current.status === "committed"
      : current.status === "prepared" || current.status === "committed";
    if (!legal) throw new ConflictError(`Cannot ${operation} transition in state: ${current.status}`);
  }

  private async advance(
    operation: LifecycleOperation, actor: string, transitionId: string, changeId: string, reason?: string
  ): Promise<{ transition: ShardTransition; applied: boolean }> {
    assertChangeId(changeId);
    return this.serial(async () => {
      let pending = this.scope.pending.get(changeId);
      if (pending) this.matchesPending(pending, operation, transitionId, reason);
      const existing = await this.deps.transitions.findByChangeId(changeId);
      if (existing) {
        this.assertOperation(existing, operation, changeId, transitionId);
        if (operation === "rollback" && existing.failure_reason !== reason) {
          throw new ConflictError("Rollback reason differs from recorded intent (or is unavailable).");
        }
        await this.auditPending(pending);
        return { transition: existing, applied: false };
      }
      this.assertNoOtherPending(transitionId, changeId);
      const current = await this.deps.transitions.get(transitionId);
      if (!current) throw new ConflictError(`Transition not found: ${transitionId}`);
      this.assertLegal(operation, current);
      if (!pending) {
        const input = { actor, transition_id: transitionId, identity_id: current.identity_id };
        const event = operation === "commit" ? createTransitionCommittedEvent(input)
          : operation === "confirm" ? createTransitionConfirmedEvent(input)
          : createTransitionRolledBackEvent({ ...input, reason: reason! });
        pending = {
          operation, changeId, transition: current, event, escrowReady: false,
          ...(reason !== undefined ? { reason } : {})
        };
        this.scope.pending.set(changeId, pending);
      }

      // Once terminal recovery starts, reserve its intent until persistence
      // and audit settle; an opposite terminal operation may not steal it.
      if (operation !== "commit" && !pending.escrowReady) {
        await this.deps.escrow.release(current.identity_id, transitionId, current.protected_assets);
        pending.escrowReady = true;
      }

      let applied = false;
      const updated = await this.deps.transitions.update(transitionId, cur => {
        // The store can rerun this callback after CAS contention. Re-evaluate
        // the real current state every time, never blindly overwrite it.
        applied = false;
        if ((Object.keys(changeFields) as Operation[]).some(op => cur[changeFields[op]] === changeId)) {
          this.assertOperation(cur, operation, changeId, transitionId);
          if (operation === "rollback" && cur.failure_reason !== reason) {
            throw new ConflictError("Rollback reason differs from recorded intent.");
          }
          return cur;
        }
        this.assertLegal(operation, cur);
        applied = true;
        return {
          ...cur,
          status: operation === "commit" ? "committed" : operation === "confirm" ? "confirmed" : "rolled_back",
          updated_at: new Date().toISOString(),
          [changeFields[operation]]: changeId,
          ...(operation === "rollback" ? { failure_reason: reason! } : {})
        };
      });
      await this.auditPending(pending);
      return { transition: updated, applied };
    });
  }
}
