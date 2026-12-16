/**
 * Kontrak API internal /api/v1 (sumber kebenaran bersama server dan UI).
 * Aturan: uang = string rupiah integer ("52007000"); ID = string; hitungan = number;
 * waktu = ISO 8601 dengan offset; nilai hilang = null disertai `state`/`reason`.
 */
import type { Permission, Role } from "@/domain/permissions";

export type { Permission, Role };

export type Money = string;
export type IsoDateTime = string;
/** Tanggal bisnis WIB, "2026-12-15". */
export type IsoDate = string;

/** complete = lengkap; stale = sumber tertunda (nilai lama tetap tampil); incomplete = komponen biaya kosong;
 *  partial = sebagian halaman sumber gagal; unavailable = belum bisa dihitung. */
export type DataState = "complete" | "stale" | "incomplete" | "partial" | "unavailable";

/** Satu metrik: `value` null bila hilang, `reason` menjelaskan penyebab (kode singkat). */
export interface Metric<T = Money> {
  value: T | null;
  state: DataState;
  reason?: string;
}

export type SourceKey = "scalev" | "meta" | "woowa";
export type SourceState = "live" | "connected" | "stale" | "error" | "pending_validation";

export interface SourceStatus {
  status: SourceState;
  last_success_at: IsoDateTime | null;
}

export interface Scope {
  store_id: string;
  timezone: "Asia/Jakarta";
  currency: "IDR";
}

/** Filter efektif yang benar-benar dipakai server (bukan sekadar yang diminta klien). */
export interface EffectiveFilters {
  from: IsoDate;
  to: IsoDate;
  compare?: "previous" | "none";
  [key: string]: string | number | boolean | undefined;
}

/** Bagian yang dibawa setiap respons data. */
export interface Envelope {
  revision: string;
  /** true selama APP_MODE demo/test: tampilkan label "Data simulasi". */
  simulation: boolean;
  as_of: IsoDateTime;
  scope: Scope;
  filters: EffectiveFilters;
  sources: Record<SourceKey, SourceStatus>;
  permissions: Permission[];
}

export interface ApiError {
  error: { code: string; message: string };
}

// ---------- /me ----------

export interface MeResponse {
  user: { id: string; name: string; initials: string; role: Role; role_label: string };
  role: Role;
  permissions: Permission[];
  stores: { id: string; name: string }[];
  /** Kode toko aktif sesi (salah satu id di `stores`). */
  active_store_id?: string;
  simulation: boolean;
  /** Pipeline aktif untuk lencana sidebar. */
  nav_counts?: { pipeline?: number };
}

// ---------- /overview ----------

export type OverviewMetricKey = "paid_revenue" | "paid_orders" | "ad_spend" | "gross_profit" | "operating_profit";

export interface OverviewPoint {
  date: IsoDate;
  paid_revenue: Money;
  paid_orders: number;
  /** null untuk peran tanpa finance.read. */
  gross_profit: Money | null;
  /** null untuk peran tanpa ads.read. */
  ad_spend: Money | null;
  operating_profit: Money | null;
}

export interface TargetSummary {
  /** "2026-12" */
  month: string;
  basis: "paid_revenue";
  goal: Money;
  actual: Money;
  /** Persentase realisasi; boleh > 100. */
  pct: number;
  remaining: Money;
  days_left: number;
  /** Dibulatkan ke atas. null bila tak ada sisa hari atau data belum lengkap. */
  daily_need: Money | null;
  can_edit: boolean;
  revision: number;
}

/** Rincian hitungan target; dipakai server dan pratinjau klien (lihat domain/target.ts). */
export interface TargetDetail extends TargetSummary {
  days_in_month: number;
  days_closed: number;
  /** Jumlah order lunas yang membentuk `actual`. */
  orders: number;
  /** goal × hari selesai / hari dalam bulan. */
  expected_to_date: Money;
  /** actual − expected_to_date (bertanda, boleh negatif). */
  gap: Money;
  /** ahead/behind bila selisih > 2% dari expected; selain itu on_track. null bila target belum ditetapkan. */
  status: "ahead" | "on_track" | "behind" | null;
  /** actual / hari selesai × hari dalam bulan; null bila belum ada hari selesai. */
  projection: Money | null;
  /** null bila belum ada order lunas. */
  avg_order: Money | null;
  /** null bila rata-rata order ≤ 0 atau tak ada sisa hari. */
  orders_per_day_needed: number | null;
}

export interface TopProduct {
  product_id: string;
  name: string;
  kind: string;
  /** Warna sampul mini. */
  color: string;
  units: number;
  paid_revenue: Money;
  /** Belanja iklan produk ini; null bila peran tanpa ads.read. */
  spend?: Money | null;
}

