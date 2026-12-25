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

export type OverviewMetricKey = "paid_revenue" | "paid_orders" | "ad_spend" | "gross_profit" | "roas" | "operating_profit";

export interface OverviewPoint {
  date: IsoDate;
  paid_revenue: Money;
  paid_orders: number;
  /** Omzet lunas − belanja Meta. null untuk peran tanpa finance.read atau bila belanja belum tersedia. */
  gross_profit: Money | null;
  /** null untuk peran tanpa ads.read. */
  ad_spend: Money | null;
  operating_profit: Money | null;
}

export type TargetBasis = "paid_revenue" | "net_sales" | "gross_profit";

export interface TargetSummary {
  /** "2026-12" */
  month: string;
  basis: TargetBasis;
  goal: Money;
  /** null hanya untuk dasar gross profit: belanja iklan belum tersedia atau peran tanpa finance.read. */
  actual: Money | null;
  /** Selain "complete": angka sementara atau belum tersedia. */
  actual_state: DataState;
  /** Persentase realisasi; boleh > 100 (negatif bila gross profit rugi). */
  pct: number | null;
  remaining: Money | null;
  days_left: number;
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
  gap: Money | null;
  /** ahead/behind bila selisih > 2% dari expected; selain itu on_track. null bila target belum ditetapkan. */
  status: "ahead" | "on_track" | "behind" | null;
  /** actual / hari selesai × hari dalam bulan; null bila belum ada hari selesai. */
  projection: Money | null;
  /** false bila bulan ini belum punya rencana: tampilkan "Atur target". */
  configured?: boolean;
  /** Pagu iklan bulanan dan pagu dana tes; null = belum diatur. */
  spend_limit?: Money | null;
  test_limit?: Money | null;
  /** Bobot harian dalam basis poin (jumlah 10000); null = merata. */
  day_weights?: number[] | null;
}

