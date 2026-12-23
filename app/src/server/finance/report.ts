// Pembangun respons keuangan (GET /finance dan turunannya). Urutan: sumber → agregat harian → laporan murni → respons.
import {
  buildStatement,
  CATEGORY_LABEL,
  computeBudget,
  type AdSpendState,
  type DayAgg,
  type Statement,
} from "@/domain/finance";
import { rp } from "@/domain/format";
import { clampToData, dayToDate, dateToDay, money, dataWindow, defaultPeriod, type DayRange, type ResolvedPeriod } from "@/domain/metrics";
import type {
  DataState,
  FinanceExpense,
  FinanceExpensesResponse,
  FinanceFundsResponse,
  FinanceCostsResponse,
  FinanceKpi,
  FinanceLine,
  FinanceResponse,
  IsoDate,
  SourceStatus,
} from "@/types/api";
import { ctxCan, type AuthContext } from "../auth";
import { buildEnvelope, getClock, loadContext, sourcesWithScenario, type Dataset } from "../dataset";
import type { DemoState } from "../demo-state";
import { monthWindow } from "../month";
import { getPlanStore } from "../plans";
import { getFinanceSource, type ExpenseQuery, type ExpenseRow } from "./source";

const SPEND_SOURCE_STATE: Record<SourceStatus["status"], AdSpendState> = {
  live: "complete",
  connected: "complete",
  stale: "stale",
  error: "stale", // nilai terakhir yang sah tetap tampil
  pending_validation: "unavailable",
};

export function adSpendStateOf(ds: Dataset, st: DemoState): AdSpendState {
  return SPEND_SOURCE_STATE[sourcesWithScenario(ds.sourcesBase, st.metaStale).meta.status];
}

/** Isi belanja iklan aktual per hari dari insight. Hari di luar jendela data = tidak ada data (null), bukan nol. */
export function withAdSpend(days: readonly DayAgg[], ds: Dataset, state: AdSpendState): DayAgg[] {
  const perDay = new Map<number, number>();
  for (const i of ds.insights) perDay.set(i.day, (perDay.get(i.day) ?? 0) + i.spend);
  const w = dataWindow();
  return days.map((d) => {
    const day = dateToDay(d.date);
    const inWindow = day >= w.from && day <= w.to;
    return { ...d, adSpend: state === "unavailable" || !inWindow ? null : (perDay.get(day) ?? 0) };
  });
}

async function statementFor(ctx: AuthContext, ds: Dataset, st: DemoState, from: IsoDate, to: IsoDate): Promise<{ statement: Statement; days: DayAgg[] }> {
  const src = getFinanceSource();
  const state = adSpendStateOf(ds, st);
  const [raw, missing] = await Promise.all([src.daily(ctx, from, to), src.missingCosts(ctx, from, to)]);
  const days = withAdSpend(raw, ds, state);
  return { statement: buildStatement(days, { adSpendState: state, missingCosts: missing }), days };
}

const amt = (s: Statement, key: string): number | null => s.lines.find((l) => l.key === key)?.amount ?? null;

const qs = (o: Record<string, string>): string => "?" + new URLSearchParams(o).toString();

function linkFor(key: string, from: IsoDate, to: IsoDate): string | undefined {
  switch (key) {
    case "paid_revenue":
      return `/data${qs({ status: "paid", from, to })}`;
    case "ad_spend":
      return `/iklan${qs({ from, to })}`;
    case "hpp":
      return `/keuangan${qs({ tab: "biaya", from, to })}#hpp`;
    case "variable_costs":
      return `/keuangan${qs({ tab: "biaya", kelas: "variable", from, to })}`;
    case "operating_costs":
      return `/keuangan${qs({ tab: "biaya", kelas: "operating", from, to })}`;
    default:
      return undefined;
  }
}

function kpiOf(key: FinanceKpi["key"], cur: Statement, prev: Statement | null, days: DayAgg[], daily: Statement[], prevState: boolean): FinanceKpi {
  const pick = (s: Statement): number | null => {
    switch (key) {
      case "paid_revenue":
        return amt(s, "paid_revenue");
      case "paid_orders":
        return s.counts.paid_orders;
      case "ad_spend":
        return amt(s, "ad_spend");
      case "operating_profit":
        return amt(s, "operating_profit");
    }
  };
  const line = cur.lines.find((l) => l.key === (key === "paid_orders" ? "paid_revenue" : key));
  const v = pick(cur);
  const fmt = (n: number | null): string | number | null => (n === null ? null : key === "paid_orders" ? n : money(n));
  return {
    key,
    value: fmt(v),
    previous: prev && prevState ? fmt(pick(prev)) : null,
    state: line?.state ?? "complete",
    series: days.map((d, i) => ({ date: d.date, value: fmt(pick(daily[i]!)) })),
  };
}

