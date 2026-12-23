// Penyusun saran iklan (PRD 17) dari data toko. Mesin murni ada di src/domain/saran.ts; modul ini hanya
// mengumpulkan masukan (periode matang, ekonomi per order, pagu, kesehatan Meta, PIC, keputusan terdahulu)
// dan membentuk respons API. Tidak ada tulis ke platform iklan.
import { adApiId, adPeriodStats, type AdPeriodStats } from "@/domain/ads";
import { dataWindow, dateToDay, dayToDate, money, toWibIso, wibDate, type DayRange, defaultPeriod } from "@/domain/metrics";
import { netProductEconomy } from "@/domain/produk-ekonomi";
import { paidDays } from "@/domain/order-index";
import {
  DEFAULT_TEST_CAPACITY,
  FIXTURE_PARAMS,
  KEPUTUSAN_KEY,
  keputusanIklanSchema,
  matureWindows,
  parseSaranParams,
  PRD_PARAMS,
  suggest,
  suggestionKey,
  type Economics,
  type PeriodStat,
  type SaranParams,
  type SaranResult,
} from "@/domain/saran";
import type { AdSuggestion, SuggestionAction, SuggestionPeriod, SuggestionRuleInfo, SuggestionsResponse } from "@/types/saran";
import { ctxCan, type AuthContext } from "./auth";
import { ambiguousAdIds } from "./ads";
import { buildEnvelope, getClock, loadContext, type Dataset } from "./dataset";
import type { DemoState } from "./demo-state";
import { getPool } from "./db/pool";
import { maybeOne } from "./db/tx";
import { getEnv } from "./env";
import { getFinanceSource, type ProductCostFacts } from "./finance/source";
import { metaHold } from "./meta-hold";
import { currentMonth } from "./month";
import { memorySettings, pgSettings } from "./ops/settings";
import { getPlanStore } from "./plans";
import { getProdukStore } from "./produk/store";
import { getRepository } from "./repo";
import type { PeriodMetric } from "./repo/types";
import { getDecisionStore } from "./saran-keputusan";

// ---------------------------------------------------------------------------------------------
// Parameter aturan (bawaan per mode, atau versi tersimpan per toko)
// ---------------------------------------------------------------------------------------------

export interface LoadedRule {
  params: SaranParams;
  source: "default" | "store";
  storedVersion: number | null;
}

const memoryRules = new Map<string, { version: number; params: SaranParams }[]>();
const defaultParams = (): SaranParams => (getEnv().mode === "live" ? PRD_PARAMS : FIXTURE_PARAMS);

export async function loadSaranRule(ctx: AuthContext): Promise<LoadedRule> {
  if (ctx.storeUuid) {
    const r = await maybeOne<{ version: number; params: unknown }>(getPool(), "select version, params from ad_rule_versions where store_id = $1 order by version desc limit 1", [ctx.storeUuid]);
    if (r) {
      const parsed = parseSaranParams(r.params);
      if (parsed.ok) return { params: parsed.value, source: "store", storedVersion: r.version };
    }
  } else {
    const last = memoryRules.get(ctx.storeId)?.at(-1);
    if (last) return { params: last.params, source: "store", storedVersion: last.version };
  }
  return { params: defaultParams(), source: "default", storedVersion: null };
}

export type SaveRule = { ok: true; rule: LoadedRule } | { ok: false; conflict: true } | { ok: false; invalid: string };

