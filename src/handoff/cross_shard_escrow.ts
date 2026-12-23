// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { ConflictError, NotFoundError, SecurityError, ValidationError } from "../core/errors.js";
import { nowIso } from "../core/time.js";
import {
  WalDurabilityLog,
  computeIntentHash,
  computeSha256Hex
} from "../adapters/wal_durability.js";

export type ShardAssetStatus =
  | "active"
  | "escrowed"
  | "committed"
  | "tombstoned"
  | "quarantined";

export type CrossShardTransferState =
  | "NONE"
  | "PREPARE_ESCROW"
  | "HANDOFF_COMMIT"
  | "FINALIZE_RELEASE"
  | "QUARANTINE"
  | "ROLLED_BACK";

export interface ShardAssetRecord {
  asset_id: string;
  owner_id: string;
  shard_id: string;
  status: ShardAssetStatus;
  fencing_epoch: number;
  active_transfer_id?: string;
  escrow_id?: string;
  quarantine_reason?: string;
  metadata?: Record<string, unknown>;
  version: number;
}

export interface EscrowHandoffReceipt {
  transfer_id: string;
  asset_id: string;
  owner_id: string;
  from_shard: string;
  to_shard: string;
  epoch: number;
  escrow_id: string;
  asset_snapshot_hash: string;
  prepared_at: string;
  escrow_receipt_digest: string;
}

export interface HandoffCommitAck {
  transfer_id: string;
  asset_id: string;
  from_shard: string;
  to_shard: string;
  epoch: number;
  escrow_receipt_digest: string;
  committed_at: string;
  ack_digest: string;
}

export interface FinalizeReleaseProof {
  transfer_id: string;
  asset_id: string;
  from_shard: string;
  to_shard: string;
  epoch: number;
  escrow_receipt_digest: string;
  ack_digest: string;
  released_at: string;
  release_digest: string;
}

export interface CrossShardTransferRecord {
  transfer_id: string;
  asset_id: string;
  owner_id: string;
  from_shard: string;
  to_shard: string;
  epoch: number;
  state: CrossShardTransferState;
  escrow_receipt?: EscrowHandoffReceipt;
  handoff_ack?: HandoffCommitAck;
  release_proof?: FinalizeReleaseProof;
  quarantine_reason?: string;
  quarantined_stage?: string;
  reconciled_at?: string;
  reconciliation_ref?: string;
}

export interface AssetConservationReport {
  asset_id: string;
  conserved: boolean;
  effective_supply: number;
  active_shards: string[];
  escrowed_shards: string[];
  committed_shards: string[];
  quarantined_shards: string[];
  tombstoned_shards: string[];
  violation_reason?: string;
}

export interface HandoffFaultSchedule {
  partitionAToB?: boolean;
  partitionBToA?: boolean;
  partitionReleaseActivation?: boolean;
  lostAckPrepare?: boolean;
  lostAckHandoffCommit?: boolean;
  lostAckFinalizeRelease?: boolean;
  tamperEpochOnCommit?: number;
  tamperDigestOnCommit?: string;
  tamperEpochOnRelease?: number;
  tamperAckDigestOnRelease?: string;
}

export function computeEscrowReceiptDigest(
  receipt: Omit<EscrowHandoffReceipt, "escrow_receipt_digest">
): string {
  return computeSha256Hex({
    transfer_id: receipt.transfer_id,
    asset_id: receipt.asset_id,
    owner_id: receipt.owner_id,
    from_shard: receipt.from_shard,
    to_shard: receipt.to_shard,
    epoch: receipt.epoch,
    escrow_id: receipt.escrow_id,
    asset_snapshot_hash: receipt.asset_snapshot_hash,
    prepared_at: receipt.prepared_at
  });
}

export function computeHandoffAckDigest(
  ack: Omit<HandoffCommitAck, "ack_digest">
): string {
  return computeSha256Hex({
    transfer_id: ack.transfer_id,
    asset_id: ack.asset_id,
    from_shard: ack.from_shard,
    to_shard: ack.to_shard,
    epoch: ack.epoch,
    escrow_receipt_digest: ack.escrow_receipt_digest,
    committed_at: ack.committed_at
  });
}

export function computeReleaseProofDigest(
  proof: Omit<FinalizeReleaseProof, "release_digest">
): string {
  return computeSha256Hex({
    transfer_id: proof.transfer_id,
    asset_id: proof.asset_id,
    from_shard: proof.from_shard,
    to_shard: proof.to_shard,
    epoch: proof.epoch,
    escrow_receipt_digest: proof.escrow_receipt_digest,
    ack_digest: proof.ack_digest,
    released_at: proof.released_at
  });
}

function assertPositiveEpoch(epoch: number): void {
  if (!Number.isInteger(epoch) || epoch < 1) {
    throw new ValidationError("Fencing epoch must be a positive integer (>= 1).", { epoch });
  }
}

const NS_ASSET = "shard_asset";
const NS_EPOCH = "shard_epoch";
const NS_ESCROW_RECEIPT = "shard_escrow_receipt";
const NS_HANDOFF_ACK = "shard_handoff_ack";
const NS_RELEASE_PROOF = "shard_release_proof";

export class ShardCustodyNode {
  public readonly shardId: string;
  private readonly wal: WalDurabilityLog | undefined;
  private readonly assets = new Map<string, ShardAssetRecord>();
  private readonly fencedEpochs = new Map<string, number>();
  private readonly escrowReceipts = new Map<string, EscrowHandoffReceipt>();
  private readonly handoffAcks = new Map<string, HandoffCommitAck>();
  private readonly releaseProofs = new Map<string, FinalizeReleaseProof>();

  constructor(shardId: string, wal?: WalDurabilityLog) {
    if (!shardId) throw new ValidationError("shardId is required.");
    this.shardId = shardId;
    this.wal = wal;
    if (this.wal) {
      this.recoverFromWal();
    }
  }

  static open(shardId: string, walPath: string, options?: { fsync?: boolean }): ShardCustodyNode {
    const wal = WalDurabilityLog.open(walPath, options);
    return new ShardCustodyNode(shardId, wal);
  }

  getWal(): WalDurabilityLog | undefined {
    return this.wal;
  }

  private recoverFromWal(): void {
    if (!this.wal) return;
    const report = this.wal.getRecoveryReport();

    for (const { data } of this.wal.listCheckpoints(NS_EPOCH)) {
      const assetId = data.asset_id as string;
      const epoch = data.epoch as number;
      if (assetId && typeof epoch === "number") {
        this.fencedEpochs.set(assetId, Math.max(this.fencedEpochs.get(assetId) ?? 0, epoch));
      }
    }

    for (const { data } of this.wal.listCheckpoints(NS_ESCROW_RECEIPT)) {
      const rec = data as unknown as EscrowHandoffReceipt;
      this.escrowReceipts.set(rec.transfer_id, structuredClone(rec));
    }

    for (const { data } of this.wal.listCheckpoints(NS_HANDOFF_ACK)) {
      const ack = data as unknown as HandoffCommitAck;
      this.handoffAcks.set(ack.transfer_id, structuredClone(ack));
    }

    for (const { data } of this.wal.listCheckpoints(NS_RELEASE_PROOF)) {
      const proof = data as unknown as FinalizeReleaseProof;
      this.releaseProofs.set(proof.transfer_id, structuredClone(proof));
    }

    for (const { data } of this.wal.listCheckpoints(NS_ASSET)) {
      const record = structuredClone(data as unknown as ShardAssetRecord);
      // Fail-closed across restarts: any quarantined WAL/asset or non-terminal in-flight
      // state ("escrowed" or "committed") freezes as quarantined until explicitly reconciled.
      const opQuarantined =
        record.active_transfer_id !== undefined &&
        report.quarantinedOperations.has(record.active_transfer_id);
      const assetQuarantined = report.quarantinedAssets.has(record.asset_id);
      const inFlightAcrossRestart =
        record.status === "escrowed" || record.status === "committed";

      if (
        record.status !== "tombstoned" &&
        (report.integrityStatus !== "clean" ||
          opQuarantined ||
          assetQuarantined ||
          inFlightAcrossRestart)
      ) {
        record.status = "quarantined";
        record.quarantine_reason =
          record.quarantine_reason ??
          "In-flight or ambiguous handoff state frozen across restart; reconciliation required.";
      }
      this.assets.set(record.asset_id, record);
    }

    // Also freeze any asset mentioned only in WAL quarantine locks
    for (const assetId of report.quarantinedAssets) {
      const existing = this.assets.get(assetId);
      if (existing && existing.status !== "tombstoned" && existing.status !== "quarantined") {
        existing.status = "quarantined";
        existing.quarantine_reason =
          existing.quarantine_reason ?? "Quarantined during WAL recovery.";
      }
    }
  }

