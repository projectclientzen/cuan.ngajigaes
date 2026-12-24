// Indeks order per hari, dibangun sekali per daftar order. Repository memakai ulang array order yang sama selama data
// tidak berubah, jadi ringkasan, iklan dan saran tidak memindai 100 ribu order berkali-kali per permintaan.
// Hasil hanya disimpan untuk array yang dibekukan (freezeOrders): repository PostgreSQL dan pemotongan cakupan akses.
// Array biasa (demo, tes) dihitung ulang setiap kali, jadi perubahan di tempat tetap terbaca.

export interface IndexableOrder {
  day: number;
  product: number;
  amount: number;
  ad: number | null;
  status: "Lunas" | "Menunggu";
  attr?: string;
  waAssist?: boolean;
  byName?: boolean;
  ambiguousAds?: readonly number[];
}

export interface Tally {
  count: number;
  revenue: number;
}

/** Order LUNAS satu hari. */
export interface DayTally extends Tally {
  byAd: Map<number | null, Tally>;
  byProduct: Map<number, Tally>;
  byAttr: Map<string, number>;
  /** Bagian byAd yang dikreditkan lewat nama iklan. */
  namedByAd: Map<number | null, Tally>;
  waCount: number;
  waRevenue: number;
  ambiguousAds: Set<number>;
}

/** Bekukan array order beserta barisnya: syarat agar indeks dan urutannya boleh disimpan. */
export function freezeOrders<T extends object>(orders: T[]): readonly T[] {
  for (const o of orders) Object.freeze(o);
  return Object.freeze(orders);
}

const cache = new WeakMap<readonly IndexableOrder[], Map<number, DayTally>>();

function add<K>(m: Map<K, Tally>, key: K, amount: number): void {
  const t = m.get(key);
  if (t) {
    t.count++;
    t.revenue += amount;
  } else m.set(key, { count: 1, revenue: amount });
}

export function paidByDay(orders: readonly IndexableOrder[]): ReadonlyMap<number, DayTally> {
  const hit = cache.get(orders);
  if (hit) return hit;
  const days = new Map<number, DayTally>();
  for (const o of orders) {
    if (o.status !== "Lunas") continue;
    let d = days.get(o.day);
    if (!d) days.set(o.day, (d = { count: 0, revenue: 0, byAd: new Map(), byProduct: new Map(), byAttr: new Map(), namedByAd: new Map(), waCount: 0, waRevenue: 0, ambiguousAds: new Set() }));
    d.count++;
    d.revenue += o.amount;
    add(d.byAd, o.ad, o.amount);
    add(d.byProduct, o.product, o.amount);
    if (o.byName) add(d.namedByAd, o.ad, o.amount);
    if (o.attr !== undefined) d.byAttr.set(o.attr, (d.byAttr.get(o.attr) ?? 0) + 1);
    if (o.waAssist) {
      d.waCount++;
      d.waRevenue += o.amount;
    }
    if (o.ambiguousAds) for (const a of o.ambiguousAds) d.ambiguousAds.add(a);
  }
  if (Object.isFrozen(orders)) cache.set(orders, days);
  return days;
}

/** Hari berorder lunas di dalam [from, to]. */
export function paidDays(orders: readonly IndexableOrder[], from: number, to: number): DayTally[] {
  const out: DayTally[] = [];
  for (const [day, t] of paidByDay(orders)) if (day >= from && day <= to) out.push(t);
  return out;
}