export async function buildFinance(ctx: AuthContext, p: ResolvedPeriod): Promise<FinanceResponse> {
  const { ds, st } = await loadContext(ctx);
  const src = getFinanceSource();
  const cur = await statementFor(ctx, ds, st, p.from, p.to);
  const dailyStatements = cur.days.map((d) => buildStatement([d], { adSpendState: adSpendStateOf(ds, st) }));

  // Pembanding: rentang sama panjang tepat sebelumnya, dipotong ke jendela data (bisa lebih pendek → "incomplete").
  const prevRange: DayRange | null = p.previous ? clampToData(p.previous) : null;
  const prev = prevRange ? await statementFor(ctx, ds, st, dayToDate(prevRange.from), dayToDate(prevRange.to)) : null;
  const prevFull = Boolean(p.previous && prevRange && prevRange.to - prevRange.from === p.previous.to - p.previous.from);

  // Anggaran iklan mengikuti bulan akhir periode: pagu dari rencana, terpakai sampai hari selesai.
  const month = monthWindow(p.to.slice(0, 7), getClock().now());
  const plan = (await getPlanStore(ctx).history(ctx, month.id))[0] ?? null;
  const spentRange = clampToData({ from: dateToDay(month.start), to: dateToDay(month.closed) });
  const spentStatement =
    spentRange && month.daysClosed > 0 ? (await statementFor(ctx, ds, st, dayToDate(spentRange.from), dayToDate(spentRange.to))).statement : null;
  const spent = spentStatement ? amt(spentStatement, "ad_spend") : month.daysClosed === 0 ? 0 : null;
  const b = computeBudget(plan?.spendLimit ?? null, spent);
  const topups = await src.topups(ctx, month.start, month.end);
  const spendState: DataState = spentStatement?.lines.find((l) => l.key === "ad_spend")?.state ?? "complete";

  const lines: FinanceLine[] = cur.statement.lines.map((l) => {
    const href = linkFor(l.key, p.from, p.to);
    return { key: l.key, label: l.label, amount: l.amount === null ? null : money(l.amount), kind: l.kind, state: l.state, ...(l.reason ? { reason: l.reason } : {}), ...(href ? { href } : {}) };
  });
  const s = cur.statement;
  const kpis: FinanceKpi[] = (["paid_revenue", "paid_orders", "ad_spend", "operating_profit"] as const).map((k) =>
    kpiOf(k, s, prev?.statement ?? null, cur.days, dailyStatements, prevFull),
  );

  const fin = ds.finance;
  const note = ctx.simulation
    ? `Simulasi produk digital${s.counts.refunds > 0 ? ` dengan ${s.counts.refunds} refund terkonfirmasi` : " tanpa refund"}. Biaya transaksi ${(fin.feeRate * 100).toLocaleString("id-ID", { maximumFractionDigits: 2 })}%, HPP ${rp(fin.unitCost)} per unit, dan beban usaha ${rp(fin.overheadDaily)} per hari.`
    : null;

  return {
    ...buildEnvelope(ctx, ds, st, { from: p.from, to: p.to, compare: p.compare }),
    statement: {
      lines,
      provisional: s.provisional,
      causes: s.causes,
      contribution_before_ads: s.contribution_before_ads === null ? null : money(s.contribution_before_ads),
      created_value: money(s.created_value),
      missing_costs: s.missing_costs,
      variable_breakdown: s.variable_breakdown.map((x) => ({ category: x.category, label: CATEGORY_LABEL[x.category], amount: money(x.amount) })),
      operating_breakdown: s.operating_breakdown.map((x) => ({ category: x.category, label: CATEGORY_LABEL[x.category], amount: money(x.amount) })),
    },
    gross: {
      ...s.gross,
      spend: s.gross.spend === null ? null : money(s.gross.spend),
      profit: s.gross.profit === null ? null : money(s.gross.profit),
      fee: s.gross.fee === null ? null : money(s.gross.fee),
      profit_after_fee: s.gross.profit_after_fee === null ? null : money(s.gross.profit_after_fee),
    },
    counts: s.counts,
    kpis,
    budget: {
      month: month.id,
      limit: b.limit === null ? null : money(b.limit),
      spent: b.spent === null ? null : money(b.spent),
      remaining: b.remaining === null ? null : money(b.remaining),
      used_pct: b.used_pct,
      exhausted: b.exhausted,
      topups: money(topups.total),
      topup_count: topups.rows.length,
      state: spendState,
    },
    funds_available: (await src.funds(ctx, p.from, p.to)) !== null,
    can_write: ctxCan(ctx, "finance.write"),
    note,
    previous_range: p.previous && prevRange ? { from: dayToDate(prevRange.from), to: dayToDate(prevRange.to), state: prevFull ? "complete" : "incomplete" } : null,
  };
}