  private persistAsset(record: ShardAssetRecord): void {
    const copy = structuredClone(record);
    this.assets.set(record.asset_id, copy);
    this.wal?.appendCheckpoint(NS_ASSET, record.asset_id, copy as unknown as Record<string, unknown>);
  }

  private persistEpoch(assetId: string, epoch: number): void {
    const next = Math.max(this.fencedEpochs.get(assetId) ?? 0, epoch);
    this.fencedEpochs.set(assetId, next);
    this.wal?.appendCheckpoint(NS_EPOCH, assetId, { asset_id: assetId, epoch: next });
  }

  getAsset(assetId: string): ShardAssetRecord | null {
    const rec = this.assets.get(assetId);
    return rec ? structuredClone(rec) : null;
  }

  listAssets(): ShardAssetRecord[] {
    return Array.from(this.assets.values()).map((a) => structuredClone(a));
  }

  getFencedEpoch(assetId: string): number {
    return this.fencedEpochs.get(assetId) ?? 0;
  }

  getEscrowReceipt(transferId: string): EscrowHandoffReceipt | null {
    const r = this.escrowReceipts.get(transferId);
    return r ? structuredClone(r) : null;
  }

  getHandoffAck(transferId: string): HandoffCommitAck | null {
    const a = this.handoffAcks.get(transferId);
    return a ? structuredClone(a) : null;
  }

  getReleaseProof(transferId: string): FinalizeReleaseProof | null {
    const p = this.releaseProofs.get(transferId);
    return p ? structuredClone(p) : null;
  }