export type PriorityKind = "open_tasks" | "review_ad" | "ready_product" | "source_stale";

export interface Priority {
  kind: PriorityKind;
  title: string;
  subtitle: string;
  tone: "amber" | "red" | "blue";
  /** Rute internal tujuan. */
  href: string;
  count?: number;
}

export interface OverviewResponse extends Envelope {
  metrics: Record<OverviewMetricKey, Metric<Money | number>>;
  previous: Record<OverviewMetricKey, Money | number | null>;
  /** Periode pembanding dan periode ini digabung per tanggal (urut naik). */
  series: OverviewPoint[];
  target: TargetDetail | null;
  top_products: TopProduct[];
  priorities: Priority[];
  /** enabled=false bila ada alasan penahan (mis. META_STALE). */
  recommendations: { enabled: boolean; reasons: string[] };
  /** Periode pembanding; state incomplete bila sebagian di luar jendela data, unavailable bila seluruhnya di luar. */
  previous_range?: { from: IsoDate; to: IsoDate; state: DataState } | null;
}

// ---------- /orders ----------

export type OrderStatus = "paid" | "pending" | "refunded" | "cancelled";

export interface OrderRow {
  id: string;
  /** Tanggal order (WIB). */
  date: IsoDate;
  status: OrderStatus;
  product_id: string;
  product_name: string;
  amount: Money;
  /** Tersamarkan/disembunyikan sesuai izin; null bila tidak boleh. */
  contact_label: string | null;
  ad_id: string | null;
}

export interface OrderListResponse extends Envelope {
  rows: OrderRow[];
  /** Jumlah seluruh hasil terfilter, bukan hanya halaman ini. */
  total_count: number;
  totals: { paid_revenue: Money };
  page: { cursor: string | null; next_cursor: string | null; limit: number };
}

export interface OrderDetail extends Envelope {
  order: OrderRow & { paid_at: IsoDateTime | null };
  /** Catatan bila waktu bayar sintetis (data simulasi). */
  paid_at_note?: string;
  product: { id: string; name: string; kind: string; unit_price: Money };
  contact: { id: string; name: string | null; phone: string | null; identity: "full" | "masked" | "hidden"; consent: boolean | null } | null;
  /** Atribusi utama; null = tidak teratribusi (bukan nol iklan). */
  attribution: { ad_id: string; ad_name: string; campaign_name: string } | null;
}

// ---------- /ads/insights ----------

/** insufficient = data belum cukup (order lunas < 10 atau rentang bukan 1–15 Des penuh). */
export type AdEvaluation = "ok" | "watch" | "fatigue" | "no_orders" | "held" | "insufficient";

export interface AdInsightRow {
  /** "AD-001" */
  id: string;
  name: string;
  campaign: string;
  product_id: string;
  product_name: string;
  spend: Money;
  impressions: number;
  link_clicks: number;
  /** Persen, mis. 2.64 untuk 2,64%. null bila impresi 0. */
  ctr: number | null;
  cpc: Money | null;
  cpm: Money | null;
  frequency: number | null;
  frequency_previous: number | null;
  paid_orders: number;
  attributed_revenue: Money;
  /** null bila 0 order lunas. */
  cpa: Money | null;
  /** Omzet teratribusi / belanja; null bila belanja 0. */
  roas: number | null;
  evaluation: AdEvaluation;
  /** Alasan singkat bila saran ditahan atau perlu perhatian. */
  note?: string;
  /** Jangkauan (reach) untuk tingkat dan rentang ini; null bila tidak diambil langsung. Tidak pernah dijumlahkan dari harian. */
  reach?: number | null;
}

export interface AdsSummary {
  spend: Money;
  paid_orders_attributed: number;
  attributed_revenue: Money;
  roas: number | null;
  cpa: Money | null;
  /** Belanja pada iklan yang tidak menghasilkan order lunas teratribusi. */
  spend_without_orders: Money;
}

export type AdLevel = "account" | "campaign" | "adset" | "ad";

/** Status sinkron Meta untuk rentang yang diminta (P4). null pada mode demo. */
export interface MetaSyncInfo {
  state: SourceState;
  /** Alasan mesin saran ditahan, mis. META_STALE, META_PARTIAL, META_ACCESS_ERROR, META_REACH_UNAVAILABLE. */
  reasons: string[];
  /** Laporan harian lengkap terakhir (WIB). */
  last_complete_at: string | null;
  last_period_complete_at: string | null;
  /** Kelengkapan biaya harian untuk rentang yang diminta. */
  daily: { from: IsoDate; to: IsoDate; complete: boolean; missing_days: IsoDate[]; today_partial: boolean };
  /** Kelengkapan reach dan frequency untuk tingkat dan rentang PERSIS yang diminta. */
  period: { level: AdLevel; from: IsoDate; to: IsoDate; complete: boolean; reason: string | null };
  accounts: number;
  consolidated_accounts: number;
  open_discrepancies: number;
  csv_recovery_active: boolean;
}

