// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import { join } from "node:path";
import { ConflictError, NotFoundError, SecurityError, ValidationError } from "../../core/errors.js";
import { nowIso } from "../../core/time.js";
import { type AuditEvent, type AuditSink } from "../../core/audit.js";
import { ShardTransitionFSM } from "../../core/transition/fsm.js";
import { InMemoryTransitionStore } from "../../core/transition/in_memory_transition_store.js";
import { EscrowService } from "../../economy/escrow.js";
import { InMemoryEconomyLedger } from "../../economy/in_memory_ledger.js";
import type { AssetOwnershipRecord } from "../../economy/types.js";
import {
  WalDurabilityLog,
  computeIntentHash,
  computeSha256Hex
} from "../../adapters/wal_durability.js";
import { WalTransitionStore } from "../../adapters/wal_transition_store.js";
import {
  CrossShardEscrowProtocol,
  ShardCustodyNode,
  verifyAssetConservation,
  type HandoffFaultSchedule
} from "../../handoff/cross_shard_escrow.js";
import type {
  CardCollectionProjection,
  CardDefinition,
  CardInstanceRecord,
  CardPackRecord,
  CardProvenanceEntry,
  CardSupplyReport,
  CardTradeInput,
  CardTradeReceipt,
  CrossShardCardTransferInput,
  CrossShardCardTransferReceipt,
  PackOpenInput,
  PackOpenReceipt
} from "./types.js";

const NS_CARD_DEF = "cc_card_def";
const NS_CARD = "cc_card";
const NS_PACK = "cc_pack";
const NS_TRADE = "cc_trade";
const NS_PACK_RECEIPT = "cc_pack_receipt";
const NS_XFER_RECEIPT = "cc_xfer_receipt";
const NS_MINTED = "cc_minted_ids";
const NS_TRADE_INTENT = "cc_trade_intent";

class RecordingAuditSink implements AuditSink {
  public readonly events: AuditEvent[] = [];

  record(ev: AuditEvent): void {
    this.events.push(structuredClone(ev));
  }
}

export interface CollectibleCardDomainOptions {
  walDir?: string;
  shardIds: string[];
  fsync?: boolean;
}

/**
 * Executable D2 reference implementation for the `collectible_cards` domain.
 *
 * Composes:
 * - Shared continuity primitives (`InMemoryEconomyLedger`, `EscrowService`, `ShardTransitionFSM`)
 * - Track A WAL durability (`WalDurabilityLog`, `WalTransitionStore`)
 * - Track B two-shard handoff (`ShardCustodyNode`, `CrossShardEscrowProtocol`)
 *
 * Guardrails:
 * - Game-only ownership, deterministic pack opening, and continuity-safe transfers.
 * - Zero hidden randomness, zero real-money/pricing/odds logic, fail-closed quarantine.
 */
export class CollectibleCardDomain {
  private readonly ledger: InMemoryEconomyLedger;
  private readonly escrow: EscrowService;
  private readonly fsm: ShardTransitionFSM;
  private readonly audit: RecordingAuditSink;
  private readonly domainWal: WalDurabilityLog | undefined;
  private readonly shardNodes = new Map<string, ShardCustodyNode>();
  private readonly handoff: CrossShardEscrowProtocol;

  private readonly definitions = new Map<string, CardDefinition>();
  private readonly cards = new Map<string, CardInstanceRecord>();
  private readonly packs = new Map<string, CardPackRecord>();
  private readonly mintedIds = new Set<string>();
  private readonly packReceipts = new Map<string, PackOpenReceipt>();
  private readonly tradeReceipts = new Map<string, CardTradeReceipt>();
  private readonly xferReceipts = new Map<string, CrossShardCardTransferReceipt>();
  private queueTail: Promise<void> = Promise.resolve();

  private constructor(params: {
    ledger: InMemoryEconomyLedger;
    escrow: EscrowService;
    fsm: ShardTransitionFSM;
    audit: RecordingAuditSink;
    domainWal?: WalDurabilityLog;
    shardNodes: ShardCustodyNode[];
    handoff: CrossShardEscrowProtocol;
  }) {
    this.ledger = params.ledger;
    this.escrow = params.escrow;
    this.fsm = params.fsm;
    this.audit = params.audit;
    this.domainWal = params.domainWal;
    for (const node of params.shardNodes) {
      this.shardNodes.set(node.shardId, node);
    }
    this.handoff = params.handoff;

    if (this.domainWal) {
      this.recoverFromWal();
    }
  }

  static create(options: CollectibleCardDomainOptions): CollectibleCardDomain {
    if (!options.shardIds.length) {
      throw new ValidationError("At least one shardId is required.");
    }
    const uniqueShards = Array.from(new Set(options.shardIds));
    const walOpts = options.fsync !== undefined ? { fsync: options.fsync } : undefined;

    const domainWal = options.walDir
      ? WalDurabilityLog.open(join(options.walDir, "collectible_cards.wal.jsonl"), walOpts)
      : undefined;
    const transitionStore = options.walDir
      ? WalTransitionStore.open(join(options.walDir, "transitions.wal.jsonl"), walOpts)
      : new InMemoryTransitionStore();

    const ledger = new InMemoryEconomyLedger();
    const escrow = new EscrowService(ledger);
    const audit = new RecordingAuditSink();
    const fsm = new ShardTransitionFSM({ transitions: transitionStore, escrow, audit });

    const shardNodes = uniqueShards.map((shardId) =>
      options.walDir
        ? ShardCustodyNode.open(shardId, join(options.walDir, `shard_${shardId}.wal.jsonl`), walOpts)
        : new ShardCustodyNode(shardId)
    );
    const handoff = domainWal
      ? CrossShardEscrowProtocol.recoverFromShards(shardNodes)
      : new CrossShardEscrowProtocol(shardNodes);

    return new CollectibleCardDomain({
      ledger,
      escrow,
      fsm,
      audit,
      ...(domainWal ? { domainWal } : {}),
      shardNodes,
      handoff
    });
  }

