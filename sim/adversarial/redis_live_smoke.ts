// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.
// Optional local integration: launches a new socket-only Redis process in a
// private temporary directory. Never connects to an existing Redis service.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { RedisTransitionStore, type RedisLikeClient } from "../../src/adapters/redis_transition_store.js";
import { ConflictError } from "../../src/core/errors.js";
import type { ShardTransition } from "../../src/core/transition/types.js";

const invoke = promisify(execFile);
const directory = await mkdtemp("/tmp/wsc-redis-");
const socket = join(directory, "redis.sock");
const server = spawn("redis-server", [
  "--port", "0", "--unixsocket", socket, "--unixsocketperm", "700",
  "--save", "", "--appendonly", "no", "--dir", directory, "--loglevel", "warning"
], { stdio: ["ignore", "pipe", "pipe"] });
let startupError: Error | undefined;
server.on("error", err => { startupError = err; });
let log = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log = (log + String(chunk)).slice(-3000); });

class SocketClient implements RedisLikeClient {
  casMismatches = 0;
  readHook: ((key: string) => Promise<void>) | undefined;

  async command<T>(...args: string[]): Promise<T> {
    const { stdout } = await invoke("redis-cli", ["-s", socket, "--json", ...args], { timeout: 5000 });
    return JSON.parse(stdout) as T;
  }

  async get(key: string): Promise<string | null> {
    const value = await this.command<string | null>("GET", key);
    await this.readHook?.(key);
    return value;
  }

  set(key: string, value: string, options?: { NX?: boolean; EX?: number }): Promise<"OK" | null> {
    return this.command("SET", key, value, ...(options?.NX ? ["NX"] : []),
      ...(options?.EX !== undefined ? ["EX", String(options.EX)] : []));
  }

  async eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<string> {
    const value = await this.command<string>("EVAL", script, String(options.keys.length), ...options.keys, ...options.arguments);
    if (value === "VERSION_MISMATCH") this.casMismatches++;
    return value;
  }

  del(key: string): Promise<number> {
    return this.command("DEL", key);
  }
}

try {
  const client = new SocketClient();
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    if (startupError) throw startupError;
    if (server.exitCode !== null) throw new Error(`Disposable Redis exited: ${log}`);
    try { ready = await client.command<string>("PING") === "PONG"; }
    catch { await delay(50); }
  }
  if (!ready) throw new Error(`Disposable Redis startup timed out: ${log}`);
  const { stdout: info } = await invoke("redis-cli", ["-s", socket, "--raw", "INFO", "server"], { timeout: 5000 });
  console.log(info.split(/\r?\n/).find(line => line.startsWith("redis_version:")) ?? "Redis version unavailable");
  const store = new RedisTransitionStore(client);
  const peer = new RedisTransitionStore(client);
  function prepared(id: string, prepare: string): ShardTransition {
    return {
      transition_id: id, identity_id: "p1", from_shard: "A", to_shard: "B",
      status: "prepared", protected_assets: [], created_at: "2026-12-21T00:00:00Z",
      updated_at: "2026-12-21T00:00:00Z", change_id_prepare: prepare
    };
  }

  const terminal = { ...prepared("historical", "p"), status: "confirmed" as const,
    change_id_commit: "c", change_id_confirm: "f" };
  await store.put(terminal);
  for (const id of ["p", "c", "f"]) assert.deepEqual(await peer.findByChangeId(id), terminal);
  assert.equal(await client.get("transition:escrow_expiry:historical"), null,
    "historical terminal import cannot create a pending escrow expiry");
  await assert.rejects(peer.put({ ...prepared("conflict", "distinct"), change_id_commit: "c" }), ConflictError);
  assert.equal(await peer.findByChangeId("distinct"), null);
  assert.equal(await peer.get("conflict"), null);
  await assert.rejects(peer.update("historical", cur => ({ ...cur, change_id_commit: "replaced" })), ConflictError);
  assert.deepEqual(await peer.findByChangeId("c"), terminal);
  console.log("PASS historical multi-receipt atomic indexing, terminal metadata and conflict protection");

  const t = prepared("contended", "prepare_contended");
  await store.put(t);
  let readers = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  client.readHook = async key => {
    if (key !== "transition:contended" || readers >= 2) return;
    if (++readers === 2) release();
    await Promise.race([barrier, delay(5000, undefined, { ref: false }).then(() => { throw new Error("CAS read barrier timed out"); })]);
  };
  const tokens = (token: string) => (cur: ShardTransition): ShardTransition => ({
    ...cur, failure_reason: [...new Set([...(cur.failure_reason?.split(",") ?? []), token])].sort().join(",")
  });
  await Promise.all([store.update(t.transition_id, tokens("alpha")), peer.update(t.transition_id, tokens("beta"))]);
  client.readHook = undefined;
  assert.equal(readers, 2);
  assert.equal((await store.get(t.transition_id))?.failure_reason, "alpha,beta");
  assert.equal(client.casMismatches, 1, "forced shared-version contention should cause one actual Lua CAS mismatch");
  console.log("PASS two-adapter Lua CAS contention, no lost update; 1 observed version mismatch");
  console.log("Live Redis socket-only smoke passed (store layer only, not distributed escrow/lifecycle).");
} finally {
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise<void>(resolve => server.once("exit", () => resolve()));
    server.kill("SIGTERM");
    await Promise.race([exited, delay(3000, undefined, { ref: false })]);
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGKILL");
      await exited;
    }
  }
  await rm(directory, { recursive: true, force: true });
}
