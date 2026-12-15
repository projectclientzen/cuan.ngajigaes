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
  const out = orders.filter((o) => {
    if (o.day < f.from || o.day > f.to) return false;
    if (f.status !== "all" && statusOf(o.status) !== f.status) return false;
    if (f.product !== undefined && o.product !== f.product) return false;
    if (f.ad !== undefined && o.ad !== f.ad) return false;
    if (f.attributed === "yes" && o.ad === null) return false;
    if (f.attributed === "no" && o.ad !== null) return false;
    if (q && !haystack(o).toLowerCase().includes(q)) return false;
    return true;
  });
  const num = (id: string) => Number(id.replace(/\D/g, ""));
  const byDateDesc = (a: T, b: T) => b.day - a.day || num(b.id) - num(a.id);
  return out.sort(
    f.sort === "date_asc"
      ? (a, b) => a.day - b.day || num(a.id) - num(b.id)
      : f.sort === "amount_desc"
        ? (a, b) => b.amount - a.amount || byDateDesc(a, b)
        : byDateDesc,
  );
}

export function paginate<T>(list: readonly T[], offset: number, limit: number): { rows: T[]; next: string | null } {
  const rows = list.slice(offset, offset + limit);
  return { rows, next: offset + limit < list.length ? String(offset + limit) : null };
}
