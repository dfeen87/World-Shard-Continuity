// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { randomUUID } from "node:crypto";
import { ConflictError, NotFoundError } from "../core/errors.js";
import { TransitionStore } from "../core/transition/transition_store.js";
import { ShardTransition } from "../core/transition/types.js";
import { assertRetainedIntent, transitionChangeIds } from "../core/transition/store_integrity.js";

/**
 * RedisTransitionStore
 *
 * Guarantees relied upon:
 * - Redis Lua scripting executes atomically for multi-key writes.
 * - SET with NX option provides unique-key semantics for idempotency.
 *
 * Limitations / assumptions:
 * - Requires a Redis client that supports `eval` with keys/arguments options.
 * - Escrow expiry metadata is stored separately and should be swept externally
 *   if the Redis key TTL is not used or expires before completion.
 */

export interface RedisLikeClient {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options?: { NX?: boolean; EX?: number }
  ): Promise<"OK" | null>;
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] }
  ): Promise<string>;
  del(key: string): Promise<number>;
}

interface StoredTransition {
  version: number;
  transition: ShardTransition;
}

const PUT_SCRIPT = `
  local transitionKey = KEYS[1]
  local value = ARGV[1]
  local transitionId = ARGV[2]
  if redis.call("exists", transitionKey) == 1 then
    return "CONFLICT_TRANSITION"
  end
  for i = 2, #KEYS do
    local existing = redis.call("get", KEYS[i])
    if existing and existing ~= transitionId then
      return "CONFLICT_CHANGE"
    end
  end
  redis.call("set", transitionKey, value)
  for i = 2, #KEYS do
    redis.call("set", KEYS[i], transitionId)
  end
  return "OK"
`;

const UPDATE_SCRIPT = `
  local transitionKey = KEYS[1]
  local expectedVersion = tonumber(ARGV[1])
  local transitionId = ARGV[2]
  local value = ARGV[3]
  local raw = redis.call("get", transitionKey)
  if not raw then
    return "NOT_FOUND"
  end
  local data = cjson.decode(raw)
  if data["version"] ~= expectedVersion then
    return "VERSION_MISMATCH"
  end
  for i = 2, #KEYS do
    local changeKey = KEYS[i]
    local existing = redis.call("get", changeKey)
    if existing and existing ~= transitionId then
      return "CONFLICT_CHANGE"
    end
  end
  redis.call("set", transitionKey, value)
  for i = 2, #KEYS do
    redis.call("set", KEYS[i], transitionId)
  end
  return "OK"
`;

export class RedisTransitionStore implements TransitionStore {
  private readonly client: RedisLikeClient;
  private readonly escrowTtlSeconds: number;

  constructor(
    client: RedisLikeClient,
    options?: { escrowTtlSeconds?: number }
  ) {
    this.client = client;
    this.escrowTtlSeconds = options?.escrowTtlSeconds ?? 24 * 60 * 60;
  }

  generateId(): string {
    return `tr_${randomUUID()}`;
  }

  async get(id: string): Promise<ShardTransition | null> {
    const raw = await this.client.get(this.transitionKey(id));
    if (!raw) return null;
    return this.deserialize(raw).transition;
  }

  async put(t: ShardTransition): Promise<void> {
    // Keep a single snapshot throughout the asynchronous persistence path.
    t = structuredClone(t);
    const payload = this.serialize({ version: 1, transition: t });
    const result = await this.client.eval(PUT_SCRIPT, {
      keys: [this.transitionKey(t.transition_id), ...this.changeKeys(t)],
      arguments: [payload, t.transition_id]
    });

    if (result === "CONFLICT_TRANSITION") {
      throw new ConflictError("Transition exists.", { transition_id: t.transition_id });
    }
    if (result === "CONFLICT_CHANGE") {
      throw new ConflictError("Change ID already used for another transition.", {
        change_id: t.change_id_prepare
      });
    }
    if (result !== "OK") {
      throw new ConflictError("Failed to write transition.", { result });
    }

    await this.updateEscrowExpiry(t);
  }

  async update(id: string, fn: (cur: ShardTransition) => ShardTransition): Promise<ShardTransition> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const raw = await this.client.get(this.transitionKey(id));
      if (!raw) throw new NotFoundError("Transition not found.", { transition_id: id });

      const current = this.deserialize(raw);
      const next = structuredClone(fn(structuredClone(current.transition)));
      assertRetainedIntent(current.transition, next);
      const payload = this.serialize({ version: current.version + 1, transition: next });
      const changeKeys = this.changeKeys(next);

      const result = await this.client.eval(UPDATE_SCRIPT, {
        keys: [this.transitionKey(id), ...changeKeys],
        arguments: [String(current.version), id, payload]
      });

      if (result === "OK") {
        await this.updateEscrowExpiry(next);
        return next;
      }
      if (result === "VERSION_MISMATCH") {
        continue;
      }
      if (result === "CONFLICT_CHANGE") {
        throw new ConflictError("Change ID already used for another transition.", {
          transition_id: id
        });
      }
      if (result === "NOT_FOUND") {
        throw new NotFoundError("Transition not found.", { transition_id: id });
      }

      throw new ConflictError("Failed to update transition.", { result });
    }

    throw new ConflictError("Failed to update transition due to concurrent writes.", { transition_id: id });
  }

  async findByChangeId(changeId: string): Promise<ShardTransition | null> {
    const transitionId = await this.client.get(this.changeKey(changeId));
    if (!transitionId) return null;
    const record = await this.get(transitionId);
    if (!record || ![record.change_id_prepare, record.change_id_commit, record.change_id_confirm, record.change_id_rollback].includes(changeId)) {
      throw new ConflictError("Change ID index does not resolve to its recorded operation; reconciliation required.", { change_id: changeId, reconciliation_required: true });
    }
    return record;
  }

  private transitionKey(id: string): string {
    return `transition:${id}`;
  }

  private changeKey(changeId: string): string {
    return `transition:change:${changeId}`;
  }

  private escrowKey(id: string): string {
    return `transition:escrow_expiry:${id}`;
  }

  private changeKeys(transition: ShardTransition): string[] {
    return transitionChangeIds(transition).map(changeId => this.changeKey(changeId));
  }

  private serialize(value: StoredTransition): string {
    return JSON.stringify(value);
  }

  private deserialize(raw: string): StoredTransition {
    return JSON.parse(raw) as StoredTransition;
  }

  private async setEscrowExpiry(transition: ShardTransition): Promise<void> {
    if (this.escrowTtlSeconds <= 0) return;
    const expiresAt = new Date(Date.now() + this.escrowTtlSeconds * 1000).toISOString();
    await this.client.set(this.escrowKey(transition.transition_id), expiresAt, {
      EX: this.escrowTtlSeconds
    });
  }

  private async updateEscrowExpiry(transition: ShardTransition): Promise<void> {
    if (transition.status === "confirmed" || transition.status === "rolled_back") {
      await this.client.del(this.escrowKey(transition.transition_id));
      return;
    }
    await this.setEscrowExpiry(transition);
  }
}
