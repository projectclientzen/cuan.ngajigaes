// Lapis 3 (keputusan MZ 23 Des 2026): omzet lunas Scalev − nilai pembelian menurut Meta = sisa omzet organik & lainnya.
// Murni. Sisa negatif dibiarkan (Meta mengklaim lebih dari uang masuk). Hari tertunda atau tanpa nilai tidak punya angka.
import type { OutsideAdsDay, OutsideAdsTotals } from "@/types/api";

export function outsideDay(date: string, revenue: number, value: number | null, pending: boolean): OutsideAdsDay {
  const state = pending ? "pending" : value === null ? "unavailable" : "complete";
  const known = state === "complete" ? value! : null;
  return {
    date,
    revenue: String(revenue),
    ad_purchase_value: known === null ? null : String(Math.round(known)),
    rest: known === null ? null : String(revenue - Math.round(known)),
    over: known !== null && Math.round(known) > revenue,
    state,
  };
}

/** Total hanya dari hari lengkap, supaya omzet dan klaim Meta yang dikurangkan berasal dari hari yang sama. */
export function outsideTotals(days: readonly OutsideAdsDay[]): OutsideAdsTotals {
  const full = days.filter((d) => d.state === "complete");
  const sum = (f: (d: OutsideAdsDay) => string | null) => (full.length === 0 ? null : String(full.reduce((s, d) => s + Number(f(d)), 0)));
  return {
    revenue: sum((d) => d.revenue),
    ad_purchase_value: sum((d) => d.ad_purchase_value),
    rest: sum((d) => d.rest),
    days_counted: full.length,
    days_total: days.length,
    days_over: full.filter((d) => d.over).length,
  };
}
