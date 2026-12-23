// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  truncateSync,
  unlinkSync,
  writeSync
} from "node:fs";
import { dirname, resolve } from "node:path";
import { ConflictError, NotFoundError, ValidationError } from "../core/errors.js";
import { nowIso } from "../core/time.js";
import type { ShardTransition } from "../core/transition/types.js";
import { assertRetainedIntent, transitionChangeIds } from "../core/transition/store_integrity.js";

export const GENESIS_WAL_HASH = "0".repeat(64);
export const TAIL_QUARANTINE_ID = "__wal_tail_quarantine__";

export type WalRecordKind =
  | "pending_intent"
  | "resolve_intent"
  | "receipt"
  | "quarantine_lock"
  | "quarantine_reconcile"
  | "transition_put"
  | "transition_update"
  | "checkpoint";

export interface WalPendingIntent {
  operation_id: string;
  intent_hash: string;
  bound_assets: string[];
  state: string;
  timestamp: string;
  epoch: number;
  operation_type?: string;
  metadata?: Record<string, unknown>;
}

export interface WalHistoricalReceipt {
  receipt_id: string;
  operation_id: string;
  intent_hash: string;
  bound_assets: string[];
  outcome: string;
  timestamp: string;
  epoch: number;
  payload?: Record<string, unknown>;
}

export interface WalQuarantineLock {
  quarantine_id: string;
  operation_id: string;
  intent_hash?: string;
  bound_assets: string[];
  reason: string;
  stage: string;
  timestamp: string;
  epoch: number;
  status: "quarantined" | "reconciled";
  reconciliation_ref?: string;
  reconciled_at?: string;
  reconciled_by?: string;
  resolution?: string;
}

export interface WalCheckpointRecord {
  namespace: string;
  record_id: string;
  data: Record<string, unknown>;
  timestamp: string;
}

export type WalPayload =
  | { kind: "pending_intent"; intent: WalPendingIntent }
  | {
      kind: "resolve_intent";
      operation_id: string;
      resolution: "completed" | "rolled_back" | "quarantined";
      resolved_at: string;
      receipt_id?: string;
    }
  | { kind: "receipt"; receipt: WalHistoricalReceipt }
  | { kind: "quarantine_lock"; lock: WalQuarantineLock }
  | {
      kind: "quarantine_reconcile";
      quarantine_id: string;
      operation_id: string;
      reconciled_at: string;
      reconciled_by: string;
      resolution: string;
      reconciliation_ref: string;
    }
  | { kind: "transition_put"; transition: ShardTransition }
  | { kind: "transition_update"; transition: ShardTransition }
  | { kind: "checkpoint"; checkpoint: WalCheckpointRecord };

export interface WalEnvelope {
  seq: number;
  prev_hash: string;
  recorded_at: string;
  kind: WalRecordKind;
  payload: WalPayload;
  entry_hash: string;
}

export interface WalFaultHooks {
  beforeWrite?: (envelope: WalEnvelope) => void;
  beforeFsync?: (envelope: WalEnvelope) => void;
  /** Test-only limit on each write request; zero simulates no write progress. */
  writeChunkLimit?: (envelope: WalEnvelope, remaining: number) => number | undefined;
  afterFsyncBeforeAck?: (envelope: WalEnvelope) => void;
  /**
   * Simulates a torn tail write by writing only the first N bytes of the serialized
   * JSONL line (omitting the rest of the record and trailing newline), then throwing.
   */
  simulateTornWriteBytes?: (envelope: WalEnvelope) => number | undefined;
}

export interface WalCorruptionInfo {
  lineNumber: number;
  byteOffset: number;
  reason: string;
  tornBytes: number;
  partialOperationId?: string;
  partialAssets?: string[];
}

export interface WalOperationRegistryEntry {
  operation_id: string;
  intent_hash: string;
  bound_assets: string[];
  status: "pending" | "completed" | "quarantined" | "reconciled";
  epoch: number;
  operation_type?: string;
}

