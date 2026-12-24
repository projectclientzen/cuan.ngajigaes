// Bentuk data mentah (indeks numerik seperti prototype/data/demo.json). Jangan kembalikan langsung dari API;
// ubah ke tipe di src/types/api.ts setelah memeriksa izin.
import type { AdLevel, SourceKey, SourceStatus } from "@/types/api";
import type { MetaStatus } from "../meta/health";

export interface RawProduct {
  key?: string;
  id: number;
  name: string;
  short: string;
  kind: string;
  price: number;
  status: "Aktif" | "Diuji" | "Siap";
  color: string;
  image?: string;
}
export interface RawAd {
  id: number;
  name: string;
  product: number;
  campaign: string;
  audience: string;
  frequency: number;
  prevFreq: number;
  /** Identitas Meta (hanya mode test dari PostgreSQL; ID eksternal sebagai teks). */
  ext?: string;
  adsetExt?: string;
  campaignExt?: string;
  /** true bila frekuensi periode belum diambil langsung dari sumber (bukan nol): penilaian fatigue ditahan. */
  freqMissing?: boolean;
}

/** Klasifikasi akuisisi order (PRD 16). primary = kredit paid ke satu iklan. */
export type AttrClass = "primary" | "checkout_utm" | "ambiguous" | "organic" | "unmatched";

export interface PeriodMetric {
  reach: number | null;
  frequency: number | null;
}
/** PostgreSQL: UUID kontak (stabil, dipakai pembatasan PIC). Demo: indeks data sintetis. */
export type ContactKey = number | string;
/** RawProduct.key dan RawOrder.productKey: UUID produk (PostgreSQL), dipakai pembatasan cakupan. Demo tidak mengisinya. */
export interface RawContact {
  id: ContactKey;
  name: string;
  consent: boolean;
}
export interface RawOrder {
  id: string;
  /** 0–29; 0 = 16 Nov, 29 = 15 Des. */
  day: number;
  date: string;
  product: number;
  productKey?: string;
  contact: ContactKey;
  amount: number;
  /** null = tidak teratribusi. 0 adalah ID iklan yang valid. */
  ad: number | null;
  status: "Lunas" | "Menunggu";
  /** Klasifikasi akuisisi; kosong pada mode demo (hanya ad null/bukan-null yang diketahui). */
  attr?: AttrClass;
  /** Kredit iklan lewat kecocokan nama iklan (bukan ID). */
  byName?: boolean;
  /** Dibantu WhatsApp (terpisah dari kelas utama; tidak menambah omzet). */
  waAssist?: boolean;
  /** Indeks iklan kandidat bila atribusi ambigu. */
  ambiguousAds?: number[];
}
export interface RawInsight {
  day: number;
  date: string;
  ad: number;
  spend: number;
  impressions: number;
  linkClicks: number;
  purchases?: number | null;
  purchaseValue?: number | null;
}
export interface RawTask {
  id: number;
  title: string;
  order: string;
  owner: string;
}
export interface RawFinanceParams {
  unitCost: number;
  feeRate: number;
  overheadDaily: number;
}

/** Toko tidak dikenal atau tidak aktif. Pemanggil memetakan ke 404/403 tanpa membocorkan keberadaan toko lain. */
export class StoreNotFoundError extends Error {
  constructor(public readonly storeId: string) {
    super(`Toko tidak ditemukan: ${storeId}`);
    this.name = "StoreNotFoundError";
  }
}

/** Data belum tersedia pada mode ini (mis. tabel P3-P5 belum ada di live). */
export class NotAvailableError extends Error {
  constructor(what: string) {
    super(`${what} belum tersedia pada mode ini.`);
    this.name = "NotAvailableError";
  }
}

/**
 * Setiap metode WAJIB menerima storeId (kode toko, mis. "demo" atau "store-demo") dan hanya
 * mengembalikan data toko itu. Id numerik pada tipe mentah berlaku per toko.
 */
export interface Repository {
  getProducts(storeId: string): Promise<readonly RawProduct[]>;
  getAds(storeId: string): Promise<readonly RawAd[]>;
  getOrders(storeId: string): Promise<readonly RawOrder[]>;
  getContacts(storeId: string): Promise<readonly RawContact[]>;
  getInsights(storeId: string): Promise<readonly RawInsight[]>;
  getTasks(storeId: string): Promise<readonly RawTask[]>;
  getFinanceParams(storeId: string): Promise<RawFinanceParams>;
  /** Jumlah pipeline untuk lencana sidebar. */
  getPipelineCount(storeId: string): Promise<number>;
  /** Status dasar sumber sebelum skenario (mis. Meta tertunda) diterapkan. */
  getSourcesBase(storeId: string): Promise<Record<SourceKey, SourceStatus>>;
  /** Target omzet bulanan dasar (integer rupiah). */
  getGoalBase(storeId: string): Promise<number>;
  /** Pagu belanja iklan bulanan (integer rupiah). */
  getAdBudget(storeId: string): Promise<number>;
  /** Kesehatan dan kelengkapan sinkron Meta (P4). null = toko tanpa akun iklan (mode demo atau Meta belum dipasang). */
  getMetaStatus(storeId: string, range: { from: string; to: string; level: AdLevel }): Promise<MetaStatus | null>;
  /** Reach dan frequency untuk tingkat dan rentang PERSIS (kunci: ID eksternal entitas). null = tidak diambil pada mode ini. */
  getPeriodMetrics(storeId: string, level: AdLevel, from: string, to: string): Promise<ReadonlyMap<string, PeriodMetric> | null>;
}