  seedAsset(input: {
    asset_id: string;
    owner_id: string;
    epoch?: number;
    metadata?: Record<string, unknown>;
  }): ShardAssetRecord {
    if (!input.asset_id || !input.owner_id) {
      throw new ValidationError("asset_id and owner_id are required.");
    }
    if (this.assets.has(input.asset_id)) {
      throw new ConflictError("Asset already seeded on shard.", {
        shard_id: this.shardId,
        asset_id: input.asset_id
      });
    }
    const epoch = input.epoch ?? 0;
    if (!Number.isInteger(epoch) || epoch < 0) {
      throw new ValidationError("Initial epoch must be a non-negative integer.");
    }
    const record: ShardAssetRecord = {
      asset_id: input.asset_id,
      owner_id: input.owner_id,
      shard_id: this.shardId,
      status: "active",
      fencing_epoch: epoch,
      ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {}),
      version: 1
    };
    this.persistEpoch(input.asset_id, epoch);
    this.persistAsset(record);
    return structuredClone(record);
  }

  /**
   * Updates owner_id on an active, unquarantined local asset (e.g., settled intra-shard trade).
   */
  updateActiveOwner(assetId: string, expectedOwnerId: string, nextOwnerId: string): ShardAssetRecord {
    if (!assetId || !expectedOwnerId || !nextOwnerId) {
      throw new ValidationError("assetId, expectedOwnerId, and nextOwnerId are required.");
    }
    this.assertWalWritable(assetId);
    const asset = this.assets.get(assetId);
    if (!asset) {
      throw new NotFoundError("Asset not found on shard for owner update.", {
        shard_id: this.shardId,
        asset_id: assetId
      });
    }
    if (asset.status === "quarantined") {
      throw new ConflictError("Cannot change owner of quarantined asset.", {
        asset_id: assetId,
        quarantined: true,
        reconciliation_required: true
      });
    }
    if (asset.status !== "active") {
      throw new ConflictError(`Asset must be active to update owner (status=${asset.status}).`, {
        asset_id: assetId,
        status: asset.status
      });
    }
    if (asset.owner_id !== expectedOwnerId) {
      throw new SecurityError("Expected owner mismatch during local owner update.", {
        asset_id: assetId
      });
    }
    const updated: ShardAssetRecord = {
      ...asset,
      owner_id: nextOwnerId,
      version: asset.version + 1
    };
    this.persistAsset(updated);
    return structuredClone(updated);
  }

  private assertWalWritable(assetId?: string): void {
    if (!this.wal) return;
    if (this.wal.isLogQuarantined()) {
      throw new ConflictError("Shard WAL is quarantined; explicit reconciliation required.", {
        shard_id: this.shardId,
        quarantined: true,
        reconciliation_required: true
      });
    }
    if (assetId && this.wal.isAssetQuarantined(assetId)) {
      throw new ConflictError("Asset is quarantined in shard WAL.", {
        shard_id: this.shardId,
        asset_id: assetId,
        quarantined: true,
        reconciliation_required: true
      });
    }
  }

  /**
   * Step 1: PREPARE_ESCROW (Shard A locks asset in escrow under fencing epoch E).
   */
  prepareEscrow(input: {
    transfer_id: string;
    asset_id: string;
    owner_id: string;
    to_shard: string;
    epoch: number;
  }): EscrowHandoffReceipt {
    if (!input.transfer_id || !input.asset_id || !input.owner_id || !input.to_shard) {
      throw new ValidationError("transfer_id, asset_id, owner_id, and to_shard are required.");
    }
    if (input.to_shard === this.shardId) {
      throw new ValidationError("Cross-shard handoff requires a distinct destination shard.");
    }
    assertPositiveEpoch(input.epoch);
    this.assertWalWritable(input.asset_id);

    const existingReceipt = this.escrowReceipts.get(input.transfer_id);
    if (existingReceipt) {
      const fenced = this.getFencedEpoch(input.asset_id);
      if (input.epoch < fenced) {
        throw new ConflictError("Stale fencing epoch rejected on PREPARE_ESCROW replay.", {
          stale_epoch: true,
          received_epoch: input.epoch,
          fenced_epoch: fenced
        });
      }
      const sameIntent =
        existingReceipt.asset_id === input.asset_id &&
        existingReceipt.owner_id === input.owner_id &&
        existingReceipt.to_shard === input.to_shard &&
        existingReceipt.epoch === input.epoch;
      if (!sameIntent) {
        this.quarantineAsset({
          asset_id: existingReceipt.asset_id,
          transfer_id: input.transfer_id,
          epoch: Math.max(input.epoch, fenced),
          reason: "Conflicting PREPARE_ESCROW intent for transfer_id.",
          stage: "PREPARE_ESCROW"
        });
        throw new ConflictError("Conflicting PREPARE_ESCROW intent; asset quarantined.", {
          transfer_id: input.transfer_id,
          quarantined: true
        });
      }
      const current = this.assets.get(input.asset_id);
      if (current?.status === "quarantined") {
        throw new ConflictError("Asset is quarantined; reconciliation required.", {
          asset_id: input.asset_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
      if (current?.status === "escrowed" && current.active_transfer_id === input.transfer_id) {
        return structuredClone(existingReceipt);
      }
      throw new ConflictError("Transfer already progressed beyond PREPARE_ESCROW.", {
        transfer_id: input.transfer_id,
        status: current?.status
      });
    }

    const asset = this.assets.get(input.asset_id);
    if (!asset) {
      throw new NotFoundError("Asset not found on source shard.", {
        shard_id: this.shardId,
        asset_id: input.asset_id
      });
    }
    if (asset.status === "quarantined") {
      throw new ConflictError("Asset is quarantined on source shard; reconciliation required.", {
        asset_id: input.asset_id,
        quarantined: true,
        reconciliation_required: true
      });
    }
    if (asset.owner_id !== input.owner_id) {
      throw new SecurityError("Asset owner does not match transfer request.", {
        asset_id: input.asset_id
      });
    }

    const fenced = this.getFencedEpoch(input.asset_id);
    if (input.epoch <= fenced) {
      throw new ConflictError(
        `Stale fencing epoch ${input.epoch}; shard already fenced at epoch ${fenced}.`,
        {
          stale_epoch: true,
          received_epoch: input.epoch,
          fenced_epoch: fenced
        }
      );
    }

    if (asset.status !== "active") {
      throw new ConflictError(`Asset must be active to escrow; current status: ${asset.status}.`, {
        asset_id: input.asset_id,
        status: asset.status
      });
    }

    const escrowId = `esc_${computeSha256Hex({ transfer_id: input.transfer_id, epoch: input.epoch }).slice(0, 20)}`;
    const assetSnapshotHash = computeSha256Hex({
      asset_id: asset.asset_id,
      owner_id: asset.owner_id,
      metadata: asset.metadata ?? {},
      version: asset.version
    });
    const preparedAt = nowIso();
    const baseReceipt = {
      transfer_id: input.transfer_id,
      asset_id: asset.asset_id,
      owner_id: asset.owner_id,
      from_shard: this.shardId,
      to_shard: input.to_shard,
      epoch: input.epoch,
      escrow_id: escrowId,
      asset_snapshot_hash: assetSnapshotHash,
      prepared_at: preparedAt
    };
    const receipt: EscrowHandoffReceipt = {
      ...baseReceipt,
      escrow_receipt_digest: computeEscrowReceiptDigest(baseReceipt)
    };

    const intentHash = computeIntentHash({
      phase: "PREPARE_ESCROW",
      transfer_id: input.transfer_id,
      asset_id: asset.asset_id,
      owner_id: asset.owner_id,
      from_shard: this.shardId,
      to_shard: input.to_shard,
      epoch: input.epoch
    });

    this.wal?.recordPendingIntent({
      operation_id: input.transfer_id,
      intent_hash: intentHash,
      bound_assets: [asset.asset_id],
      state: "PREPARE_ESCROW",
      epoch: input.epoch,
      operation_type: "cross_shard_prepare"
    });

    this.escrowReceipts.set(receipt.transfer_id, structuredClone(receipt));
    this.wal?.appendCheckpoint(
      NS_ESCROW_RECEIPT,
      receipt.transfer_id,
      receipt as unknown as Record<string, unknown>
    );
    this.persistEpoch(asset.asset_id, input.epoch);

    const updated: ShardAssetRecord = {
      ...asset,
      status: "escrowed",
      fencing_epoch: input.epoch,
      active_transfer_id: input.transfer_id,
      escrow_id: escrowId,
      version: asset.version + 1
    };
    this.persistAsset(updated);

    return structuredClone(receipt);
  }

  /**
   * Step 2: HANDOFF_COMMIT (Shard B accepts transfer only with valid epoch E + escrow receipt digest).
   */
  handoffCommit(input: { receipt: EscrowHandoffReceipt; metadata?: Record<string, unknown> }): HandoffCommitAck {
    const { receipt } = input;
    if (!receipt || !receipt.transfer_id || !receipt.asset_id) {
      throw new ValidationError("Valid EscrowHandoffReceipt is required.");
    }
    if (receipt.to_shard !== this.shardId || receipt.from_shard === this.shardId) {
      throw new ValidationError("Escrow receipt destination shard does not match this shard.");
    }
    assertPositiveEpoch(receipt.epoch);
    this.assertWalWritable(receipt.asset_id);

    const fenced = this.getFencedEpoch(receipt.asset_id);
    if (receipt.epoch < fenced) {
      throw new ConflictError(
        `Stale fencing epoch ${receipt.epoch} rejected on HANDOFF_COMMIT (fenced at ${fenced}).`,
        {
          stale_epoch: true,
          received_epoch: receipt.epoch,
          fenced_epoch: fenced
        }
      );
    }

    const expectedDigest = computeEscrowReceiptDigest({
      transfer_id: receipt.transfer_id,
      asset_id: receipt.asset_id,
      owner_id: receipt.owner_id,
      from_shard: receipt.from_shard,
      to_shard: receipt.to_shard,
      epoch: receipt.epoch,
      escrow_id: receipt.escrow_id,
      asset_snapshot_hash: receipt.asset_snapshot_hash,
      prepared_at: receipt.prepared_at
    });

    if (receipt.escrow_receipt_digest !== expectedDigest) {
      this.quarantineAsset({
        asset_id: receipt.asset_id,
        transfer_id: receipt.transfer_id,
        epoch: Math.max(receipt.epoch, fenced),
        reason: "Escrow receipt digest mismatch on HANDOFF_COMMIT.",
        stage: "HANDOFF_COMMIT"
      });
      throw new ConflictError("Escrow receipt digest mismatch; destination quarantined.", {
        quarantined: true,
        reconciliation_required: true,
        digest_mismatch: true
      });
    }

    const existingAck = this.handoffAcks.get(receipt.transfer_id);
    if (existingAck) {
      const sameTransfer =
        existingAck.asset_id === receipt.asset_id &&
        existingAck.from_shard === receipt.from_shard &&
        existingAck.to_shard === receipt.to_shard &&
        existingAck.epoch === receipt.epoch &&
        existingAck.escrow_receipt_digest === receipt.escrow_receipt_digest;
      if (!sameTransfer) {
        this.quarantineAsset({
          asset_id: receipt.asset_id,
          transfer_id: receipt.transfer_id,
          epoch: Math.max(receipt.epoch, fenced),
          reason: "Conflicting HANDOFF_COMMIT receipt for transfer_id.",
          stage: "HANDOFF_COMMIT"
        });
        throw new ConflictError("Conflicting HANDOFF_COMMIT receipt; quarantined.", {
          quarantined: true,
          reconciliation_required: true
        });
      }
      const existingAsset = this.assets.get(receipt.asset_id);
      if (existingAsset?.status === "quarantined") {
        throw new ConflictError("Asset is quarantined on destination shard.", {
          asset_id: receipt.asset_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
      if (existingAsset?.status === "committed" && existingAsset.active_transfer_id === receipt.transfer_id) {
        return structuredClone(existingAck);
      }
      throw new ConflictError("Stale replay of already-finalized HANDOFF_COMMIT rejected.", {
        stale_epoch: true,
        transfer_id: receipt.transfer_id,
        status: existingAsset?.status
      });
    }

    if (receipt.epoch <= fenced) {
      throw new ConflictError(
        `Stale fencing epoch ${receipt.epoch} rejected on HANDOFF_COMMIT (fenced at ${fenced}).`,
        {
          stale_epoch: true,
          received_epoch: receipt.epoch,
          fenced_epoch: fenced
        }
      );
    }

    const currentAsset = this.assets.get(receipt.asset_id);
    if (currentAsset) {
      if (currentAsset.status === "quarantined") {
        throw new ConflictError("Asset is quarantined on destination shard.", {
          asset_id: receipt.asset_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
      if (currentAsset.status !== "tombstoned") {
        // Asset is already active/escrowed/committed on destination — halt to prevent duplication!
        this.quarantineAsset({
          asset_id: receipt.asset_id,
          transfer_id: receipt.transfer_id,
          epoch: receipt.epoch,
          reason: `Conservation guard: destination already holds asset in state '${currentAsset.status}'.`,
          stage: "HANDOFF_COMMIT"
        });
        throw new ConflictError("Destination already holds non-tombstoned asset; quarantined.", {
          quarantined: true,
          conservation_guard: true,
          reconciliation_required: true
        });
      }
    }

    const committedAt = nowIso();
    const baseAck = {
      transfer_id: receipt.transfer_id,
      asset_id: receipt.asset_id,
      from_shard: receipt.from_shard,
      to_shard: receipt.to_shard,
      epoch: receipt.epoch,
      escrow_receipt_digest: receipt.escrow_receipt_digest,
      committed_at: committedAt
    };
    const ack: HandoffCommitAck = {
      ...baseAck,
      ack_digest: computeHandoffAckDigest(baseAck)
    };

    const intentHash = computeIntentHash({
      phase: "HANDOFF_COMMIT",
      transfer_id: receipt.transfer_id,
      asset_id: receipt.asset_id,
      epoch: receipt.epoch,
      escrow_receipt_digest: receipt.escrow_receipt_digest
    });

    this.wal?.recordPendingIntent({
      operation_id: receipt.transfer_id,
      intent_hash: intentHash,
      bound_assets: [receipt.asset_id],
      state: "HANDOFF_COMMIT",
      epoch: receipt.epoch,
      operation_type: "cross_shard_handoff_commit"
    });

    this.handoffAcks.set(ack.transfer_id, structuredClone(ack));
    this.wal?.appendCheckpoint(
      NS_HANDOFF_ACK,
      ack.transfer_id,
      ack as unknown as Record<string, unknown>
    );
    this.persistEpoch(receipt.asset_id, receipt.epoch);

    const nextAsset: ShardAssetRecord = {
      asset_id: receipt.asset_id,
      owner_id: receipt.owner_id,
      shard_id: this.shardId,
      status: "committed",
      fencing_epoch: receipt.epoch,
      active_transfer_id: receipt.transfer_id,
      escrow_id: receipt.escrow_id,
      ...(input.metadata !== undefined
        ? { metadata: structuredClone(input.metadata) }
        : currentAsset?.metadata !== undefined
          ? { metadata: structuredClone(currentAsset.metadata) }
          : {}),
      version: (currentAsset?.version ?? 0) + 1
    };
    this.persistAsset(nextAsset);

    return structuredClone(ack);
  }

  /**
   * Step 3a: FINALIZE_RELEASE on Shard A (permanently tombstones/releases escrow upon verified ack).
   */
  finalizeRelease(input: { ack: HandoffCommitAck }): FinalizeReleaseProof {
    const { ack } = input;
    if (!ack || !ack.transfer_id || !ack.asset_id) {
      throw new ValidationError("Valid HandoffCommitAck is required.");
    }
    if (ack.from_shard !== this.shardId) {
      throw new ValidationError("HandoffCommitAck from_shard does not match this shard.");
    }
    assertPositiveEpoch(ack.epoch);
    this.assertWalWritable(ack.asset_id);

    const fenced = this.getFencedEpoch(ack.asset_id);
    if (ack.epoch < fenced) {
      const current = this.assets.get(ack.asset_id);
      if (current && current.status === "escrowed" && current.active_transfer_id === ack.transfer_id) {
        this.quarantineAsset({
          asset_id: ack.asset_id,
          transfer_id: ack.transfer_id,
          epoch: fenced,
          reason: `Epoch mismatch during FINALIZE_RELEASE: ack epoch ${ack.epoch} < fenced ${fenced}.`,
          stage: "FINALIZE_RELEASE"
        });
        throw new ConflictError("Epoch mismatch on active FINALIZE_RELEASE; asset quarantined.", {
          quarantined: true,
          reconciliation_required: true,
          received_epoch: ack.epoch,
          fenced_epoch: fenced
        });
      }
      throw new ConflictError("Stale fencing epoch rejected on FINALIZE_RELEASE.", {
        stale_epoch: true,
        received_epoch: ack.epoch,
        fenced_epoch: fenced
      });
    }

    const expectedAckDigest = computeHandoffAckDigest({
      transfer_id: ack.transfer_id,
      asset_id: ack.asset_id,
      from_shard: ack.from_shard,
      to_shard: ack.to_shard,
      epoch: ack.epoch,
      escrow_receipt_digest: ack.escrow_receipt_digest,
      committed_at: ack.committed_at
    });
    if (ack.ack_digest !== expectedAckDigest) {
      this.quarantineAsset({
        asset_id: ack.asset_id,
        transfer_id: ack.transfer_id,
        epoch: Math.max(ack.epoch, fenced),
        reason: "HandoffCommitAck digest mismatch on FINALIZE_RELEASE.",
        stage: "FINALIZE_RELEASE"
      });
      throw new ConflictError("HandoffCommitAck digest mismatch; asset quarantined.", {
        quarantined: true,
        reconciliation_required: true
      });
    }

    const existingProof = this.releaseProofs.get(ack.transfer_id);
    if (existingProof) {
      if (
        existingProof.ack_digest === ack.ack_digest &&
        existingProof.epoch === ack.epoch &&
        existingProof.escrow_receipt_digest === ack.escrow_receipt_digest
      ) {
        return structuredClone(existingProof);
      }
      throw new ConflictError("Conflicting FINALIZE_RELEASE ack for already released transfer.", {
        transfer_id: ack.transfer_id
      });
    }

    const asset = this.assets.get(ack.asset_id);
    const preparedReceipt = this.escrowReceipts.get(ack.transfer_id);
    if (!asset || !preparedReceipt) {
      throw new ConflictError("Escrow state or receipt unavailable for FINALIZE_RELEASE.", {
        transfer_id: ack.transfer_id,
        asset_id: ack.asset_id
      });
    }

    if (asset.status === "quarantined") {
      throw new ConflictError("Asset is quarantined on source shard; reconciliation required.", {
        asset_id: ack.asset_id,
        quarantined: true,
        reconciliation_required: true
      });
    }

    if (
      asset.status !== "escrowed" ||
      asset.active_transfer_id !== ack.transfer_id ||
      preparedReceipt.epoch !== ack.epoch ||
      preparedReceipt.escrow_receipt_digest !== ack.escrow_receipt_digest ||
      preparedReceipt.to_shard !== ack.to_shard ||
      preparedReceipt.asset_id !== ack.asset_id
    ) {
      this.quarantineAsset({
        asset_id: ack.asset_id,
        transfer_id: ack.transfer_id,
        epoch: Math.max(ack.epoch, fenced),
        reason: "Escrow receipt / epoch / transfer mismatch during FINALIZE_RELEASE.",
        stage: "FINALIZE_RELEASE"
      });
      throw new ConflictError("Escrow receipt mismatch on FINALIZE_RELEASE; asset quarantined.", {
        quarantined: true,
        reconciliation_required: true
      });
    }

    const releasedAt = nowIso();
    const baseProof = {
      transfer_id: ack.transfer_id,
      asset_id: ack.asset_id,
      from_shard: this.shardId,
      to_shard: ack.to_shard,
      epoch: ack.epoch,
      escrow_receipt_digest: ack.escrow_receipt_digest,
      ack_digest: ack.ack_digest,
      released_at: releasedAt
    };
    const proof: FinalizeReleaseProof = {
      ...baseProof,
      release_digest: computeReleaseProofDigest(baseProof)
    };

    const tombstoned: ShardAssetRecord = {
      asset_id: asset.asset_id,
      owner_id: asset.owner_id,
      shard_id: this.shardId,
      status: "tombstoned",
      fencing_epoch: ack.epoch,
      ...(asset.metadata !== undefined ? { metadata: structuredClone(asset.metadata) } : {}),
      version: asset.version + 1
    };

    this.releaseProofs.set(proof.transfer_id, structuredClone(proof));
    this.wal?.appendCheckpoint(
      NS_RELEASE_PROOF,
      proof.transfer_id,
      proof as unknown as Record<string, unknown>
    );
    this.persistAsset(tombstoned);

    if (this.wal) {
      const intentHash = computeIntentHash({
        phase: "PREPARE_ESCROW",
        transfer_id: preparedReceipt.transfer_id,
        asset_id: preparedReceipt.asset_id,
        owner_id: preparedReceipt.owner_id,
        from_shard: preparedReceipt.from_shard,
        to_shard: preparedReceipt.to_shard,
        epoch: preparedReceipt.epoch
      });
      this.wal.commitReceipt({
        receipt_id: `rel_${proof.release_digest.slice(0, 16)}`,
        operation_id: proof.transfer_id,
        intent_hash: intentHash,
        bound_assets: [proof.asset_id],
        outcome: "tombstoned_released",
        epoch: proof.epoch,
        payload: { release_digest: proof.release_digest }
      });
    }

    return structuredClone(proof);
  }

  /**
   * Step 3b: Activate committed asset on Shard B ONLY after Shard A has permanently tombstoned.
   */
  completeActivation(input: { release_proof: FinalizeReleaseProof }): ShardAssetRecord {
    const { release_proof } = input;
    if (!release_proof || release_proof.to_shard !== this.shardId) {
      throw new ValidationError("FinalizeReleaseProof destination does not match this shard.");
    }
    this.assertWalWritable(release_proof.asset_id);

    const expectedReleaseDigest = computeReleaseProofDigest({
      transfer_id: release_proof.transfer_id,
      asset_id: release_proof.asset_id,
      from_shard: release_proof.from_shard,
      to_shard: release_proof.to_shard,
      epoch: release_proof.epoch,
      escrow_receipt_digest: release_proof.escrow_receipt_digest,
      ack_digest: release_proof.ack_digest,
      released_at: release_proof.released_at
    });
    if (release_proof.release_digest !== expectedReleaseDigest) {
      this.quarantineAsset({
        asset_id: release_proof.asset_id,
        transfer_id: release_proof.transfer_id,
        epoch: Math.max(release_proof.epoch, this.getFencedEpoch(release_proof.asset_id)),
        reason: "FinalizeReleaseProof digest mismatch on destination activation.",
        stage: "COMPLETE_ACTIVATION"
      });
      throw new ConflictError("Release proof digest mismatch; destination quarantined.", {
        quarantined: true,
        reconciliation_required: true
      });
    }

    const fenced = this.getFencedEpoch(release_proof.asset_id);
    if (release_proof.epoch < fenced) {
      throw new ConflictError("Stale release proof epoch rejected on activation.", {
        stale_epoch: true,
        received_epoch: release_proof.epoch,
        fenced_epoch: fenced
      });
    }

    const asset = this.assets.get(release_proof.asset_id);
    const ack = this.handoffAcks.get(release_proof.transfer_id);
    if (!asset || !ack) {
      throw new ConflictError("Committed handoff state unavailable for activation.", {
        transfer_id: release_proof.transfer_id
      });
    }

    if (asset.status === "quarantined") {
      throw new ConflictError("Asset is quarantined on destination shard; reconciliation required.", {
        asset_id: release_proof.asset_id,
        quarantined: true,
        reconciliation_required: true
      });
    }

    if (asset.status === "active" && this.releaseProofs.has(release_proof.transfer_id)) {
      return structuredClone(asset);
    }

    if (
      asset.status !== "committed" ||
      asset.active_transfer_id !== release_proof.transfer_id ||
      asset.fencing_epoch !== release_proof.epoch ||
      ack.ack_digest !== release_proof.ack_digest
    ) {
      this.quarantineAsset({
        asset_id: release_proof.asset_id,
        transfer_id: release_proof.transfer_id,
        epoch: Math.max(release_proof.epoch, fenced),
        reason: "Handoff activation state mismatch.",
        stage: "COMPLETE_ACTIVATION"
      });
      throw new ConflictError("Activation state mismatch; destination quarantined.", {
        quarantined: true,
        reconciliation_required: true
      });
    }

    const activated: ShardAssetRecord = {
      asset_id: asset.asset_id,
      owner_id: asset.owner_id,
      shard_id: this.shardId,
      status: "active",
      fencing_epoch: release_proof.epoch,
      ...(asset.metadata !== undefined ? { metadata: structuredClone(asset.metadata) } : {}),
      version: asset.version + 1
    };

    this.releaseProofs.set(release_proof.transfer_id, structuredClone(release_proof));
    this.wal?.appendCheckpoint(
      NS_RELEASE_PROOF,
      release_proof.transfer_id,
      release_proof as unknown as Record<string, unknown>
    );
    this.persistAsset(activated);

    if (this.wal) {
      const intentHash = computeIntentHash({
        phase: "HANDOFF_COMMIT",
        transfer_id: ack.transfer_id,
        asset_id: ack.asset_id,
        epoch: ack.epoch,
        escrow_receipt_digest: ack.escrow_receipt_digest
      });
      this.wal.commitReceipt({
        receipt_id: `act_${release_proof.release_digest.slice(0, 16)}`,
        operation_id: release_proof.transfer_id,
        intent_hash: intentHash,
        bound_assets: [release_proof.asset_id],
        outcome: "handoff_activated",
        epoch: release_proof.epoch,
        payload: { release_digest: release_proof.release_digest }
      });
    }

    return structuredClone(activated);
  }

  /**
   * Freezes an asset on this shard in QUARANTINE unless already permanently tombstoned.
   */
  quarantineAsset(input: {
    asset_id: string;
    transfer_id?: string;
    epoch?: number;
    reason: string;
    stage: string;
  }): ShardAssetRecord | null {
    const asset = this.assets.get(input.asset_id);
    if (!asset) {
      if (input.epoch !== undefined && input.epoch > this.getFencedEpoch(input.asset_id)) {
        if (!this.wal?.isLogQuarantined()) {
          this.persistEpoch(input.asset_id, input.epoch);
        }
      }
      return null;
    }

    if (asset.status === "tombstoned") {
      return structuredClone(asset);
    }

    const nextEpoch = Math.max(asset.fencing_epoch, input.epoch ?? 0);
    const quarantinedRecord: ShardAssetRecord = {
      ...asset,
      status: "quarantined",
      fencing_epoch: nextEpoch,
      quarantine_reason: input.reason,
      ...(input.transfer_id !== undefined ? { active_transfer_id: input.transfer_id } : {}),
      version: asset.version + 1
    };

    if (this.wal && !this.wal.isLogQuarantined()) {
      const opId = input.transfer_id ?? `quar_op_${input.asset_id}`;
      const existingOp = this.wal.getOperationRecord(opId);
      if (!this.wal.isOperationQuarantined(opId)) {
        this.wal.quarantineOperation({
          quarantine_id: `quar_${this.shardId}_${opId}_${input.stage}`,
          operation_id: opId,
          ...(existingOp ? { intent_hash: existingOp.intent_hash } : {}),
          bound_assets: [input.asset_id],
          reason: input.reason,
          stage: input.stage,
          epoch: nextEpoch
        });
      }
      this.persistEpoch(input.asset_id, nextEpoch);
      this.persistAsset(quarantinedRecord);
    } else {
      this.fencedEpochs.set(input.asset_id, Math.max(this.getFencedEpoch(input.asset_id), nextEpoch));
      this.assets.set(input.asset_id, structuredClone(quarantinedRecord));
    }

    return structuredClone(quarantinedRecord);
  }

  /**
   * Explicitly reconciles a quarantined asset on this shard to a verified target status.
   * Only callable by explicit reconciliation authority; never unlocks a tombstoned asset to active
   * within the same epoch.
   */
  reconcileQuarantinedAsset(input: {
    transfer_id: string;
    asset_id: string;
    target_status: "active" | "tombstoned";
    reconciled_by: string;
    reconciliation_ref: string;
    resolution: "commit_verified" | "rollback_verified" | "operator_cleared";
    release_proof?: FinalizeReleaseProof;
    owner_id?: string;
    epoch?: number;
  }): ShardAssetRecord | null {
    const asset = this.assets.get(input.asset_id);
    if (!asset) return null;

    if (asset.status === "tombstoned" && input.target_status === "active") {
      throw new ConflictError("Cannot resurrect permanently tombstoned asset during reconciliation.", {
        shard_id: this.shardId,
        asset_id: input.asset_id
      });
    }

    if (this.wal) {
      if (this.wal.isLogQuarantined()) {
        throw new ConflictError("Reconcile torn WAL tail before asset reconciliation.", {
          shard_id: this.shardId,
          reconciliation_required: true
        });
      }
      if (this.wal.isOperationQuarantined(input.transfer_id)) {
        const opRec = this.wal.getOperationRecord(input.transfer_id);
        this.wal.reconcileQuarantine({
          operation_id: input.transfer_id,
          reconciled_by: input.reconciled_by,
          reconciliation_ref: input.reconciliation_ref,
          resolution: input.resolution,
          ...(input.resolution === "commit_verified" && opRec
            ? {
                receipt: {
                  receipt_id: `rec_${input.transfer_id}_${this.shardId}`,
                  intent_hash: opRec.intent_hash,
                  bound_assets: [input.asset_id],
                  outcome: `reconciled_${input.target_status}`,
                  epoch: Math.max(asset.fencing_epoch, input.epoch ?? 0)
                }
              }
            : {})
        });
      }
    }

    if (input.release_proof) {
      this.releaseProofs.set(input.release_proof.transfer_id, structuredClone(input.release_proof));
      this.wal?.appendCheckpoint(
        NS_RELEASE_PROOF,
        input.release_proof.transfer_id,
        input.release_proof as unknown as Record<string, unknown>
      );
    }

    const nextEpoch = Math.max(asset.fencing_epoch, input.epoch ?? 0);
    const updated: ShardAssetRecord = {
      asset_id: asset.asset_id,
      owner_id: input.owner_id ?? asset.owner_id,
      shard_id: this.shardId,
      status: input.target_status,
      fencing_epoch: nextEpoch,
      ...(asset.metadata !== undefined ? { metadata: structuredClone(asset.metadata) } : {}),
      version: asset.version + 1
    };
    this.persistEpoch(input.asset_id, nextEpoch);
    this.persistAsset(updated);
    return structuredClone(updated);
  }
}

/**
 * Verifies strict asset conservation across a set of shard nodes:
 * - Zero duplication: at most 1 shard holds `status === "active"`.
 * - No silent loss: if active === 0, asset must exist in escrowed/committed/quarantined custody.
 */
export function verifyAssetConservation(
  shards: readonly ShardCustodyNode[],
  assetId: string
): AssetConservationReport {
  const activeShards: string[] = [];
  const escrowedShards: string[] = [];
  const committedShards: string[] = [];
  const quarantinedShards: string[] = [];
  const tombstonedShards: string[] = [];

  for (const shard of shards) {
    const rec = shard.getAsset(assetId);
    if (!rec) continue;
    switch (rec.status) {
      case "active":
        activeShards.push(shard.shardId);
        break;
      case "escrowed":
        escrowedShards.push(shard.shardId);
        break;
      case "committed":
        committedShards.push(shard.shardId);
        break;
      case "quarantined":
        quarantinedShards.push(shard.shardId);
        break;
      case "tombstoned":
        tombstonedShards.push(shard.shardId);
        break;
    }
  }

  if (activeShards.length > 1) {
    return {
      asset_id: assetId,
      conserved: false,
      effective_supply: activeShards.length,
      active_shards: activeShards,
      escrowed_shards: escrowedShards,
      committed_shards: committedShards,
      quarantined_shards: quarantinedShards,
      tombstoned_shards: tombstonedShards,
      violation_reason: `Duplication: active on multiple shards (${activeShards.join(", ")}).`
    };
  }

  if (
    activeShards.length === 1 &&
    (escrowedShards.length > 0 || committedShards.length > 0 || quarantinedShards.length > 0)
  ) {
    return {
      asset_id: assetId,
      conserved: false,
      effective_supply: activeShards.length + escrowedShards.length + committedShards.length,
      active_shards: activeShards,
      escrowed_shards: escrowedShards,
      committed_shards: committedShards,
      quarantined_shards: quarantinedShards,
      tombstoned_shards: tombstonedShards,
      violation_reason: "Ambiguous custody: active on one shard while escrowed/committed/quarantined on another."
    };
  }

  const inFlightOrFrozen =
    escrowedShards.length + committedShards.length + quarantinedShards.length;
  if (activeShards.length === 0 && inFlightOrFrozen === 0) {
    return {
      asset_id: assetId,
      conserved: false,
      effective_supply: 0,
      active_shards: activeShards,
      escrowed_shards: escrowedShards,
      committed_shards: committedShards,
      quarantined_shards: quarantinedShards,
      tombstoned_shards: tombstonedShards,
      violation_reason: "Silent loss: asset has zero active, escrowed, committed, or quarantined holders."
    };
  }

  return {
    asset_id: assetId,
    conserved: true,
    effective_supply: 1,
    active_shards: activeShards,
    escrowed_shards: escrowedShards,
    committed_shards: committedShards,
    quarantined_shards: quarantinedShards,
    tombstoned_shards: tombstonedShards
  };
}

export class CrossShardEscrowProtocol {
  private readonly shards = new Map<string, ShardCustodyNode>();
  private readonly transfers = new Map<string, CrossShardTransferRecord>();
  private readonly conservationChecks: AssetConservationReport[] = [];

  constructor(nodes: readonly ShardCustodyNode[]) {
    for (const node of nodes) {
      if (this.shards.has(node.shardId)) {
        throw new ValidationError(`Duplicate shard node '${node.shardId}'.`);
      }
      this.shards.set(node.shardId, node);
    }
  }

  getShard(shardId: string): ShardCustodyNode {
    const shard = this.shards.get(shardId);
    if (!shard) throw new NotFoundError(`Shard '${shardId}' not registered.`);
    return shard;
  }

  getTransfer(transferId: string): CrossShardTransferRecord | null {
    const t = this.transfers.get(transferId);
    return t ? structuredClone(t) : null;
  }

  getConservationChecks(): AssetConservationReport[] {
    return structuredClone(this.conservationChecks);
  }

  private assertConservation(assetId: string): void {
    const report = verifyAssetConservation(Array.from(this.shards.values()), assetId);
    this.conservationChecks.push(report);
    if (!report.conserved) {
      throw new ConflictError(`Asset conservation violated for '${assetId}': ${report.violation_reason}`, {
        asset_id: assetId,
        report
      });
    }
  }

  private enterQuarantine(
    transfer: CrossShardTransferRecord,
    reason: string,
    stage: string
  ): CrossShardTransferRecord {
    const shardA = this.getShard(transfer.from_shard);
    const shardB = this.getShard(transfer.to_shard);

    shardA.quarantineAsset({
      asset_id: transfer.asset_id,
      transfer_id: transfer.transfer_id,
      epoch: transfer.epoch,
      reason,
      stage
    });
    shardB.quarantineAsset({
      asset_id: transfer.asset_id,
      transfer_id: transfer.transfer_id,
      epoch: transfer.epoch,
      reason,
      stage
    });

    transfer.state = "QUARANTINE";
    transfer.quarantine_reason = reason;
    transfer.quarantined_stage = stage;
    this.transfers.set(transfer.transfer_id, structuredClone(transfer));
    this.assertConservation(transfer.asset_id);
    return structuredClone(transfer);
  }

  prepareEscrow(input: {
    transfer_id: string;
    asset_id: string;
    owner_id: string;
    from_shard: string;
    to_shard: string;
    epoch: number;
    faults?: HandoffFaultSchedule;
  }): CrossShardTransferRecord {
    const existing = this.transfers.get(input.transfer_id);
    if (existing) {
      if (existing.state === "QUARANTINE") {
        throw new ConflictError("Transfer is quarantined; explicit reconciliation required.", {
          transfer_id: input.transfer_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
      const sameIntent =
        existing.asset_id === input.asset_id &&
        existing.owner_id === input.owner_id &&
        existing.from_shard === input.from_shard &&
        existing.to_shard === input.to_shard &&
        existing.epoch === input.epoch;
      if (!sameIntent) {
        this.enterQuarantine(
          existing,
          "Conflicting transfer_id intent on PREPARE_ESCROW.",
          "PREPARE_ESCROW"
        );
        throw new ConflictError("Conflicting transfer_id intent; quarantined.", {
          transfer_id: input.transfer_id,
          quarantined: true
        });
      }
      return structuredClone(existing);
    }

    const shardA = this.getShard(input.from_shard);
    const shardB = this.getShard(input.to_shard); // Ensure destination exists

    if (
      shardA.getAsset(input.asset_id)?.status === "quarantined" ||
      shardB.getAsset(input.asset_id)?.status === "quarantined" ||
      shardA.getWal()?.isAssetQuarantined(input.asset_id) ||
      shardB.getWal()?.isAssetQuarantined(input.asset_id)
    ) {
      throw new ConflictError("Asset is quarantined; explicit reconciliation required.", {
        asset_id: input.asset_id,
        quarantined: true,
        reconciliation_required: true
      });
    }

    const transfer: CrossShardTransferRecord = {
      transfer_id: input.transfer_id,
      asset_id: input.asset_id,
      owner_id: input.owner_id,
      from_shard: input.from_shard,
      to_shard: input.to_shard,
      epoch: input.epoch,
      state: "NONE"
    };

    try {
      const receipt = shardA.prepareEscrow({
        transfer_id: input.transfer_id,
        asset_id: input.asset_id,
        owner_id: input.owner_id,
        to_shard: input.to_shard,
        epoch: input.epoch
      });
      transfer.state = "PREPARE_ESCROW";
      transfer.escrow_receipt = receipt;
      this.transfers.set(transfer.transfer_id, structuredClone(transfer));
      this.assertConservation(input.asset_id);

      if (input.faults?.lostAckPrepare) {
        return this.enterQuarantine(
          transfer,
          "Lost acknowledgement after PREPARE_ESCROW.",
          "PREPARE_ESCROW"
        );
      }
      return structuredClone(transfer);
    } catch (err) {
      if (err instanceof ConflictError && err.details?.quarantined === true) {
        this.enterQuarantine(transfer, err.message, "PREPARE_ESCROW");
      } else {
        this.assertConservation(input.asset_id);
      }
      throw err;
    }
  }

  handoffCommit(input: {
    transfer_id: string;
    receipt_override?: EscrowHandoffReceipt;
    metadata?: Record<string, unknown>;
    faults?: HandoffFaultSchedule;
  }): CrossShardTransferRecord {
    const transfer = this.transfers.get(input.transfer_id);
    if (!transfer) {
      throw new NotFoundError("Transfer not found.", { transfer_id: input.transfer_id });
    }
    if (transfer.state === "QUARANTINE") {
      throw new ConflictError("Transfer is quarantined; explicit reconciliation required.", {
        transfer_id: input.transfer_id,
        quarantined: true,
        reconciliation_required: true
      });
    }
    if (!transfer.escrow_receipt) {
      throw new ConflictError("PREPARE_ESCROW receipt missing for transfer.", {
        transfer_id: input.transfer_id
      });
    }

    if (input.faults?.partitionAToB) {
      return this.enterQuarantine(
        transfer,
        "Asymmetric partition A->B prevented HANDOFF_COMMIT delivery.",
        "HANDOFF_COMMIT"
      );
    }

    const baseReceipt = input.receipt_override ?? transfer.escrow_receipt;
    const deliveredReceipt: EscrowHandoffReceipt = {
      ...baseReceipt,
      ...(input.faults?.tamperEpochOnCommit !== undefined
        ? { epoch: input.faults.tamperEpochOnCommit }
        : {}),
      ...(input.faults?.tamperDigestOnCommit !== undefined
        ? { escrow_receipt_digest: input.faults.tamperDigestOnCommit }
        : {})
    };

    const shardB = this.getShard(transfer.to_shard);
    try {
      const ack = shardB.handoffCommit({
        receipt: deliveredReceipt,
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {})
      });
      transfer.handoff_ack = ack;

      if (input.faults?.partitionBToA || input.faults?.lostAckHandoffCommit) {
        return this.enterQuarantine(
          transfer,
          input.faults.partitionBToA
            ? "Asymmetric partition B->A dropped HANDOFF_COMMIT ack."
            : "Lost acknowledgement after HANDOFF_COMMIT.",
          "HANDOFF_COMMIT"
        );
      }

      transfer.state = "HANDOFF_COMMIT";
      this.transfers.set(transfer.transfer_id, structuredClone(transfer));
      this.assertConservation(transfer.asset_id);
      return structuredClone(transfer);
    } catch (err) {
      if (err instanceof ConflictError && err.details?.quarantined === true) {
        return this.enterQuarantine(transfer, err.message, "HANDOFF_COMMIT");
      }
      if (err instanceof ConflictError && err.details?.stale_epoch === true) {
        this.assertConservation(transfer.asset_id);
        throw err;
      }
      return this.enterQuarantine(
        transfer,
        err instanceof Error ? err.message : String(err),
        "HANDOFF_COMMIT"
      );
    }
  }

  finalizeRelease(input: {
    transfer_id: string;
    ack_override?: HandoffCommitAck;
    faults?: HandoffFaultSchedule;
  }): CrossShardTransferRecord {
    const transfer = this.transfers.get(input.transfer_id);
    if (!transfer) {
      throw new NotFoundError("Transfer not found.", { transfer_id: input.transfer_id });
    }
    if (transfer.state === "QUARANTINE") {
      throw new ConflictError("Transfer is quarantined; explicit reconciliation required.", {
        transfer_id: input.transfer_id,
        quarantined: true,
        reconciliation_required: true
      });
    }
    if (transfer.state === "FINALIZE_RELEASE" && transfer.release_proof) {
      return structuredClone(transfer);
    }
    if (transfer.state !== "HANDOFF_COMMIT" || !transfer.handoff_ack) {
      throw new ConflictError(`Cannot FINALIZE_RELEASE from state ${transfer.state}.`, {
        transfer_id: input.transfer_id,
        state: transfer.state
      });
    }

    const baseAck = input.ack_override ?? transfer.handoff_ack;
    const deliveredAck: HandoffCommitAck = {
      ...baseAck,
      ...(input.faults?.tamperEpochOnRelease !== undefined
        ? { epoch: input.faults.tamperEpochOnRelease }
        : {}),
      ...(input.faults?.tamperAckDigestOnRelease !== undefined
        ? { ack_digest: input.faults.tamperAckDigestOnRelease }
        : {})
    };

    const shardA = this.getShard(transfer.from_shard);
    const shardB = this.getShard(transfer.to_shard);

    try {
      const releaseProof = shardA.finalizeRelease({ ack: deliveredAck });
      transfer.release_proof = releaseProof;

      if (input.faults?.lostAckFinalizeRelease || input.faults?.partitionReleaseActivation) {
        return this.enterQuarantine(
          transfer,
          input.faults.partitionReleaseActivation
            ? "Partition prevented destination activation after Shard A tombstone."
            : "Lost acknowledgement during FINALIZE_RELEASE.",
          "FINALIZE_RELEASE"
        );
      }

      shardB.completeActivation({ release_proof: releaseProof });
      transfer.state = "FINALIZE_RELEASE";
      this.transfers.set(transfer.transfer_id, structuredClone(transfer));
      this.assertConservation(transfer.asset_id);
      return structuredClone(transfer);
    } catch (err) {
      if (err instanceof ConflictError && err.details?.stale_epoch === true && !shardA.getAsset(transfer.asset_id)?.quarantine_reason) {
        // Stale epoch rejection without corrupting live asset
        this.assertConservation(transfer.asset_id);
        throw err;
      }
      return this.enterQuarantine(
        transfer,
        err instanceof Error ? err.message : String(err),
        "FINALIZE_RELEASE"
      );
    }
  }

  executeTransfer(input: {
    transfer_id: string;
    asset_id: string;
    owner_id: string;
    from_shard: string;
    to_shard: string;
    epoch: number;
    metadata?: Record<string, unknown>;
    faults?: HandoffFaultSchedule;
  }): CrossShardTransferRecord {
    const prep = this.prepareEscrow(input);
    if (prep.state === "QUARANTINE") return prep;

    const committed = this.handoffCommit({
      transfer_id: input.transfer_id,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      ...(input.faults !== undefined ? { faults: input.faults } : {})
    });
    if (committed.state === "QUARANTINE") return committed;

    return this.finalizeRelease({
      transfer_id: input.transfer_id,
      ...(input.faults !== undefined ? { faults: input.faults } : {})
    });
  }

  /**
   * Reconstructs protocol state across a restart from persisted shard nodes (which recovered via Track A WAL).
   * Any non-terminal or quarantined transfer stays QUARANTINED on both sides until explicitly reconciled.
   */
  static recoverFromShards(nodes: readonly ShardCustodyNode[]): CrossShardEscrowProtocol {
    const protocol = new CrossShardEscrowProtocol(nodes);

    // Collect all known transfer IDs from shard receipts/acks/assets
    const transferMeta = new Map<
      string,
      {
        receipt?: EscrowHandoffReceipt;
        ack?: HandoffCommitAck;
        proof?: FinalizeReleaseProof;
      }
    >();

    for (const node of nodes) {
      for (const asset of node.listAssets()) {
        if (asset.active_transfer_id) {
          const entry = transferMeta.get(asset.active_transfer_id) ?? {};
          const r = node.getEscrowReceipt(asset.active_transfer_id);
          const a = node.getHandoffAck(asset.active_transfer_id);
          const p = node.getReleaseProof(asset.active_transfer_id);
          if (r) entry.receipt = r;
          if (a) entry.ack = a;
          if (p) entry.proof = p;
          transferMeta.set(asset.active_transfer_id, entry);
        }
      }
      const wal = node.getWal();
      if (wal) {
        for (const { record_id, data } of wal.listCheckpoints(NS_ESCROW_RECEIPT)) {
          const entry = transferMeta.get(record_id) ?? {};
          entry.receipt = data as unknown as EscrowHandoffReceipt;
          transferMeta.set(record_id, entry);
        }
        for (const { record_id, data } of wal.listCheckpoints(NS_HANDOFF_ACK)) {
          const entry = transferMeta.get(record_id) ?? {};
          entry.ack = data as unknown as HandoffCommitAck;
          transferMeta.set(record_id, entry);
        }
        for (const { record_id, data } of wal.listCheckpoints(NS_RELEASE_PROOF)) {
          const entry = transferMeta.get(record_id) ?? {};
          entry.proof = data as unknown as FinalizeReleaseProof;
          transferMeta.set(record_id, entry);
        }
      }
    }

    for (const [transferId, meta] of transferMeta.entries()) {
      const receipt = meta.receipt;
      const ack = meta.ack;
      const proof = meta.proof;
      const assetId = receipt?.asset_id ?? ack?.asset_id ?? proof?.asset_id;
      const fromShard = receipt?.from_shard ?? ack?.from_shard ?? proof?.from_shard;
      const toShard = receipt?.to_shard ?? ack?.to_shard ?? proof?.to_shard;
      const epoch = receipt?.epoch ?? ack?.epoch ?? proof?.epoch ?? 1;
      const ownerId = receipt?.owner_id ?? "";

      if (!assetId || !fromShard || !toShard) continue;
      const shardA = protocol.getShard(fromShard);
      const shardB = protocol.getShard(toShard);
      const assetA = shardA.getAsset(assetId);
      const assetB = shardB.getAsset(assetId);

      const isFinalized =
        assetA?.status === "tombstoned" &&
        assetB?.status === "active" &&
        proof !== undefined &&
        !shardA.getWal()?.isAssetQuarantined(assetId) &&
        !shardB.getWal()?.isAssetQuarantined(assetId);

      const record: CrossShardTransferRecord = {
        transfer_id: transferId,
        asset_id: assetId,
        owner_id: ownerId || assetB?.owner_id || assetA?.owner_id || "",
        from_shard: fromShard,
        to_shard: toShard,
        epoch,
        state: isFinalized ? "FINALIZE_RELEASE" : "QUARANTINE",
        ...(receipt ? { escrow_receipt: receipt } : {}),
        ...(ack ? { handoff_ack: ack } : {}),
        ...(proof ? { release_proof: proof } : {}),
        ...(!isFinalized
          ? {
              quarantine_reason: "Interrupted mid-handoff transfer quarantined across restart.",
              quarantined_stage: "RESTART_RECOVERY"
            }
          : {})
      };

      if (!isFinalized) {
        if (assetA && assetA.status !== "tombstoned" && assetA.status !== "quarantined") {
          shardA.quarantineAsset({
            asset_id: assetId,
            transfer_id: transferId,
            epoch,
            reason: record.quarantine_reason!,
            stage: "RESTART_RECOVERY"
          });
        }
        if (assetB && assetB.status !== "tombstoned" && assetB.status !== "quarantined") {
          shardB.quarantineAsset({
            asset_id: assetId,
            transfer_id: transferId,
            epoch,
            reason: record.quarantine_reason!,
            stage: "RESTART_RECOVERY"
          });
        }
      }

      protocol.transfers.set(transferId, record);
      protocol.assertConservation(assetId);
    }

    return protocol;
  }

  /**
   * Explicitly reconciles a QUARANTINED transfer using durable shard evidence.
   */
  reconcileTransfer(input: {
    transfer_id: string;
    resolution: "complete_handoff" | "rollback_to_source";
    reconciled_by: string;
    reconciliation_ref: string;
  }): CrossShardTransferRecord {
    const transfer = this.transfers.get(input.transfer_id);
    if (!transfer) {
      throw new NotFoundError("Transfer not found for reconciliation.", {
        transfer_id: input.transfer_id
      });
    }
    if (transfer.state !== "QUARANTINE") {
      throw new ConflictError(`Transfer '${input.transfer_id}' is not quarantined (state=${transfer.state}).`);
    }

    const shardA = this.getShard(transfer.from_shard);
    const shardB = this.getShard(transfer.to_shard);
    const assetA = shardA.getAsset(transfer.asset_id);
    const assetB = shardB.getAsset(transfer.asset_id);
    const durableAck = transfer.handoff_ack ?? shardB.getHandoffAck(transfer.transfer_id);
    const durableProof = transfer.release_proof ?? shardA.getReleaseProof(transfer.transfer_id);

    if (input.resolution === "complete_handoff") {
      if (!durableAck || !assetB) {
        throw new ConflictError(
          "Cannot complete handoff: destination shard never durably committed the handoff.",
          { transfer_id: transfer.transfer_id, asset_id: transfer.asset_id }
        );
      }

      let proof = durableProof;
      if (assetA?.status !== "tombstoned") {
        // Reconcile Shard A WAL/asset first into tombstoned with proof
        const baseProof = {
          transfer_id: transfer.transfer_id,
          asset_id: transfer.asset_id,
          from_shard: transfer.from_shard,
          to_shard: transfer.to_shard,
          epoch: transfer.epoch,
          escrow_receipt_digest: durableAck.escrow_receipt_digest,
          ack_digest: durableAck.ack_digest,
          released_at: nowIso()
        };
        proof = {
          ...baseProof,
          release_digest: computeReleaseProofDigest(baseProof)
        };
        shardA.reconcileQuarantinedAsset({
          transfer_id: transfer.transfer_id,
          asset_id: transfer.asset_id,
          target_status: "tombstoned",
          reconciled_by: input.reconciled_by,
          reconciliation_ref: input.reconciliation_ref,
          resolution: "commit_verified",
          release_proof: proof,
          epoch: transfer.epoch
        });
      }

      shardB.reconcileQuarantinedAsset({
        transfer_id: transfer.transfer_id,
        asset_id: transfer.asset_id,
        target_status: "active",
        reconciled_by: input.reconciled_by,
        reconciliation_ref: input.reconciliation_ref,
        resolution: "commit_verified",
        ...(proof ? { release_proof: proof } : {}),
        owner_id: transfer.owner_id,
        epoch: transfer.epoch
      });

      if (proof) transfer.release_proof = proof;
      transfer.handoff_ack = durableAck;
      transfer.state = "FINALIZE_RELEASE";
      transfer.reconciled_at = nowIso();
      transfer.reconciliation_ref = input.reconciliation_ref;
      delete transfer.quarantine_reason;
      delete transfer.quarantined_stage;
      this.transfers.set(transfer.transfer_id, structuredClone(transfer));
      this.assertConservation(transfer.asset_id);
      return structuredClone(transfer);
    }

    // resolution === "rollback_to_source"
    if (assetA?.status === "tombstoned" || durableProof) {
      throw new ConflictError(
        "Cannot rollback to source: Shard A has already permanently tombstoned the asset.",
        { transfer_id: transfer.transfer_id, asset_id: transfer.asset_id }
      );
    }

    if (assetB) {
      shardB.reconcileQuarantinedAsset({
        transfer_id: transfer.transfer_id,
        asset_id: transfer.asset_id,
        target_status: "tombstoned",
        reconciled_by: input.reconciled_by,
        reconciliation_ref: input.reconciliation_ref,
        resolution: "rollback_verified",
        epoch: transfer.epoch
      });
    }

    shardA.reconcileQuarantinedAsset({
      transfer_id: transfer.transfer_id,
      asset_id: transfer.asset_id,
      target_status: "active",
      reconciled_by: input.reconciled_by,
      reconciliation_ref: input.reconciliation_ref,
      resolution: "rollback_verified",
      owner_id: transfer.owner_id,
      epoch: transfer.epoch
    });

    transfer.state = "ROLLED_BACK";
    transfer.reconciled_at = nowIso();
    transfer.reconciliation_ref = input.reconciliation_ref;
    delete transfer.quarantine_reason;
    delete transfer.quarantined_stage;
    this.transfers.set(transfer.transfer_id, structuredClone(transfer));
    this.assertConservation(transfer.asset_id);
    return structuredClone(transfer);
  }
}
