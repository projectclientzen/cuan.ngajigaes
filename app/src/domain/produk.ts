// Aturan produk dan eksperimen (P3). Fungsi murni: tanpa basis data, tanpa waktu sistem, tanpa HTTP.
// Dipakai bersama oleh store PostgreSQL dan store memori (demo) supaya aturannya tidak bisa berbeda.
import type {
  ExperimentAction,
  ExperimentKind,
  ExperimentStatus,
  ExperimentVerdict,
  MinEvidence,
  ProductStage,
  ProductTab,
  Readiness,
  SalesStatus,
} from "@/types/produk";
import { clampToData, dateToDay, isIsoDate, type DayRange, type InsightFact, type OrderFact } from "./metrics";

// ---------- produk ----------

/** Butir cek kesiapan yang dicentang pemilik. */
export const CHECKLIST_MANUAL = [
  { key: "landing", label: "Halaman penjualan siap" },
  { key: "payment", label: "Pembayaran uji berhasil" },
  { key: "delivery", label: "Akses atau pengiriman produk teruji" },
  { key: "materials", label: "Materi iklan awal tersedia" },
] as const;
/** Butir yang dihitung server dari data. */
export const CHECKLIST_DERIVED = [
  { key: "mapped", label: "Terpetakan ke varian Scalev" },
  { key: "price", label: "Harga terisi" },
  { key: "hpp", label: "HPP terisi" },
] as const;
export const MANUAL_KEYS: readonly string[] = CHECKLIST_MANUAL.map((c) => c.key);

export const MAX_BUNDLE_COMPONENTS = 10;

/** Status penyimpanan 'testing' hanya warisan data lama; setara 'inactive'. Uji berjalan berasal dari eksperimen. */
export type StoredSalesStatus = SalesStatus | "testing";

export interface BundleLineMeta {
  componentIndex: number;
  quantity: number;
}

/** Metadata produk yang disimpan store. `index` = nomor urut varian di toko (product-N). */
export interface ProductMeta {
  index: number;
  /** UUID (PostgreSQL) atau penanda demo. Tidak pernah keluar dari server. */
  key: string;
  sku: string;
  readiness: Readiness;
  salesStatus: StoredSalesStatus;
  checklist: Record<string, boolean>;
  ownerId: string | null;
  revision: number;
  bundle: BundleLineMeta[];
  /** Dari sinkron katalog Scalev (kosong di demo). */
  missingInScalev?: boolean;
  syncedAt?: string | null;
}

export const productApiId = (index: number): string => `product-${index}`;
export function parseProductId(id: string): number | null {
  const m = /^product-(\d{1,6})$/.exec(id);
  return m ? Number(m[1]) : null;
}

export function normalizedSales(s: StoredSalesStatus): SalesStatus {
  return s === "testing" ? "inactive" : s;
}

export function stageOf(sales: StoredSalesStatus, readiness: Readiness): ProductStage {
  const s = normalizedSales(sales);
  if (s === "active" || s === "paused" || s === "retired") return s;
  return readiness === "ready" ? "ready" : "draft";
}

/** Tab filter. Aktif dan Diuji dapat berisi produk yang sama (U14, F08); Semua memuatnya satu kali. */
export function tabMatches(tab: ProductTab, stage: ProductStage, testing: boolean): boolean {
  switch (tab) {
    case "all":
      return true;
    case "active":
      return stage === "active";
    case "testing":
      return testing;
    case "ready":
      return stage === "ready" && !testing;
    case "paused":
      return stage === "paused";
    case "retired":
      return stage === "retired";
  }
}

/** Label dan nada lencana pada daftar: status jual lebih utama, "Diuji" bila belum aktif tetapi sedang tes. */
export function badgeFor(stage: ProductStage, testing: boolean): { label: string; tone: "green" | "amber" | "blue" | "gray" | "red" } {
  if (stage === "active") return { label: "Aktif", tone: "green" };
  if (testing && stage !== "retired") return { label: "Diuji", tone: "amber" };
  if (stage === "ready") return { label: "Siap", tone: "blue" };
  if (stage === "paused") return { label: "Ditunda", tone: "gray" };
  if (stage === "retired") return { label: "Arsip", tone: "gray" };
  return { label: "Draf", tone: "gray" };
}