/** Simpan versi parameter baru (append-only). `expectedVersion` = versi tersimpan yang dilihat penyunting (0 bila bawaan). */
export async function saveSaranRule(ctx: AuthContext, raw: unknown, reason: string | null, expectedVersion: number): Promise<SaveRule> {
  const parsed = parseSaranParams(raw);
  if (!parsed.ok) return { ok: false, invalid: parsed.message };
  const current = await loadSaranRule(ctx);
  if ((current.storedVersion ?? 0) !== expectedVersion) return { ok: false, conflict: true };
  const next = expectedVersion + 1;
  if (ctx.storeUuid) {
    try {
      await getPool().query("insert into ad_rule_versions (store_id, version, params, reason, created_by) values ($1, $2, $3::jsonb, $4, $5)", [
        ctx.storeUuid,
        next,
        JSON.stringify(parsed.value),
        reason,
        ctx.user.id,
      ]);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") return { ok: false, conflict: true };
      throw e;
    }
  } else {
    const list = memoryRules.get(ctx.storeId) ?? [];
    list.push({ version: next, params: parsed.value });
    memoryRules.set(ctx.storeId, list);
  }
  return { ok: true, rule: { params: parsed.value, source: "store", storedVersion: next } };
}

/** Hanya untuk tes: kosongkan parameter demo di memori. */
export const resetSaranRulesForTest = (): void => memoryRules.clear();

export function ruleInfo(r: LoadedRule): SuggestionRuleInfo {
  const p = r.params;
  return {
    version: p.version,
    source: r.source,
    stored_version: r.storedVersion,
    window_days: p.windowDays,
    maturity_lag_days: p.maturityLagDays,
    min_paid: p.minPaid,
    min_impressions: p.minImpressions,
    contribution_per_order: money(p.contributionPerOrder),
    loss_limit_multiple: p.lossLimitMultiple,
    reduce_cpa_ratio: p.reduceCpaRatio,
    fatigue: { frequency_up: p.fatigueFreqUp, ctr_down: p.fatigueCtrDown, cpa_up: p.fatigueCpaUp },
    increase_cpa_ratio: p.increaseCpaRatio,
    step_pct: { increase: p.increaseStepPct, reduce: p.reduceStepPct },
    cooldown_hours: p.cooldownHours,
    simulated: p.version.includes("simulasi") || getEnv().simulation,
  };
}

// ---------------------------------------------------------------------------------------------
// Masukan per iklan
// ---------------------------------------------------------------------------------------------

const FIXTURE_CUR: DayRange = { from: 15, to: 29 };
const FIXTURE_PREV: DayRange = { from: 0, to: 14 };
const same = (a: DayRange, b: DayRange) => a.from === b.from && a.to === b.to;
const inData = (r: DayRange) => {
  const w = dataWindow();
  return r.from >= w.from && r.to <= w.to && r.from <= r.to;
};

function toStat(s: AdPeriodStats, range: DayRange, frequency: number | null): PeriodStat {
  return { range, spend: s.spend, impressions: s.impressions, clicks: s.clicks, paid: s.paid, revenue: s.revenue, cpa: s.cpa, ctr: s.ctr, frequency };
}

const ID_MONTH = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const dLabel = (day: number): string => {
  const [y, m, d] = dayToDate(day).split("-").map(Number) as [number, number, number];
  return `${d} ${ID_MONTH[m - 1]} ${y}`;
};
const rangeLabel = (r: DayRange): string => `${dLabel(r.from)} s.d. ${dLabel(r.to)}`;

/** Hari selesai terakhir. Demo menutup hari ini; mode live memakai kemarin (hari berjalan belum matang). */
function asOfDayOf(now: Date): number {
  const today = dateToDay(wibDate(now));
  return getEnv().mode === "live" ? today - 1 : today;
}

interface Pic {
  id: string;
  name: string;
}

export interface SuggestionRun {
  rule: LoadedRule;
  asOfDay: number;
  now: Date;
  items: { index: number; result: SaranResult; suggestion: AdSuggestion }[];
  held: boolean;
  heldReasons: string[];
}

const mapPeriod = (s: PeriodStat | null): SuggestionPeriod | null =>
  s
    ? {
        from: dayToDate(s.range.from),
        to: dayToDate(s.range.to),
        spend: money(s.spend),
        impressions: s.impressions,
        link_clicks: s.clicks,
        paid_orders: s.paid,
        cpa: s.cpa === null ? null : money(s.cpa),
        ctr: s.ctr,
        frequency: s.frequency,
      }
    : null;

