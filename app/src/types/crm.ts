/** Kontrak API CRM/pipeline untuk UI (bentuk sama dengan src/server/crm). Uang = string rupiah, waktu = ISO. */
import type { Definition, Port } from "@/domain/pipeline/types";
import type { Issue } from "@/domain/pipeline/validate";

export type Consent = "granted" | "revoked" | "none";

export interface ContactRow {
  id: string;
  name: string | null;
  initials: string;
  paid_orders: number;
  total_spent: string;
  marketing_consent: Consent;
  owner: { id: string; name: string | null } | null;
  tags: string[];
}
export interface ContactList {
  items: ContactRow[];
  total: number;
  next_cursor: number | null;
  filters: { tab: string; q: string | null };
}

export interface DealRow {
  id: string;
  kind: string;
  kind_label: string;
  stage: string;
  potential: string;
  opened_at: string;
  closed_at: string | null;
  loss_reason: string | null;
  pipeline: string | null;
  origin_order: string | null;
  result_order: string | null;
  result_paid: boolean;
  target_product: string | null;
  /** U07: tautan order hasil penawaran. null = belum ada order tujuan yang cocok (atau peluang akuisisi). */
  link: { state: "linked" | "ambiguous"; reason: "MULTIPLE_CANDIDATES" | "ORDER_TAKEN" | null; reason_text: string | null; candidates: string[] } | null;
  /** Hanya nilai baris produk tujuan pada order hasil (uang yang benar-benar dibayar). null bila belum tertaut. */
  actual_value: string | null;
}
export interface TaskLite {
  id: string;
  title: string;
  kind: string;
  status: "open" | "done" | "cancelled";
  due_at: string | null;
  assignee: { id: string; name: string | null } | null;
  note: string | null;
}
export interface ContactDetail {
  contact: { id: string; name: string | null; initials: string; first_seen: string; owner: { id: string; name: string | null } | null; identity_level: "full" | "masked" | "hidden" };
  identities: { kind: string; label: string; verified: boolean }[];
  consent: {
    marketing: Consent;
    transactional: Consent;
    history: { id: string; purpose: string; status: string; source: string; has_proof: boolean; policy_version: string | null; recorded_at: string; channel: string }[];
  };
  purchases: { paid_orders: number; total_spent: string; orders: { id: string; external_id: string; ordered_at: string; payment_status: string; paid_at: string | null; total: string }[] };
  ownership: { product_id: string; name: string; sku: string; via_bundle: { id: string; name: string | null } | null; order_external_id: string | null }[];
  deals: DealRow[];
  tags: string[];
  tasks: TaskLite[];
  monitoring: { token_id: string; pipeline: string; version: number; state: string; step: string; step_key: string; resume_at: string | null; reason_code: string | null; reason: string }[];
  timeline: { at: string; type: string; text: string }[];
}

export interface TaskRow {
  id: string;
  title: string;
  kind: string;
  status: "open" | "done" | "cancelled";
  due_at: string | null;
  late: boolean;
  note: string | null;
  assignee: { id: string; name: string | null } | null;
  contact: { id: string; name: string | null } | null;
  deal_stage: string | null;
}
export interface TaskList {
  items: TaskRow[];
  total: number;
  next_cursor: number | null;
  as_of: string;
  filters: { filter: string; scope: string };
}

export interface CrmOptions {
  products: { id: string; name: string; sku: string }[];
  users: { id: string; name: string }[];
  message_templates: { key: string; version: number; purpose: string; title: string; body: string; variables: Record<string, string[]> }[];
}

export interface Participants { running: number; done: number; cancelled: number }
export interface PipelineItem {
  id: string;
  name: string;
  kind: string;
  status: "draft" | "active" | "paused" | "archived";
  active_version: number | null;
  draft_version: number | null;
  trigger_kind: string | null;
  participants: Participants;
  updated_at: string;
}
export interface PipelineList {
  pipelines: PipelineItem[];
  templates: { id: string; name: string; kind: string; summary: string; needs_products: boolean; source_only?: boolean }[];
  scenarios: { id: string; label: string; description: string }[];
}
export interface VersionInfo {
  id: string;
  version: number;
  status: "draft" | "active" | "superseded" | "retired";
  revision: number;
  published_at: string | null;
  change_note: string | null;
  updated_at: string;
  participants: Participants;
}
export interface PipelineDetail {
  pipeline: { id: string; name: string; kind: string; status: PipelineItem["status"]; paused_at: string | null; pause_reason: string | null };
  versions: VersionInfo[];
  draft: (VersionInfo & { definition: Definition }) | null;
  active: (VersionInfo & { definition: Definition }) | null;
  issues: Issue[];
  options: CrmOptions;
}
export interface MonitorParticipant {
  token_id: string;
  contact_id: string;
  name: string | null;
  initials: string;
  deal_stage: string;
  state: string;
  step_key: string;
  entered_at: string;
  resume_at: string | null;
  wait_kind: string | null;
  recheck_count: number;
  reason_code: string | null;
  reason: string;
  version: number;
}
export interface MonitorResponse {
  pipeline: { id: string; name: string; status: PipelineItem["status"]; paused_at: string | null; pause_reason: string | null };
  version: { id: string; version: number; status: VersionInfo["status"] };
  versions: VersionInfo[];
  definition: Definition;
  steps: Record<string, { running: number; waiting: number; held: number; done: number; cancelled: number; oldest_wait_at: string | null }>;
  edges: { from: string; to: string; port: Port; count: number }[];
  outcomes: { state: string; outcome: string | null; count: number; reason: string }[];
  participants: MonitorParticipant[];
  next_cursor: number | null;
  denominators: { edge_counts: string; step_counts: string };
}
export interface SimResultDto {
  result: {
    scenario: { id: string; label: string; description: string };
    timeline: { minute: number; at: string; type: string; step_key: string | null; text: string; reason: string | null }[];
    path: { steps: string[]; edges: { from: string; to: string; port: Port }[] };
    final: { status: string; outcome: string | null; step_key: string; reason: string };
    messages: { at_minute: number; step_key: string; purpose: string; text: string; simulated: true }[];
    effects: { type: string; step_key: string; minute: number; text: string }[];
    outbound_calls: 0;
  };
  issues: Issue[];
}