/** Pemisahan atribusi order lunas pada rentang (PRD 16, FE07). Setiap order lunas masuk tepat satu kelas utama. */
export interface AdsAttribution {
  attributed: number;
  unmatched: number;
  ambiguous: number;
  checkout_utm_only: number;
  organic: number;
  /** Order lunas yang dibantu WhatsApp. Terpisah dari kelas utama dan tidak menambah omzet. */
  whatsapp_assisted: number;
  /** Omzet order lunas yang dibantu WhatsApp (sudah termasuk dalam kelas utamanya; bukan tambahan). */
  whatsapp_assisted_revenue: Money;
}

export interface AdsInsightsResponse extends Envelope {
  level: AdLevel;
  summary: AdsSummary;
  rows: AdInsightRow[];
  /** Order lunas tanpa atribusi iklan; tetap dihitung di omzet. */
  unattributed_orders: number;
  recommendations: { enabled: boolean; reasons: string[] };
  /** Ringkasan periode pembanding; null bila compare=none atau di luar data. */
  previous_summary?: AdsSummary | null;
  /** Alasan frekuensi/jangkauan kosong (hanya tersedia untuk rentang penuh 1–15 Des). */
  frequency_note: string | null;
  /** Status sinkron Meta (P4); null pada mode demo. */
  sync?: MetaSyncInfo | null;
  /** Pemisahan atribusi (P4); null bila tidak tersedia. */
  attribution?: AdsAttribution | null;
}

export type AdPreviousStats = Pick<
  AdInsightRow,
  "spend" | "impressions" | "link_clicks" | "ctr" | "cpc" | "cpm" | "paid_orders" | "attributed_revenue" | "cpa" | "roas"
>;

export interface AdDetailOrder {
  id: string;
  date: IsoDate;
  product_name: string;
  amount: Money;
}

export interface AdDetailResponse extends Envelope {
  row: AdInsightRow;
  audience: string;
  /** Periode sebelumnya; null bila di luar data. */
  previous: AdPreviousStats | null;
  /** Estimasi simulasi = impresi / frekuensi; null bila frekuensi tak tersedia. */
  reach: number | null;
  reach_note: string | null;
  /** Order lunas teratribusi pada periode (terbaru dulu, maks 100). */
  orders: AdDetailOrder[];
  orders_total: number;
  recommendations: { enabled: boolean; reasons: string[] };
  latest_decision: DecisionRecord | null;
}

// ---------- /decisions ----------

export type DecisionChoice = "approve" | "reject" | "defer";

export interface DecisionRequest {
  ad_id: string;
  choice: DecisionChoice;
  reason: string;
  /** Tanggal (YYYY-MM-DD) atau waktu ISO untuk tinjauan berikutnya. */
  review_at?: string;
}

export interface DecisionRecord {
  id: string;
  ad_id: string;
  choice: DecisionChoice;
  reason: string;
  review_at: string | null;
  decided_by: string;
  decided_at: IsoDateTime;
}

export interface DecisionResponse extends Envelope {
  decision: DecisionRecord;
}

// ---------- /integrations ----------

export interface IntegrationItem {
  key: SourceKey;
  name: string;
  status: SourceState;
  last_success_at: IsoDateTime | null;
  /** true bila data berasal dari adaptor simulasi. */
  simulated: boolean;
  message?: string;
}

export interface IntegrationsResponse extends Envelope {
  integrations: IntegrationItem[];
}

// ---------- /targets ----------

export interface TargetRevision {
  revision: number;
  goal: Money;
  reason: string | null;
  changed_at: IsoDateTime;
  changed_by: string;
}

export interface TargetUpdateRequest {
  /** Integer rupiah; number atau string digit. */
  goal: number | string;
  reason?: string;
  /** Revisi yang dilihat klien; tak cocok → 409. */
  revision: number;
}

export interface TargetResponse extends Envelope {
  target: TargetDetail;
  history: TargetRevision[];
}

// ---------- /exports ----------

export interface ExportRequest {
  kind: "orders" | "ads" | "overview";
  filters?: Record<string, string | number | boolean | undefined>;
}

// ---------- /demo ----------

export interface DemoMetaStaleResponse extends Envelope {
  stale: boolean;
}