export interface WalRecoveryResult {
  logPath: string;
  integrityStatus: "clean" | "torn_tail" | "corrupted_chain";
  quarantined: boolean;
  validRecordsReplayed: number;
  validByteLength: number;
  lastValidSeq: number;
  lastValidHash: string;
  corruption?: WalCorruptionInfo;
  pendingIntents: Map<string, WalPendingIntent>;
  receipts: Map<string, WalHistoricalReceipt>;
  receiptsById: Map<string, WalHistoricalReceipt>;
  quarantines: Map<string, WalQuarantineLock>;
  quarantinedOperations: Set<string>;
  quarantinedAssets: Set<string>;
  operationRegistry: Map<string, WalOperationRegistryEntry>;
  transitions: Map<string, ShardTransition>;
  checkpoints: Map<string, Record<string, unknown>>;
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const v = obj[key];
    if (v === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(v)}`);
  }
  return `{${entries.join(",")}}`;
}

export function computeSha256Hex(value: unknown): string {
  const serialized = typeof value === "string" ? value : canonicalJsonStringify(value);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export function computeIntentHash(intent: unknown): string {
  return computeSha256Hex(intent);
}

function computeEnvelopeHash(envelope: Omit<WalEnvelope, "entry_hash">): string {
  return computeSha256Hex({
    seq: envelope.seq,
    prev_hash: envelope.prev_hash,
    recorded_at: envelope.recorded_at,
    kind: envelope.kind,
    payload: envelope.payload
  });
}

function normalizeAssets(assets: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const asset of assets) {
    if (typeof asset !== "string" || !asset) {
      throw new ValidationError("Bound asset IDs must be non-empty strings.");
    }
    if (seen.has(asset)) {
      throw new ValidationError("Bound assets must not contain duplicate IDs.", { asset_id: asset });
    }
    seen.add(asset);
    out.push(asset);
  }
  return out;
}

function assertNonNegativeEpoch(epoch: number): void {
  if (!Number.isInteger(epoch) || epoch < 0) {
    throw new ValidationError("Epoch must be a non-negative integer.", { epoch });
  }
}

function extractPartialMetadata(rawSegment: string): {
  partialOperationId?: string;
  partialAssets?: string[];
} {
  const opMatch = /"operation_id"\s*:\s*"([^"]+)"/.exec(rawSegment);
  const assetsMatch = /"bound_assets"\s*:\s*\[([^\]]*)\]/.exec(rawSegment);
  let partialAssets: string[] | undefined;
  if (assetsMatch && assetsMatch[1]) {
    const extracted = Array.from(assetsMatch[1].matchAll(/"([^"]+)"/g))
      .map((m) => m[1])
      .filter((v): v is string => Boolean(v));
    if (extracted.length > 0) partialAssets = extracted;
  }
  return {
    ...(opMatch && opMatch[1] ? { partialOperationId: opMatch[1] } : {}),
    ...(partialAssets ? { partialAssets } : {})
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidEnvelopeShape(parsed: unknown): parsed is WalEnvelope {
  if (!isRecord(parsed)) return false;
  return (
    typeof parsed.seq === "number" &&
    Number.isInteger(parsed.seq) &&
    parsed.seq >= 1 &&
    typeof parsed.prev_hash === "string" &&
    typeof parsed.recorded_at === "string" &&
    typeof parsed.kind === "string" &&
    isRecord(parsed.payload) &&
    typeof parsed.entry_hash === "string"
  );
}

function assertChangeIdsUnique(transitions: Map<string, ShardTransition>, next: ShardTransition): void {
  const ids = transitionChangeIds(next);
  for (const other of transitions.values()) {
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

function checkpointKey(namespace: string, recordId: string): string {
  return `${namespace}::${recordId}`;
}

/**
 * Deterministic startup recovery from an append-only hash-chained JSONL WAL.
 *
 * - Verifies `seq`, `prev_hash`, and SHA-256 `entry_hash` on every line.
 * - Stops and quarantines immediately on truncation, torn tail writes, or chain tampering.
 * - Automatically quarantines any unresolved in-flight pending intents across process restarts.
 * - Rejects conflicting operation_id reuse recorded in the log.
 */
export function recoverFromLog(
  logPath: string,
  options?: { quarantineInFlightOnRestart?: boolean }
): WalRecoveryResult {
  const quarantineInFlight = options?.quarantineInFlightOnRestart ?? true;
  const pendingIntents = new Map<string, WalPendingIntent>();
  const receipts = new Map<string, WalHistoricalReceipt>();
  const receiptsById = new Map<string, WalHistoricalReceipt>();
  const quarantines = new Map<string, WalQuarantineLock>();
  const quarantinedOperations = new Set<string>();
  const quarantinedAssets = new Set<string>();
  const operationRegistry = new Map<string, WalOperationRegistryEntry>();
  const transitions = new Map<string, ShardTransition>();
  const checkpoints = new Map<string, Record<string, unknown>>();

  let integrityStatus: WalRecoveryResult["integrityStatus"] = "clean";
  let corruption: WalCorruptionInfo | undefined;
  let validRecordsReplayed = 0;
  let validByteLength = 0;
  let lastValidSeq = 0;
  let lastValidHash = GENESIS_WAL_HASH;

  if (existsSync(logPath)) {
    const rawBuf = readFileSync(logPath);
    if (rawBuf.length > 0) {
      let offset = 0;
      let lineNumber = 0;

      while (offset < rawBuf.length) {
        lineNumber += 1;
        const newlineIdx = rawBuf.indexOf(0x0a, offset);
        const hasNewline = newlineIdx !== -1;
        const lineEnd = hasNewline ? newlineIdx : rawBuf.length;
        const segmentBuf = rawBuf.subarray(offset, lineEnd);
        const segmentStr = segmentBuf.toString("utf8");
        const isLastSegment = !hasNewline || newlineIdx === rawBuf.length - 1;

        if (!hasNewline) {
          // A trailing segment without `\n` indicates a torn tail write or truncation.
          const tornBytes = rawBuf.length - offset;
          integrityStatus = "torn_tail";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: "Torn tail write: incomplete WAL line without trailing newline.",
            tornBytes,
            ...extractPartialMetadata(segmentStr)
          };
          break;
        }

        if (segmentStr.trim().length === 0) {
          integrityStatus = isLastSegment ? "torn_tail" : "corrupted_chain";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: "Unexpected blank WAL line.",
            tornBytes: rawBuf.length - offset
          };
          break;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(segmentStr);
        } catch (err) {
          integrityStatus = isLastSegment ? "torn_tail" : "corrupted_chain";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: `Malformed JSON WAL record: ${err instanceof Error ? err.message : String(err)}`,
            tornBytes: rawBuf.length - offset,
            ...extractPartialMetadata(segmentStr)
          };
          break;
        }

        if (!isValidEnvelopeShape(parsed)) {
          integrityStatus = isLastSegment ? "torn_tail" : "corrupted_chain";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: "Invalid WAL envelope structure.",
            tornBytes: rawBuf.length - offset,
            ...extractPartialMetadata(segmentStr)
          };
          break;
        }

        const expectedSeq = lastValidSeq + 1;
        if (parsed.seq !== expectedSeq) {
          integrityStatus = isLastSegment ? "torn_tail" : "corrupted_chain";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: `Sequence mismatch: expected ${expectedSeq}, got ${parsed.seq}.`,
            tornBytes: rawBuf.length - offset,
            ...extractPartialMetadata(segmentStr)
          };
          break;
        }

        if (parsed.prev_hash !== lastValidHash) {
          integrityStatus = isLastSegment ? "torn_tail" : "corrupted_chain";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: "Hash chain break: prev_hash does not match preceding entry_hash.",
            tornBytes: rawBuf.length - offset,
            ...extractPartialMetadata(segmentStr)
          };
          break;
        }

        const expectedHash = computeEnvelopeHash({
          seq: parsed.seq,
          prev_hash: parsed.prev_hash,
          recorded_at: parsed.recorded_at,
          kind: parsed.kind,
          payload: parsed.payload
        });
        if (parsed.entry_hash !== expectedHash) {
          integrityStatus = isLastSegment ? "torn_tail" : "corrupted_chain";
          corruption = {
            lineNumber,
            byteOffset: offset,
            reason: "Entry SHA-256 hash verification failed.",
            tornBytes: rawBuf.length - offset,
            ...extractPartialMetadata(segmentStr)
          };
          break;
        }

        // Apply verified record to deterministic state
        applyVerifiedEnvelope(parsed, {
          pendingIntents,
          receipts,
          receiptsById,
          quarantines,
          operationRegistry,
          transitions,
          checkpoints
        });

        validRecordsReplayed += 1;
        lastValidSeq = parsed.seq;
        lastValidHash = parsed.entry_hash;
        validByteLength = newlineIdx + 1;
        offset = newlineIdx + 1;
      }
    }
  }

  // Promote active quarantine locks to active sets
  for (const lock of quarantines.values()) {
    if (lock.status === "quarantined") {
      quarantinedOperations.add(lock.operation_id);
      for (const assetId of lock.bound_assets) {
        quarantinedAssets.add(assetId);
      }
    }
  }

  // Any in-flight pending intent surviving to crash/restart MUST remain quarantined until reconciled
  if (quarantineInFlight) {
    for (const intent of pendingIntents.values()) {
      const autoId = `auto_restart_${intent.operation_id}`;
      const existing = quarantines.get(autoId);
      if (!existing || existing.status === "quarantined") {
        const lock: WalQuarantineLock = existing ?? {
          quarantine_id: autoId,
          operation_id: intent.operation_id,
          intent_hash: intent.intent_hash,
          bound_assets: [...intent.bound_assets],
          reason: `In-flight operation '${intent.operation_id}' in state '${intent.state}' interrupted by restart; reconciliation required.`,
          stage: intent.state,
          timestamp: intent.timestamp,
          epoch: intent.epoch,
          status: "quarantined"
        };
        quarantines.set(autoId, lock);
        quarantinedOperations.add(intent.operation_id);
        for (const assetId of intent.bound_assets) {
          quarantinedAssets.add(assetId);
        }
        const entry = operationRegistry.get(intent.operation_id);
        if (entry) {
          entry.status = "quarantined";
        }
      }
    }
  }

  // If the WAL had a torn tail or corrupted chain, freeze affected/partial assets and record tail quarantine lock
  if (integrityStatus !== "clean" && corruption) {
    const partialAssets = corruption.partialAssets ?? [];
    for (const assetId of partialAssets) {
      quarantinedAssets.add(assetId);
    }
    if (corruption.partialOperationId) {
      quarantinedOperations.add(corruption.partialOperationId);
      const opEntry = operationRegistry.get(corruption.partialOperationId);
      if (opEntry) {
        opEntry.status = "quarantined";
        for (const assetId of opEntry.bound_assets) {
          quarantinedAssets.add(assetId);
        }
      }
    }
    if (integrityStatus === "corrupted_chain") {
      // Fail closed on mid-log corruption: quarantine all known operations & assets
      for (const entry of operationRegistry.values()) {
        entry.status = "quarantined";
        quarantinedOperations.add(entry.operation_id);
        for (const assetId of entry.bound_assets) {
          quarantinedAssets.add(assetId);
        }
      }
    }

    const tailLock: WalQuarantineLock = {
      quarantine_id: TAIL_QUARANTINE_ID,
      operation_id: corruption.partialOperationId ?? TAIL_QUARANTINE_ID,
      bound_assets: [...new Set([...partialAssets, ...quarantinedAssets])],
      reason: corruption.reason,
      stage: integrityStatus,
      timestamp: new Date(0).toISOString(),
      epoch: lastValidSeq,
      status: "quarantined"
    };
    quarantines.set(TAIL_QUARANTINE_ID, tailLock);
  }

  const quarantined =
    integrityStatus !== "clean" ||
    quarantinedOperations.size > 0 ||
    quarantinedAssets.size > 0;

  return {
    logPath,
    integrityStatus,
    quarantined,
    validRecordsReplayed,
    validByteLength,
    lastValidSeq,
    lastValidHash,
    ...(corruption ? { corruption } : {}),
    pendingIntents,
    receipts,
    receiptsById,
    quarantines,
    quarantinedOperations,
    quarantinedAssets,
    operationRegistry,
    transitions,
    checkpoints
  };
}

function applyVerifiedEnvelope(
  envelope: WalEnvelope,
  state: {
    pendingIntents: Map<string, WalPendingIntent>;
    receipts: Map<string, WalHistoricalReceipt>;
    receiptsById: Map<string, WalHistoricalReceipt>;
    quarantines: Map<string, WalQuarantineLock>;
    operationRegistry: Map<string, WalOperationRegistryEntry>;
    transitions: Map<string, ShardTransition>;
    checkpoints: Map<string, Record<string, unknown>>;
  }
): void {
  const { payload } = envelope;
  switch (payload.kind) {
    case "pending_intent": {
      const intent = structuredClone(payload.intent);
      const existingOp = state.operationRegistry.get(intent.operation_id);
      if (existingOp && existingOp.intent_hash !== intent.intent_hash) {
        throw new ConflictError("WAL contains conflicting intent for operation_id.", {
          operation_id: intent.operation_id
        });
      }
      state.pendingIntents.set(intent.operation_id, intent);
      state.operationRegistry.set(intent.operation_id, {
        operation_id: intent.operation_id,
        intent_hash: intent.intent_hash,
        bound_assets: [...intent.bound_assets],
        status: "pending",
        epoch: intent.epoch,
        ...(intent.operation_type !== undefined ? { operation_type: intent.operation_type } : {})
      });
      break;
    }
    case "resolve_intent": {
      state.pendingIntents.delete(payload.operation_id);
      const op = state.operationRegistry.get(payload.operation_id);
      if (op) {
        op.status =
          payload.resolution === "completed"
            ? "completed"
            : payload.resolution === "quarantined"
              ? "quarantined"
              : "reconciled";
      }
      break;
    }
    case "receipt": {
      const receipt = structuredClone(payload.receipt);
      const existingOp = state.operationRegistry.get(receipt.operation_id);
      if (existingOp && existingOp.intent_hash !== receipt.intent_hash) {
        throw new ConflictError("Receipt intent_hash conflicts with recorded operation_id.", {
          operation_id: receipt.operation_id
        });
      }
      const existingReceipt = state.receipts.get(receipt.operation_id);
      if (existingReceipt && computeSha256Hex(existingReceipt) !== computeSha256Hex(receipt)) {
        throw new ConflictError("Cannot overwrite immutable historical receipt.", {
          operation_id: receipt.operation_id
        });
      }
      state.receipts.set(receipt.operation_id, receipt);
      state.receiptsById.set(receipt.receipt_id, receipt);
      state.pendingIntents.delete(receipt.operation_id);
      state.operationRegistry.set(receipt.operation_id, {
        operation_id: receipt.operation_id,
        intent_hash: receipt.intent_hash,
        bound_assets: [...receipt.bound_assets],
        status: "completed",
        epoch: receipt.epoch,
        ...(existingOp?.operation_type !== undefined ? { operation_type: existingOp.operation_type } : {})
      });
      break;
    }
    case "quarantine_lock": {
      const lock = structuredClone(payload.lock);
      state.quarantines.set(lock.quarantine_id, lock);
      state.pendingIntents.delete(lock.operation_id);
      const existingOp = state.operationRegistry.get(lock.operation_id);
      if (existingOp) {
        existingOp.status = "quarantined";
      } else if (lock.intent_hash) {
        state.operationRegistry.set(lock.operation_id, {
          operation_id: lock.operation_id,
          intent_hash: lock.intent_hash,
          bound_assets: [...lock.bound_assets],
          status: "quarantined",
          epoch: lock.epoch
        });
      }
      break;
    }
    case "quarantine_reconcile": {
      const lock = state.quarantines.get(payload.quarantine_id);
      if (lock) {
        lock.status = "reconciled";
        lock.reconciled_at = payload.reconciled_at;
        lock.reconciled_by = payload.reconciled_by;
        lock.resolution = payload.resolution;
        lock.reconciliation_ref = payload.reconciliation_ref;
      }
      state.pendingIntents.delete(payload.operation_id);
      const op = state.operationRegistry.get(payload.operation_id);
      if (op && op.status === "quarantined") {
        op.status = state.receipts.has(payload.operation_id) ? "completed" : "reconciled";
      }
      break;
    }
    case "transition_put": {
      const next = structuredClone(payload.transition);
      if (state.transitions.has(next.transition_id)) {
        throw new ConflictError("Duplicate transition_put in WAL.", {
          transition_id: next.transition_id
        });
      }
      assertChangeIdsUnique(state.transitions, next);
      state.transitions.set(next.transition_id, next);
      break;
    }
    case "transition_update": {
      const next = structuredClone(payload.transition);
      const cur = state.transitions.get(next.transition_id);
      if (!cur) {
        throw new NotFoundError("Transition not found during WAL replay.", {
          transition_id: next.transition_id
        });
      }
      assertRetainedIntent(cur, next);
      assertChangeIdsUnique(state.transitions, next);
      state.transitions.set(next.transition_id, next);
      break;
    }
    case "checkpoint": {
      const cp = structuredClone(payload.checkpoint);
      state.checkpoints.set(checkpointKey(cp.namespace, cp.record_id), cp.data);
      break;
    }
  }
}

export class WalDurabilityLog {
  private readonly logPath: string;
  private readonly fsyncEnabled: boolean;
  private faultHooks: WalFaultHooks | undefined;
  private recovery: WalRecoveryResult;

  private constructor(
    logPath: string,
    recovery: WalRecoveryResult,
    options?: { fsync?: boolean; faultHooks?: WalFaultHooks }
  ) {
    this.logPath = logPath;
    this.recovery = recovery;
    this.fsyncEnabled = options?.fsync ?? true;
    this.faultHooks = options?.faultHooks;
  }

  static open(
    logPath: string,
    options?: {
      fsync?: boolean;
      faultHooks?: WalFaultHooks;
      quarantineInFlightOnRestart?: boolean;
    }
  ): WalDurabilityLog {
    if (!logPath) {
      throw new ValidationError("WAL logPath is required.");
    }
    const recovery = recoverFromLog(logPath, {
      ...(options?.quarantineInFlightOnRestart !== undefined
        ? { quarantineInFlightOnRestart: options.quarantineInFlightOnRestart }
        : {})
    });
    return new WalDurabilityLog(resolve(logPath), recovery, options);
  }

  setFaultHooks(hooks: WalFaultHooks | undefined): void {
    this.faultHooks = hooks;
  }

  getLogPath(): string {
    return this.logPath;
  }

  getRecoveryReport(): WalRecoveryResult {
    return {
      ...this.recovery,
      ...(this.recovery.corruption ? { corruption: structuredClone(this.recovery.corruption) } : {}),
      pendingIntents: new Map(
        Array.from(this.recovery.pendingIntents.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      receipts: new Map(
        Array.from(this.recovery.receipts.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      receiptsById: new Map(
        Array.from(this.recovery.receiptsById.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      quarantines: new Map(
        Array.from(this.recovery.quarantines.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      quarantinedOperations: new Set(this.recovery.quarantinedOperations),
      quarantinedAssets: new Set(this.recovery.quarantinedAssets),
      operationRegistry: new Map(
        Array.from(this.recovery.operationRegistry.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      transitions: new Map(
        Array.from(this.recovery.transitions.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      checkpoints: new Map(
        Array.from(this.recovery.checkpoints.entries()).map(([k, v]) => [k, structuredClone(v)])
      )
    };
  }

  isLogQuarantined(): boolean {
    return this.recovery.integrityStatus !== "clean";
  }

  isAssetQuarantined(assetId: string): boolean {
    return this.recovery.quarantinedAssets.has(assetId);
  }

  isOperationQuarantined(operationId: string): boolean {
    return this.recovery.quarantinedOperations.has(operationId);
  }

  getQuarantinedAssets(): string[] {
    return Array.from(this.recovery.quarantinedAssets).sort();
  }

  getQuarantineLocks(): WalQuarantineLock[] {
    return Array.from(this.recovery.quarantines.values()).map((lock) => structuredClone(lock));
  }

  getPendingIntent(operationId: string): WalPendingIntent | null {
    const intent = this.recovery.pendingIntents.get(operationId);
    return intent ? structuredClone(intent) : null;
  }

  getReceipt(operationId: string): WalHistoricalReceipt | null {
    const receipt = this.recovery.receipts.get(operationId);
    return receipt ? structuredClone(receipt) : null;
  }

  getOperationRecord(operationId: string): WalOperationRegistryEntry | null {
    const rec = this.recovery.operationRegistry.get(operationId);
    return rec ? structuredClone(rec) : null;
  }

  getCheckpoint(namespace: string, recordId: string): Record<string, unknown> | null {
    const cp = this.recovery.checkpoints.get(checkpointKey(namespace, recordId));
    return cp ? structuredClone(cp) : null;
  }

  listCheckpoints(namespace: string): Array<{ record_id: string; data: Record<string, unknown> }> {
    const prefix = `${namespace}::`;
    const out: Array<{ record_id: string; data: Record<string, unknown> }> = [];
    for (const [k, v] of this.recovery.checkpoints.entries()) {
      if (k.startsWith(prefix)) {
        out.push({ record_id: k.slice(prefix.length), data: structuredClone(v) });
      }
    }
    return out;
  }

  /** @internal */
  getTransitionMap(): Map<string, ShardTransition> {
    return this.recovery.transitions;
  }

  private assertCleanChainForWrite(): void {
    if (this.recovery.integrityStatus !== "clean") {
      throw new ConflictError(
        `WAL log is quarantined (${this.recovery.integrityStatus}); explicit reconciliation required before appending.`,
        {
          reconciliation_required: true,
          quarantined: true,
          integrity_status: this.recovery.integrityStatus,
          ...(this.recovery.corruption ? { corruption: this.recovery.corruption } : {})
        }
      );
    }
  }

  private assertAssetsUnquarantined(assets: readonly string[]): void {
    for (const assetId of assets) {
      if (this.recovery.quarantinedAssets.has(assetId)) {
        throw new ConflictError(
          `Asset '${assetId}' is quarantined and locked until explicitly reconciled.`,
          {
            asset_id: assetId,
            quarantined: true,
            reconciliation_required: true
          }
        );
      }
    }
  }

  /**
   * One cooperating writer per WAL path, including between Node processes.
   * A crash can leave a lock file; it must be removed only after an operator
   * establishes the prior writer has stopped and inspects the WAL. No PID
   * guessing, timeout-based stealing, or network-filesystem guarantee.
   */
  private withWriterLock<T>(fn: () => T): T {
    mkdirSync(dirname(this.logPath), { recursive: true });
    const lockPath = this.logPath + ".writer-lock";
    let lockFd: number;
    try {
      lockFd = openSync(lockPath, "wx");
    } catch {
      throw new ConflictError("WAL writer lock unavailable; stop other writers or reconcile stale lock offline.", {
        reconciliation_required: true,
        quarantined: true
      });
    }
    try {
      // A second open handle may have recovered an earlier chain head.
      // Do not append against its stale in-memory sequence or truncate a
      // changed file. Same-path POSIX append/truncate writers must cooperate.
      const bytes = existsSync(this.logPath) ? readFileSync(this.logPath) : Buffer.alloc(0);
      const expectedLength = this.recovery.validByteLength +
        (this.recovery.corruption?.tornBytes ?? 0);
      let actualHash = GENESIS_WAL_HASH;
      if (this.recovery.validByteLength > 0 && bytes.length >= this.recovery.validByteLength) {
        const end = this.recovery.validByteLength - 1;
        const start = end > 0 ? bytes.lastIndexOf(0x0a, end - 1) + 1 : 0;
        try {
          actualHash = (JSON.parse(bytes.subarray(start, end).toString("utf8")) as WalEnvelope).entry_hash;
        } catch {
          actualHash = "";
        }
      }
      if (bytes.length !== expectedLength || actualHash !== this.recovery.lastValidHash) {
        this.markWriteUncertain("WAL changed after this handle recovered; reopen for recovery.");
        throw new ConflictError("Stale WAL writer handle; reopen for recovery.", {
          reconciliation_required: true, quarantined: true
        });
      }
      return fn();
    } finally {
      try {
        closeSync(lockFd);
        unlinkSync(lockPath);
      } catch {
        this.markWriteUncertain("WAL writer lock cleanup failed; offline reconciliation required.");
        throw new ConflictError("WAL writer lock cleanup failed.", {
          reconciliation_required: true, quarantined: true
        });
      }
    }
  }

  private markWriteUncertain(reason: string): void {
    this.recovery.integrityStatus = "corrupted_chain";
    this.recovery.quarantined = true;
    this.recovery.corruption = {
      lineNumber: this.recovery.lastValidSeq + 1,
      byteOffset: this.recovery.validByteLength,
      reason,
      tornBytes: 0
    };
  }

  private writeAll(fd: number, data: Buffer, limit: number, envelope: WalEnvelope): void {
    let offset = 0;
    while (offset < limit) {
      const remaining = limit - offset;
      const requested = this.faultHooks?.writeChunkLimit?.(structuredClone(envelope), remaining) ?? remaining;
      if (!Number.isSafeInteger(requested) || requested <= 0) {
        throw new ConflictError("WAL write made no progress.", { reconciliation_required: true });
      }
      const count = writeSync(fd, data, offset, Math.min(remaining, requested));
      if (count <= 0 || count > Math.min(remaining, requested)) {
        throw new ConflictError("WAL write made invalid progress.", { reconciliation_required: true });
      }
      offset += count;
    }
  }

  private appendEnvelope(kind: WalRecordKind, payload: WalPayload): WalEnvelope {
    this.assertCleanChainForWrite();
    return this.withWriterLock(() => this.appendEnvelopeLocked(kind, payload));
  }

  private appendEnvelopeLocked(kind: WalRecordKind, payload: WalPayload): WalEnvelope {
    this.assertCleanChainForWrite();

    const seq = this.recovery.lastValidSeq + 1;
    const prevHash = this.recovery.lastValidHash;
    const recordedAt = nowIso();
    const base = {
      seq,
      prev_hash: prevHash,
      recorded_at: recordedAt,
      kind,
      payload
    };
    const envelope: WalEnvelope = {
      ...base,
      entry_hash: computeEnvelopeHash(base)
    };

    this.faultHooks?.beforeWrite?.(structuredClone(envelope));

    mkdirSync(dirname(this.logPath), { recursive: true });
    const lineBuf = Buffer.from(JSON.stringify(envelope) + "\n", "utf8");
    const tornLimit = this.faultHooks?.simulateTornWriteBytes?.(structuredClone(envelope));

    try {
      const fd = openSync(this.logPath, "a");
      try {
        if (tornLimit !== undefined) {
          const clamped = Math.max(1, Math.min(tornLimit, lineBuf.length - 1));
          this.writeAll(fd, lineBuf, clamped, envelope);
          if (this.fsyncEnabled) fsyncSync(fd);
          throw new ConflictError("Simulated crash during WAL write (torn tail).", {
            reconciliation_required: true, torn_bytes: clamped, seq
          });
        }

        this.writeAll(fd, lineBuf, lineBuf.length, envelope);
        this.faultHooks?.beforeFsync?.(structuredClone(envelope));
        if (this.fsyncEnabled) fsyncSync(fd);
      } finally {
        closeSync(fd);
      }

      // Update in-memory state only after the complete record is written and
      // the configured fsync/close boundary succeeds.
      applyVerifiedEnvelope(envelope, {
        pendingIntents: this.recovery.pendingIntents,
        receipts: this.recovery.receipts,
        receiptsById: this.recovery.receiptsById,
        quarantines: this.recovery.quarantines,
        operationRegistry: this.recovery.operationRegistry,
        transitions: this.recovery.transitions,
        checkpoints: this.recovery.checkpoints
      });
      this.recovery.lastValidSeq = envelope.seq;
      this.recovery.lastValidHash = envelope.entry_hash;
      this.recovery.validRecordsReplayed += 1;
      this.recovery.validByteLength += lineBuf.length;
    } catch (err) {
      // Even a fully written line may have an unknown durability outcome.
      // Never append another sequence from this handle or guess whether the
      // failed operation committed. A fresh restart must recover disk state.
      this.markWriteUncertain("Ambiguous WAL write/flush/close; reopen for recovery.");
      throw new ConflictError("Ambiguous WAL append; reopen for recovery.", {
        reconciliation_required: true, quarantined: true,
        seq, cause: err instanceof Error ? err.message : String(err)
      });
    }

    // Optional post-fsync lost-acknowledgement fault injection (record is durable on disk!)
    this.faultHooks?.afterFsyncBeforeAck?.(structuredClone(envelope));

    return structuredClone(envelope);
  }

  /**
   * Admit a new pending intent or safely check replay/conflict rules.
   * Conflicting operation_id reuse or quarantined operations/assets always fail closed.
   */
  recordPendingIntent(input: {
    operation_id: string;
    intent_hash: string;
    bound_assets: readonly string[];
    state: string;
    timestamp?: string;
    epoch: number;
    operation_type?: string;
    metadata?: Record<string, unknown>;
  }): WalPendingIntent {
    if (!input.operation_id) throw new ValidationError("operation_id is required.");
    if (!input.intent_hash) throw new ValidationError("intent_hash is required.");
    assertNonNegativeEpoch(input.epoch);
    const boundAssets = normalizeAssets(input.bound_assets);

    this.assertCleanChainForWrite();

    const existingOp = this.recovery.operationRegistry.get(input.operation_id);
    if (existingOp) {
      if (existingOp.intent_hash !== input.intent_hash) {
        throw new ConflictError(
          `Conflicting operation_id reuse rejected for '${input.operation_id}'.`,
          {
            operation_id: input.operation_id,
            existing_intent_hash: existingOp.intent_hash,
            attempted_intent_hash: input.intent_hash
          }
        );
      }
      if (this.recovery.quarantinedOperations.has(input.operation_id) || existingOp.status === "quarantined") {
        throw new ConflictError(
          `Operation '${input.operation_id}' is quarantined and requires explicit reconciliation.`,
          {
            operation_id: input.operation_id,
            quarantined: true,
            reconciliation_required: true
          }
        );
      }
      if (existingOp.status === "completed") {
        throw new ConflictError(
          `Operation '${input.operation_id}' already completed with an immutable historical receipt.`,
          {
            operation_id: input.operation_id,
            already_completed: true
          }
        );
      }
      if (existingOp.status === "reconciled") {
        throw new ConflictError(
          `Operation '${input.operation_id}' was already quarantined and reconciled; delayed re-execution rejected.`,
          {
            operation_id: input.operation_id,
            already_reconciled: true
          }
        );
      }
      const existingPending = this.recovery.pendingIntents.get(input.operation_id);
      if (existingPending) {
        return structuredClone(existingPending);
      }
    }

    this.assertAssetsUnquarantined(boundAssets);

    const intent: WalPendingIntent = {
      operation_id: input.operation_id,
      intent_hash: input.intent_hash,
      bound_assets: boundAssets,
      state: input.state,
      timestamp: input.timestamp ?? nowIso(),
      epoch: input.epoch,
      ...(input.operation_type !== undefined ? { operation_type: input.operation_type } : {}),
      ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {})
    };

    this.appendEnvelope("pending_intent", { kind: "pending_intent", intent });
    return structuredClone(intent);
  }

  /**
   * Idempotent admission boundary:
   * - Returns `{ disposition: "replayed", receipt }` if `operation_id` already finalized with matching `intent_hash`.
   * - Throws `ConflictError` if `operation_id` conflicts, is quarantined, or touches quarantined assets.
   * - Otherwise persists a new pending intent and returns `{ disposition: "admitted", pending }`.
   */
  admitOrReplay(input: {
    operation_id: string;
    intent_hash: string;
    bound_assets: readonly string[];
    state: string;
    timestamp?: string;
    epoch: number;
    operation_type?: string;
    metadata?: Record<string, unknown>;
  }):
    | { disposition: "admitted"; pending: WalPendingIntent }
    | { disposition: "replayed"; receipt: WalHistoricalReceipt } {
    if (!input.operation_id) throw new ValidationError("operation_id is required.");
    if (!input.intent_hash) throw new ValidationError("intent_hash is required.");
    assertNonNegativeEpoch(input.epoch);
    const boundAssets = normalizeAssets(input.bound_assets);

    this.assertCleanChainForWrite();

    const existingOp = this.recovery.operationRegistry.get(input.operation_id);
    if (existingOp) {
      if (existingOp.intent_hash !== input.intent_hash) {
        throw new ConflictError(
          `Conflicting operation_id reuse rejected for '${input.operation_id}'.`,
          {
            operation_id: input.operation_id,
            existing_intent_hash: existingOp.intent_hash,
            attempted_intent_hash: input.intent_hash
          }
        );
      }
      if (this.recovery.quarantinedOperations.has(input.operation_id) || existingOp.status === "quarantined") {
        throw new ConflictError(
          `Operation '${input.operation_id}' is quarantined and requires explicit reconciliation.`,
          {
            operation_id: input.operation_id,
            quarantined: true,
            reconciliation_required: true
          }
        );
      }
      const existingReceipt = this.recovery.receipts.get(input.operation_id);
      if (existingReceipt) {
        return { disposition: "replayed", receipt: structuredClone(existingReceipt) };
      }
      if (existingOp.status === "reconciled") {
        throw new ConflictError(
          `Operation '${input.operation_id}' was already quarantined and reconciled; delayed re-execution rejected.`,
          {
            operation_id: input.operation_id,
            already_reconciled: true
          }
        );
      }
      const existingPending = this.recovery.pendingIntents.get(input.operation_id);
      if (existingPending) {
        return { disposition: "admitted", pending: structuredClone(existingPending) };
      }
    }

    const pending = this.recordPendingIntent({ ...input, bound_assets: boundAssets });
    return { disposition: "admitted", pending };
  }

  commitReceipt(input: {
    receipt_id: string;
    operation_id: string;
    intent_hash: string;
    bound_assets: readonly string[];
    outcome: string;
    timestamp?: string;
    epoch: number;
    payload?: Record<string, unknown>;
  }): WalHistoricalReceipt {
    if (!input.receipt_id) throw new ValidationError("receipt_id is required.");
    if (!input.operation_id) throw new ValidationError("operation_id is required.");
    if (!input.intent_hash) throw new ValidationError("intent_hash is required.");
    assertNonNegativeEpoch(input.epoch);
    const boundAssets = normalizeAssets(input.bound_assets);

    this.assertCleanChainForWrite();

    if (this.recovery.quarantinedOperations.has(input.operation_id)) {
      throw new ConflictError(
        `Cannot commit receipt for quarantined operation '${input.operation_id}'; reconcile first.`,
        { operation_id: input.operation_id, quarantined: true, reconciliation_required: true }
      );
    }

    const existingOp = this.recovery.operationRegistry.get(input.operation_id);
    if (existingOp && existingOp.intent_hash !== input.intent_hash) {
      throw new ConflictError(
        `Receipt intent_hash conflicts with recorded operation '${input.operation_id}'.`,
        { operation_id: input.operation_id }
      );
    }

    const existingReceipt = this.recovery.receipts.get(input.operation_id);
    if (existingReceipt) {
      if (
        existingReceipt.receipt_id === input.receipt_id &&
        existingReceipt.intent_hash === input.intent_hash &&
        existingReceipt.outcome === input.outcome &&
        existingReceipt.epoch === input.epoch
      ) {
        return structuredClone(existingReceipt);
      }
      throw new ConflictError(
        `Immutable historical receipt already exists for operation '${input.operation_id}'.`,
        { operation_id: input.operation_id, receipt_id: existingReceipt.receipt_id }
      );
    }

    const existingById = this.recovery.receiptsById.get(input.receipt_id);
    if (existingById && existingById.operation_id !== input.operation_id) {
      throw new ConflictError("receipt_id is already bound to a different operation.", {
        receipt_id: input.receipt_id
      });
    }

    const receipt: WalHistoricalReceipt = {
      receipt_id: input.receipt_id,
      operation_id: input.operation_id,
      intent_hash: input.intent_hash,
      bound_assets: boundAssets,
      outcome: input.outcome,
      timestamp: input.timestamp ?? nowIso(),
      epoch: input.epoch,
      ...(input.payload !== undefined ? { payload: structuredClone(input.payload) } : {})
    };

    this.appendEnvelope("receipt", { kind: "receipt", receipt });
    return structuredClone(receipt);
  }

  resolvePendingIntent(input: {
    operation_id: string;
    resolution: "completed" | "rolled_back" | "quarantined";
    resolved_at?: string;
    receipt_id?: string;
  }): void {
    this.assertCleanChainForWrite();
    this.appendEnvelope("resolve_intent", {
      kind: "resolve_intent",
      operation_id: input.operation_id,
      resolution: input.resolution,
      resolved_at: input.resolved_at ?? nowIso(),
      ...(input.receipt_id !== undefined ? { receipt_id: input.receipt_id } : {})
    });
  }

  quarantineOperation(input: {
    quarantine_id?: string;
    operation_id: string;
    intent_hash?: string;
    bound_assets: readonly string[];
    reason: string;
    stage: string;
    timestamp?: string;
    epoch: number;
  }): WalQuarantineLock {
    if (!input.operation_id) throw new ValidationError("operation_id is required.");
    if (!input.reason) throw new ValidationError("quarantine reason is required.");
    assertNonNegativeEpoch(input.epoch);
    const boundAssets = normalizeAssets(input.bound_assets);
    const quarantineId = input.quarantine_id ?? `quar_${input.operation_id}_${input.stage}`;

    this.assertCleanChainForWrite();

    const lock: WalQuarantineLock = {
      quarantine_id: quarantineId,
      operation_id: input.operation_id,
      ...(input.intent_hash !== undefined ? { intent_hash: input.intent_hash } : {}),
      bound_assets: boundAssets,
      reason: input.reason,
      stage: input.stage,
      timestamp: input.timestamp ?? nowIso(),
      epoch: input.epoch,
      status: "quarantined"
    };

    this.appendEnvelope("quarantine_lock", { kind: "quarantine_lock", lock });
    this.recovery.quarantinedOperations.add(lock.operation_id);
    for (const assetId of lock.bound_assets) {
      this.recovery.quarantinedAssets.add(assetId);
    }
    this.recovery.quarantined = true;
    return structuredClone(lock);
  }

  /**
   * Explicitly reconciles a torn-tail WAL after archiving forensic corruption details.
   * Truncates ONLY the unverified corrupt tail bytes at `validByteLength`, seals the log
   * with a hash-chained `quarantine_reconcile` record, and lifts `__wal_tail_quarantine__`.
   * Any operation-level quarantine locks remain locked until individually reconciled.
   */
  reconcileTornTail(input: {
    reconciled_by: string;
    reconciliation_ref: string;
    resolution?: string;
  }): WalQuarantineLock {
    if (!input.reconciled_by || !input.reconciliation_ref) {
      throw new ValidationError("reconciled_by and reconciliation_ref are required.");
    }
    if (this.recovery.integrityStatus === "corrupted_chain") {
      throw new ConflictError(
        "Mid-log hash-chain corruption cannot be truncated; forensic rebuild required.",
        { integrity_status: this.recovery.integrityStatus }
      );
    }
    if (this.recovery.integrityStatus !== "torn_tail") {
      throw new ConflictError("Log does not have a torn tail to reconcile.");
    }

    const tailLock = this.recovery.quarantines.get(TAIL_QUARANTINE_ID);
    if (!tailLock) {
      throw new NotFoundError("Tail quarantine record not found.");
    }

    return this.withWriterLock(() => {
      // Truncate strictly back to the last verified `\n`-terminated hash-chained record
      try {
        truncateSync(this.logPath, this.recovery.validByteLength);
      } catch {
        this.markWriteUncertain("Ambiguous WAL truncation; reopen for recovery.");
        throw new ConflictError("Ambiguous WAL truncation.", {
          reconciliation_required: true, quarantined: true
        });
      }
      this.recovery.integrityStatus = "clean";
      delete this.recovery.corruption;

      const reconciledAt = nowIso();
      const resolution = input.resolution ?? "truncated_torn_tail_and_quarantined_inflight";

      // Materialize any auto-quarantined in-flight intents as durable quarantine_lock entries
      // before lifting the tail lock so they remain durably quarantined across future restarts.
      for (const [id, lock] of this.recovery.quarantines.entries()) {
        if (id !== TAIL_QUARANTINE_ID && id.startsWith("auto_restart_") && lock.status === "quarantined") {
          this.appendEnvelopeLocked("quarantine_lock", { kind: "quarantine_lock", lock: structuredClone(lock) });
        }
      }

      // If the tail lock was clean of unrelated assets, reconcile the tail marker now
      this.appendEnvelopeLocked("quarantine_reconcile", {
        kind: "quarantine_reconcile",
        quarantine_id: TAIL_QUARANTINE_ID,
        operation_id: tailLock.operation_id,
        reconciled_at: reconciledAt,
        reconciled_by: input.reconciled_by,
        resolution,
        reconciliation_ref: input.reconciliation_ref
      });

      // Recompute active quarantine sets from durable locks
      this.recomputeQuarantineSets();
      return structuredClone(this.recovery.quarantines.get(TAIL_QUARANTINE_ID)!);
    });
  }

  /**
   * Explicitly reconciles a quarantined operation (including restart-promoted in-flight ops),
   * optionally recording a verified immutable receipt if the operation actually completed.
   */
  reconcileQuarantine(input: {
    quarantine_id?: string;
    operation_id: string;
    reconciled_by: string;
    reconciliation_ref: string;
    resolution: "commit_verified" | "rollback_verified" | "operator_cleared";
    receipt?: {
      receipt_id: string;
      intent_hash: string;
      bound_assets: readonly string[];
      outcome: string;
      epoch: number;
      payload?: Record<string, unknown>;
    };
  }): WalQuarantineLock {
    this.assertCleanChainForWrite();
    if (!input.operation_id) throw new ValidationError("operation_id is required.");
    if (!input.reconciled_by || !input.reconciliation_ref) {
      throw new ValidationError("reconciled_by and reconciliation_ref are required.");
    }

    const matchingLocks = Array.from(this.recovery.quarantines.values()).filter((lock) => {
      if (input.quarantine_id) {
        return lock.quarantine_id === input.quarantine_id;
      }
      return lock.operation_id === input.operation_id && lock.status === "quarantined";
    });

    if (matchingLocks.length === 0) {
      throw new NotFoundError("No active quarantine lock found for operation.", {
        operation_id: input.operation_id,
        ...(input.quarantine_id ? { quarantine_id: input.quarantine_id } : {})
      });
    }

    const reconciledAt = nowIso();
    for (const lock of matchingLocks) {
      if (lock.status !== "quarantined") continue;
      // Ensure auto-restart quarantine is durably persisted before reconciling it
      if (lock.quarantine_id.startsWith("auto_restart_")) {
        this.appendEnvelope("quarantine_lock", { kind: "quarantine_lock", lock: structuredClone(lock) });
      }
      this.appendEnvelope("quarantine_reconcile", {
        kind: "quarantine_reconcile",
        quarantine_id: lock.quarantine_id,
        operation_id: lock.operation_id,
        reconciled_at: reconciledAt,
        reconciled_by: input.reconciled_by,
        resolution: input.resolution,
        reconciliation_ref: input.reconciliation_ref
      });
    }

    this.recomputeQuarantineSets();

    if (input.resolution === "commit_verified" && input.receipt) {
      this.commitReceipt({
        receipt_id: input.receipt.receipt_id,
        operation_id: input.operation_id,
        intent_hash: input.receipt.intent_hash,
        bound_assets: input.receipt.bound_assets,
        outcome: input.receipt.outcome,
        epoch: input.receipt.epoch,
        ...(input.receipt.payload !== undefined ? { payload: input.receipt.payload } : {})
      });
    }

    const target = matchingLocks[0]!;
    return structuredClone(this.recovery.quarantines.get(target.quarantine_id)!);
  }

  appendCheckpoint(namespace: string, recordId: string, data: Record<string, unknown>): void {
    if (!namespace || !recordId) {
      throw new ValidationError("Checkpoint namespace and record_id are required.");
    }
    this.appendEnvelope("checkpoint", {
      kind: "checkpoint",
      checkpoint: {
        namespace,
        record_id: recordId,
        data: structuredClone(data),
        timestamp: nowIso()
      }
    });
  }

  appendTransitionPut(transition: ShardTransition): void {
    this.appendEnvelope("transition_put", {
      kind: "transition_put",
      transition: structuredClone(transition)
    });
  }

  appendTransitionUpdate(transition: ShardTransition): void {
    this.appendEnvelope("transition_update", {
      kind: "transition_update",
      transition: structuredClone(transition)
    });
  }

  private recomputeQuarantineSets(): void {
    this.recovery.quarantinedOperations.clear();
    this.recovery.quarantinedAssets.clear();

    for (const lock of this.recovery.quarantines.values()) {
      if (lock.status === "quarantined") {
        this.recovery.quarantinedOperations.add(lock.operation_id);
        for (const assetId of lock.bound_assets) {
          this.recovery.quarantinedAssets.add(assetId);
        }
      }
    }

    this.recovery.quarantined =
      this.recovery.integrityStatus !== "clean" ||
      this.recovery.quarantinedOperations.size > 0 ||
      this.recovery.quarantinedAssets.size > 0;
  }
}
