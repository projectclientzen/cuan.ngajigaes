/**
 * Kontrak API produk dan eksperimen (P3, FE05/FE06). Mengikuti aturan src/types/api.ts:
 * uang = string rupiah integer, ID = string, hitungan = number, waktu ISO dengan offset, nilai hilang = null + state.
 */
import type { DataState, Envelope, IsoDate, IsoDateTime, Metric, Money } from "./api";

// ---------- produk ----------

export const PRODUCT_TABS = ["all", "active", "testing", "ready", "paused", "retired"] as const;
/** Filter daftar. `testing` berasal dari eksperimen yang benar-benar berjalan, bukan dari status jual. */
export type ProductTab = (typeof PRODUCT_TABS)[number];

export type Readiness = "draft" | "ready";
export type SalesStatus = "inactive" | "active" | "paused" | "retired";
/** Label status jual: draft = belum lolos cek kesiapan; ready = siap jual/diuji tetapi belum aktif. */
export type ProductStage = "active" | "ready" | "draft" | "paused" | "retired";

export interface UserRef {
  id: string;
  name: string;
}

export interface ProductRow {
  /** "product-0": indeks urut varian per toko (sama dengan order dan hak akses). */
  id: string;
  sku: string;
  name: string;
  short: string;
  kind: string;
  /** Warna sampul mini. */
  color: string;
  /** Gambar dari katalog Scalev; tidak ada = sampul warna. */
  image?: string;
  price: Money;
  readiness: Readiness;
  sales_status: SalesStatus;
  stage: ProductStage;
  /** true bila ada eksperimen berjalan (running). Dapat bersamaan dengan status Aktif. */
  testing: boolean;
  open_experiments: number;
  is_bundle: boolean;
  /** HPP per unit. null = belum diisi (unavailable) atau peran tanpa finance.read (reason FORBIDDEN_FIELD). */
  unit_cost: Metric<Money>;
  units: number;
  paid_revenue: Money;
  /** Belanja iklan produk. null + FORBIDDEN_FIELD untuk peran tanpa ads.read. */
  spend: Metric<Money>;
  /** Omzet − HPP − biaya transaksi − belanja. null bila salah satu komponen tidak tersedia. */
  contribution: Metric<Money>;
  owner: UserRef | null;
  revision: number;
  /** Varian tidak ada lagi di katalog Scalev pada sinkron terakhir. */
  missing_in_scalev: boolean;
}

/** Hasil satu kali sinkron katalog Scalev untuk satu toko. Hitungan per varian. */
export interface RingkasanKatalog {
  toko: string;
  /** true = katalog sintetis (mode demo/test). */
  simulasi: boolean;
  disimpan: boolean;
  varian: number;
  baru: number;
  berubah: number;
  hilang: number;
  tanpa_harga: number;
  /** Varian bertipe fisik di Scalev; tetap diimpor, periksa bila tidak seharusnya ada. */
  fisik: number;
  /** Varian bergambar dan host gambarnya (hanya host yang diizinkan CSP yang tampil). */
  gambar?: { varian: number; host: string[] };
  /** Pemetaan manual yang ID variannya tidak ada di katalog. */
  tidak_cocok: number;
  /** Dilewati: produknya sudah dipetakan ke varian lain di toko ini. */
  bentrok: number;
  /** Nama produk yang akan/sudah ditambah, diubah atau ditandai hilang (dipakai keluaran skrip). */
  rincian?: { baru: string[]; berubah: string[]; hilang: string[] };
}

export interface UnmappedSummary {
  variants: number;
  lines: number;
  /** Nilai seluruh baris item tanpa produk (semua status order, seluruh waktu). */
  value: Money;
  /**
   * Omzet lunas pada periode dari order yang item pertamanya belum terpetakan. Tidak ada di omzet per produk, tetap ada di omzet toko:
   * jumlah paid_revenue semua produk + nilai ini = omzet lunas toko pada periode yang sama.
   */
  paid_revenue: Money;
}

export interface ProductListResponse extends Envelope {
  tab: ProductTab;
  rows: ProductRow[];
  /** Jumlah per tab pada himpunan yang boleh dilihat (bukan hanya tab aktif). */
  counts: Record<ProductTab, number>;
  total_count: number;
  /** null = ringkasan tidak ditampilkan untuk cakupan akun ini (akun terbatas produk). */
  unmapped: UnmappedSummary | null;
  recommendations: { enabled: boolean; reasons: string[] };
  /** Waktu sinkron katalog Scalev terakhir untuk toko; null = belum pernah. */
  catalog_synced_at: string | null;
}