/** Hitung saran semua iklan toko untuk hari evaluasi saat ini. Pemanggil memutuskan siapa yang boleh melihat hasilnya. */
export async function computeSuggestions(ctx: AuthContext, ds: Dataset, st: DemoState): Promise<SuggestionRun> {
  const stored = await loadSaranRule(ctx);
  // Keputusan pemilik (B1.6–B1.8) berlaku untuk semua toko dan menimpa parameter; revisinya ikut versi aturan.
  const kept = await (ctx.storeUuid ? pgSettings(getPool()) : memorySettings()).get(KEPUTUSAN_KEY, keputusanIklanSchema, {});
  const owner = kept.decision === "decided" ? kept.value : {};
  const b17 = owner["B1.7"];
  const used = owner["B1.6"] !== undefined || b17 !== undefined || owner["B1.8"] !== undefined;
  const p: SaranParams = used
    ? { ...stored.params, version: `${stored.params.version}+k${kept.revision}`, lossLimitMultiple: b17 && "kali_target_cpa" in b17 ? b17.kali_target_cpa : stored.params.lossLimitMultiple }
    : stored.params;
  const rule: LoadedRule = { ...stored, params: p };
  const lossLimitDecided = b17 ? { rupiah: "rupiah" in b17 ? b17.rupiah : null } : null;
  const now = getClock().now();
  const asOfDay = asOfDayOf(now);
  const win = matureWindows(asOfDay, p);
  const curOk = inData(win.current);
  const prevOk = inData(win.previous);
  const hold = metaHold(ds, st);
  const repo = getRepository();
  const ref = { code: ctx.storeId, uuid: ctx.storeUuid };
  const month = currentMonth(now);
  const monthStartDay = dateToDay(month.start);

  const hasCatalog = !!ctx.storeUuid || getEnv().mode === "demo";
  const [curPeriod, prevPeriod, costs, econ, plan, applied, metas, experiments] = await Promise.all([
    curOk ? repo.getPeriodMetrics(ctx.storeId, "ad", dayToDate(win.current.from), dayToDate(win.current.to)) : null,
    prevOk ? repo.getPeriodMetrics(ctx.storeId, "ad", dayToDate(win.previous.from), dayToDate(win.previous.to)) : null,
    curOk ? getFinanceSource().productCosts(ctx, dayToDate(win.current.from), dayToDate(win.current.to)) : null,
    curOk ? getFinanceSource().productEconomy(ctx, dayToDate(win.current.from), dayToDate(win.current.to)) : null,
    getPlanStore(ctx).history(ctx, month.id).then((h) => h[0] ?? null),
    getDecisionStore(ctx).appliedAt(ctx),
    // Sesi simulasi tanpa UUID toko (tes yang memanggil builder langsung) tidak punya katalog PostgreSQL: PIC dikosongkan.
    hasCatalog ? getProdukStore().listProducts(ref) : Promise.resolve([]),
    hasCatalog ? getProdukStore().listExperiments(ref) : Promise.resolve([]),
  ]);
  const testSlots = { running: experiments.filter((e) => e.status === "running").length, limit: owner["B1.6"] ?? DEFAULT_TEST_CAPACITY, decided: owner["B1.6"] !== undefined };

  // PIC = pemilik produk iklan. Hanya nama pengguna dengan akses toko yang ditampilkan.
  const ownerIds = [...new Set(metas.map((m) => m.ownerId).filter((x): x is string => !!x))];
  const names = ownerIds.length > 0 ? await getProdukStore().userNames(ownerIds) : new Map<string, string>();
  const picOf = (productIndex: number): Pic | null => {
    const m = metas.find((x) => x.index === productIndex);
    return m?.ownerId && names.has(m.ownerId) ? { id: m.ownerId, name: names.get(m.ownerId)! } : null;
  };

  // Ekonomi per order per produk dari rentang saat ini (A4): penjualan bersih = omzet lunas dikurangi refund terkonfirmasi produk itu
  // (menurut tanggal konfirmasi), HPP berversi dikurangi HPP yang pulih karena refund, dan biaya variabel dari biaya nyata di keuangan
  // (terikat order produk, atau biaya tanpa order dialokasikan proporsional omzet). Bukan laju fee fixture.
  const economy = new Map<number, { economics: Economics | null; reason: string | null }>();
  const paidByProduct = new Map<number, { n: number; revenue: number }>();
  if (curOk) {
    for (const d of paidDays(ds.orders, win.current.from, win.current.to)) {
      for (const [product, t] of d.byProduct) {
        const a = paidByProduct.get(product) ?? { n: 0, revenue: 0 };
        a.n += t.count;
        a.revenue += t.revenue;
        paidByProduct.set(product, a);
      }
    }
  }
  const economyOf = (product: number): { economics: Economics | null; reason: string | null } => {
    const hit = economy.get(product);
    if (hit) return hit;
    const sold = paidByProduct.get(product);
    const c: ProductCostFacts | undefined = costs?.get(product);
    let out: { economics: Economics | null; reason: string | null };
    if (!sold || sold.n === 0) out = { economics: null, reason: "NO_SALES" };
    else if (!c || c.versions.length === 0 || c.missing_items > 0) out = { economics: null, reason: "COST_MISSING" };
    else {
      const ne = econ ? netProductEconomy(econ.products.get(product), econ) : null;
      // Ada order lunas tetapi tidak ada biaya variabel tercatat: jangan menebak nol (margin terlalu optimistis), tahan saran.
      if (!ne || !ne.feeKnown) out = { economics: null, reason: "FEE_MISSING" };
      else {
        out = {
          economics: {
            netSalesPerOrder: Math.round((sold.revenue - ne.refundAmount) / sold.n),
            hppPerOrder: Math.round((c.cogs - ne.costReversed) / sold.n),
            variablePerOrder: Math.round(ne.fee / sold.n),
          },
          reason: null,
        };
      }
    }
    economy.set(product, out);
    return out;
  };

  // Belanja bulan berjalan sampai hari evaluasi, termasuk iklan tanpa order.
  let spent = 0;
  for (const i of ds.insights) if (i.day >= monthStartDay && i.day <= asOfDay) spent += i.spend;
  const budget = { limit: plan?.spendLimit ?? null, spent };

  const ambiguous = new Set<number>();
  if (curOk) for (const id of ambiguousAdIds(ds, win.current)) ambiguous.add(id);
  if (prevOk) for (const id of ambiguousAdIds(ds, win.previous)) ambiguous.add(id);

  const freqOf = (ad: Dataset["ads"][number], r: DayRange, period: ReadonlyMap<string, PeriodMetric> | null, cur: boolean): number | null => {
    const exact = ad.ext !== undefined ? period?.get(ad.ext)?.frequency : undefined;
    if (exact !== undefined && exact !== null) return exact;
    if (ad.freqMissing) return null;
    if (cur && same(r, FIXTURE_CUR)) return ad.frequency;
    if (!cur && same(r, FIXTURE_PREV)) return ad.prevFreq;
    return null;
  };

  const evaluatedAt = toWibIso(now);
  const items: SuggestionRun["items"] = ds.ads.map((ad, index) => {
    const adLabel = adApiId(index);
    const cur = curOk ? toStat(adPeriodStats(ad.id, ds.orders, ds.insights, win.current), win.current, freqOf(ad, win.current, curPeriod, true)) : null;
    const prev = prevOk ? toStat(adPeriodStats(ad.id, ds.orders, ds.insights, win.previous), win.previous, freqOf(ad, win.previous, prevPeriod, false)) : null;
    const eco = economyOf(ad.product);
    const sku = metas.find((m) => m.index === ad.product)?.sku;
    const decidedCpa = sku === undefined ? undefined : owner["B1.8"]?.[sku];
    const result = suggest(
      {
        adId: adLabel,
        adName: ad.name,
        productName: ds.productById.get(ad.product)?.name ?? "",
        asOfDay,
        nowMs: now.getTime(),
        current: cur,
        previous: prev,
        economics: eco.economics,
        economicsReason: eco.reason,
        budget,
        metaHoldReasons: hold.reasons,
        attributionAmbiguous: ambiguous.has(ad.id),
        fatigueHeld: hold.fatigueHeld || (cur?.frequency ?? null) === null || (prev?.frequency ?? null) === null,
        lastAppliedAtMs: applied.get(adLabel) ?? null,
        targetCpaDecided: typeof decidedCpa === "number" ? decidedCpa : null,
        lossLimitDecided,
        testSlots,
      },
      p,
    );
    const pic = picOf(ad.product);
    const l = result.limits;
    const suggestion: AdSuggestion = {
      key: suggestionKey(p.version, adLabel, asOfDay, result.action),
      ad_id: adLabel,
      ad_name: ad.name,
      product_name: ds.productById.get(ad.product)?.name ?? "",
      action: result.action,
      priority: result.priority,
      title: result.title,
      summary: result.summary,
      reasons: result.reasons,
      alerts: result.alerts,
      needed_evidence: result.neededEvidence,
      hold_codes: result.holdCodes,
      limits: l
        ? {
            cpa_limit: money(l.cpaLimit),
            cpa_target: l.cpaTarget === null ? null : money(l.cpaTarget),
            roas_break_even: l.roasBreakEven,
            roas_target: l.roasTarget,
            contribution_per_order: money(l.contributionPerOrder),
          }
        : null,
      proposal: result.proposal ? { kind: result.proposal.kind, step_pct: result.proposal.stepPct, note: result.proposal.note } : null,
      checks: result.checks,
      current: mapPeriod(cur),
      previous: mapPeriod(prev),
      comparator: curOk
        ? `${rangeLabel(win.current)} dibanding ${prevOk ? rangeLabel(win.previous) : "periode sebelumnya (belum ada data)"}. Rentang matang ${p.windowDays} hari, tunggu ${p.maturityLagDays} hari setelah klik.`
        : "Rentang matang di luar data yang tersimpan.",
      budget: { month: month.id, limit: budget.limit === null ? null : money(budget.limit), spent: money(budget.spent), remaining: budget.limit === null ? null : money(budget.limit - budget.spent) },
      rule_version: p.version,
      evaluated_at: evaluatedAt,
      review_at: result.reviewAt,
      pic,
      platform_change: false,
    };
    return { index, result, suggestion };
  });
  return { rule, asOfDay, now, items, held: hold.held, heldReasons: hold.reasons };
}

