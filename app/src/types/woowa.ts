// Bentuk respons API broadcast dan WooWa (src/server/woowa/api.ts).
export type BroadcastMode = "simulation" | "internal_test" | "production";
export type BroadcastStatus = "draft" | "approved" | "scheduled" | "running" | "paused" | "completed" | "cancelled";
export type MessageStatus = "queued" | "sending" | "accepted" | "unknown" | "delivered" | "read" | "replied" | "blocked" | "failed" | "cancelled";
export type ExclusionReason = "invalid_contact" | "opt_out" | "duplicate" | "no_consent" | "already_owned" | "frequency_limit" | "irrelevant";

export interface AudienceCounts {
  initial: number;
  eligible: number;
  excluded: Record<ExclusionReason, number>;
}

export interface SegmentSpec {
  bought_product_ids: string[];
  target_product_id: string | null;
  paid_within_days: number | null;
}

export interface BroadcastDto {
  id: string;
  name: string;
  mode: BroadcastMode;
  mode_label: string;
  status: BroadcastStatus;
  status_label: string;
  version: number;
  revision: number;
  approved_version: number | null;
  template: { key: string; version: number; title: string; purpose: string | null; body: string };
  segment: SegmentSpec;
  link_url: string | null;
  link_expires_at: string | null;
  internal_numbers: number;
  created_by: string;
  approved_by: string | null;
  approved_at: string | null;
  scheduled_at: string | null;
  expires_at: string | null;
  audience_frozen_at: string | null;
  audience_counts: AudienceCounts | null;
  stats: Record<string, number>;
  created_at: string;
  updated_at: string;
}

export interface SenderDto {
  halted: boolean;
  halted_at: string | null;
  reason: string | null;
  unresolved: number;
  transport: string;
  transport_ready: boolean;
  send_enabled: boolean;
}

export interface BroadcastList {
  items: BroadcastDto[];
  sender: SenderDto;
  eligibility: { contacts: number; granted: number; not_granted: number };
  as_of: string;
}

export interface SampleRow {
  name: string | null;
  phone: string;
  detail: string | null;
}

export interface AudienceBlock {
  counts: AudienceCounts | null;
  labels: Record<ExclusionReason, string>;
  samples: Record<string, SampleRow[]>;
}

export interface PreviewCase {
  label: string;
  text: string;
  blocked: boolean;
}

export interface BroadcastDetail {
  broadcast: BroadcastDto;
  audience: AudienceBlock;
  preview: PreviewCase[];
  sender: SenderDto;
  cost: { per_message: string; total: string; note: string };
  as_of: string;
}

export interface PreviewResult {
  counts: AudienceCounts;
  balanced: boolean;
  frozen: boolean;
  as_of: string;
  labels: Record<ExclusionReason, string>;
  samples: Record<string, SampleRow[]>;
}

export interface TemplateOption {
  key: string;
  version: number;
  purpose: string;
  title: string;
  body: string;
  needs_link: boolean;
  preview: PreviewCase[];
}

export interface BroadcastOptions {
  templates: TemplateOption[];
  products: { id: string; name: string }[];
  modes: { id: BroadcastMode; label: string }[];
  sender: SenderDto;
  as_of: string;
}

export interface MessageRowDto {
  id: string;
  name: string | null;
  phone: string;
  status: MessageStatus;
  status_label: string;
  reason: string;
  attempts: number;
  not_before: string;
  evidence: string | null;
  can_check: boolean;
}

export interface MessageList {
  total: number;
  items: MessageRowDto[];
}

export interface LiveStatusDto {
  available: boolean;
  /** Server membuka pengiriman nyata; saklar yang menyala tidak berlaku bila false. */
  unlocked: boolean;
  reason: string | null;
  on: string[];
  tested: string[];
}

export interface UnresolvedDto {
  total: number;
  items: { id: string; name: string | null; phone: string; source: "broadcast" | "flow" | "postpurchase" | "peta"; template: string; status: "sending" | "unknown"; left: boolean; sent_at: string | null; can_resolve: boolean }[];
}

export interface PolicyDto {
  promotion: { start_hour: number; end_hour: number; max_auto_per_24h: number; max_promo_per_7d: number };
  service: { start_hour: number; end_hour: 18 | 21; skip_daily_limit: boolean; max_reminders_per_event: number | null };
  quiet: { from_hour: number; to_hour: number };
  internal_numbers: string[];
}
