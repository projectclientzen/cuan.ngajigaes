import type { OrderStatus } from "@/types/api";
import type { OrderFact } from "./metrics";

export const ORDER_ID_RE = /^NG\d{3,10}$/;
export const isOrderId = (s: string): boolean => ORDER_ID_RE.test(s);

export type ContactIdentity = "full" | "masked" | "hidden";
export type OrderStatusFilter = "paid" | "pending" | "all";
export type OrderSort = "date_desc" | "date_asc" | "amount_desc";

export const statusOf = (s: OrderFact["status"]): OrderStatus => (s === "Lunas" ? "paid" : "pending");

/** Waktu bayar sintetis: 12.00 WIB pada tanggal order (data demo tidak menyimpan jam). */
export const syntheticPaidAt = (date: string): string => `${date}T12:00:00+07:00`;

/** "Nadia Ramadhan" → "N*** R***". */
export function maskName(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => Array.from(w)[0] + "***")
    .join(" ");
}

export function contactLabel(name: string, identity: ContactIdentity): string | null {
  return identity === "full" ? name : identity === "masked" ? maskName(name) : null;
}

export function identityFor(perms: { full: boolean; masked: boolean }): ContactIdentity {
  return perms.full ? "full" : perms.masked ? "masked" : "hidden";
}

export interface OrderFilter {
  from: number;
  to: number;
  status: OrderStatusFilter;
  product?: number;
  ad?: number;
  attributed?: "yes" | "no";
  /** Sudah di-trim; kosong/undefined = tanpa pencarian. */
  q?: string;
  sort: OrderSort;
}

/** `haystack` memberi teks yang boleh dicari (ID, produk, dan nama hanya bila izin penuh). */
export function filterOrders<T extends OrderFact>(orders: readonly T[], f: OrderFilter, haystack: (o: T) => string): T[] {
  const q = f.q?.toLowerCase();
  return sortedOrders(orders, f.sort).filter((o) => {
    if (o.day < f.from || o.day > f.to) return false;
    if (f.status !== "all" && statusOf(o.status) !== f.status) return false;
    if (f.product !== undefined && o.product !== f.product) return false;
    if (f.ad !== undefined && o.ad !== f.ad) return false;
    if (f.attributed === "yes" && o.ad === null) return false;
    if (f.attributed === "no" && o.ad !== null) return false;
    if (q && !haystack(o).toLowerCase().includes(q)) return false;
    return true;
  });
}

// Urutan dihitung sekali per array order dan jenis urut (100 ribu order: nomor ID tidak diurai ulang di setiap perbandingan).
// Disimpan hanya untuk array yang dibekukan (lihat order-index.ts).
const sortedCache = new WeakMap<readonly OrderFact[], Map<OrderSort, OrderFact[]>>();

function sortedOrders<T extends OrderFact>(orders: readonly T[], sort: OrderSort): T[] {
  const hit = sortedCache.get(orders)?.get(sort);
  if (hit) return hit as T[];
  const keyed = orders.map((o) => ({ o, n: Number(o.id.replace(/\D/g, "")) }));
  type K = (typeof keyed)[number];
  const byDateDesc = (a: K, b: K) => b.o.day - a.o.day || b.n - a.n;
  keyed.sort(
    sort === "date_asc"
      ? (a, b) => a.o.day - b.o.day || a.n - b.n
      : sort === "amount_desc"
        ? (a, b) => b.o.amount - a.o.amount || byDateDesc(a, b)
        : byDateDesc,
  );
  const list = keyed.map((k) => k.o);
  if (Object.isFrozen(orders)) {
    let bySort = sortedCache.get(orders);
    if (!bySort) sortedCache.set(orders, (bySort = new Map()));
    bySort.set(sort, list);
  }
  return list;
}

export function paginate<T>(list: readonly T[], offset: number, limit: number): { rows: T[]; next: string | null } {
  const rows = list.slice(offset, offset + limit);
  return { rows, next: offset + limit < list.length ? String(offset + limit) : null };
}