  static open(options: CollectibleCardDomainOptions & { walDir: string }): CollectibleCardDomain {
    return CollectibleCardDomain.create(options);
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.queueTail;
    let release!: () => void;
    this.queueTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private recoverFromWal(): void {
    if (!this.domainWal) return;
    const report = this.domainWal.getRecoveryReport();

    for (const { data } of this.domainWal.listCheckpoints(NS_CARD_DEF)) {
      const def = data as unknown as CardDefinition;
      this.definitions.set(def.card_def_id, structuredClone(def));
    }

    for (const { data } of this.domainWal.listCheckpoints(NS_MINTED)) {
      const id = data.card_instance_id as string;
      if (id) this.mintedIds.add(id);
    }

    for (const { data } of this.domainWal.listCheckpoints(NS_PACK_RECEIPT)) {
      const rcpt = data as unknown as PackOpenReceipt;
      if (report.receipts.has(rcpt.operation_id) && !report.quarantinedOperations.has(rcpt.operation_id)) {
        this.packReceipts.set(rcpt.operation_id, structuredClone(rcpt));
      }
    }

    for (const { data } of this.domainWal.listCheckpoints(NS_TRADE)) {
      const rcpt = data as unknown as CardTradeReceipt;
      this.tradeReceipts.set(rcpt.operation_id, structuredClone(
        report.quarantinedOperations.has(rcpt.operation_id)
          ? { ...rcpt, status: "quarantined", quarantine_reason: "Unsettled trade on restart." }
          : rcpt
      ));
    }

    for (const { data } of this.domainWal.listCheckpoints(NS_TRADE_INTENT)) {
      const trade = data as unknown as CardTradeReceipt;
      if (report.quarantinedOperations.has(trade.operation_id) && !this.tradeReceipts.has(trade.operation_id)) {
        this.tradeReceipts.set(trade.operation_id, structuredClone(trade));
      }
    }
    for (const { data } of this.domainWal.listCheckpoints(NS_XFER_RECEIPT)) {
      const rcpt = data as unknown as CrossShardCardTransferReceipt;
      this.xferReceipts.set(rcpt.transfer_id, structuredClone(rcpt));
    }

    for (const { data } of this.domainWal.listCheckpoints(NS_PACK)) {
      const pack = structuredClone(data as unknown as CardPackRecord);
      if (
        report.quarantinedAssets.has(pack.pack_id) ||
        (pack.status !== "consumed" && (report.integrityStatus !== "clean" || pack.status === "escrowed"))
      ) {
        pack.status = "quarantined";
        pack.quarantine_reason = pack.quarantine_reason ?? "Quarantined across restart recovery.";
      }
      this.packs.set(pack.pack_id, pack);
    }

    // A complete prefix may contain effects whose parent transaction never committed.
    // Freeze every affected shard copy before rebuilding player-facing projections.
    for (const op of report.operationRegistry.values()) {
      if (!report.quarantinedOperations.has(op.operation_id) ||
          (op.operation_type !== "pack_open" && op.operation_type !== "card_trade")) continue;
      for (const id of op.bound_assets) {
        for (const node of this.shardNodes.values()) {
          const asset = node.getAsset(id);
          if (asset && asset.status !== "quarantined" && asset.status !== "tombstoned") {
            node.quarantineAsset({ asset_id: id, transfer_id: op.operation_id,
              epoch: asset.fencing_epoch, reason: "Unsettled card operation on restart.", stage: "card_restart" });
          }
        }
      }
    }
    for (const { data } of this.domainWal.listCheckpoints(NS_CARD)) {
      const card = structuredClone(data as unknown as CardInstanceRecord);
      const shardAsset = this.shardNodes.get(card.shard_id)?.getAsset(card.card_instance_id);
      const shardQuarantined = Array.from(this.shardNodes.values()).some(
        (n) => n.getAsset(card.card_instance_id)?.status === "quarantined"
      );

      if (
        report.integrityStatus !== "clean" ||
        report.quarantinedAssets.has(card.card_instance_id) ||
        shardQuarantined ||
        card.lock_state === "escrowed"
      ) {
        card.lock_state = "quarantined";
        card.quarantine_reason =
          card.quarantine_reason ??
          shardAsset?.quarantine_reason ??
          "Quarantined across restart recovery.";
      } else if (shardAsset?.status === "active" && card.lock_state === "quarantined") {
        // Only unlock if WAL is clean and shard reconciled
        if (!report.quarantinedAssets.has(card.card_instance_id)) {
          card.lock_state = "active";
          delete card.quarantine_reason;
        }
      }

      this.cards.set(card.card_instance_id, card);
      this.seedLedgerRecord(card);
    }
  }

  private toLedgerRecord(card: CardInstanceRecord): AssetOwnershipRecord {
    const ledgerStatus: AssetOwnershipRecord["state"]["status"] =
      card.lock_state === "active"
        ? "active"
        : card.lock_state === "escrowed"
          ? "escrow"
          : card.lock_state === "quarantined"
            ? "locked"
            : "destroyed";
    const createdAt = card.provenance[0]?.recorded_at ?? nowIso();
    const lastEntry = card.provenance[card.provenance.length - 1];
    return {
      schema_version: "1.0.0",
      asset_id: card.card_instance_id,
      asset_class: "item",
      asset_type: "collectible_card",
      scope: "global",
      shard_ref: card.shard_id,
      owner: { owner_type: "player", owner_id: card.owner_id },
      state: {
        status: ledgerStatus,
        quantity: 1,
        attributes: {
          card_def_id: card.card_def_id,
          catalog_version: card.catalog_version,
          fencing_epoch: card.fencing_epoch
        },
        ...(card.quarantine_reason ? { state_reason: card.quarantine_reason } : {})
      },
      lifecycle: {
        created_at: createdAt,
        ...(lastEntry ? { updated_at: lastEntry.recorded_at } : {}),
        origin: {
          origin_type: card.provenance[0]?.origin_type === "pack_open" ? "reward" : "mint",
          ...(card.provenance[0]?.operation_id
            ? { origin_ref: card.provenance[0].operation_id }
            : {})
        }
      },
      transfer_policy: {
        transferable: card.transferable,
        transfer_scope: card.transferable ? "global" : "none",
        requires_escrow: true
      },
      integrity: {
        idempotency_key: card.provenance[0]?.operation_id ?? card.card_instance_id,
        version: card.version
      },
      audit: {
        change_log_ref: "domain://collectible_cards",
        last_change_id: lastEntry?.operation_id ?? `seed_${card.card_instance_id}`
      }
    };
  }

  private seedLedgerRecord(card: CardInstanceRecord): void {
    this.ledger.seed(this.toLedgerRecord(card));
  }

  private persistCard(card: CardInstanceRecord): void {
    const copy = structuredClone(card);
    this.cards.set(copy.card_instance_id, copy);
    this.domainWal?.appendCheckpoint(
      NS_CARD,
      copy.card_instance_id,
      copy as unknown as Record<string, unknown>
    );
  }

  private persistPack(pack: CardPackRecord): void {
    const copy = structuredClone(pack);
    this.packs.set(copy.pack_id, copy);
    this.domainWal?.appendCheckpoint(
      NS_PACK,
      copy.pack_id,
      copy as unknown as Record<string, unknown>
    );
  }

  private assertDomainWritable(assets: readonly string[]): void {
    if (!this.domainWal) return;
    if (this.domainWal.isLogQuarantined()) {
      throw new ConflictError("Domain WAL is quarantined; explicit reconciliation required.", {
        quarantined: true,
        reconciliation_required: true
      });
    }
    for (const id of assets) {
      if (this.domainWal.isAssetQuarantined(id)) {
        throw new ConflictError(`Asset '${id}' is quarantined until explicitly reconciled.`, {
          asset_id: id,
          quarantined: true,
          reconciliation_required: true
        });
      }
    }
  }

  getWal(): WalDurabilityLog | undefined {
    return this.domainWal;
  }

  getShardNode(shardId: string): ShardCustodyNode {
    return this.handoff.getShard(shardId);
  }

  getLedger(): InMemoryEconomyLedger {
    return this.ledger;
  }

  getHandoffProtocol(): CrossShardEscrowProtocol {
    return this.handoff;
  }

  getAuditEvents(): readonly AuditEvent[] {
    return this.audit.events;
  }

  registerDefinition(def: CardDefinition): CardDefinition {
    if (!def.card_def_id || !def.name || !def.set_id || !def.catalog_version) {
      throw new ValidationError("CardDefinition requires card_def_id, name, set_id, and catalog_version.");
    }
    const existing = this.definitions.get(def.card_def_id);
    if (existing) {
      if (computeSha256Hex(existing) !== computeSha256Hex(def)) {
        throw new ConflictError("CardDefinition already registered with different specification.", {
          card_def_id: def.card_def_id
        });
      }
      return structuredClone(existing);
    }
    const copy = structuredClone(def);
    this.definitions.set(copy.card_def_id, copy);
    this.domainWal?.appendCheckpoint(
      NS_CARD_DEF,
      copy.card_def_id,
      copy as unknown as Record<string, unknown>
    );
    return structuredClone(copy);
  }

  mintCardCopy(input: {
    operation_id: string;
    card_instance_id: string;
    card_def_id: string;
    owner_id: string;
    shard_id: string;
    transferable?: boolean;
    recorded_at?: string;
  }): CardInstanceRecord {
    if (!input.operation_id || !input.card_instance_id || !input.card_def_id || !input.owner_id || !input.shard_id) {
      throw new ValidationError("Missing required fields for mintCardCopy.");
    }
    if (input.card_instance_id === input.card_def_id) {
      throw new ValidationError("Card copy instance ID must be distinct from definition ID (CC-01).");
    }
    const def = this.definitions.get(input.card_def_id);
    if (!def) {
      throw new NotFoundError("CardDefinition not registered.", { card_def_id: input.card_def_id });
    }
    const shard = this.handoff.getShard(input.shard_id);
    this.assertDomainWritable([input.card_instance_id]);

    const intentHash = computeIntentHash({
      op: "mint_card",
      operation_id: input.operation_id,
      card_instance_id: input.card_instance_id,
      card_def_id: input.card_def_id,
      owner_id: input.owner_id,
      shard_id: input.shard_id
    });

    if (this.domainWal) {
      const admission = this.domainWal.admitOrReplay({
        operation_id: input.operation_id,
        intent_hash: intentHash,
        bound_assets: [input.card_instance_id],
        state: "minting",
        epoch: 0,
        operation_type: "mint_card"
      });
      if (admission.disposition === "replayed") {
        const existing = this.cards.get(input.card_instance_id);
        if (!existing) throw new ConflictError("Replayed mint card missing.");
        return structuredClone(existing);
      }
    }

    if (this.cards.has(input.card_instance_id) || this.mintedIds.has(input.card_instance_id)) {
      throw new ConflictError("Card instance ID already exists.", {
        card_instance_id: input.card_instance_id
      });
    }

    const ts = input.recorded_at ?? nowIso();
    const card: CardInstanceRecord = {
      card_instance_id: input.card_instance_id,
      card_def_id: def.card_def_id,
      catalog_version: def.catalog_version,
      owner_id: input.owner_id,
      shard_id: input.shard_id,
      lock_state: "active",
      fencing_epoch: 0,
      transferable: input.transferable ?? true,
      provenance: [
        {
          seq: 1,
          origin_type: "mint",
          operation_id: input.operation_id,
          to_owner_id: input.owner_id,
          shard_id: input.shard_id,
          epoch: 0,
          recorded_at: ts
        }
      ],
      version: 1
    };

    shard.seedAsset({
      asset_id: card.card_instance_id,
      owner_id: card.owner_id,
      epoch: 0,
      metadata: { card_def_id: card.card_def_id, catalog_version: card.catalog_version }
    });
    this.mintedIds.add(card.card_instance_id);
    this.domainWal?.appendCheckpoint(NS_MINTED, card.card_instance_id, {
      card_instance_id: card.card_instance_id
    });
    this.seedLedgerRecord(card);
    this.persistCard(card);
    this.domainWal?.commitReceipt({
      receipt_id: `rcpt_${input.operation_id}`,
      operation_id: input.operation_id,
      intent_hash: intentHash,
      bound_assets: [card.card_instance_id],
      outcome: "minted",
      epoch: 0
    });

    return structuredClone(card);
  }

  grantPack(input: {
    pack_id: string;
    owner_id: string;
    shard_id: string;
    card_count: number;
    candidate_def_ids: string[];
  }): CardPackRecord {
    if (!input.pack_id || !input.owner_id || !input.shard_id) {
      throw new ValidationError("pack_id, owner_id, and shard_id are required.");
    }
    if (!Number.isInteger(input.card_count) || input.card_count < 1) {
      throw new ValidationError("card_count must be an integer >= 1.");
    }
    if (!input.candidate_def_ids.length) {
      throw new ValidationError("candidate_def_ids must contain at least one registered definition.");
    }
    for (const defId of input.candidate_def_ids) {
      if (!this.definitions.has(defId)) {
        throw new NotFoundError(`Unknown CardDefinition '${defId}'.`, { card_def_id: defId });
      }
    }
    this.handoff.getShard(input.shard_id);
    if (this.packs.has(input.pack_id)) {
      throw new ConflictError("Pack already exists.", { pack_id: input.pack_id });
    }

    const pack: CardPackRecord = {
      pack_id: input.pack_id,
      owner_id: input.owner_id,
      shard_id: input.shard_id,
      card_count: input.card_count,
      candidate_def_ids: [...input.candidate_def_ids],
      status: "active",
      version: 1
    };
    this.persistPack(pack);
    return structuredClone(pack);
  }

  getCard(cardInstanceId: string): CardInstanceRecord | null {
    const c = this.cards.get(cardInstanceId);
    return c ? structuredClone(c) : null;
  }

  getPack(packId: string): CardPackRecord | null {
    const p = this.packs.get(packId);
    return p ? structuredClone(p) : null;
  }

  /**
   * Read-only derived collection projection (`CC-04`). Never authoritative ownership truth.
   */
  getPlayerCollection(ownerId: string): CardCollectionProjection {
    const owned = Array.from(this.cards.values())
      .filter((c) => c.owner_id === ownerId && c.lock_state !== "tombstoned")
      .sort((a, b) => a.card_instance_id.localeCompare(b.card_instance_id))
      .map((c) => structuredClone(c));

    const counts: Record<string, number> = {};
    for (const card of owned) {
      if (card.lock_state === "active") {
        counts[card.card_def_id] = (counts[card.card_def_id] ?? 0) + 1;
      }
    }

    return {
      owner_id: ownerId,
      total_active_cards: owned.filter((c) => c.lock_state === "active").length,
      counts_by_definition: counts,
      cards: owned
    };
  }

  /**
   * Deterministic pack opening using caller-supplied seed (`CC-02`, zero hidden randomness).
   */
  async openPack(input: PackOpenInput): Promise<PackOpenReceipt> {
    return this.serial(async () => {
      if (!input.operation_id || !input.pack_id || !input.owner_id || !input.shard_id) {
        throw new ValidationError("operation_id, pack_id, owner_id, and shard_id are required.");
      }
      if (!input.seed) {
        throw new ValidationError("Deterministic pack opening requires a non-empty caller-supplied seed.");
      }

      this.assertDomainWritable([input.pack_id]);

      const intentHash = computeIntentHash({
        op: "pack_open",
        operation_id: input.operation_id,
        pack_id: input.pack_id,
        owner_id: input.owner_id,
        shard_id: input.shard_id,
        seed: input.seed
      });

      // Check existing completed receipt first for idempotency / conflict
      const existingReceipt = this.packReceipts.get(input.operation_id);
      if (existingReceipt) {
        const expectedSeedDigest = computeSha256Hex(input.seed);
        if (
          existingReceipt.pack_id !== input.pack_id ||
          existingReceipt.owner_id !== input.owner_id ||
          existingReceipt.shard_id !== input.shard_id ||
          existingReceipt.seed_digest !== expectedSeedDigest
        ) {
          throw new ConflictError("Conflicting pack open operation_id reuse rejected.", {
            operation_id: input.operation_id
          });
        }
        return { ...structuredClone(existingReceipt), replayed: true };
      }

      const pack = this.packs.get(input.pack_id);
      if (!pack) {
        throw new NotFoundError("Pack not found.", { pack_id: input.pack_id });
      }
      if (pack.status === "quarantined") {
        throw new ConflictError("Pack is quarantined; reconciliation required.", {
          pack_id: input.pack_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
      if (pack.owner_id !== input.owner_id) {
        throw new SecurityError("Pack owner mismatch.", { pack_id: input.pack_id });
      }
      if (pack.shard_id !== input.shard_id) {
        throw new ConflictError("Pack is not on target shard.", { pack_id: input.pack_id });
      }
      if (pack.status !== "active") {
        throw new ConflictError(`Pack is not active (status=${pack.status}).`, {
          pack_id: input.pack_id,
          status: pack.status
        });
      }

      const shard = this.handoff.getShard(input.shard_id);
      const openedAt = input.opened_at ?? "2026-01-01T00:00:00.000Z";
      const grantedCards: CardInstanceRecord[] = [];

      // Deterministic derivation purely from caller-supplied seed, pack, operation, and slot
      for (let slot = 0; slot < pack.card_count; slot += 1) {
        const slotDigest = computeSha256Hex({
          seed: input.seed,
          pack_id: pack.pack_id,
          operation_id: input.operation_id,
          candidate_def_ids: pack.candidate_def_ids,
          slot
        });
        const idx = Number.parseInt(slotDigest.slice(0, 8), 16) % pack.candidate_def_ids.length;
        const defId = pack.candidate_def_ids[idx]!;
        const def = this.definitions.get(defId)!;
        const instanceId = `aid_card_${slotDigest.slice(0, 24)}`;

        if (this.cards.has(instanceId) || this.mintedIds.has(instanceId)) {
          throw new ConflictError("Derived card instance ID collision.", {
            card_instance_id: instanceId
          });
        }

        const card: CardInstanceRecord = {
          card_instance_id: instanceId,
          card_def_id: def.card_def_id,
          catalog_version: def.catalog_version,
          owner_id: input.owner_id,
          shard_id: input.shard_id,
          lock_state: "active",
          fencing_epoch: 0,
          transferable: true,
          provenance: [
            {
              seq: 1,
              origin_type: "pack_open",
              operation_id: input.operation_id,
              to_owner_id: input.owner_id,
              shard_id: input.shard_id,
              epoch: 0,
              recorded_at: openedAt
            }
          ],
          version: 1
        };
        grantedCards.push(card);
      }

      if (this.domainWal) {
        const admission = this.domainWal.admitOrReplay({
          operation_id: input.operation_id,
          intent_hash: intentHash,
          bound_assets: [input.pack_id, ...grantedCards.map(c => c.card_instance_id)],
          state: "pack_opening",
          epoch: 0,
          operation_type: "pack_open",
          metadata: { pack_id: input.pack_id }
        });
        if (admission.disposition === "replayed") {
          const rec = this.packReceipts.get(input.operation_id);
          if (!rec) throw new ConflictError("Pack open receipt missing on replay.");
          return { ...structuredClone(rec), replayed: true };
        }
      }

      if (input.simulate_lost_ack) {
        const affected = [pack.pack_id, ...grantedCards.map((c) => c.card_instance_id)];
        pack.status = "quarantined";
        pack.quarantine_reason = "Lost acknowledgement during pack opening.";
        pack.version += 1;
        this.persistPack(pack);
        this.domainWal?.quarantineOperation({
          operation_id: input.operation_id,
          intent_hash: intentHash,
          bound_assets: affected,
          reason: "Lost acknowledgement during pack opening.",
          stage: "pack_open",
          epoch: 0
        });
        throw new ConflictError("Pack opening acknowledgement lost; quarantined.", {
          operation_id: input.operation_id,
          quarantined: true,
          reconciliation_required: true
        });
      }

      // Journal every effect; an interrupted prefix stays quarantined.
      try {
        const consumedPack: CardPackRecord = {
          ...pack,
          status: "consumed",
          version: pack.version + 1
        };
        this.persistPack(consumedPack);

        for (const card of grantedCards) {
          shard.seedAsset({
            asset_id: card.card_instance_id,
            owner_id: card.owner_id,
            epoch: 0,
            metadata: { card_def_id: card.card_def_id, catalog_version: card.catalog_version }
          });
          this.mintedIds.add(card.card_instance_id);
          this.domainWal?.appendCheckpoint(NS_MINTED, card.card_instance_id, {
            card_instance_id: card.card_instance_id
          });
          this.seedLedgerRecord(card);
          this.persistCard(card);
        }

        const receipt: PackOpenReceipt = {
          receipt_id: `pack_rcpt_${computeSha256Hex({ operation_id: input.operation_id, pack_id: pack.pack_id }).slice(0, 16)}`,
          operation_id: input.operation_id,
          pack_id: pack.pack_id,
          owner_id: input.owner_id,
          shard_id: input.shard_id,
          seed_digest: computeSha256Hex(input.seed),
          granted_cards: structuredClone(grantedCards),
          opened_at: openedAt,
          replayed: false
        };

        this.domainWal?.appendCheckpoint(
          NS_PACK_RECEIPT,
          input.operation_id,
          receipt as unknown as Record<string, unknown>
        );
        this.domainWal?.commitReceipt({
          receipt_id: receipt.receipt_id,
          operation_id: input.operation_id,
          intent_hash: intentHash,
          bound_assets: [pack.pack_id, ...grantedCards.map(c => c.card_instance_id)],
          outcome: "pack_opened",
          epoch: 0,
          payload: { granted_ids: grantedCards.map((c) => c.card_instance_id) }
        });

        this.packReceipts.set(input.operation_id, structuredClone(receipt));
        return structuredClone(receipt);
      } catch (err) {
        // Do not treat an uncertain write as a rollback, even when the caller catches it.
        const reason = "Pack opening interrupted; restart and reconcile required.";
        this.packs.set(pack.pack_id, { ...pack, status: "quarantined", quarantine_reason: reason });
        const affected = [pack.pack_id, ...grantedCards.map(c => c.card_instance_id)];
        for (const card of grantedCards) {
          const existing = this.cards.get(card.card_instance_id);
          if (existing) this.cards.set(card.card_instance_id, { ...existing, lock_state: "quarantined", quarantine_reason: reason });
        }
        for (const card of grantedCards) {
          const lrec = await this.ledger.get(card.card_instance_id);
          if (lrec?.state.status === "active") {
            await this.ledger.mutate(card.card_instance_id, `${input.operation_id}:quarantine:${card.card_instance_id}`,
              rec => ({ ...rec, state: { ...rec.state, status: "locked", state_reason: reason } }));
          }
          if (shard.getAsset(card.card_instance_id)) {
            shard.quarantineAsset({ asset_id: card.card_instance_id, transfer_id: input.operation_id,
              reason, stage: "pack_commit_interrupted" });
          }
        }
        if (this.domainWal && !this.domainWal.isLogQuarantined() && !this.domainWal.getReceipt(input.operation_id)) {
          this.domainWal.quarantineOperation({ operation_id: input.operation_id, intent_hash: intentHash,
            bound_assets: affected, reason, stage: "pack_commit_interrupted", epoch: 0 });
        }
        throw err;
      }
    });
  }

  async reconcilePackOpen(input: {
    operation_id: string;
    reconciled_by: string;
    reconciliation_ref: string;
    resolution: "rollback_verified";
  }): Promise<CardPackRecord> {
    return this.serial(async () => {
      if (!input.reconciled_by || !input.reconciliation_ref || (input.resolution !== "rollback_verified")) {
        throw new ValidationError("Explicit reconciliation identity, reference, and valid resolution are required.");
      }
      const op = this.domainWal?.getOperationRecord(input.operation_id);
      if (!this.domainWal || !op || op.operation_type !== "pack_open" ||
          !this.domainWal.isOperationQuarantined(input.operation_id) || this.domainWal.getReceipt(input.operation_id)) {
        throw new ConflictError("Pack operation is not an unresolved quarantined opening.");
      }
      const packIds = op.bound_assets.filter(id => this.packs.has(id));
      if (packIds.length !== 1) throw new ConflictError("Cannot establish quarantined pack identity.");
      const packId = packIds[0]!;
      const pack = this.packs.get(packId)!;
      const grants = op.bound_assets.filter(id => id !== packId);
      const provenancedGrant = [...this.cards.values()].some(card =>
        card.provenance.some(entry => entry.origin_type === "pack_open" && entry.operation_id === input.operation_id));
      if (pack.status !== "quarantined" || this.domainWal.getCheckpoint(NS_PACK, packId)?.status === "consumed" || provenancedGrant || grants.some(id => this.mintedIds.has(id) || this.cards.has(id) ||
          [...this.shardNodes.values()].some(node => node.getAsset(id) !== null))) {
        throw new ConflictError("Partial grants or consumption require forensic reconciliation; rollback not established.", {
          reconciliation_required: true, quarantined: true
        });
      }
      const restored: CardPackRecord = {
        ...pack,
        status: "active",
        version: pack.version + 1
      };
      delete restored.quarantine_reason;
      this.persistPack(restored);
      this.domainWal.reconcileQuarantine({
        operation_id: input.operation_id, reconciled_by: input.reconciled_by,
        reconciliation_ref: input.reconciliation_ref, resolution: input.resolution
      });
      return structuredClone(restored);
    });
  }

  /**
   * Atomic escrow-locked player-to-player trade built strictly on ShardTransitionFSM + EscrowService + Track A WAL.
   */
  async executeTrade(input: CardTradeInput): Promise<CardTradeReceipt> {
    return this.serial(async () => {
      if (!input.operation_id || !input.shard_id) {
        throw new ValidationError("operation_id and shard_id are required.");
      }
      if (!input.party_a.player_id || !input.party_b.player_id) {
        throw new ValidationError("Both trade participants require player_id.");
      }
      if (input.party_a.player_id === input.party_b.player_id) {
        throw new ValidationError("Trade participants must be distinct players.");
      }
      if (!input.party_a.authorized || !input.party_b.authorized) {
        throw new SecurityError("Both participants must authorize the card trade (CC-03).");
      }

      const offeredA = [...input.party_a.offered_card_ids];
      const offeredB = [...input.party_b.offered_card_ids];
      const allCards = [...offeredA, ...offeredB];

      if (allCards.length === 0) {
        throw new ValidationError("Trade must involve at least one card.");
      }
      if (new Set(allCards).size !== allCards.length) {
        throw new ConflictError("Duplicate card_instance_id in trade offer.");
      }

      const intentHash = computeIntentHash({
        op: "card_trade",
        operation_id: input.operation_id,
        shard_id: input.shard_id,
        party_a: { id: input.party_a.player_id, cards: [...offeredA].sort() },
        party_b: { id: input.party_b.player_id, cards: [...offeredB].sort() }
      });

      // Replay check on recorded trade receipt
      const existingTrade = this.tradeReceipts.get(input.operation_id);
      if (existingTrade) {
        const sameIntent =
          existingTrade.shard_id === input.shard_id &&
          existingTrade.party_a_id === input.party_a.player_id &&
          existingTrade.party_b_id === input.party_b.player_id &&
          computeSha256Hex([...existingTrade.party_a_offered].sort()) ===
            computeSha256Hex([...offeredA].sort()) &&
          computeSha256Hex([...existingTrade.party_b_offered].sort()) ===
            computeSha256Hex([...offeredB].sort());

        if (!sameIntent) {
          throw new ConflictError("Conflicting trade operation_id reuse rejected.", {
            operation_id: input.operation_id
          });
        }
        if (existingTrade.status === "quarantined" || this.domainWal?.isOperationQuarantined(input.operation_id)) {
          throw new ConflictError("Trade is quarantined across restart; explicit reconciliation required.", {
            operation_id: input.operation_id,
            quarantined: true,
            reconciliation_required: true
          });
        }
        return { ...structuredClone(existingTrade), replayed: true };
      }

      this.assertDomainWritable(allCards);

      if (this.domainWal) {
        const admission = this.domainWal.admitOrReplay({
          operation_id: input.operation_id,
          intent_hash: intentHash,
          bound_assets: allCards,
          state: "trade_pending",
          epoch: 0,
          operation_type: "card_trade"
        });
        if (admission.disposition === "replayed") {
          const rec = this.tradeReceipts.get(input.operation_id);
          if (!rec) throw new ConflictError("Trade receipt missing on replay.");
          return { ...structuredClone(rec), replayed: true };
        }
      }

      // Validate card ownership, shard residency, transferability, and active lock state
      const shardNode = this.handoff.getShard(input.shard_id);
      const validatePartyCards = (playerId: string, cardIds: string[]) => {
        for (const cardId of cardIds) {
          const card = this.cards.get(cardId);
          if (!card) {
            throw new NotFoundError(`Card '${cardId}' not found.`, { card_instance_id: cardId });
          }
          if (card.lock_state === "quarantined") {
            throw new ConflictError(`Card '${cardId}' is quarantined.`, {
              card_instance_id: cardId,
              quarantined: true,
              reconciliation_required: true
            });
          }
          if (card.lock_state !== "active") {
            throw new ConflictError(`Card '${cardId}' is not active (lock_state=${card.lock_state}).`, {
              card_instance_id: cardId,
              lock_state: card.lock_state
            });
          }
          if (card.shard_id !== input.shard_id) {
            throw new ConflictError(`Card '${cardId}' is on shard '${card.shard_id}', expected '${input.shard_id}'.`, {
              card_instance_id: cardId
            });
          }
          if (card.owner_id !== playerId) {
            throw new SecurityError(`Card '${cardId}' is not owned by '${playerId}'.`, {
              card_instance_id: cardId
            });
          }
          if (!card.transferable) {
            throw new ConflictError(`Card '${cardId}' is non-transferable.`, {
              card_instance_id: cardId
            });
          }
        }
      };

      try {
        validatePartyCards(input.party_a.player_id, offeredA);
        validatePartyCards(input.party_b.player_id, offeredB);
      } catch (err) {
        // Validation failed before any escrow hold acquired: clean rollback resolution in WAL
        this.domainWal?.resolvePendingIntent({
          operation_id: input.operation_id,
          resolution: "rolled_back"
        });
        throw err;
      }

      const pendingTrade: CardTradeReceipt = {
        receipt_id: `trade_quar_${computeSha256Hex({ operation_id: input.operation_id }).slice(0, 16)}`,
        operation_id: input.operation_id, shard_id: input.shard_id, status: "quarantined",
        party_a_id: input.party_a.player_id, party_b_id: input.party_b.player_id,
        party_a_offered: offeredA, party_b_offered: offeredB, transition_ids: [],
        completed_at: nowIso(), replayed: false, quarantine_reason: "Trade not yet committed."
      };
      this.domainWal?.appendCheckpoint(NS_TRADE_INTENT, input.operation_id,
        pendingTrade as unknown as Record<string, unknown>);
      const transitionIds: string[] = [];
      let prepAId: string | undefined;
      let prepBId: string | undefined;

      try {
        // Leg A: escrow party A's cards via shared ShardTransitionFSM
        if (offeredA.length > 0) {
          const tA = await this.fsm.prepare(
            "domain.collectible_cards",
            input.party_a.player_id,
            input.shard_id,
            input.shard_id,
            offeredA,
            `${input.operation_id}:prepA`
          );
          prepAId = tA.transition_id;
          transitionIds.push(tA.transition_id);
        }

        // Leg B: escrow party B's cards via shared ShardTransitionFSM
        if (offeredB.length > 0) {
          try {
            const tB = await this.fsm.prepare(
              "domain.collectible_cards",
              input.party_b.player_id,
              input.shard_id,
              input.shard_id,
              offeredB,
              `${input.operation_id}:prepB`
            );
            prepBId = tB.transition_id;
            transitionIds.push(tB.transition_id);
          } catch (errB) {
            // Compensate Leg A cleanly if Leg B failed prior to commit
            if (prepAId) {
              await this.fsm.rollback(
                "domain.collectible_cards",
                prepAId,
                `${input.operation_id}:rbA`,
                "counterparty_prepare_failed"
              );
            }
            throw errB;
          }
        }

        // Sync cards to escrowed state
        for (const cardId of allCards) {
          const c = this.cards.get(cardId)!;
          this.persistCard({ ...c, lock_state: "escrowed", version: c.version + 1 });
        }

        if (input.fault_stage === "after_prepare") {
          throw new ConflictError("Simulated interruption after trade prepare.", {
            lost_ack: true,
            stage: "after_prepare"
          });
        }

        if (prepAId) {
          await this.fsm.commit("domain.collectible_cards", prepAId, `${input.operation_id}:commA`);
        }
        if (prepBId) {
          await this.fsm.commit("domain.collectible_cards", prepBId, `${input.operation_id}:commB`);
        }

        if (input.fault_stage === "after_commit") {
          throw new ConflictError("Simulated interruption after trade commit.", {
            lost_ack: true,
            stage: "after_commit"
          });
        }

        // Confirm FSM transitions (releasing EscrowService holds)
        if (prepAId) {
          await this.fsm.confirm("domain.collectible_cards", prepAId, `${input.operation_id}:confA`);
        }
        if (prepBId) {
          await this.fsm.confirm("domain.collectible_cards", prepBId, `${input.operation_id}:confB`);
        }

        if (input.fault_stage === "lost_ack_confirm" || input.fault_stage === "lost_ack_wal") {
          throw new ConflictError("Lost acknowledgement during trade settlement.", {
            lost_ack: true,
            stage: input.fault_stage
          });
        }

        // Apply atomic ownership changes preserving immutable card_instance_id
        const completedAt = nowIso();
        const swapOwner = async (
          cardIds: string[],
          fromOwner: string,
          toOwner: string
        ): Promise<void> => {
          for (const cardId of cardIds) {
            const cur = this.cards.get(cardId)!;
            await this.ledger.mutate(cardId, `${input.operation_id}:swap:${cardId}`, (rec) => ({
              ...rec,
              owner: { ...rec.owner, owner_id: toOwner },
              state: { ...rec.state, status: "active" },
              audit: { ...rec.audit, last_changed_by: "domain:collectible_cards:trade" }
            }));
            shardNode.updateActiveOwner(cardId, fromOwner, toOwner);
            const nextProv: CardProvenanceEntry = {
              seq: cur.provenance.length + 1,
              origin_type: "trade",
              operation_id: input.operation_id,
              from_owner_id: fromOwner,
              to_owner_id: toOwner,
              shard_id: input.shard_id,
              epoch: cur.fencing_epoch,
              recorded_at: completedAt
            };
            this.persistCard({
              ...cur,
              owner_id: toOwner,
              lock_state: "active",
              provenance: [...cur.provenance, nextProv],
              version: cur.version + 1
            });
          }
        };

        await swapOwner(offeredA, input.party_a.player_id, input.party_b.player_id);
        await swapOwner(offeredB, input.party_b.player_id, input.party_a.player_id);

        const receipt: CardTradeReceipt = {
          receipt_id: `trade_rcpt_${computeSha256Hex({ operation_id: input.operation_id }).slice(0, 16)}`,
          operation_id: input.operation_id,
          shard_id: input.shard_id,
          status: "confirmed",
          party_a_id: input.party_a.player_id,
          party_b_id: input.party_b.player_id,
          party_a_offered: offeredA,
          party_b_offered: offeredB,
          transition_ids: transitionIds,
          completed_at: completedAt,
          replayed: false
        };

        this.domainWal?.appendCheckpoint(
          NS_TRADE,
          input.operation_id,
          receipt as unknown as Record<string, unknown>
        );
        this.domainWal?.commitReceipt({
          receipt_id: receipt.receipt_id,
          operation_id: input.operation_id,
          intent_hash: intentHash,
          bound_assets: allCards,
          outcome: "trade_confirmed",
          epoch: 0
        });

        this.tradeReceipts.set(input.operation_id, structuredClone(receipt));
        return structuredClone(receipt);
      } catch (err) {
        // Fail closed: freeze all affected cards in QUARANTINE across restarts!
        const reason = err instanceof Error ? err.message : String(err);
        // Freeze the entire group in memory before another persistence attempt can fail.
        for (const cardId of allCards) {
          const current = this.cards.get(cardId);
          if (current) this.cards.set(cardId, { ...current, lock_state: "quarantined", quarantine_reason: reason });
        }
        for (const cardId of allCards) {
          const cur = this.cards.get(cardId);
          if (cur) {
            this.persistCard({
              ...cur,
              lock_state: "quarantined",
              quarantine_reason: reason,
              version: cur.version + 1
            });
            shardNode.quarantineAsset({
              asset_id: cardId,
              transfer_id: input.operation_id,
              epoch: cur.fencing_epoch,
              reason,
              stage: input.fault_stage ?? "trade_execution"
            });
            // Lock in ledger too so lower-level observers see non-active
            const lRec = await this.ledger.get(cardId);
            if (lRec && lRec.state.status === "active") {
              await this.ledger.mutate(cardId, `${input.operation_id}:quar:${cardId}`, (r) => ({
                ...r,
                state: { ...r.state, status: "locked", state_reason: reason }
              }));
            }
          }
        }

        const quarReceipt: CardTradeReceipt = {
          receipt_id: `trade_quar_${computeSha256Hex({ operation_id: input.operation_id }).slice(0, 16)}`,
          operation_id: input.operation_id,
          shard_id: input.shard_id,
          status: "quarantined",
          party_a_id: input.party_a.player_id,
          party_b_id: input.party_b.player_id,
          party_a_offered: offeredA,
          party_b_offered: offeredB,
          transition_ids: transitionIds,
          completed_at: nowIso(),
          replayed: false,
          quarantine_reason: reason
        };
        this.tradeReceipts.set(input.operation_id, structuredClone(quarReceipt));
        this.domainWal?.appendCheckpoint(
          NS_TRADE,
          input.operation_id,
          quarReceipt as unknown as Record<string, unknown>
        );
        this.domainWal?.quarantineOperation({
          operation_id: input.operation_id,
          intent_hash: intentHash,
          bound_assets: allCards,
          reason,
          stage: input.fault_stage ?? "trade_execution",
          epoch: 0
        });

        throw new ConflictError(`Trade quarantined pending reconciliation: ${reason}`, {
          operation_id: input.operation_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
    });
  }

  /**
   * Explicitly reconciles a quarantined trade across restart to either complete the swap
   * or roll back holds and restore original owners.
   */
  async reconcileTrade(input: {
    operation_id: string;
    resolution: "commit_verified" | "rollback_verified";
    reconciled_by: string;
    reconciliation_ref: string;
  }): Promise<CardTradeReceipt> {
    return this.serial(async () => {
      if (!input.reconciled_by || !input.reconciliation_ref || (input.resolution !== "rollback_verified" && input.resolution !== "commit_verified")) {
        throw new ValidationError("Explicit reconciliation identity, reference, and valid resolution are required.");
      }
      const trade = this.tradeReceipts.get(input.operation_id);
      if (!trade) {
        throw new NotFoundError("Trade record not found for reconciliation.", {
          operation_id: input.operation_id
        });
      }
      if (trade.status !== "quarantined") {
        throw new ConflictError(`Trade '${input.operation_id}' is not quarantined (status=${trade.status}).`);
      }

      const allCards = [...trade.party_a_offered, ...trade.party_b_offered];
      const shardNode = this.handoff.getShard(trade.shard_id);
      const now = nowIso();

      // Recover transition IDs from durable change-ID bindings even if receipt was never written.
      if (this.domainWal && !this.domainWal.isOperationQuarantined(input.operation_id)) {
        throw new ConflictError("Trade is not quarantined in the durable domain log.");
      }
      const tids = new Set(trade.transition_ids);
      for (const leg of ["prepA", "prepB"]) {
        const tr = await this.fsm.getStore().findByChangeId(`${input.operation_id}:${leg}`);
        if (tr) tids.add(tr.transition_id);
      }
      // Release any remaining FSM transitions if still prepared/committed
      for (const tid of tids) {
        const st = await this.fsm.getStore().get(tid);
        if (st && (st.status === "prepared" || st.status === "committed")) {
          try {
            if (input.resolution === "commit_verified") {
              if (st.status === "prepared") {
                await this.fsm.commit("domain.reconciler", tid, `${input.operation_id}:rec_comm:${tid}`);
              }
              await this.fsm.confirm("domain.reconciler", tid, `${input.operation_id}:rec_conf:${tid}`);
            } else {
              await this.fsm.rollback(
                "domain.reconciler",
                tid,
                `${input.operation_id}:rec_rb:${tid}`,
                input.reconciliation_ref
              );
            }
          } catch (err) {
            // Across process restarts, process-local EscrowService no longer holds pre-crash receipts.
            // Reconcile the persisted transition record cleanly after verifying WAL intent.
            if (err instanceof ConflictError && /Expected escrow receipt unavailable/.test(err.message)) {
              await this.fsm.getStore().update(tid, (cur) => ({
                ...cur,
                status: input.resolution === "commit_verified" ? "confirmed" : "rolled_back",
                updated_at: now,
                ...(input.resolution === "commit_verified"
                  ? {
                      ...(cur.change_id_commit === undefined
                        ? { change_id_commit: `${input.operation_id}:rec_comm:${tid}` }
                        : {}),
                      change_id_confirm: `${input.operation_id}:rec_conf:${tid}`
                    }
                  : {
                      change_id_rollback: `${input.operation_id}:rec_rb:${tid}`,
                      failure_reason: input.reconciliation_ref
                    })
              }));
            } else {
              throw err;
            }
          }
        }
      }

      const finalizeCard = async (
        cardId: string,
        nextOwner: string,
        originType: "trade" | "reconciliation"
      ): Promise<void> => {
        const cur = this.cards.get(cardId)!;
        const lRec = await this.ledger.get(cardId);
        if (lRec) {
          await this.ledger.mutate(cardId, `${input.operation_id}:rec:${cardId}`, (r) => ({
            ...r,
            owner: { ...r.owner, owner_id: nextOwner },
            state: { ...r.state, status: "active" },
            audit: { ...r.audit, last_changed_by: `reconciler:${input.reconciled_by}` }
          }));
        }
        const shardAsset = shardNode.getAsset(cardId);
        if (shardAsset?.status === "quarantined") {
          shardNode.reconcileQuarantinedAsset({
            transfer_id: input.operation_id,
            asset_id: cardId,
            target_status: "active",
            reconciled_by: input.reconciled_by,
            reconciliation_ref: input.reconciliation_ref,
            resolution: input.resolution,
            owner_id: nextOwner
          });
        } else if (shardAsset && shardAsset.owner_id !== nextOwner) {
          shardNode.updateActiveOwner(cardId, shardAsset.owner_id, nextOwner);
        }
        const nextCard: CardInstanceRecord = {
          ...cur,
          owner_id: nextOwner,
          lock_state: "active",
          provenance: [
            ...cur.provenance,
            {
              seq: cur.provenance.length + 1,
              origin_type: originType,
              operation_id: input.operation_id,
              ...(cur.owner_id !== nextOwner ? { from_owner_id: cur.owner_id } : {}),
              to_owner_id: nextOwner,
              shard_id: cur.shard_id,
              epoch: cur.fencing_epoch,
              recorded_at: now
            }
          ],
          version: cur.version + 1
        };
        delete nextCard.quarantine_reason;
        this.persistCard(nextCard);
      };

      if (input.resolution === "commit_verified") {
        for (const id of trade.party_a_offered) await finalizeCard(id, trade.party_b_id, "trade");
        for (const id of trade.party_b_offered) await finalizeCard(id, trade.party_a_id, "trade");
      } else {
        for (const id of trade.party_a_offered) await finalizeCard(id, trade.party_a_id, "reconciliation");
        for (const id of trade.party_b_offered) await finalizeCard(id, trade.party_b_id, "reconciliation");
      }

      const reconciledReceipt: CardTradeReceipt = {
        ...trade,
        status: input.resolution === "commit_verified" ? "confirmed" : "rolled_back",
        completed_at: now,
        replayed: false
      };
      delete reconciledReceipt.quarantine_reason;
      this.domainWal?.appendCheckpoint(
        NS_TRADE,
        input.operation_id,
        reconciledReceipt as unknown as Record<string, unknown>
      );
      if (this.domainWal && this.domainWal.isOperationQuarantined(input.operation_id)) {
        const opRec = this.domainWal.getOperationRecord(input.operation_id);
        this.domainWal.reconcileQuarantine({
          operation_id: input.operation_id,
          reconciled_by: input.reconciled_by,
          reconciliation_ref: input.reconciliation_ref,
          resolution: input.resolution,
          ...(input.resolution === "commit_verified" && opRec
            ? {
                receipt: {
                  receipt_id: `trade_rec_${computeSha256Hex({ operation_id: input.operation_id }).slice(0, 16)}`,
                  intent_hash: opRec.intent_hash,
                  bound_assets: allCards,
                  outcome: "trade_reconciled_confirmed",
                  epoch: 0
                }
              }
            : {})
        });
      }

      this.tradeReceipts.set(input.operation_id, structuredClone(reconciledReceipt));
      return structuredClone(reconciledReceipt);
    });
  }

  /**
   * Cross-shard card transfer exercising Track B's two-shard fencing-epoch escrow protocol.
   */
  async transferCardCrossShard(
    input: CrossShardCardTransferInput
  ): Promise<CrossShardCardTransferReceipt> {
    return this.serial(async () => {
      if (!input.transfer_id || !input.card_instance_id || !input.owner_id || !input.from_shard || !input.to_shard) {
        throw new ValidationError("transfer_id, card_instance_id, owner_id, from_shard, and to_shard are required.");
      }

      const existing = this.xferReceipts.get(input.transfer_id);
      if (existing) {
        if (
          existing.card_instance_id !== input.card_instance_id ||
          existing.owner_id !== input.owner_id ||
          existing.from_shard !== input.from_shard ||
          existing.to_shard !== input.to_shard
        ) {
          throw new ConflictError("Conflicting cross-shard transfer_id reuse rejected.", {
            transfer_id: input.transfer_id
          });
        }
        if (existing.handoff.state === "QUARANTINE") {
          throw new ConflictError("Cross-shard card transfer is quarantined; reconciliation required.", {
            transfer_id: input.transfer_id,
            quarantined: true,
            reconciliation_required: true
          });
        }
        return { ...structuredClone(existing), replayed: true };
      }

      this.assertDomainWritable([input.card_instance_id]);

      const card = this.cards.get(input.card_instance_id);
      if (!card) {
        throw new NotFoundError("Card not found.", { card_instance_id: input.card_instance_id });
      }
      if (card.lock_state === "quarantined") {
        throw new ConflictError("Card is quarantined; reconciliation required.", {
          card_instance_id: input.card_instance_id,
          quarantined: true,
          reconciliation_required: true
        });
      }
      if (card.lock_state !== "active") {
        throw new ConflictError(`Card is not active (lock_state=${card.lock_state}).`, {
          card_instance_id: input.card_instance_id
        });
      }
      if (card.owner_id !== input.owner_id) {
        throw new SecurityError("Card owner mismatch.", { card_instance_id: input.card_instance_id });
      }
      if (!card.transferable) {
        throw new ConflictError("Card is non-transferable.", { card_instance_id: input.card_instance_id });
      }
      if (card.shard_id !== input.from_shard) {
        throw new ConflictError("Card is not currently resident on from_shard.", {
          card_instance_id: input.card_instance_id,
          actual_shard: card.shard_id
        });
      }

      const shardA = this.handoff.getShard(input.from_shard);
      const shardB = this.handoff.getShard(input.to_shard);
      const nextEpoch =
        input.epoch ??
        Math.max(
          card.fencing_epoch,
          shardA.getFencedEpoch(card.card_instance_id),
          shardB.getFencedEpoch(card.card_instance_id)
        ) + 1;

      const intentHash = computeIntentHash({
        op: "cross_shard_card_transfer",
        transfer_id: input.transfer_id,
        card_instance_id: input.card_instance_id,
        owner_id: input.owner_id,
        from_shard: input.from_shard,
        to_shard: input.to_shard,
        epoch: nextEpoch
      });

      this.domainWal?.recordPendingIntent({
        operation_id: input.transfer_id,
        intent_hash: intentHash,
        bound_assets: [input.card_instance_id],
        state: "cross_shard_transfer",
        epoch: nextEpoch,
        operation_type: "cross_shard_card_transfer"
      });

      const handoffResult = this.handoff.executeTransfer({
        transfer_id: input.transfer_id,
        asset_id: input.card_instance_id,
        owner_id: input.owner_id,
        from_shard: input.from_shard,
        to_shard: input.to_shard,
        epoch: nextEpoch,
        metadata: { card_def_id: card.card_def_id, catalog_version: card.catalog_version },
        ...(input.faults !== undefined ? { faults: input.faults } : {})
      });

      if (handoffResult.state === "QUARANTINE") {
        const reason = handoffResult.quarantine_reason ?? "Cross-shard handoff quarantined.";
        this.persistCard({
          ...card,
          lock_state: "quarantined",
          fencing_epoch: nextEpoch,
          quarantine_reason: reason,
          version: card.version + 1
        });
        await this.ledger.mutate(
          card.card_instance_id,
          `${input.transfer_id}:quar`,
          (r) => ({ ...r, state: { ...r.state, status: "locked", state_reason: reason } })
        );
        this.domainWal?.quarantineOperation({
          operation_id: input.transfer_id,
          intent_hash: intentHash,
          bound_assets: [input.card_instance_id],
          reason,
          stage: handoffResult.quarantined_stage ?? "cross_shard_transfer",
          epoch: nextEpoch
        });

        const quarReceipt: CrossShardCardTransferReceipt = {
          receipt_id: `xfer_quar_${computeSha256Hex({ transfer_id: input.transfer_id }).slice(0, 16)}`,
          transfer_id: input.transfer_id,
          card_instance_id: card.card_instance_id,
          owner_id: card.owner_id,
          from_shard: input.from_shard,
          to_shard: input.to_shard,
          epoch: nextEpoch,
          handoff: handoffResult,
          replayed: false
        };
        this.xferReceipts.set(input.transfer_id, structuredClone(quarReceipt));
        this.domainWal?.appendCheckpoint(
          NS_XFER_RECEIPT,
          input.transfer_id,
          quarReceipt as unknown as Record<string, unknown>
        );
        return structuredClone(quarReceipt);
      }

      // Handoff succeeded: update domain card record & ledger atomically
      const transferredAt = nowIso();
      const nextCard: CardInstanceRecord = {
        ...card,
        shard_id: input.to_shard,
        lock_state: "active",
        fencing_epoch: nextEpoch,
        provenance: [
          ...card.provenance,
          {
            seq: card.provenance.length + 1,
            origin_type: "cross_shard_transfer",
            operation_id: input.transfer_id,
            to_owner_id: card.owner_id,
            from_shard_id: input.from_shard,
            shard_id: input.to_shard,
            epoch: nextEpoch,
            recorded_at: transferredAt
          }
        ],
        version: card.version + 1
      };

      await this.ledger.mutate(
        card.card_instance_id,
        `${input.transfer_id}:moved`,
        (r) => ({
          ...r,
          shard_ref: input.to_shard,
          state: {
            ...r.state,
            status: "active",
            attributes: { ...(r.state.attributes ?? {}), fencing_epoch: nextEpoch }
          }
        })
      );
      this.persistCard(nextCard);

      const receipt: CrossShardCardTransferReceipt = {
        receipt_id: `xfer_rcpt_${computeSha256Hex({ transfer_id: input.transfer_id }).slice(0, 16)}`,
        transfer_id: input.transfer_id,
        card_instance_id: card.card_instance_id,
        owner_id: card.owner_id,
        from_shard: input.from_shard,
        to_shard: input.to_shard,
        epoch: nextEpoch,
        handoff: handoffResult,
        replayed: false
      };
      this.xferReceipts.set(input.transfer_id, structuredClone(receipt));
      this.domainWal?.appendCheckpoint(
        NS_XFER_RECEIPT,
        input.transfer_id,
        receipt as unknown as Record<string, unknown>
      );
      this.domainWal?.commitReceipt({
        receipt_id: receipt.receipt_id,
        operation_id: input.transfer_id,
        intent_hash: intentHash,
        bound_assets: [card.card_instance_id],
        outcome: "cross_shard_transferred",
        epoch: nextEpoch
      });

      return structuredClone(receipt);
    });
  }

  async reconcileCrossShardTransfer(input: {
    transfer_id: string;
    resolution: "complete_handoff" | "rollback_to_source";
    reconciled_by: string;
    reconciliation_ref: string;
  }): Promise<CrossShardCardTransferReceipt> {
    return this.serial(async () => {
      const handoff = this.handoff.reconcileTransfer(input);
      const card = this.cards.get(handoff.asset_id);
      if (!card) {
        throw new NotFoundError("Card not found for cross-shard reconciliation.");
      }

      const targetShard =
        handoff.state === "FINALIZE_RELEASE" ? handoff.to_shard : handoff.from_shard;

      if (this.domainWal && this.domainWal.isOperationQuarantined(input.transfer_id)) {
        const opRec = this.domainWal.getOperationRecord(input.transfer_id);
        this.domainWal.reconcileQuarantine({
          operation_id: input.transfer_id,
          reconciled_by: input.reconciled_by,
          reconciliation_ref: input.reconciliation_ref,
          resolution: handoff.state === "FINALIZE_RELEASE" ? "commit_verified" : "rollback_verified",
          ...(handoff.state === "FINALIZE_RELEASE" && opRec
            ? {
                receipt: {
                  receipt_id: `xfer_rec_${computeSha256Hex({ transfer_id: input.transfer_id }).slice(0, 16)}`,
                  intent_hash: opRec.intent_hash,
                  bound_assets: [card.card_instance_id],
                  outcome: "cross_shard_reconciled",
                  epoch: handoff.epoch
                }
              }
            : {})
        });
      }

      const nextCard: CardInstanceRecord = {
        ...card,
        shard_id: targetShard,
        lock_state: "active",
        fencing_epoch: handoff.epoch,
        provenance: [
          ...card.provenance,
          {
            seq: card.provenance.length + 1,
            origin_type: "reconciliation",
            operation_id: input.transfer_id,
            to_owner_id: card.owner_id,
            shard_id: targetShard,
            epoch: handoff.epoch,
            recorded_at: nowIso()
          }
        ],
        version: card.version + 1
      };
      delete nextCard.quarantine_reason;

      await this.ledger.mutate(
        card.card_instance_id,
        `${input.transfer_id}:reconcile`,
        (r) => ({
          ...r,
          shard_ref: targetShard,
          state: { ...r.state, status: "active" }
        })
      );
      this.persistCard(nextCard);

      const receipt: CrossShardCardTransferReceipt = {
        receipt_id: `xfer_rec_${computeSha256Hex({ transfer_id: input.transfer_id }).slice(0, 16)}`,
        transfer_id: input.transfer_id,
        card_instance_id: card.card_instance_id,
        owner_id: card.owner_id,
        from_shard: handoff.from_shard,
        to_shard: handoff.to_shard,
        epoch: handoff.epoch,
        handoff,
        replayed: false
      };
      this.xferReceipts.set(input.transfer_id, structuredClone(receipt));
      this.domainWal?.appendCheckpoint(
        NS_XFER_RECEIPT,
        input.transfer_id,
        receipt as unknown as Record<string, unknown>
      );
      return structuredClone(receipt);
    });
  }

  /**
   * Verifies exact total card supply conservation across domain ledger and all Track B shard custody nodes.
   */
  verifyTotalSupplyConservation(): CardSupplyReport {
    const shards = Array.from(this.shardNodes.values());
    let active = 0;
    let escrowed = 0;
    let quarantined = 0;

    const ledger = new Map(this.ledger.snapshot().map(rec => [rec.asset_id, rec]));
    const allIds = new Set([...this.cards.keys(), ...ledger.keys(),
      ...shards.flatMap(node => node.listAssets().map(rec => rec.asset_id))]);
    for (const cardId of allIds) {
      if (!this.mintedIds.has(cardId)) {
        return { conserved: false, total_minted: this.mintedIds.size, active_count: 0, escrowed_count: 0,
          quarantined_count: 0, live_or_frozen_count: 0, violation_reason: `Unregistered card inventory '${cardId}'.` };
      }
    }
    for (const cardId of this.mintedIds) {
      const card = this.cards.get(cardId);
      if (!card) {
        return {
          conserved: false,
          total_minted: this.mintedIds.size,
          active_count: active,
          escrowed_count: escrowed,
          quarantined_count: quarantined,
          live_or_frozen_count: active + escrowed + quarantined,
          violation_reason: `Minted card '${cardId}' missing from card ledger.`
        };
      }

      const lrec = ledger.get(cardId);
      const activeCustody = shards.flatMap(node => node.listAssets()).find(rec => rec.asset_id === cardId && rec.status === "active");
      if (!lrec || lrec.owner.owner_id !== card.owner_id ||
          (card.lock_state === "quarantined" && (activeCustody || lrec.state.status === "active")) ||
          (card.lock_state === "active" && (!activeCustody || activeCustody.owner_id !== card.owner_id ||
          lrec.state.status !== "active" || activeCustody.fencing_epoch !== card.fencing_epoch))) {
        return { conserved: false, total_minted: this.mintedIds.size, active_count: active, escrowed_count: escrowed,
          quarantined_count: quarantined, live_or_frozen_count: active + escrowed + quarantined,
          violation_reason: `Card ownership/epoch mismatch for '${cardId}'.` };
      }
      const shardReport = verifyAssetConservation(shards, cardId);
      if (!shardReport.conserved) {
        return {
          conserved: false,
          total_minted: this.mintedIds.size,
          active_count: active,
          escrowed_count: escrowed,
          quarantined_count: quarantined,
          live_or_frozen_count: active + escrowed + quarantined,
          violation_reason: shardReport.violation_reason ?? `Conservation failed for ${cardId}.`
        };
      }

      if (card.lock_state === "active") {
        if (shardReport.active_shards.length !== 1 || shardReport.active_shards[0] !== card.shard_id) {
          return {
            conserved: false,
            total_minted: this.mintedIds.size,
            active_count: active,
            escrowed_count: escrowed,
            quarantined_count: quarantined,
            live_or_frozen_count: active + escrowed + quarantined,
            violation_reason: `Active card '${cardId}' mismatch between ledger shard '${card.shard_id}' and shard custody [${shardReport.active_shards.join(",")}].`
          };
        }
        active += 1;
      } else if (card.lock_state === "escrowed") {
        escrowed += 1;
      } else if (card.lock_state === "quarantined") {
        quarantined += 1;
      } else {
        return {
          conserved: false,
          total_minted: this.mintedIds.size,
          active_count: active,
          escrowed_count: escrowed,
          quarantined_count: quarantined,
          live_or_frozen_count: active + escrowed + quarantined,
          violation_reason: `Unexpected terminal lock_state '${card.lock_state}' on global card '${cardId}'.`
        };
      }
    }

    const totalLiveOrFrozen = active + escrowed + quarantined;
    const conserved = totalLiveOrFrozen === this.mintedIds.size;
    return {
      conserved,
      total_minted: this.mintedIds.size,
      active_count: active,
      escrowed_count: escrowed,
      quarantined_count: quarantined,
      live_or_frozen_count: totalLiveOrFrozen,
      ...(conserved ? {} : { violation_reason: "Live/frozen count does not equal minted supply." })
    };
  }
}