/** Tujuan status jual yang diizinkan dari status saat ini (di luar syarat kesiapan dan eksperimen). */
export function allowedSalesTargets(current: StoredSalesStatus): SalesStatus[] {
  switch (normalizedSales(current)) {
    case "inactive":
      return ["active", "paused", "retired"];
    case "active":
      return ["paused", "retired", "inactive"];
    case "paused":
      return ["active", "inactive", "retired"];
    case "retired":
      return ["inactive"];
  }
}

export interface Derived {
  mapped: boolean;
  price: boolean;
  hpp: boolean;
}

export function checklistItems(meta: ProductMeta, d: Derived) {
  return [
    ...CHECKLIST_DERIVED.map((c) => ({ key: c.key, label: c.label, done: d[c.key], source: "derived" as const })),
    ...CHECKLIST_MANUAL.map((c) => ({ key: c.key, label: c.label, done: meta.checklist[c.key] === true, source: "manual" as const })),
  ];
}

export type Plan<T> = { ok: true; next: T } | { ok: false; status: 409 | 422; code: string; message: string };
const fail = (status: 409 | 422, code: string, message: string): { ok: false; status: 409 | 422; code: string; message: string } => ({ ok: false, status, code, message });

/** Apakah komposisi baru untuk `index` membentuk siklus terhadap bundel lain. */
export function bundleCreatesCycle(index: number, lines: readonly BundleLineMeta[], all: readonly ProductMeta[]): boolean {
  const graph = new Map<number, number[]>(all.map((p) => [p.index, p.bundle.map((l) => l.componentIndex)]));
  graph.set(index, lines.map((l) => l.componentIndex));
  const seen = new Set<number>();
  const stack = lines.map((l) => l.componentIndex);
  while (stack.length) {
    const n = stack.pop()!;
    if (n === index) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const c of graph.get(n) ?? []) stack.push(c);
  }
  return false;
}

/** HPP efektif bundel = Σ HPP komponen × jumlah; produk biasa memakai HPP-nya sendiri. */
export function effectiveUnitCost(own: number, bundle: readonly BundleLineMeta[], costOf: (index: number) => number): number {
  return bundle.length === 0 ? own : bundle.reduce((sum, l) => sum + costOf(l.componentIndex) * l.quantity, 0);
}

export interface ProductPatchInput {
  readiness?: Readiness;
  sales_status?: SalesStatus;
  checklist?: Record<string, boolean>;
  bundle?: { componentIndex: number; quantity: number }[];
}

export interface ProductPlanCtx {
  derived: Derived;
  /** Eksperimen draf tidak dihitung; hanya running dan paused yang menahan pengarsipan. */
  openExperiments: number;
  all: readonly ProductMeta[];
  /** Indeks produk yang boleh menjadi komponen (terlihat pada toko dan cakupan pengguna). */
  knownIndexes: ReadonlySet<number>;
}