export interface TopProduct {
  product_id: string;
  name: string;
  kind: string;
  /** Warna sampul mini. */
  color: string;
  /** Gambar dari katalog Scalev; tidak ada = sampul warna. */
  image?: string;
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

/** Klaim Meta (atribusi) untuk satu iklan atau kelompok. null = belum tersimpan, bukan nol. */
export interface MetaClaim {
  purchases: number | null;
  purchase_value: Money | null;
  /** Nilai pembelian menurut Meta ÷ belanja; null bila belanja 0. */
  roas: number | null;
  /** Belanja ÷ pembelian menurut Meta; null bila 0 pembelian. */
  cpa: Money | null;
  /** Estimasi: nilai pembelian menurut Meta − belanja. */
  profit: Money | null;
}

export interface OutsideAdsDay {
  date: IsoDate;
  revenue: Money;
  ad_purchase_value: Money | null;
  /** Omzet lunas − klaim Meta; negatif bila Meta mengklaim lebih dari uang masuk. */
  rest: Money | null;
  over: boolean;
  state: "complete" | "pending" | "unavailable";
}

export interface OutsideAdsTotals {
  revenue: Money | null;
  ad_purchase_value: Money | null;
  rest: Money | null;
  days_counted: number;
  days_total: number;
  days_over: number;
}

/** Status nilai pembelian menurut Meta: live belum tervalidasi sampai META_PURCHASE_VALUE_VALIDATED. */
export type PurchaseValueStatus = "simulation" | "unvalidated" | "validated";

/**
 * Audit pixel Scalev 30 hari: jumlah order menurut status bayar × `is_purchase_fb`. Hanya agregat.
 * Arti `is_purchase_fb` belum dijelaskan dokumen Scalev (dugaan: order mengirim event Purchase).
 */
export interface PixelAudit {
  checked_at: IsoDateTime;
  from: IsoDateTime;
  to: IsoDateTime;
  paid_purchase: number;
  paid_no_purchase: number;
  unpaid_purchase: number;
  unpaid_no_purchase: number;
  /** Order yang status bayar, is_purchase_fb atau waktunya tidak terbaca; tidak ikut persentase. */
  unknown: number;
  /** Jumlah gross_revenue order belum lunas ber-is_purchase_fb; null bila ada yang tidak terbaca. */
  unpaid_purchase_value: Money | null;
  /** unpaid_purchase ÷ (paid_purchase + unpaid_purchase) × 100; null bila tidak ada order ber-is_purchase_fb. */
  unpaid_share_pct: number | null;
  /** Batas halaman tercapai: angka tidak mencakup semua order. */
  truncated: boolean;
  simulated: boolean;
}

export interface OutsideAdsResponse extends Envelope {
  purchase_value_status: PurchaseValueStatus;
  pixel_audit: PixelAudit | null;
  days: OutsideAdsDay[];
  previous_days: OutsideAdsDay[];
  totals: OutsideAdsTotals;
}

export interface AdInsightRow {
  meta: MetaClaim;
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
  /** Bagian paid_orders yang cocok lewat nama iklan, bukan ID. Tidak dikirim bila nol. */
  name_matched_orders?: number;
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
  /** Saran mesin P7 (hanya tingkat iklan, hanya bila `ads.read`). */
  suggestion?: import("./saran").AdSuggestion | null;
}

export interface AdsSummary {
  meta: MetaClaim;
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

/** Hasil rekonsiliasi 7 hari tutup dengan Ads Manager (H02, U25). none = belum pernah dibuat. */
export type ReconStatus = "pending_review" | "matched" | "mismatch";

export interface ReconLineDto {
  kind: "total" | "ad_day";
  key: string;
  field: "spend" | "impressions" | "link_clicks";
  expected: string | null;
  actual: string | null;
  diff: string | null;
}

export interface ReconRowDto {
  id: string;
  account_ext: string;
  account_name: string;
  from: IsoDate;
  to: IsoDate;
  status: ReconStatus;
  currency: string;
  expected: { spend: string; impressions: number; link_clicks: number };
  actual: { spend: string; impressions: number | null; link_clicks: number | null };
  input_kind: "totals" | "csv";
  row_count: number;
  discrepancy_count: number;
  discrepancies: ReconLineDto[];
  truncated: boolean;
  created_by: string | null;
  created_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  evidence_ref: string | null;
  review_note: string | null;
  created_by_me: boolean;
  self_review_allowed?: boolean;
  self_reviewed?: boolean;
  /** false bila baris ad_insights berubah sejak perbandingan dibuat: tinjauan "cocok" ditolak, buat ulang. */
  current: boolean;
}

/** Ringkasan rekonsiliasi terakhir untuk panel sinkron. */
export interface ReconSummary {
  status: "none" | ReconStatus;
  from: IsoDate | null;
  to: IsoDate | null;
  reviewed_at: string | null;
  discrepancy_count: number;
  /** matched, masih segar (hari tutup terakhir dalam 14 hari) dan data aplikasi tidak berubah sejak dibandingkan. Hanya ini yang membuka label laporan lengkap. */
  matched_fresh: boolean;
  /** Baris ad_insights pada rentang berubah setelah perbandingan dibuat (koreksi susulan). */
  data_changed: boolean;
}

export interface FullReportInfo {
  ready: boolean;
  /** Alasan label "laporan lengkap" ditahan. Kosong bila ready. */
  reasons: string[];
}

export interface ReconListResponse extends Envelope {
  accounts: { account_ext: string; name: string; currency: string; timezone_name: string }[];
  default_range: { from: IsoDate; to: IsoDate };
  reconciliations: ReconRowDto[];
  summary: ReconSummary;
  can_create: boolean;
  can_review: boolean;
  /** Pengguna sesi satu-satunya peninjau aktif: boleh meninjau sendiri dengan kode MFA (test/live). */
  sole_reviewer?: boolean;
}

export interface ReconCreateRequest {
  account_ext: string;
  from: IsoDate;
  to: IsoDate;
  expected_spend: string;
  expected_impressions: number;
  expected_link_clicks: number;
  csv?: string;
  file_name?: string;
}

export interface ReconReviewRequest {
  decision: "matched" | "mismatch";
  evidence_ref: string;
  note?: string;
  /** Wajib saat pembuat menyatakan cocok sendiri (operator tunggal). */
  mfa_code?: string;
}

/** Pemisahan atribusi order lunas pada rentang (PRD 16, FE07). Setiap order lunas masuk tepat satu kelas utama. */
export interface AdsAttribution {
  attributed: number;
  /** Bagian attributed yang cocok lewat nama iklan, bukan ID. */
  name_matched: number;
  unmatched: number;
  ambiguous: number;
  checkout_utm_only: number;
  organic: number;
  /** Order lunas yang dibantu WhatsApp. Terpisah dari kelas utama dan tidak menambah omzet. */
  whatsapp_assisted: number;
  /** Omzet order lunas yang dibantu WhatsApp (sudah termasuk dalam kelas utamanya; bukan tambahan). */
  whatsapp_assisted_revenue: Money;
}

/** Belanja iklan per hari untuk grafik (periode ini dan pembanding digabung, urut naik). null untuk peran tanpa ads.read. */
export interface AdsDailyPoint {
  date: IsoDate;
  spend: Money;
}

export interface AdsInsightsResponse extends Envelope {
  purchase_value_status: PurchaseValueStatus;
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
  /** Rekonsiliasi 7 hari terakhir (A1). Hadir di demo dan PostgreSQL bagi pengguna dengan ads.read. */
  reconciliation?: ReconSummary | null;
  /** Label "laporan lengkap" hanya bila sinkron lengkap, tidak tertahan dan rekonsiliasi cocok. */
  full_report?: FullReportInfo | null;
  /** Belanja harian untuk grafik tren (F16). */
  daily?: AdsDailyPoint[] | null;
}

export type AdPreviousStats = Pick<
  AdInsightRow,
  "spend" | "impressions" | "link_clicks" | "ctr" | "cpc" | "cpm" | "paid_orders" | "attributed_revenue" | "cpa" | "roas" | "meta"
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
  /** Riwayat keputusan terbaru untuk iklan ini (terbaru dulu, maks 10). */
  decision_history?: DecisionRecord[];
  /** Pengguna yang boleh menjadi PIC tindak lanjut (hanya bila boleh mencatat keputusan). */
  decision_pics?: { id: string; name: string }[];
}

// ---------- /decisions ----------

export type DecisionChoice = "approve" | "reject" | "defer";

export interface DecisionRequest {
  ad_id: string;
  choice: DecisionChoice;
  reason: string;
  /** Tanggal (YYYY-MM-DD) atau waktu ISO untuk tinjauan berikutnya. */
  review_at?: string;
  /** Kunci saran yang dijawab (AdSuggestion.key). Server menolak 409 bila saran sudah berubah. */
  suggestion_key?: string;
  /** PIC keputusan (ID pengguna dengan akses toko). Bawaan: pencatat. */
  pic_id?: string;
  /** Perubahan sudah dilaksanakan manual di platform. Hanya sah bersama choice "approve". */
  applied?: boolean;
}

export interface DecisionRecord {
  id: string;
  ad_id: string;
  choice: DecisionChoice;
  reason: string;
  review_at: string | null;
  decided_by: string;
  decided_at: IsoDateTime;
  suggestion_key?: string | null;
  rule_version?: string | null;
  suggested_action?: string | null;
  pic?: string | null;
  /** Dilaksanakan manual di platform (dicatat pemilik); berbeda dari sekadar menyetujui usulan. */
  applied?: boolean;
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
  /** WooWa: webhook masuk menyala, pengiriman terkunci. */
  read_only?: boolean;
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
  basis?: TargetBasis;
  spend_limit?: Money | null;
  /** true bila revisi memakai bobot harian khusus. */
  custom_weights?: boolean;
}

export interface TargetUpdateRequest {
  /** Integer rupiah; number atau string digit. */
  goal: number | string;
  reason?: string;
  /** Revisi yang dilihat klien; tak cocok → 409. 0 untuk bulan yang belum punya rencana. */
  revision: number;
  /** Pagu iklan dan dana tes (integer rupiah); null menghapus. Dihilangkan = pertahankan. */
  spend_limit?: number | string | null;
  test_limit?: number | string | null;
  basis?: TargetBasis;
  /** Basis poin per hari, jumlah 10000. null = merata. */
  day_weights?: number[] | null;
}

/** Satu hari WIB di PnL harian. null pada kolom yang tampil = data sumber tertunda (bukan nol). */
export interface TargetPnlDay {
  date: IsoDate;
  revenue: Money | null;
  ad_spend: Money | null;
  gross_profit: Money | null;
  /** Kumulatif sejak tanggal 1 menurut dasar target (gross profit, omzet lunas atau penjualan bersih); null mulai dari hari pertama yang tertunda. */
  cumulative: Money | null;
  /** Hari berjalan: angka masih bisa berubah. */
  today: boolean;
}

export interface TargetPnl {
  /** Omzet lunas, gross profit dan akumulasi (finance.read). */
  show_finance: boolean;
  /** Belanja Meta (ads.read). */
  show_spend: boolean;
  days: TargetPnlDay[];
}

export interface TargetResponse extends Envelope {
  target: TargetDetail;
  history: TargetRevision[];
  /** PnL harian bulan yang diminta; null bila peran tidak boleh melihat kolom mana pun. */
  pnl: TargetPnl | null;
}

// ---------- /exports ----------

export interface ExportRequest {
  kind: "orders" | "ads" | "overview" | "finance" | "outside";
  filters?: Record<string, string | number | boolean | undefined>;
}

// ---------- /demo ----------

export interface DemoMetaStaleResponse extends Envelope {
  stale: boolean;
}

// ---------- /finance ----------

export type FinanceLineKind = "plus" | "minus" | "subtotal";

export interface FinanceLine {
  key: string;
  label: string;
  /** Besaran tanpa tanda. null = belum ada data (berbeda dari Rp0). */
  amount: Money | null;
  kind: FinanceLineKind;
  state: DataState;
  reason?: string;
  /** Tautan ke bukti untuk baris ini. */
  href?: string;
}

export interface FinanceCause {
  code: string;
  line: string;
  label: string;
  count?: number;
}

export interface FinanceKpi {
  key: "paid_revenue" | "paid_orders" | "ad_spend" | "operating_profit";
  value: Money | number | null;
  previous: Money | number | null;
  state: DataState;
  series: { date: IsoDate; value: Money | number | null }[];
}

export interface FinanceBudget {
  /** Bulan pagu (bulan akhir periode), "2026-12". */
  month: string;
  limit: Money | null;
  spent: Money | null;
  remaining: Money | null;
  used_pct: number | null;
  exhausted: boolean;
  /** Top-up akun iklan pada bulan itu: perpindahan dana, bukan beban. */
  topups: Money;
  topup_count: number;
  /** Keadaan angka terpakai: stale bila sinkron iklan tertunda. */
  state: DataState;
}

export interface FinanceResponse extends Envelope {
  statement: {
    lines: FinanceLine[];
    provisional: boolean;
    causes: FinanceCause[];
    contribution_before_ads: Money | null;
    created_value: Money;
    missing_costs: { sku: string; name: string; items: number }[];
    variable_breakdown: { category: string; label: string; amount: Money }[];
    operating_breakdown: { category: string; label: string; amount: Money }[];
  };
  /** Gross profit (omzet lunas − belanja Meta), ROAS dan "setelah fee". null = belum tersedia, bukan nol. */
  gross: {
    spend: Money | null;
    profit: Money | null;
    roas: number | null;
    state: DataState;
    fee: Money | null;
    profit_after_fee: Money | null;
    fee_state: DataState;
    fee_pending_orders: number;
  };
  counts: { paid_orders: number; pending_orders: number; created_orders: number; refunds: number };
  kpis: FinanceKpi[];
  budget: FinanceBudget;
  /** false pada demo: data pencairan bank tidak disimulasikan. */
  funds_available: boolean;
  can_write: boolean;
  /** Catatan sumber data (mis. data simulasi). */
  note: string | null;
  previous_range: { from: IsoDate; to: IsoDate; state: DataState } | null;
}

export interface FinanceExpense {
  id: string;
  booked_on: IsoDate;
  cost_class: "variable" | "operating";
  category: string;
  category_label: string;
  amount: Money;
  source: "manual" | "provider" | "simulation";
  external_ref: string | null;
  evidence_ref: string | null;
  note: string | null;
  order_ref: string | null;
  created_by: string | null;
  voided: boolean;
  void_reason: string | null;
}

export interface FinanceExpensesResponse extends Envelope {
  rows: FinanceExpense[];
  total_count: number;
  /** Jumlah biaya aktif (tidak dibatalkan) pada seluruh hasil filter. */
  total_amount: Money;
  next_cursor: string | null;
  can_write: boolean;
}

export interface FinanceExpenseCreate {
  category: string;
  amount: number | string;
  booked_on: IsoDate;
  external_ref?: string;
  evidence_ref?: string;
  note?: string;
}

export interface FinanceCostVersion {
  id: string;
  effective_at: IsoDateTime;
  unit_cost: Money;
  zero_confirmed: boolean;
  reason: string | null;
}

export interface FinanceCostRow {
  product_id: string;
  sku: string;
  name: string;
  current: FinanceCostVersion | null;
  versions: FinanceCostVersion[];
}

export interface FinanceCostsResponse extends Envelope {
  rows: FinanceCostRow[];
  can_write: boolean;
  /** false bila mode tidak menyimpan perubahan HPP (demo). */
  editable: boolean;
}

export interface FinancePayout {
  id: string;
  external_ref: string;
  status: "requested" | "processing" | "transferred" | "received" | "failed";
  requested_at: IsoDateTime;
  transferred_at: IsoDateTime | null;
  bank_received_at: IsoDateTime | null;
  gross: Money;
  deductions: Money;
  net: Money;
  bank_amount: Money | null;
  difference: Money | null;
  lines: number;
  reconciliation: { outcome: "matched" | "difference_explained" | "difference_open"; reason: string; checked_at: IsoDateTime } | null;
}

export interface FinanceFundsResponse extends Envelope {
  /** false = data pencairan belum tersedia pada mode ini; tidak ditebak dari omzet. */
  available: boolean;
  reason?: string;
  paid: Money | null;
  settled: Money | null;
  unsettled: Money | null;
  balances: { provider: string; as_of: IsoDateTime; available: Money; pending: Money }[];
  requested: Money | null;
  in_transit: Money | null;
  bank_received: Money | null;
  difference: Money | null;
  payouts: FinancePayout[];
  can_write: boolean;
}

// ---------- Impor CSV cadangan Meta (P4) ----------

export type CsvImportStatus = "pending_approval" | "active" | "superseded" | "rejected";

export interface AdCsvImportRow {
  id: string;
  file_name: string;
  account_ext: string;
  starts_on: IsoDate;
  ends_on: IsoDate;
  rows: number;
  status: CsvImportStatus;
  reason: string;
  requested_by: string | null;
  approved_by: string | null;
  created_at: IsoDateTime;
  approved_at: IsoDateTime | null;
  /** Pemohon impor ini adalah pengguna yang sedang melihat (tidak boleh menyetujui sendiri). */
  requested_by_me: boolean;
}

export interface AdCsvImportsResponse extends Envelope {
  /** Akun iklan yang terhubung ke toko ini. */
  accounts: { account_ext: string; name: string; currency: string; timezone_name: string }[];
  imports: AdCsvImportRow[];
  can_request: boolean;
  can_approve: boolean;
}

export interface AdCsvImportRequestResult {
  source_id: string;
  rows: number;
  range: { from: IsoDate; to: IsoDate };
  status: "pending_approval";
  replay: boolean;
}
