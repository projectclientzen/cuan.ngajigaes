import { fullReport } from "@/domain/rekonsiliasi";
import { addKnown, adApiId, adPeriodStats, metaClaim, adsTotals, evaluateAd, isEvalRange, parseAdId, type AdPeriodStats } from "@/domain/ads";
import { paidDays } from "@/domain/order-index";
import { clampToData, dailySeries, dayToDate, money, rangeDays, type DayRange, type ResolvedPeriod, liveToday } from "@/domain/metrics";
import type {
  AdDetailResponse,
  AdEvaluation,
  AdInsightRow,
  AdLevel,
  AdPreviousStats,
  AdsAttribution,
  AdsInsightsResponse,
  AdsSummary,
} from "@/types/api";
import { ctxCan, errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, loadContext, type Dataset } from "./dataset";
import { getEnv } from "./env";
import { purchaseValueStatus } from "./meta/config";
import { metaHold } from "./meta-hold";
import { getReconStore } from "./meta/rekonsiliasi";
import { getProdukStore } from "./produk/store";
import { getRepository } from "./repo";
import { computeSuggestions } from "./saran";
import { getDecisionStore } from "./saran-keputusan";
import type { PeriodMetric, RawOrder } from "./repo/types";

const moneyOrNull = (n: number | null): string | null => (n === null ? null : money(n));
const prevRangeOf = (r: DayRange): DayRange => ({ from: r.from - rangeDays(r), to: r.from - 1 });
const PERIOD_NOTE = "Jangkauan dan frekuensi belum diambil untuk tingkat dan rentang ini. Nilai tidak dijumlahkan dari data harian.";
const freqNote = (): string =>
  liveToday()
    ? "Frekuensi dan jangkauan hanya tersedia untuk rentang yang diambil langsung dari Meta dan tidak boleh dijumlahkan dari data harian."
    : "Frekuensi dan jangkauan hanya tersedia untuk rentang penuh 1–15 Des 2026 dan tidak boleh dijumlahkan dari data harian.";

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
    meta: metaClaim(s.spend, s.metaPurchases, s.metaValue),
  };
}

/** Konteks tambahan satu baris iklan (mode test): reach periode, penahanan fatigue dan atribusi ambigu. */
export interface RowExtra {
  fatigueHeld?: boolean;
  /** ID internal iklan yang punya order ambigu pada rentang. */
  ambiguousAdIds?: ReadonlySet<number>;
  /** Reach/frequency PERSIS untuk rentang dan tingkat (kunci: ID eksternal iklan). */
  period?: ReadonlyMap<string, PeriodMetric> | null;
  /** Live: frekuensi rentang pembanding, juga diambil langsung. */
  prevPeriod?: ReadonlyMap<string, PeriodMetric> | null;
}

/** Iklan dengan order lunas berstatus atribusi ambigu pada rentang (indeks iklan). */
export function ambiguousAdIds(ds: Dataset, range: DayRange): Set<number> {
  const out = new Set<number>();
  const c = clampToData(range);
  if (!c) return out;
  for (const d of paidDays(ds.orders, c.from, c.to)) {
    for (const i of d.ambiguousAds) {
      const id = ds.ads[i]?.id;
      if (id !== undefined) out.add(id);
    }
  }
  return out;
}

async function livePrevPeriod(store: string, range: DayRange): Promise<ReadonlyMap<string, PeriodMetric> | null> {
  if (!liveToday()) return null;
  const prev = prevRangeOf(range);
  return getRepository().getPeriodMetrics(store, "ad", dayToDate(prev.from), dayToDate(prev.to));
}