/** Terapkan perubahan produk ke salinan metadata, atau tolak dengan kode yang jelas. */
export function planProductPatch(cur: ProductMeta, patch: ProductPatchInput, ctx: ProductPlanCtx): Plan<ProductMeta> {
  const next: ProductMeta = { ...cur, checklist: { ...cur.checklist }, bundle: cur.bundle.map((l) => ({ ...l })) };

  if (patch.checklist) {
    for (const [k, v] of Object.entries(patch.checklist)) {
      if (!MANUAL_KEYS.includes(k)) return fail(422, "UNKNOWN_CHECKLIST_KEY", `Butir cek kesiapan "${k}" tidak dikenal.`);
      next.checklist[k] = v === true;
    }
  }

  if (patch.bundle) {
    const seen = new Set<number>();
    if (patch.bundle.length > MAX_BUNDLE_COMPONENTS) return fail(422, "BUNDLE_TOO_LARGE", `Bundel maksimal ${MAX_BUNDLE_COMPONENTS} komponen.`);
    for (const l of patch.bundle) {
      if (l.componentIndex === cur.index) return fail(422, "BUNDLE_SELF", "Produk tidak boleh menjadi komponen dirinya sendiri.");
      if (!ctx.knownIndexes.has(l.componentIndex)) return fail(422, "BUNDLE_UNKNOWN_COMPONENT", "Komponen bundel tidak dikenal.");
      if (seen.has(l.componentIndex)) return fail(422, "BUNDLE_DUPLICATE", "Komponen bundel ganda.");
      if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 99) return fail(422, "BUNDLE_QUANTITY", "Jumlah komponen harus 1 sampai 99.");
      seen.add(l.componentIndex);
    }
    if (bundleCreatesCycle(cur.index, patch.bundle, ctx.all)) return fail(422, "BUNDLE_CYCLE", "Komposisi ini membentuk siklus antar bundel.");
    next.bundle = patch.bundle.map((l) => ({ ...l }));
  }

  if (patch.readiness) next.readiness = patch.readiness;
  // Draf menjadi siap hanya bila seluruh butir lengkap. Produk yang sudah siap tidak diperiksa ulang saat disimpan.
  if (next.readiness === "ready" && cur.readiness !== "ready") {
    const missing = [
      ...CHECKLIST_DERIVED.filter((c) => !ctx.derived[c.key]),
      ...CHECKLIST_MANUAL.filter((c) => next.checklist[c.key] !== true),
    ].map((c) => c.label);
    if (missing.length > 0) return fail(422, "CHECKLIST_INCOMPLETE", `Cek kesiapan belum lengkap: ${missing.join(", ")}.`);
  }

  const stored = normalizedSales(cur.salesStatus);
  if (patch.sales_status && patch.sales_status !== stored) {
    if (!allowedSalesTargets(cur.salesStatus).includes(patch.sales_status)) {
      return fail(422, "SALES_TRANSITION", `Status jual tidak bisa berubah dari ${stored} ke ${patch.sales_status}.`);
    }
    if (patch.sales_status === "retired" && ctx.openExperiments > 0) {
      return fail(409, "EXPERIMENT_OPEN", "Produk masih punya eksperimen berjalan atau dijeda. Selesaikan atau batalkan dulu.");
    }
    next.salesStatus = patch.sales_status;
  } else if (cur.salesStatus === "testing") {
    next.salesStatus = "inactive"; // normalisasi data lama saat produk disimpan
  }
  if (next.readiness === "draft" && cur.readiness === "ready" && next.salesStatus === "active") {
    return fail(422, "ACTIVE_NEEDS_READY", "Produk aktif tidak bisa kembali menjadi draf. Tunda dulu penjualannya.");
  }
  if (next.salesStatus === "active" && next.readiness !== "ready") return fail(422, "NOT_READY", "Produk belum siap jual. Lengkapi cek kesiapan sebelum mengaktifkan.");
  return { ok: true, next };
}

// ---------- eksperimen ----------

export const EXPERIMENT_KINDS: readonly ExperimentKind[] = ["creative", "offer", "audience", "landing", "price"];
export const EXPERIMENT_KIND_LABEL: Record<ExperimentKind, string> = {
  creative: "Materi iklan",
  offer: "Penawaran",
  audience: "Audiens",
  landing: "Halaman penjualan",
  price: "Harga",
};
export const EXPERIMENT_STATUS_LABEL: Record<ExperimentStatus, string> = {
  draft: "Draf",
  running: "Berjalan",
  paused: "Dijeda",
  concluded: "Selesai",
  cancelled: "Dibatalkan",
};
export const VERDICT_LABEL: Record<ExperimentVerdict, string> = {
  pass: "Lolos",
  iterate: "Iterasi",
  stop: "Berhenti",
  insufficient: "Bukti kurang",
};
export const VERDICTS: readonly ExperimentVerdict[] = ["pass", "iterate", "stop", "insufficient"];

export const DEFAULT_MIN_EVIDENCE: MinEvidence = { min_orders: 10, min_days: 7 };
export const MAX_MATERIALS = 8;

export const isOpen = (s: ExperimentStatus): boolean => s === "running" || s === "paused";

