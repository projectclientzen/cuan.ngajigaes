// PnL harian bulan target: per hari WIB omzet lunas, belanja Meta, gross profit dan akumulasi menurut dasar target.
// Sumbernya sama dengan /finance (refund hanya mengurangi penjualan bersih, pada tanggal konfirmasi). Hari tanpa data sumber = null (tertunda), bukan nol.
import { classifyDay, wibDay } from "@/domain/data-status";
import { grossProfit } from "@/domain/finance";
import { money } from "@/domain/metrics";
import type { Envelope, TargetBasis, TargetPnl } from "@/types/api";
import { ctxCan, type AuthContext } from "./auth";
import type { Dataset } from "./dataset";
import type { DemoState } from "./demo-state";
import { adSpendStateOf, withAdSpend } from "./finance/report";
import { getFinanceSource } from "./finance/source";
import type { MonthWindow } from "./month";
import { metaDelay } from "./outside-ads";

export async function buildTargetPnl(ctx: AuthContext, env: Envelope, ds: Dataset, st: DemoState, m: MonthWindow, basis: TargetBasis): Promise<TargetPnl | null> {
  const show_finance = ctxCan(ctx, "finance.read");
  const show_spend = ctxCan(ctx, "ads.read");
  if (!show_finance && !show_spend) return null;
  if (m.daysClosed === 0) return { show_finance, show_spend, days: [] };

  const [raw, delay] = await Promise.all([getFinanceSource().daily(ctx, m.start, m.closed), metaDelay(ctx, env, m.start, m.closed)]);
  const today = wibDay(env.as_of);
  // Scalev tertunda atau belum pernah tersinkron: hari sejak sukses terakhir belum diketahui omzetnya.
  const scalev = env.sources.scalev;
  const scalevDown = ["stale", "error", "pending_validation"].includes(scalev.status);
  const scalevPending = (date: string) => scalevDown && (!scalev.last_success_at || date >= wibDay(scalev.last_success_at));

  let total: number | null = 0;
  const days = withAdSpend(raw, ds, adSpendStateOf(ds, st)).map((d) => {
    const revenue = scalevPending(d.date) ? null : d.paidRevenue;
    // Hari berjalan yang sudah tersinkron tampil (berlabel "berjalan"); hari tanpa laporan ada di missingDays.
    const spend = classifyDay(d.date, { ...delay, todayPartial: false }).status === "partial" ? null : d.adSpend;
    const gross = revenue === null ? null : grossProfit(revenue, spend);
    const value = basis === "gross_profit" ? gross : revenue === null ? null : basis === "net_sales" ? revenue - d.refundAmount : revenue;
    total = total === null || value === null ? null : total + value;
    const rupiah = (show: boolean, v: number | null) => (show && v !== null ? money(v) : null);
    return {
      date: d.date,
      revenue: rupiah(show_finance, revenue),
      ad_spend: rupiah(show_spend, spend),
      gross_profit: rupiah(show_finance, gross),
      cumulative: rupiah(show_finance, total),
      today: d.date === today,
    };
  });
  return { show_finance, show_spend, days };
}
