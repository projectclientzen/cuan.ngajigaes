// Halaman "Di luar iklan": omzet lunas per hari WIB dikurangi nilai pembelian menurut Meta.
import { classifyDay, wibDay, type StatusInput } from "@/domain/data-status";
import { clampToData, dailySeries, dayToDate, type DayRange, type ResolvedPeriod } from "@/domain/metrics";
import { outsideDay, outsideTotals } from "@/domain/outside-ads";
import type { Envelope, OutsideAdsDay, OutsideAdsResponse } from "@/types/api";
import type { AuthContext } from "./auth";
import { buildEnvelope, loadContext } from "./dataset";
import { getEnv } from "./env";
import { adSpendStateOf } from "./finance/report";
import { purchaseValueStatus } from "./meta/config";
import { getRepository } from "./repo";
import { bacaAuditPixel } from "./scalev/pixel-audit";

/** Masukan classifyDay untuk angka yang bergantung pada Meta pada rentang tanggal. */
export async function metaDelay(ctx: AuthContext, env: Envelope, from: string, to: string): Promise<StatusInput> {
  const status = await getRepository().getMetaStatus(ctx.storeId, { from, to, level: "ad" });
  return {
    today: wibDay(env.as_of),
    usesMeta: true,
    metaState: env.sources.meta.status,
    metaLastSuccessAt: env.sources.meta.last_success_at,
    missingDays: status?.sync.daily.missing_days,
    todayPartial: status?.sync.daily.today_partial,
  };
}

export async function buildOutsideAds(ctx: AuthContext, p: ResolvedPeriod): Promise<OutsideAdsResponse> {
  const { ds, st } = await loadContext(ctx);
  const env = buildEnvelope(ctx, ds, st, { from: p.from, to: p.to, compare: p.compare });
  const prev = p.previous && clampToData(p.previous);
  const delay = await metaDelay(ctx, env, dayToDate((prev ?? p.range).from), p.to);
  const never = adSpendStateOf(ds, st) === "unavailable";

  // Satu hari tanpa nilai pada satu iklan pun = klaim hari itu tidak diketahui.
  const claim = new Map<number, number | null>();
  for (const i of ds.insights) {
    const acc = claim.has(i.day) ? claim.get(i.day)! : 0;
    claim.set(i.day, acc === null || i.purchaseValue === null || i.purchaseValue === undefined ? null : acc + i.purchaseValue);
  }

  const daysIn = (range: DayRange): OutsideAdsDay[] =>
    dailySeries(ds.orders, ds.insights, ds.finance, range).map(({ day, date, summary }) =>
      outsideDay(date, summary.revenue, claim.has(day) ? claim.get(day)! : 0, never || classifyDay(date, delay).status === "partial"),
    );
  const days = daysIn(p.range);
  return {
    ...env,
    purchase_value_status: purchaseValueStatus(getEnv()),
    pixel_audit: await bacaAuditPixel(ctx),
    days,
    previous_days: prev ? daysIn(prev) : [],
    totals: outsideTotals(days),
  };
}