export interface MaterialMeta {
  id: string;
  arm: "control" | "variant";
  label: string;
  adRef: string | null;
  note: string | null;
}

export interface DecisionMeta {
  id: string;
  verdict: ExperimentVerdict;
  reason: string;
  reviewOn: string | null;
  decidedBy: string;
  decidedAt: string;
}

export interface ExperimentRecord {
  code: string;
  productIndex: number;
  ownerId: string | null;
  title: string;
  hypothesis: string;
  variable: string;
  kind: ExperimentKind;
  status: ExperimentStatus;
  startsOn: string | null;
  endsOn: string | null;
  spendCap: number;
  lossLimit: number;
  targetCpa: number | null;
  capacity: number | null;
  minEvidence: MinEvidence;
  verdict: ExperimentVerdict | null;
  verdictReason: string | null;
  verdictBy: string | null;
  verdictAt: string | null;
  reviewOn: string | null;
  reviewNote: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  materials: MaterialMeta[];
  decisions: DecisionMeta[];
}

export interface ExperimentInput {
  productIndex: number;
  title: string;
  hypothesis: string;
  variable: string;
  kind: ExperimentKind;
  startsOn: string | null;
  endsOn: string | null;
  spendCap: number;
  lossLimit: number;
  targetCpa: number | null;
  capacity: number | null;
  minEvidence: Partial<MinEvidence>;
  ownerId: string | null;
  reviewOn: string | null;
  materials: { arm: "control" | "variant"; label: string; adRef: string | null; note: string | null }[];
}

/** Aturan nilai yang berlaku pada draf maupun perubahan. Mengembalikan pesan galat pertama, atau null. */
export function checkExperimentFields(e: Pick<ExperimentRecord, "title" | "hypothesis" | "variable" | "spendCap" | "lossLimit" | "targetCpa" | "capacity" | "startsOn" | "endsOn" | "reviewOn" | "minEvidence"> & { materials: readonly { label: string; adRef: string | null }[] }): { code: string; message: string } | null {
  const t = e.title.trim();
  if (t.length < 3 || t.length > 120) return { code: "TITLE", message: "Judul 3 sampai 120 karakter." };
  if (e.hypothesis.trim().length < 10 || e.hypothesis.trim().length > 600) return { code: "HYPOTHESIS", message: "Hipotesis 10 sampai 600 karakter." };
  if (e.variable.trim().length < 3 || e.variable.trim().length > 200) return { code: "VARIABLE", message: "Variabel yang diuji 3 sampai 200 karakter." };
  if (!Number.isSafeInteger(e.spendCap) || e.spendCap <= 0) return { code: "SPEND_CAP", message: "Pagu harus lebih dari Rp0." };
  if (!Number.isSafeInteger(e.lossLimit) || e.lossLimit <= 0) return { code: "LOSS_LIMIT", message: "Batas rugi harus lebih dari Rp0." };
  if (e.lossLimit > e.spendCap) return { code: "LOSS_OVER_CAP", message: "Batas rugi tidak boleh melebihi pagu." };
  if (e.targetCpa !== null && (!Number.isSafeInteger(e.targetCpa) || e.targetCpa <= 0)) return { code: "TARGET_CPA", message: "Target CPA harus lebih dari Rp0." };
  if (e.capacity !== null && (!Number.isInteger(e.capacity) || e.capacity <= 0)) return { code: "CAPACITY", message: "Kapasitas harus bilangan bulat positif." };
  for (const d of [e.startsOn, e.endsOn, e.reviewOn]) if (d !== null && !isIsoDate(d)) return { code: "DATE", message: "Tanggal harus berformat YYYY-MM-DD." };
  if (e.startsOn && e.endsOn && e.endsOn < e.startsOn) return { code: "DATE_ORDER", message: "Tanggal selesai tidak boleh sebelum tanggal mulai." };
  if (!Number.isInteger(e.minEvidence.min_orders) || e.minEvidence.min_orders < 1 || e.minEvidence.min_orders > 10_000) return { code: "MIN_ORDERS", message: "Minimum order bukti 1 sampai 10.000." };
  if (!Number.isInteger(e.minEvidence.min_days) || e.minEvidence.min_days < 1 || e.minEvidence.min_days > 90) return { code: "MIN_DAYS", message: "Minimum hari bukti 1 sampai 90." };
  if (e.materials.length > MAX_MATERIALS) return { code: "MATERIALS_MAX", message: `Materi maksimal ${MAX_MATERIALS}.` };
  const labels = new Set<string>();
  const ads = new Set<string>();
  for (const m of e.materials) {
    const l = m.label.trim().toLowerCase();
    if (l.length < 1 || l.length > 120) return { code: "MATERIAL_LABEL", message: "Nama materi 1 sampai 120 karakter." };
    if (labels.has(l)) return { code: "MATERIAL_DUPLICATE", message: "Nama materi ganda." };
    labels.add(l);
    if (m.adRef) {
      if (ads.has(m.adRef)) return { code: "MATERIAL_AD_DUPLICATE", message: "Satu iklan tidak boleh dipakai dua materi pada eksperimen yang sama." };
      ads.add(m.adRef);
    }
  }
  return null;
}