const toExpense = (e: ExpenseRow): FinanceExpense => ({
  id: e.id,
  booked_on: e.booked_on,
  cost_class: e.cost_class,
  category: e.category,
  category_label: CATEGORY_LABEL[e.category],
  amount: money(e.amount),
  source: e.source,
  external_ref: e.external_ref,
  evidence_ref: e.evidence_ref,
  note: e.note,
  order_ref: e.order_ref,
  created_by: e.created_by,
  voided: e.voided,
  void_reason: e.void_reason,
});

export { toExpense };

export async function buildExpenses(ctx: AuthContext, q: ExpenseQuery): Promise<FinanceExpensesResponse> {
  const { ds, st } = await loadContext(ctx);
  const r = await getFinanceSource().expenses(ctx, q);
  const next = q.offset + r.rows.length < r.total ? String(q.offset + r.rows.length) : null;
  return {
    ...buildEnvelope(ctx, ds, st, { from: q.from, to: q.to, ...(q.costClass ? { cost_class: q.costClass } : {}) }),
    rows: r.rows.map(toExpense),
    total_count: r.total,
    total_amount: money(r.sum),
    next_cursor: next,
    can_write: ctxCan(ctx, "finance.write"),
  };
}

export async function buildCosts(ctx: AuthContext): Promise<FinanceCostsResponse> {
  const { ds, st } = await loadContext(ctx);
  const r = await getFinanceSource().costs(ctx);
  return {
    ...buildEnvelope(ctx, ds, st, defaultPeriod()),
    rows: r.rows.map((c) => ({
      product_id: c.product_id,
      sku: c.sku,
      name: c.name,
      current: c.current ? { ...c.current, unit_cost: money(c.current.unit_cost) } : null,
      versions: c.versions.map((v) => ({ ...v, unit_cost: money(v.unit_cost) })),
    })),
    can_write: ctxCan(ctx, "finance.write"),
    editable: r.editable,
  };
}

export async function buildFunds(ctx: AuthContext, p: ResolvedPeriod): Promise<FinanceFundsResponse> {
  const { ds, st } = await loadContext(ctx);
  const f = await getFinanceSource().funds(ctx, p.from, p.to);
  const env = buildEnvelope(ctx, ds, st, { from: p.from, to: p.to });
  const can = ctxCan(ctx, "finance.write");
  if (!f) {
    return {
      ...env,
      available: false,
      reason: "Pencairan bank belum tersedia di data simulasi.",
      paid: null, settled: null, unsettled: null, balances: [], requested: null, in_transit: null, bank_received: null, difference: null, payouts: [],
      can_write: can,
    };
  }
  return {
    ...env,
    available: true,
    paid: money(f.paid),
    settled: money(f.settled),
    unsettled: money(f.unsettled),
    balances: f.balances.map((b) => ({ ...b, available: money(b.available), pending: money(b.pending) })),
    requested: money(f.requested),
    in_transit: money(f.in_transit),
    bank_received: money(f.bank_received),
    difference: money(f.difference),
    payouts: f.payouts.map((x) => ({
      ...x,
      gross: money(x.gross),
      deductions: money(x.deductions),
      net: money(x.net),
      bank_amount: x.bank_amount === null ? null : money(x.bank_amount),
      difference: x.difference === null ? null : money(x.difference),
    })),
    can_write: can,
  };
}

/**
 * Gross profit dan laba operasional untuk Ringkasan: sumber yang sama dengan /finance supaya angka kedua layar tidak berbeda.
 * `range` mencakup periode pembanding dan periode ini; ringkasan per hari dikembalikan untuk grafik.
 */
export async function overviewProfit(
  ctx: AuthContext,
  ds: Dataset,
  st: DemoState,
  cur: DayRange,
  prev: DayRange | null,
): Promise<{
  cur: Statement;
  prev: Statement | null;
  perDay: Map<string, { gross: number | null; profit: number }>;
}> {
  const src = getFinanceSource();
  const state = adSpendStateOf(ds, st);
  const from = dayToDate((prev ?? cur).from);
  const to = dayToDate(cur.to);
  const [raw, missing] = await Promise.all([src.daily(ctx, from, to), src.missingCosts(ctx, dayToDate(cur.from), to)]);
  const days = withAdSpend(raw, ds, state);
  const within = (d: DayAgg, r: DayRange) => dateToDay(d.date) >= r.from && dateToDay(d.date) <= r.to;
  const perDay = new Map<string, { gross: number | null; profit: number }>();
  for (const d of days) {
    const s = buildStatement([d], { adSpendState: state });
    perDay.set(d.date, { gross: s.gross.profit, profit: amt(s, "operating_profit") ?? 0 });
  }
  return {
    cur: buildStatement(days.filter((d) => within(d, cur)), { adSpendState: state, missingCosts: missing }),
    prev: prev ? buildStatement(days.filter((d) => within(d, prev)), { adSpendState: state }) : null,
    perDay,
  };
}

export { statementFor };