export interface ChecklistItem {
  key: string;
  label: string;
  done: boolean;
  /** derived = dihitung server dari data; manual = dicentang pemilik. */
  source: "derived" | "manual";
}

export interface BundleLine {
  component_id: string;
  name: string;
  quantity: number;
}

export interface ProductExperimentRef {
  id: string;
  title: string;
  status: ExperimentStatus;
  verdict: ExperimentVerdict | null;
  starts_on: IsoDate | null;
  ends_on: IsoDate | null;
}

export interface ProductOrderRef {
  id: string;
  date: IsoDate;
  amount: Money;
}

export interface ProductDetailResponse extends Envelope {
  product: ProductRow;
  checklist: ChecklistItem[];
  checklist_complete: boolean;
  bundle: { lines: BundleLine[]; used_in: { id: string; name: string }[]; unit_cost: Metric<Money> };
  /**
   * HPP berversi milik keuangan. `versions` menurun menurut berlaku; null untuk peran tanpa finance.read
   * (alasan FORBIDDEN_FIELD pada unit_cost). `simulated` true pada mode demo (nilai simulasi seragam).
   */
  cost: { unit_cost: Metric<Money>; source: "finance"; simulated: boolean; versions: CostVersionRef[] | null; current_id: string | null };
  experiments: ProductExperimentRef[];
  recent_orders: ProductOrderRef[];
  /** Pengguna yang boleh dijadikan PIC. null bila peran tidak boleh mengubahnya. */
  assignable_owners: UserRef[] | null;
  /** Kandidat komponen bundel (produk lain di toko). null bila tidak boleh mengubah. */
  bundle_candidates: { id: string; name: string }[] | null;
  /** Iklan produk ini untuk materi eksperimen baru. null tanpa ads.read. */
  ad_options: { id: string; name: string; in_use_by: string | null }[] | null;
  can_write: boolean;
  allowed_sales_status: SalesStatus[];
  /** Alasan tindakan ditahan (kunci = nama tindakan). */
  held: Record<string, string>;
  links: { orders: string; ads: string | null };
}

export interface ProductPatchRequest {
  /** Revisi yang dilihat klien; tidak cocok → 409. */
  revision: number;
  readiness?: Readiness;
  sales_status?: SalesStatus;
  /** Hanya kunci manual; nilai boolean. */
  checklist?: Record<string, boolean>;
  owner_id?: string | null;
  /** Mengganti seluruh komposisi bundel; larik kosong = bukan bundel. */
  bundle?: { component_id: string; quantity: number }[];
  reason?: string;
}

export interface UnmappedSku {
  /** ID varian Scalev; null bila sumber tidak mengirim ID varian. */
  variant_id: string | null;
  lines: number;
  orders: number;
  quantity: number;
  /** Nilai baris item (goods net), seluruh status order selain draf. */
  value: Money;
  first_seen: IsoDate;
  last_seen: IsoDate;
}

export interface UnmappedResponse extends Envelope {
  rows: UnmappedSku[];
  summary: UnmappedSummary;
  /** Mengapa daftar kosong bukan berarti semua terpetakan. */
  note: string | null;
}

// ---------- eksperimen ----------

export const EXPERIMENT_STATUS_VALUES = ["draft", "running", "paused", "concluded", "cancelled"] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUS_VALUES)[number];
export type ExperimentVerdict = "pass" | "iterate" | "stop" | "insufficient";
export type ExperimentKind = "creative" | "offer" | "audience" | "landing" | "price";
export type ExperimentAction = "start" | "pause" | "resume" | "conclude" | "cancel";

export interface MinEvidence {
  min_orders: number;
  min_days: number;
}

export interface ExperimentSummary {
  /** "EXP-001", unik per toko. */
  id: string;
  title: string;
  product_id: string;
  product_name: string;
  kind: ExperimentKind;
  status: ExperimentStatus;
  starts_on: IsoDate | null;
  ends_on: IsoDate | null;
  /** Dana tes terikat selama running/paused. */
  spend_cap: Money;
  /** Belanja materi yang teramati. null tanpa ads.read atau tanpa materi beriklan. */
  spent: Metric<Money>;
  verdict: ExperimentVerdict | null;
  owner: UserRef | null;
  review_on: IsoDate | null;
  revision: number;
}

export interface CostVersionRef {
  id: string;
  /** ISO dengan offset WIB. */
  effective_at: string;
  unit_cost: Money;
  zero_confirmed: boolean;
  reason: string | null;
}

