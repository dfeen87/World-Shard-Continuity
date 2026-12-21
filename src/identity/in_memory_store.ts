// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { ConflictError, NotFoundError } from "../core/errors.js";
import { nowIso } from "../core/time.js";
import { IdentityStore } from "./store.js";
import { PlayerIdentity } from "./types.js";

export class InMemoryIdentityStore implements IdentityStore {
  private map = new Map<string, PlayerIdentity>();

  async get(identityId: string): Promise<PlayerIdentity | null> {
    const record = this.map.get(identityId);
    return record ? structuredClone(record) : null;
  }

  async put(identity: PlayerIdentity): Promise<void> {
    if (this.map.has(identity.identity_id)) {
      throw new ConflictError("Identity already exists.", { identity_id: identity.identity_id });
    }
    this.map.set(identity.identity_id, structuredClone(identity));
  }

  async mutate(identityId: string, changeId: string, fn: (cur: PlayerIdentity) => PlayerIdentity): Promise<PlayerIdentity> {
    const cur = this.map.get(identityId);
    if (!cur) throw new NotFoundError("Identity not found.", { identity_id: identityId });

    if (cur.audit.last_change_id && cur.audit.last_change_id === changeId) {
      // idempotent: return current without applying again
      return structuredClone(cur);
    }

    const next = structuredClone(fn(structuredClone(cur)));
    if (next.identity_id !== identityId) throw new ConflictError("Identity ID is immutable.");
    next.updated_at = nowIso();
    next.audit = { ...next.audit, last_change_id: changeId };

    this.map.set(identityId, structuredClone(next));
    return structuredClone(next);
  }
}