/** Satu baris iklan; pembanding untuk evaluasi selalu dihitung dari rentang sebelumnya. */
export function adRow(ds: Dataset, index: number, range: DayRange, metaStale: boolean, extra: RowExtra = {}): AdInsightRow {
  const ad = ds.ads[index]!;
  const cur = adPeriodStats(ad.id, ds.orders, ds.insights, range);
  const prev = adPeriodStats(ad.id, ds.orders, ds.insights, prevRangeOf(range));
  const evalRange = isEvalRange(range);
  const exact = ad.ext !== undefined ? extra.period?.get(ad.ext) : undefined;
  // Frekuensi hanya dari laporan yang diambil langsung; pada mode test yang belum diambil = tidak tersedia (bukan nol).
  // Live: angka bawaan iklan berasal dari rentang fixture, jadi hanya laporan periode persis yang dipakai.
  const live = liveToday() !== null;
  const freqOk = !live && evalRange && !ad.freqMissing;
  const frequency = exact?.frequency ?? (freqOk ? ad.frequency : null);
  const frequencyPrev = freqOk ? ad.prevFreq : ((ad.ext !== undefined ? extra.prevPeriod?.get(ad.ext)?.frequency : null) ?? null);
  const { evaluation, note } = evaluateAd({
    metaStale,
    fatigueHeld: extra.fatigueHeld || (evalRange && (live ? frequency === null || frequencyPrev === null : !!ad.freqMissing)),
    attributionAmbiguous: extra.ambiguousAdIds?.has(ad.id) ?? false,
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
    ...(cur.namedPaid > 0 ? { name_matched_orders: cur.namedPaid } : {}),
    frequency,
    frequency_previous: frequencyPrev,
    reach: exact?.reach ?? null,
    evaluation,
    note,
  };
}

export const adRows = (ds: Dataset, range: DayRange, metaStale: boolean, extra: RowExtra = {}): AdInsightRow[] =>
  ds.ads.map((_, i) => adRow(ds, i, range, metaStale, extra));

/** Baris tingkat ad set, kampanye atau akun: agregat dari baris iklan yang saling lepas, jadi belanja tidak pernah ganda. */
function groupRows(ds: Dataset, range: DayRange, level: Exclude<AdLevel, "ad">, hold: boolean, period: ReadonlyMap<string, PeriodMetric> | null): AdInsightRow[] {
  const groups = new Map<string, { key: string; name: string; sub: string; members: number[]; ext?: string }>();
  ds.ads.forEach((ad, i) => {
    const key = level === "account" ? "account" : level === "campaign" ? (ad.campaignExt ?? `c:${ad.campaign}`) : (ad.adsetExt ?? `s:${ad.campaign}|${ad.audience}`);
    const g = groups.get(key) ?? { key, name: level === "account" ? "Seluruh akun iklan" : level === "campaign" ? ad.campaign : ad.audience, sub: level === "adset" ? ad.campaign : "", members: [], ext: level === "account" ? undefined : key };
    g.members.push(i);
    groups.set(key, g);
  });
  const prefix = level === "account" ? "ACC" : level === "campaign" ? "CMP" : "SET";
  const list = [...groups.values()];
  return list.map((g, n) => {
    let spend = 0;
    let impressions = 0;
    let clicks = 0;
    let paid = 0;
    let revenue = 0;
    let purchases: number | null = 0;
    let value: number | null = 0;
    for (const i of g.members) {
      const st = adPeriodStats(ds.ads[i]!.id, ds.orders, ds.insights, range);
      spend += st.spend;
      impressions += st.impressions;
      clicks += st.clicks;
      paid += st.paid;
      revenue += st.revenue;
      purchases = addKnown(purchases, st.metaPurchases);
      value = addKnown(value, st.metaValue);
    }
    const products = new Set(g.members.map((i) => ds.ads[i]!.product));
    const only = products.size === 1 ? ds.productById.get([...products][0]!) : undefined;
    // Reach per tingkat diambil langsung; akun tunggal memakai satu-satunya entri tingkat akun. Tidak pernah dijumlahkan dari iklan.
    const exact = period ? (level === "account" ? (period.size === 1 ? [...period.values()][0] : undefined) : period.get(g.key)) : undefined;
    return {
      id: `${prefix}-${String(n + 1).padStart(3, "0")}`,
      name: g.name,
      campaign: level === "campaign" ? `${g.members.length} iklan` : g.sub || `${g.members.length} iklan`,
      product_id: only ? `product-${only.id}` : "",
      product_name: only?.name ?? (products.size > 1 ? "Beberapa produk" : ""),
      spend: money(spend),
      impressions,
      link_clicks: clicks,
      ctr: impressions > 0 ? (clicks / impressions) * 100 : null,
      cpc: moneyOrNull(clicks > 0 ? spend / clicks : null),
      cpm: moneyOrNull(impressions > 0 ? (1000 * spend) / impressions : null),
      frequency: exact?.frequency ?? null,
      frequency_previous: null,
      reach: exact?.reach ?? null,
      paid_orders: paid,
      attributed_revenue: money(revenue),
      cpa: moneyOrNull(paid > 0 ? Math.round(spend / paid) : null),
      roas: spend > 0 ? revenue / spend : null,
      meta: metaClaim(spend, purchases, value),
      evaluation: hold ? "held" : "insufficient",
      note: hold ? "Data Meta tertunda. Evaluasi ditahan sampai sinkronisasi selesai." : "Evaluasi dan saran hanya pada tingkat iklan.",
    };
  });
}

/** Pemisahan atribusi order lunas pada rentang. null bila sumber tidak menyimpan klasifikasi (mode demo). */
export function attributionBreakdown(orders: readonly RawOrder[], range: DayRange): AdsAttribution | null {
  if (orders.length === 0 || orders[0]!.attr === undefined) return null;
  const c = clampToData(range);
  const out: AdsAttribution = { attributed: 0, name_matched: 0, unmatched: 0, ambiguous: 0, checkout_utm_only: 0, organic: 0, whatsapp_assisted: 0, whatsapp_assisted_revenue: "0" };
  if (!c) return out;
  let waRev = 0;
  for (const d of paidDays(orders, c.from, c.to)) {
    const n = (k: string) => d.byAttr.get(k) ?? 0;
    out.attributed += n("primary");
    out.ambiguous += n("ambiguous");
    for (const t of d.namedByAd.values()) out.name_matched += t.count;
    out.checkout_utm_only += n("checkout_utm");
    out.organic += n("organic");
    out.unmatched += d.count - n("primary") - n("ambiguous") - n("checkout_utm") - n("organic");
    out.whatsapp_assisted += d.waCount;
    waRev += d.waRevenue;
  }
  out.whatsapp_assisted_revenue = money(waRev);
  return out;
}

function summaryOf(ds: Dataset, range: DayRange): AdsSummary {
  const t = adsTotals(ds.ads, ds.orders, ds.insights, range);
  let purchases: number | null = 0;
  let value: number | null = 0;
  for (const ad of ds.ads) {
    const st = adPeriodStats(ad.id, ds.orders, ds.insights, range);
    purchases = addKnown(purchases, st.metaPurchases);
    value = addKnown(value, st.metaValue);
  }
  return {
    meta: metaClaim(t.spend, purchases, value),
    spend: money(t.spend),
    paid_orders_attributed: t.attributedPaid,
    attributed_revenue: money(t.attributedRevenue),
    roas: t.roas,
    cpa: moneyOrNull(t.cpa),
    spend_without_orders: money(t.spendWithoutOrders),
  };
}

const heldReasons = (reasons: string[]) => ({ enabled: reasons.length === 0, reasons });
const filtersOf = (p: ResolvedPeriod) => ({ from: p.from, to: p.to, compare: p.compare });

export async function buildAdsInsights(ctx: AuthContext, p: ResolvedPeriod, level: AdLevel = "ad"): Promise<AdsInsightsResponse> {
  const { ds, st } = await loadContext(ctx);
  const hold = metaHold(ds, st);
  const repo = getRepository();
  const [status, period] = await Promise.all([
    repo.getMetaStatus(ctx.storeId, { from: p.from, to: p.to, level }),
    repo.getPeriodMetrics(ctx.storeId, level, p.from, p.to),
  ]);
  const prev = p.previous && clampToData(p.previous);
  const extra: RowExtra = { fatigueHeld: hold.fatigueHeld, ambiguousAdIds: ambiguousAdIds(ds, p.range), period: level === "ad" ? period : null, prevPeriod: level === "ad" ? await livePrevPeriod(ctx.storeId, p.range) : null };
  const rows = level === "ad" ? adRows(ds, p.range, hold.held, extra) : groupRows(ds, p.range, level, hold.held, period);
  if (level === "ad" && ctxCan(ctx, "ads.read")) {
    // Saran P7 memakai rentang matang sendiri (bukan filter layar), jadi sama di semua periode yang dilihat.
    const run = await computeSuggestions(ctx, ds, st);
    for (const x of run.items) if (rows[x.index]) rows[x.index]!.suggestion = x.suggestion;
  }
  // Rekonsiliasi 7 hari tutup menahan label "laporan lengkap" sampai cocok (A1, U25). Hanya untuk yang boleh melihat iklan.
  const reconciliation = ctxCan(ctx, "ads.read") ? await getReconStore(ctx).summary(ctx) : null;
  const full_report = reconciliation ? fullReport({ holdReasons: hold.reasons, dailyComplete: status ? status.sync.daily.complete : null, recon: reconciliation }) : null;
  const periodComplete = status?.sync.period.complete ?? false;
  const note = (!liveToday() && isEvalRange(p.range)) || periodComplete ? null : status ? PERIOD_NOTE : freqNote();
  return {
    ...buildEnvelope(ctx, ds, st, filtersOf(p)),
    purchase_value_status: purchaseValueStatus(getEnv()),
    level,
    summary: summaryOf(ds, p.range),
    rows,
    unattributed_orders: adsTotals(ds.ads, ds.orders, ds.insights, p.range).unattributedPaid,
    recommendations: heldReasons(hold.reasons),
    previous_summary: prev ? summaryOf(ds, prev) : null,
    frequency_note: note,
    sync: status?.sync ?? null,
    attribution: attributionBreakdown(ds.orders, p.range),
    reconciliation,
    full_report,
    daily: ctxCan(ctx, "ads.read")
      ? dailySeries(ds.orders, ds.insights, ds.finance, { from: (prev ?? p.range).from, to: p.range.to }).map(({ date, summary }) => ({ date, spend: money(summary.spend) }))
      : null,
  };
}

export async function getAdDetail(ctx: AuthContext, rawId: string, p: ResolvedPeriod): Promise<Response> {
  const index = parseAdId(rawId);
  if (index === null) return errorJson(422, "VALIDATION", "ID iklan harus berformat AD-001.");
  const { ds, st } = await loadContext(ctx);
  const ad = ds.ads[index];
  if (!ad) return errorJson(404, "NOT_FOUND", "Iklan tidak ditemukan.");
  const hold = metaHold(ds, st);
  const period = await getRepository().getPeriodMetrics(ctx.storeId, "ad", p.from, p.to);
  const row = adRow(ds, index, p.range, hold.held, { fatigueHeld: hold.fatigueHeld, ambiguousAdIds: ambiguousAdIds(ds, p.range), period, prevPeriod: await livePrevPeriod(ctx.storeId, p.range) });
  const prevClamped = clampToData(prevRangeOf(p.range));
  // Estimasi jangkauan hanya untuk fixture simulasi; live menampilkan angka Meta atau kosong.
  const estimate = !liveToday() && isEvalRange(p.range) && !ad.freqMissing;
  const c = clampToData(p.range);
  const canSeeOrders = ctxCan(ctx, "orders.read");
  const orders =
    c && canSeeOrders
      ? ds.orders
          .filter((o) => o.status === "Lunas" && o.ad === ad.id && o.day >= c.from && o.day <= c.to)
          .sort((a, b) => b.day - a.day || Number(b.id.slice(2)) - Number(a.id.slice(2)))
      : [];
  const run = await computeSuggestions(ctx, ds, st);
  row.suggestion = run.items[index]?.suggestion ?? null;
  const history = await getDecisionStore(ctx).history(ctx, row.id, 10);
  const body: AdDetailResponse = {
    ...buildEnvelope(ctx, ds, st, filtersOf(p)),
    row,
    audience: ad.audience,
    previous: prevClamped ? toPrevious(adPeriodStats(ad.id, ds.orders, ds.insights, prevClamped)) : null,
    reach: row.reach ?? (estimate && ad.frequency > 0 ? Math.round(adPeriodStats(ad.id, ds.orders, ds.insights, p.range).impressions / ad.frequency) : null),
    reach_note: row.reach !== null && row.reach !== undefined ? `Diambil langsung dari laporan periode Meta pada tingkat iklan${liveToday() ? "" : " (data sintetis)"}.` : estimate ? "Estimasi simulasi: impresi ÷ frekuensi." : freqNote(),
    orders: orders.slice(0, 100).map((o) => ({
      id: o.id,
      date: dayToDate(o.day),
      product_name: ds.productById.get(o.product)?.name ?? "",
      amount: money(o.amount),
    })),
    orders_total: orders.length,
    recommendations: heldReasons(hold.reasons),
    latest_decision: history[0] ?? null,
    decision_history: history,
    decision_pics: ctxCan(ctx, "decisions.write") ? (await getProdukStore().owners({ code: ctx.storeId, uuid: ctx.storeUuid })).map((o) => ({ id: o.id, name: o.name })) : [],
  };
  return json(body);
}

/** Jumlah iklan per evaluasi pada rentang evaluasi (1–15 Des), dipakai prioritas ringkasan. */
export function evaluationCounts(rows: readonly AdInsightRow[]): Record<AdEvaluation, number> {
  const out = { ok: 0, watch: 0, fatigue: 0, no_orders: 0, held: 0, insufficient: 0 };
  for (const r of rows) out[r.evaluation]++;
  return out;
}