export interface ExperimentFunds {
  /** Pagu dana tes bulan berjalan dari rencana bulanan keuangan. */
  budget: Money;
  /** Asal angka pagu: pagu dana tes, pagu iklan (cadangan bila dana tes belum diatur) atau belum diatur (nol). */
  source: "test_limit" | "spend_limit" | "none";
  /** Jumlah spend_cap eksperimen running/paused. */
  reserved: Money;
  /** budget − reserved. Bisa negatif bila pagu diturunkan setelah komitmen. */
  available: Money;
}

export interface ExperimentListResponse extends Envelope {
  rows: ExperimentSummary[];
  counts: Record<ExperimentStatus | "all", number>;
  funds: ExperimentFunds | null;
  can_create: boolean;
}

export interface ExperimentMaterial {
  id: string;
  arm: "control" | "variant";
  label: string;
  /** "AD-001"; null = materi belum dikaitkan ke iklan. */
  ad_id: string | null;
  ad_name: string | null;
  note: string | null;
  spend: Metric<Money>;
  paid_orders: number | null;
}

export interface ExperimentDecision {
  id: string;
  verdict: ExperimentVerdict;
  reason: string;
  review_on: IsoDate | null;
  decided_by: string;
  decided_at: IsoDateTime;
}

export interface ExperimentResults {
  state: DataState;
  reason?: string;
  window: { from: IsoDate; to: IsoDate } | null;
  days_observed: number;
  spend: Metric<Money>;
  paid_orders: number | null;
  revenue: Metric<Money>;
  cpa: Metric<Money>;
  roas: number | null;
  /** max(0, belanja − omzet teratribusi). null bila belanja tidak tersedia. */
  loss: Metric<Money>;
  loss_limit_reached: boolean;
  evidence: { min_orders: number; orders: number | null; min_days: number; days: number; met: boolean };
  capacity: { limit: number; used: number | null; full: boolean } | null;
}

export interface ExperimentDetail {
  id: string;
  title: string;
  hypothesis: string;
  variable: string;
  kind: ExperimentKind;
  status: ExperimentStatus;
  product: { id: string; name: string; stage: ProductStage };
  owner: UserRef | null;
  starts_on: IsoDate | null;
  ends_on: IsoDate | null;
  spend_cap: Money;
  loss_limit: Money;
  target_cpa: Money | null;
  capacity: number | null;
  min_evidence: MinEvidence;
  verdict: ExperimentVerdict | null;
  verdict_reason: string | null;
  review_on: IsoDate | null;
  review_note: string | null;
  revision: number;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface ExperimentDetailResponse extends Envelope {
  experiment: ExperimentDetail;
  materials: ExperimentMaterial[];
  results: ExperimentResults;
  funds: ExperimentFunds | null;
  /** Dana tersedia bila eksperimen draf dimulai sekarang. null bila bukan draf atau tanpa akses dana. */
  available_after_start: Money | null;
  decisions: ExperimentDecision[];
  can_write: boolean;
  allowed_actions: ExperimentAction[];
  /** Alasan tindakan yang biasanya tersedia sedang ditahan (kunci = nama tindakan). */
  held: Record<string, string>;
  /** Iklan yang bisa dipilih sebagai materi. null tanpa ads.read. */
  ad_options: { id: string; name: string; product_id: string; in_use_by: string | null }[] | null;
  recommendations: { enabled: boolean; reasons: string[] };
}

export interface ExperimentMaterialInput {
  arm: "control" | "variant";
  label: string;
  ad_id?: string | null;
  note?: string | null;
}

export interface ExperimentCreateRequest {
  product_id: string;
  title: string;
  hypothesis: string;
  variable: string;
  kind: ExperimentKind;
  starts_on?: IsoDate | null;
  ends_on?: IsoDate | null;
  spend_cap: number | string;
  loss_limit: number | string;
  target_cpa?: number | string | null;
  capacity?: number | null;
  min_evidence?: Partial<MinEvidence>;
  owner_id?: string | null;
  review_on?: IsoDate | null;
  materials: ExperimentMaterialInput[];
}

export interface ExperimentPatchRequest {
  revision: number;
  title?: string;
  hypothesis?: string;
  variable?: string;
  kind?: ExperimentKind;
  starts_on?: IsoDate | null;
  ends_on?: IsoDate | null;
  spend_cap?: number | string;
  loss_limit?: number | string;
  target_cpa?: number | string | null;
  capacity?: number | null;
  min_evidence?: Partial<MinEvidence>;
  owner_id?: string | null;
  review_on?: IsoDate | null;
  review_note?: string | null;
  materials?: ExperimentMaterialInput[];
}

export interface ExperimentActionRequest {
  revision: number;
  /** Wajib untuk conclude dan cancel. */
  reason?: string;
  /** Wajib untuk conclude. */
  verdict?: ExperimentVerdict;
  review_on?: IsoDate | null;
}
