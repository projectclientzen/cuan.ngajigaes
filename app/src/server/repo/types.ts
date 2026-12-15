// Bentuk data mentah (indeks numerik seperti prototype/data/demo.json). Jangan kembalikan langsung dari API;
// ubah ke tipe di src/types/api.ts setelah memeriksa izin.
import type { SourceKey, SourceStatus } from "@/types/api";

export interface RawProduct {
  id: number;
  name: string;
  short: string;
  kind: string;
  price: number;
  status: "Aktif" | "Diuji" | "Siap";
  color: string;
}
export interface RawAd {
  id: number;
  name: string;
  product: number;
  campaign: string;
  audience: string;
  frequency: number;
  prevFreq: number;
}
export interface RawContact {
  id: number;
  name: string;
  consent: boolean;
}
export interface RawOrder {
  id: string;
  /** 0–29; 0 = 16 Nov, 29 = 15 Des. */
  day: number;
  date: string;
  product: number;
  contact: number;
  amount: number;
  /** null = tidak teratribusi. 0 adalah ID iklan yang valid. */
  ad: number | null;
  status: "Lunas" | "Menunggu";
}
export interface RawInsight {
  day: number;
  date: string;
  ad: number;
  spend: number;
  impressions: number;
  linkClicks: number;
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

export interface Repository {
  getProducts(): Promise<readonly RawProduct[]>;
  getAds(): Promise<readonly RawAd[]>;
  getOrders(): Promise<readonly RawOrder[]>;
  getContacts(): Promise<readonly RawContact[]>;
  getInsights(): Promise<readonly RawInsight[]>;
  getTasks(): Promise<readonly RawTask[]>;
  getFinanceParams(): Promise<RawFinanceParams>;
  /** Jumlah pipeline untuk lencana sidebar. */
  getPipelineCount(): Promise<number>;
  /** Status dasar sumber sebelum skenario (mis. Meta tertunda) diterapkan. */
  getSourcesBase(): Promise<Record<SourceKey, SourceStatus>>;
  /** Target omzet bulanan dasar (integer rupiah). */
  getGoalBase(): Promise<number>;
  /** Pagu belanja iklan bulanan (integer rupiah). */
  getAdBudget(): Promise<number>;
}