export const nextExperimentCode = (codes: readonly string[]): string => {
  let max = 0;
  for (const c of codes) {
    const m = /^EXP-(\d+)$/.exec(c);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "EXP-" + String(max + 1).padStart(3, "0");
};

/** Field yang terkunci setelah eksperimen dimulai: mengubahnya mengubah arti hasil atau reservasi dana. */
export const LOCKED_AFTER_START = ["productIndex", "hypothesis", "variable", "kind", "spendCap", "materials"] as const;
const EDITABLE_WHEN_CLOSED = ["reviewOn", "reviewNote"] as const;

export type ExperimentEdit = Partial<Pick<ExperimentRecord, "title" | "hypothesis" | "variable" | "kind" | "startsOn" | "endsOn" | "spendCap" | "lossLimit" | "targetCpa" | "capacity" | "ownerId" | "reviewOn" | "reviewNote">> & {
  minEvidence?: Partial<MinEvidence>;
  materials?: { arm: "control" | "variant"; label: string; adRef: string | null; note: string | null }[];
};

const FIELD_LABEL: Record<string, string> = {
  hypothesis: "hipotesis",
  variable: "variabel",
  kind: "jenis tes",
  spendCap: "pagu",
  materials: "materi",
  title: "judul",
};

/** Terapkan perubahan nilai. Eksperimen terbuka mengunci hipotesis, variabel, jenis, pagu dan materi. */
export function planExperimentEdit(cur: ExperimentRecord, edit: ExperimentEdit, now: string): Plan<ExperimentRecord> {
  const keys = Object.keys(edit).filter((k) => (edit as Record<string, unknown>)[k] !== undefined);
  if (cur.status === "cancelled") return fail(422, "CANCELLED", "Eksperimen yang dibatalkan tidak bisa diubah.");
  if (cur.status === "concluded") {
    const bad = keys.filter((k) => !(EDITABLE_WHEN_CLOSED as readonly string[]).includes(k));
    if (bad.length) return fail(422, "CONCLUDED_LOCKED", "Eksperimen selesai hanya menerima tanggal dan catatan tinjauan.");
  }
  if (isOpen(cur.status)) {
    const bad = keys.filter((k) => (LOCKED_AFTER_START as readonly string[]).includes(k));
    if (bad.length) return fail(422, "FIELD_LOCKED", `Setelah dimulai, ${bad.map((k) => FIELD_LABEL[k] ?? k).join(", ")} terkunci. Batalkan lalu buat eksperimen baru bila perlu.`);
  }
  const next: ExperimentRecord = {
    ...cur,
    ...stripUndefined(edit),
    minEvidence: { ...cur.minEvidence, ...(edit.minEvidence ?? {}) } as MinEvidence,
    materials: edit.materials ? edit.materials.map((m, i) => ({ id: `new-${i}`, ...m })) : cur.materials,
    updatedAt: now,
  };
  const err = checkExperimentFields(next);
  if (err) return fail(422, err.code, err.message);
  return { ok: true, next };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export interface ActionCtx {
  action: ExperimentAction;
  reason?: string;
  verdict?: ExperimentVerdict;
  reviewOn?: string | null;
  today: string;
  /** Produk eksperimen. */
  stage: ProductStage;
  readiness: Readiness;
  /** Pagu bulanan dan dana yang sudah terikat oleh eksperimen terbuka lain. */
  budget: number;
  reservedByOthers: number;
  metaStale: boolean;
  evidenceMet: boolean;
  actor: string;
  decisionId: string;
}

/** Peralihan status. Setiap penolakan punya kode yang dipakai UI untuk alasan "ditahan". */
export function planExperimentAction(cur: ExperimentRecord, a: ActionCtx, now: string): Plan<ExperimentRecord> {
  const base = { ...cur, updatedAt: now };
  switch (a.action) {
    case "start": {
      if (cur.status !== "draft") return fail(409, "NOT_DRAFT", "Hanya eksperimen draf yang bisa dimulai.");
      if (a.stage === "retired") return fail(422, "PRODUCT_RETIRED", "Produk sudah diarsipkan.");
      if (a.readiness !== "ready") return fail(422, "PRODUCT_NOT_READY", "Produk belum lolos cek kesiapan, jadi belum siap diuji.");
      if (cur.materials.length === 0) return fail(422, "NO_MATERIAL", "Tambahkan minimal satu materi yang diuji.");
      if (!cur.materials.some((m) => m.adRef)) return fail(422, "NO_AD_LINKED", "Kaitkan minimal satu materi ke iklan supaya hasil bisa diukur.");
      if (a.reservedByOthers + cur.spendCap > a.budget) {
        return fail(409, "FUNDS", `Dana tes tidak cukup. Tersedia ${a.budget - a.reservedByOthers}, pagu eksperimen ${cur.spendCap}.`);
      }
      return { ok: true, next: { ...base, status: "running", startsOn: cur.startsOn ?? a.today } };
    }
    case "pause":
      if (cur.status !== "running") return fail(409, "NOT_RUNNING", "Hanya eksperimen berjalan yang bisa dijeda.");
      return { ok: true, next: { ...base, status: "paused" } };
    case "resume":
      if (cur.status !== "paused") return fail(409, "NOT_PAUSED", "Hanya eksperimen yang dijeda yang bisa dilanjutkan.");
      if (a.stage === "retired") return fail(422, "PRODUCT_RETIRED", "Produk sudah diarsipkan.");
      return { ok: true, next: { ...base, status: "running" } };
    case "cancel": {
      if (cur.status === "concluded" || cur.status === "cancelled") return fail(409, "ALREADY_CLOSED", "Eksperimen sudah ditutup.");
      const reason = (a.reason ?? "").trim();
      if (reason.length < 3) return fail(422, "REASON", "Alasan pembatalan minimal 3 karakter.");
      return { ok: true, next: { ...base, status: "cancelled", reviewNote: reason } };
    }
    case "conclude": {
      if (!isOpen(cur.status)) return fail(409, "NOT_OPEN", "Hanya eksperimen berjalan atau dijeda yang bisa disimpulkan.");
      if (!a.verdict || !VERDICTS.includes(a.verdict)) return fail(422, "VERDICT", "Pilih keputusan: lolos, iterasi, berhenti atau bukti kurang.");
      const reason = (a.reason ?? "").trim();
      if (reason.length < 3 || reason.length > 500) return fail(422, "REASON", "Alasan keputusan 3 sampai 500 karakter.");
      if (a.reviewOn && !isIsoDate(a.reviewOn)) return fail(422, "DATE", "Tanggal tinjauan harus berformat YYYY-MM-DD.");
      // Data tertunda atau bukti kurang menahan kesimpulan "lolos"; iterasi, berhenti dan bukti kurang tetap boleh dicatat.
      if (a.verdict === "pass" && a.metaStale) return fail(409, "RECOMMENDATIONS_HELD", "Data Meta tertunda. Kesimpulan lolos ditahan sampai sinkronisasi selesai.");
      if (a.verdict === "pass" && !a.evidenceMet) return fail(422, "EVIDENCE_NOT_MET", "Bukti minimum belum terpenuhi. Pilih Bukti kurang atau tunggu data bertambah.");
      return {
        ok: true,
        next: {
          ...base,
          status: "concluded",
          verdict: a.verdict,
          verdictReason: reason,
          verdictBy: a.actor,
          verdictAt: now,
          reviewOn: a.reviewOn ?? cur.reviewOn,
          decisions: [...cur.decisions, { id: a.decisionId, verdict: a.verdict, reason, reviewOn: a.reviewOn ?? null, decidedBy: a.actor, decidedAt: now }],
        },
      };
    }
  }
}

/** Tindakan yang secara status masih mungkin. Syarat lain (dana, kesiapan) baru diperiksa saat dijalankan. */
export function possibleActions(s: ExperimentStatus): ExperimentAction[] {
  switch (s) {
    case "draft":
      return ["start", "cancel"];
    case "running":
      return ["pause", "conclude", "cancel"];
    case "paused":
      return ["resume", "conclude", "cancel"];
    default:
      return [];
  }
}

export interface Funds {
  budget: number;
  reserved: number;
  available: number;
}

export function fundsOf(budget: number, experiments: readonly Pick<ExperimentRecord, "status" | "spendCap">[]): Funds {
  const reserved = experiments.filter((e) => isOpen(e.status)).reduce((s, e) => s + e.spendCap, 0);
  return { budget, reserved, available: budget - reserved };
}

// ---------- hasil eksperimen ----------

export interface ResultInput {
  exp: Pick<ExperimentRecord, "status" | "startsOn" | "endsOn" | "verdictAt" | "lossLimit" | "capacity" | "minEvidence">;
  /** Indeks iklan (data) milik materi. */
  adIndexes: readonly number[];
  orders: readonly OrderFact[];
  insights: readonly InsightFact[];
  /** Hari terakhir yang sudah ditutup (tanggal bisnis WIB). */
  today: string;
}

export interface ExperimentMeasure {
  window: DayRange | null;
  days: number;
  spend: number;
  orders: number;
  revenue: number;
  loss: number;
  lossReached: boolean;
  capacityUsed: number;
  evidenceMet: boolean;
}

/**
 * Hitung hasil dari materi beriklan. Belanja adalah subset dari belanja produk yang sama, tidak pernah ditambahkan lagi.
 * Jendela: dari tanggal mulai sampai hari ini (atau tanggal selesai/keputusan bila sudah ditutup), dipotong ke data yang ada.
 */
export function measureExperiment(i: ResultInput): ExperimentMeasure {
  const empty: ExperimentMeasure = { window: null, days: 0, spend: 0, orders: 0, revenue: 0, loss: 0, lossReached: false, capacityUsed: 0, evidenceMet: false };
  if (!i.exp.startsOn || i.exp.status === "draft") return empty;
  const closed = i.exp.status === "concluded" || i.exp.status === "cancelled";
  const closeDate = closed ? (i.exp.verdictAt ? i.exp.verdictAt.slice(0, 10) : (i.exp.endsOn ?? i.today)) : i.today;
  const end = i.exp.endsOn && i.exp.endsOn < closeDate ? i.exp.endsOn : closeDate;
  if (end < i.exp.startsOn) return empty;
  const w = clampToData({ from: dateToDay(i.exp.startsOn), to: dateToDay(end) });
  if (!w) return empty;
  const ads = new Set(i.adIndexes);
  let spend = 0;
  for (const x of i.insights) if (x.day >= w.from && x.day <= w.to && ads.has(x.ad)) spend += x.spend;
  let orders = 0;
  let revenue = 0;
  for (const o of i.orders) {
    if (o.status === "Lunas" && o.ad !== null && ads.has(o.ad) && o.day >= w.from && o.day <= w.to) {
      orders++;
      revenue += o.amount;
    }
  }
  const days = w.to - w.from + 1;
  const loss = Math.max(0, spend - revenue);
  return {
    window: w,
    days,
    spend,
    orders,
    revenue,
    loss,
    lossReached: loss > 0 && loss >= i.exp.lossLimit,
    capacityUsed: orders,
    evidenceMet: orders >= i.exp.minEvidence.min_orders && days >= i.exp.minEvidence.min_days,
  };
}
