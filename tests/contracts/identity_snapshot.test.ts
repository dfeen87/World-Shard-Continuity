// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryIdentityStore } from "../../src/identity/in_memory_store.js";
import type { PlayerIdentity } from "../../src/identity/types.js";

test("identity snapshots isolate nested permissions and rejected mutation callbacks", async () => {
  const store = new InMemoryIdentityStore();
  const input: PlayerIdentity = {
    schema_version: "1.0.0", identity_id: "p1", created_at: "2026-12-21T00:00:00Z", status: "active",
    auth: { provider: "internal", subject: "p1", last_authenticated_at: "2026-12-21T00:00:00Z" },
    profile: { display_name: "Player" }, scopes: ["play"],
    entitlements: [{ entitlement_id: "e1", type: "access", granted_at: "2026-12-21T00:00:00Z", metadata: { nested: { level: 1 } } }],
    audit: { created_by: "test", change_log_ref: "test" }
  };
  const expected = structuredClone(input);
  await store.put(input);
  input.scopes.push("admin");
  const read = (await store.get("p1"))!;
  assert.deepEqual(read, expected);
  (read.entitlements[0]!.metadata!.nested as {level:number}).level = 999;
  await assert.rejects(store.mutate("p1", "bad", cur => {
    cur.scopes.push("admin");
    throw new Error("rejected");
  }), /rejected/);
  assert.deepEqual(await store.get("p1"), expected);
  const result = await store.mutate("p1", "good", cur => ({ ...cur, profile: { display_name: "Renamed" } }));
  result.scopes.push("admin");
  const replay = await store.mutate("p1", "good", () => { throw new Error("replayed callback"); });
  replay.scopes.push("admin");
  assert.deepEqual((await store.get("p1"))?.scopes, ["play"]);
  assert.equal((await store.get("p1"))?.profile.display_name, "Renamed");
});
