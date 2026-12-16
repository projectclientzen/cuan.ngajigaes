import { adApiId, adPeriodStats, adsTotals, evaluateAd, isEvalRange, parseAdId, type AdPeriodStats } from "@/domain/ads";
import { can } from "@/domain/permissions";
import { clampToData, dayToDate, money, rangeDays, type DayRange, type ResolvedPeriod } from "@/domain/metrics";
import type {
  AdDetailResponse,
  AdInsightRow,
  AdPreviousStats,
  AdsInsightsResponse,
  AdsSummary,
  AdEvaluation,
} from "@/types/api";
import { errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, loadContext, type Dataset } from "./dataset";
import { latestDecision } from "./demo-state";

const moneyOrNull = (n: number | null): string | null => (n === null ? null : money(n));
const prevRangeOf = (r: DayRange): DayRange => ({ from: r.from - rangeDays(r), to: r.from - 1 });
const FREQ_NOTE = "Frekuensi dan jangkauan hanya tersedia untuk rentang penuh 1–15 Des 2026 dan tidak boleh dijumlahkan dari data harian.";

function toPrevious(s: AdPeriodStats): AdPreviousStats {
  return {
    spend: money(s.spend),
    impressions: s.impressions,
    link_clicks: s.clicks,
    ctr: s.ctr,
    cpc: moneyOrNull(s.cpc),
    cpm: moneyOrNull(s.cpm),
    paid_orders: s.paid,
    attributed_revenue: money(s.revenue),
    cpa: moneyOrNull(s.cpa),
    roas: s.roas,
  };
}

/** Satu baris iklan; pembanding untuk evaluasi selalu dihitung dari rentang sebelumnya. */
export function adRow(ds: Dataset, index: number, range: DayRange, metaStale: boolean): AdInsightRow {
  const ad = ds.ads[index]!;
  const cur = adPeriodStats(ad.id, ds.orders, ds.insights, range);
  const prev = adPeriodStats(ad.id, ds.orders, ds.insights, prevRangeOf(range));
  const evalRange = isEvalRange(range);
  const frequency = evalRange ? ad.frequency : null;
  const frequencyPrev = evalRange ? ad.prevFreq : null;
  const { evaluation, note } = evaluateAd({
    metaStale,
    evalRange,
    paid: cur.paid,
    cpa: cur.cpa,
    prevCpa: prev.cpa,
    ctr: cur.ctr,
    prevCtr: prev.ctr,
    frequency,
    prevFrequency: frequencyPrev,
    roas: cur.roas,
  });
  const product = ds.productById.get(ad.product);
  return {
    id: adApiId(index),
    name: ad.name,
    campaign: ad.campaign,
    product_id: `product-${ad.product}`,
    product_name: product?.name ?? "",
    ...toPrevious(cur),
    frequency,
    frequency_previous: frequencyPrev,
    evaluation,
    note,
  };
}

export const adRows = (ds: Dataset, range: DayRange, metaStale: boolean): AdInsightRow[] =>
  ds.ads.map((_, i) => adRow(ds, i, range, metaStale));

function summaryOf(ds: Dataset, range: DayRange): AdsSummary {
  const t = adsTotals(ds.ads, ds.orders, ds.insights, range);
  return {
    spend: money(t.spend),
    paid_orders_attributed: t.attributedPaid,
    attributed_revenue: money(t.attributedRevenue),
    roas: t.roas,
    cpa: moneyOrNull(t.cpa),
    spend_without_orders: money(t.spendWithoutOrders),
  };
}

const heldReasons = (stale: boolean) => ({ enabled: !stale, reasons: stale ? ["META_STALE"] : [] });
const filtersOf = (p: ResolvedPeriod) => ({ from: p.from, to: p.to, compare: p.compare });

export async function buildAdsInsights(ctx: AuthContext, p: ResolvedPeriod): Promise<AdsInsightsResponse> {
  const { ds, st } = await loadContext(ctx.storeId);
  const prev = p.previous && clampToData(p.previous);
  return {
    ...buildEnvelope(ctx, ds, st, filtersOf(p)),
    level: "ad",
    summary: summaryOf(ds, p.range),
    rows: adRows(ds, p.range, st.metaStale),
    unattributed_orders: adsTotals(ds.ads, ds.orders, ds.insights, p.range).unattributedPaid,
    recommendations: heldReasons(st.metaStale),
    previous_summary: prev ? summaryOf(ds, prev) : null,
    frequency_note: isEvalRange(p.range) ? null : FREQ_NOTE,
  };
}

export async function getAdDetail(ctx: AuthContext, rawId: string, p: ResolvedPeriod): Promise<Response> {
  const index = parseAdId(rawId);
  if (index === null) return errorJson(422, "VALIDATION", "ID iklan harus berformat AD-001.");
  const { ds, st } = await loadContext(ctx.storeId);
  const ad = ds.ads[index];
  if (!ad) return errorJson(404, "NOT_FOUND", "Iklan tidak ditemukan.");
  const row = adRow(ds, index, p.range, st.metaStale);
  const prevClamped = clampToData(prevRangeOf(p.range));
  const evalRange = isEvalRange(p.range);
  const c = clampToData(p.range);
  const canSeeOrders = can(ctx.role, "orders.read");
  const orders =
    c && canSeeOrders
      ? ds.orders
          .filter((o) => o.status === "Lunas" && o.ad === ad.id && o.day >= c.from && o.day <= c.to)
          .sort((a, b) => b.day - a.day || Number(b.id.slice(2)) - Number(a.id.slice(2)))
      : [];
  const body: AdDetailResponse = {
    ...buildEnvelope(ctx, ds, st, filtersOf(p)),
    row,
    audience: ad.audience,
    previous: prevClamped ? toPrevious(adPeriodStats(ad.id, ds.orders, ds.insights, prevClamped)) : null,
    reach: evalRange ? Math.round(adPeriodStats(ad.id, ds.orders, ds.insights, p.range).impressions / ad.frequency) : null,
    reach_note: evalRange ? "Estimasi simulasi: impresi ÷ frekuensi." : FREQ_NOTE,
    orders: orders.slice(0, 100).map((o) => ({
      id: o.id,
      date: dayToDate(o.day),
      product_name: ds.productById.get(o.product)?.name ?? "",
      amount: money(o.amount),
    })),
    orders_total: orders.length,
    recommendations: heldReasons(st.metaStale),
    latest_decision: latestDecision(st, row.id),
  };
  return json(body);
}

/** Jumlah iklan per evaluasi pada rentang evaluasi (1–15 Des), dipakai prioritas ringkasan. */
export function evaluationCounts(rows: readonly AdInsightRow[]): Record<AdEvaluation, number> {
  const out = { ok: 0, watch: 0, fatigue: 0, no_orders: 0, held: 0, insufficient: 0 };
  for (const r of rows) out[r.evaluation]++;
  return out;
}
