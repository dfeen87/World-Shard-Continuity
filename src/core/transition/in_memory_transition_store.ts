// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { randomUUID } from "node:crypto";
import { ConflictError, NotFoundError } from "../errors.js";
import { TransitionStore } from "./transition_store.js";
import { ShardTransition } from "./types.js";
import { assertRetainedIntent, transitionChangeIds } from "./store_integrity.js";

export class InMemoryTransitionStore implements TransitionStore {
  private map = new Map<string, ShardTransition>();

  async get(id: string): Promise<ShardTransition | null> {
    const record = this.map.get(id);
    return record ? structuredClone(record) : null;
  }

  async put(t: ShardTransition): Promise<void> {
    if (this.map.has(t.transition_id)) throw new ConflictError("Transition exists.", { transition_id: t.transition_id });
    this.assertChangeIds(t);
    this.map.set(t.transition_id, structuredClone(t));
  }

  async update(id: string, fn: (cur: ShardTransition) => ShardTransition): Promise<ShardTransition> {
    const cur = this.map.get(id);
    if (!cur) throw new NotFoundError("Transition not found.", { transition_id: id });
    // A callback gets a detached working record. If it throws, the
    // authoritative record remains unchanged.
    const next = fn(structuredClone(cur));
    assertRetainedIntent(cur, next);
    this.assertChangeIds(next);
    this.map.set(id, structuredClone(next));
    return structuredClone(next);
  }

  async findByChangeId(changeId: string): Promise<ShardTransition | null> {
    for (const transition of this.map.values()) {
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

  private assertChangeIds(next: ShardTransition): void {
    const ids = transitionChangeIds(next);
    for (const other of this.map.values()) {
      if (other.transition_id === next.transition_id) continue;
      const used = [other.change_id_prepare, other.change_id_commit, other.change_id_confirm, other.change_id_rollback];
      if (ids.some(id => used.includes(id))) throw new ConflictError("Change ID already used for another transition.");
    }
  }

  generateId(): string {
    return `tr_${randomUUID()}`;
  }
}