const ACTIONS: SuggestionAction[] = ["data_hold", "budget_exhausted", "loss_limit", "hold_scale", "reduce", "fatigue", "increase", "maintain"];
export const emptyCounts = (): Record<SuggestionAction, number> => Object.fromEntries(ACTIONS.map((a) => [a, 0])) as Record<SuggestionAction, number>;

/** Respons GET /api/v1/ads/suggestions: terurut menurut prioritas, lalu belanja terbesar. */
export async function buildSuggestions(ctx: AuthContext): Promise<SuggestionsResponse> {
  const { ds, st } = await loadContext(ctx);
  const run = await computeSuggestions(ctx, ds, st);
  const counts = emptyCounts();
  for (const x of run.items) counts[x.suggestion.action]++;
  const suggestions = run.items
    .map((x) => x.suggestion)
    .sort((a, b) => a.priority - b.priority || Number(b.current?.spend ?? 0) - Number(a.current?.spend ?? 0) || a.ad_id.localeCompare(b.ad_id));
  return {
    ...buildEnvelope(ctx, ds, st, defaultPeriod()),
    rule: ruleInfo(run.rule),
    suggestions: ctxCan(ctx, "ads.read") ? suggestions : [],
    counts,
    held: run.held,
    held_reasons: run.heldReasons,
    internal_only: true,
  };
}
