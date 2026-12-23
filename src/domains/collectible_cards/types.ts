// Copyright (c) Don Michael Feeney Jr. Licensed under the MIT License.

import type { CrossShardTransferRecord, HandoffFaultSchedule } from "../../handoff/cross_shard_escrow.js";

export type CardLockState = "active" | "escrowed" | "quarantined" | "tombstoned";

export interface CardDefinition {
  card_def_id: string;
  name: string;
  set_id: string;
  rarity: "common" | "uncommon" | "rare" | "mythic";
  catalog_version: string;
}

export interface CardProvenanceEntry {
  seq: number;
  origin_type: "mint" | "pack_open" | "trade" | "cross_shard_transfer" | "reconciliation";
  operation_id: string;
  from_owner_id?: string;
  to_owner_id: string;
  from_shard_id?: string;
  shard_id: string;
  epoch: number;
  recorded_at: string;
}

export interface CardInstanceRecord {
  card_instance_id: string;
  card_def_id: string;
  catalog_version: string;
  owner_id: string;
  shard_id: string;
  lock_state: CardLockState;
  fencing_epoch: number;
  transferable: boolean;
  provenance: CardProvenanceEntry[];
  version: number;
  quarantine_reason?: string;
}

export interface CardPackRecord {
  pack_id: string;
  owner_id: string;
  shard_id: string;
  card_count: number;
  candidate_def_ids: string[];
  status: "active" | "escrowed" | "consumed" | "quarantined";
  version: number;
  quarantine_reason?: string;
}

export interface PackOpenInput {
  operation_id: string;
  pack_id: string;
  owner_id: string;
  shard_id: string;
  seed: string;
  opened_at?: string;
  simulate_lost_ack?: boolean;
}

export interface PackOpenReceipt {
  receipt_id: string;
  operation_id: string;
  pack_id: string;
  owner_id: string;
  shard_id: string;
  seed_digest: string;
  granted_cards: CardInstanceRecord[];
  opened_at: string;
  replayed: boolean;
}

export interface CardTradeParticipant {
  player_id: string;
  offered_card_ids: string[];
  authorized: boolean;
}

export interface CardTradeInput {
  operation_id: string;
  shard_id: string;
  party_a: CardTradeParticipant;
  party_b: CardTradeParticipant;
  fault_stage?: "after_prepare" | "after_commit" | "lost_ack_confirm" | "lost_ack_wal";
}

export interface CardTradeReceipt {
  receipt_id: string;
  operation_id: string;
  shard_id: string;
  status: "confirmed" | "quarantined" | "rolled_back";
  party_a_id: string;
  party_b_id: string;
  party_a_offered: string[];
  party_b_offered: string[];
  transition_ids: string[];
  completed_at: string;
  replayed: boolean;
  quarantine_reason?: string;
}

export interface CrossShardCardTransferInput {
  transfer_id: string;
  card_instance_id: string;
  owner_id: string;
  from_shard: string;
  to_shard: string;
  epoch?: number;
  faults?: HandoffFaultSchedule;
}

export interface CrossShardCardTransferReceipt {
  receipt_id: string;
  transfer_id: string;
  card_instance_id: string;
  owner_id: string;
  from_shard: string;
  to_shard: string;
  epoch: number;
  handoff: CrossShardTransferRecord;
  replayed: boolean;
}

export interface CardCollectionProjection {
  owner_id: string;
  total_active_cards: number;
  counts_by_definition: Record<string, number>;
  cards: CardInstanceRecord[];
}

export interface CardSupplyReport {
  conserved: boolean;
  total_minted: number;
  active_count: number;
  escrowed_count: number;
  quarantined_count: number;
  live_or_frozen_count: number;
  violation_reason?: string;
}
