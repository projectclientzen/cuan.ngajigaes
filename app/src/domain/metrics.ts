// Rumus bisnis murni (tanpa Next/React). Uang = integer rupiah; API mengubahnya ke string.
// Hari data demo: indeks 0..29 = 16 Nov..15 Des 2026 (WIB).
import type { IsoDate } from "@/types/api";
import { paidDays } from "./order-index";

export const DATA_DAYS = 30;
export const DATA_FIRST_DATE: IsoDate = "2026-11-16";
export const DATA_LAST_DATE: IsoDate = "2026-12-15";
const BASE_UTC = Date.UTC(2026, 10, 16);
const DAY_MS = 86_400_000;
const WIB_MS = 7 * 3_600_000;

export function dayToDate(day: number): IsoDate {
  return new Date(BASE_UTC + day * DAY_MS).toISOString().slice(0, 10);
}

export function dateToDay(date: IsoDate): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(y, m - 1, d) - BASE_UTC) / DAY_MS);
}

/** Tanggal kalender nyata dalam format YYYY-MM-DD (menolak 2026-02-30). */
export function isIsoDate(s: unknown): s is IsoDate {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Tanggal bisnis WIB dari instan UTC. */
export function wibDate(d: Date): IsoDate {
  return new Date(d.getTime() + WIB_MS).toISOString().slice(0, 10);
}

/** ISO 8601 dengan offset +07:00. */
export function toWibIso(d: Date): string {
  return new Date(d.getTime() + WIB_MS).toISOString().slice(0, 19) + "+07:00";
}

// ---------- fakta dan periode ----------

export interface OrderFact {
  id: string;
  day: number;
  product: number;
  amount: number;
  /** null = tidak teratribusi. 0 adalah ID iklan yang valid. */
  ad: number | null;
  status: "Lunas" | "Menunggu";
}
export interface InsightFact {
  day: number;
  ad: number;
  spend: number;
  impressions: number;
  linkClicks: number;
  /** Menurut Meta (atribusi); kosong/null = belum diambil. */
  purchases?: number | null;
  purchaseValue?: number | null;
}
export interface FinanceParams {
  unitCost: number;
  feeRate: number;
  overheadDaily: number;
}

/** Rentang hari inklusif (indeks hari data; boleh di luar 0..29 untuk pembanding). */
export interface DayRange {
  from: number;
  to: number;
}
export type CompareMode = "previous" | "none";

export const rangeDays = (r: DayRange): number => r.to - r.from + 1;

/** Potong ke jendela data; null bila tak ada irisan. */
export function clampToData(r: DayRange): DayRange | null {
  const c = { from: Math.max(r.from, 0), to: Math.min(r.to, DATA_DAYS - 1) };
  return c.from > c.to ? null : c;
}

export interface ResolvedPeriod {
  from: IsoDate;
  to: IsoDate;
  range: DayRange;
  compare: CompareMode;
  /** Rentang sama panjang tepat sebelum `from`; null bila compare=none. */
  previous: DayRange | null;
}

export function resolvePeriod(
  from: string,
  to: string,
  compare: CompareMode = "previous",
): { ok: true; value: ResolvedPeriod } | { ok: false; message: string } {
  if (!isIsoDate(from) || !isIsoDate(to)) return { ok: false, message: "Tanggal harus berformat YYYY-MM-DD yang valid." };
  const range = { from: dateToDay(from), to: dateToDay(to) };
  if (range.from > range.to) return { ok: false, message: "Tanggal awal tidak boleh setelah tanggal akhir." };
  if (range.from < 0 || range.to > DATA_DAYS - 1) {
    return { ok: false, message: `Periode harus berada dalam ${DATA_FIRST_DATE} sampai ${DATA_LAST_DATE}.` };
  }
  const n = rangeDays(range);
  const previous = compare === "previous" ? { from: range.from - n, to: range.from - 1 } : null;
  return { ok: true, value: { from, to, range, compare, previous } };
}

// ---------- ringkasan ----------

export interface Summary {
  /** Hari kalender dalam rentang yang diminta. */
  days: number;
  /** Hari yang benar-benar punya data (setelah dipotong jendela). */
  dataDays: number;
  count: number;
  revenue: number;
  spend: number;
  cost: number;
  fees: number;
  overhead: number;
  gross: number;
  profit: number;
  /** omzet / belanja; null bila belanja 0. */
  mer: number | null;
}

/** Laba operasional = omzet − belanja − HPP − biaya transaksi − beban harian. Belanja mencakup iklan tanpa order.
 *  Hanya hari dalam jendela data yang dihitung (beban harian tidak dibebankan pada hari tanpa data). */
export function summarize(
  orders: readonly OrderFact[],
  insights: readonly InsightFact[],
  p: FinanceParams,
  range: DayRange,
): Summary {
  const c = clampToData(range);
  const days = rangeDays(range);
  if (!c) return { days, dataDays: 0, count: 0, revenue: 0, spend: 0, cost: 0, fees: 0, overhead: 0, gross: 0, profit: 0, mer: null };
  let count = 0;
  let revenue = 0;
  for (const d of paidDays(orders, c.from, c.to)) {
    count += d.count;
    revenue += d.revenue;
  }
  let spend = 0;
  for (const i of insights) if (i.day >= c.from && i.day <= c.to) spend += i.spend;
  const dataDays = rangeDays(c);
  const cost = count * p.unitCost;
  const fees = Math.round(revenue * p.feeRate);
  const overhead = p.overheadDaily * dataDays;
  return {
    days,
    dataDays,
    count,
    revenue,
    spend,
    cost,
    fees,
    overhead,
    gross: revenue - cost,
    profit: revenue - spend - cost - fees - overhead,
    mer: spend > 0 ? revenue / spend : null,
  };
}

export interface DailyPoint {
  day: number;
  date: IsoDate;
  summary: Summary;
}

/** Ringkasan per hari untuk hari dalam jendela data. */
export function dailySeries(
  orders: readonly OrderFact[],
  insights: readonly InsightFact[],
  p: FinanceParams,
  range: DayRange,
): DailyPoint[] {
  const c = clampToData(range);
  if (!c) return [];
  const out: DailyPoint[] = [];
  for (let d = c.from; d <= c.to; d++) out.push({ day: d, date: dayToDate(d), summary: summarize(orders, insights, p, { from: d, to: d }) });
  return out;
}

// ---------- produk ----------

export interface ProductFact {
  id: number;
  name: string;
  kind: string;
  color: string;
}
export interface AdRef {
  id: number;
  product: number;
}
export interface ProductRow<P extends ProductFact> {
  product: P;
  units: number;
  revenue: number;
  /** Belanja iklan milik produk ini. */
  spend: number;
}

/** Per produk pada rentang; urut omzet menurun (seri: id naik). */
export function productBreakdown<P extends ProductFact>(
  products: readonly P[],
  ads: readonly AdRef[],
  orders: readonly OrderFact[],
  insights: readonly InsightFact[],
  range: DayRange,
): ProductRow<P>[] {
  const c = clampToData(range);
  const adProduct = new Map(ads.map((a) => [a.id, a.product]));
  const paid = c ? paidDays(orders, c.from, c.to) : [];
  return products
    .map((product) => {
      let units = 0;
      let revenue = 0;
      let spend = 0;
      if (c) {
        for (const d of paid) {
          const t = d.byProduct.get(product.id);
          if (t) {
            units += t.count;
            revenue += t.revenue;
          }
        }
        for (const i of insights) if (i.day >= c.from && i.day <= c.to && adProduct.get(i.ad) === product.id) spend += i.spend;
      }
      return { product, units, revenue, spend };
    })
    .sort((a, b) => b.revenue - a.revenue || a.product.id - b.product.id);
}

/** Uang integer → string API. */
export const money = (n: number): string => String(Math.round(n));
