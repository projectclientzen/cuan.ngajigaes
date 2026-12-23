import { z } from "zod";
import { dateToDay, money, summarize, toWibIso } from "@/domain/metrics";
import { computeTarget, weightsValid } from "@/domain/target";
import type { DataState, TargetDetail, TargetResponse } from "@/types/api";
import { ctxCan, errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, getClock, loadContext, type Dataset } from "./dataset";
import type { DemoState } from "./demo-state";
import { statementFor } from "./finance/report";
import { metaHold } from "./meta-hold";
import { currentMonth, isMonthId, monthWindow } from "./month";
import { parseBody, queryObject } from "./params";
import { getPlanStore, type PlanVersion } from "./plans";
import { buildTargetPnl } from "./target-pnl";

export { currentMonth } from "./month";

/** Bulan berjalan; dipakai sebagai bawaan GET /targets dan rute lama PUT /targets/2026-12. */
export const TARGET_ID = "2026-12";

/**
 * Rincian target satu bulan. Aktual mengikuti dasar rencana: omzet lunas (bawaan), penjualan bersih (refund
 * dikurangkan pada tanggal konfirmasi) atau gross profit (omzet lunas − belanja Meta; perlu finance.read). Hanya hari yang sudah selesai dihitung; hari berjalan tidak dibagi.
 * Bulan tanpa rencana mengembalikan `configured: false` (UI menampilkan "Atur target").
 */
export async function buildTargetDetail(ctx: AuthContext, ds: Dataset, st: DemoState, monthId: string = currentMonth(getClock().now()).id): Promise<TargetDetail> {
  const m = monthWindow(monthId, getClock().now());
  const history = await getPlanStore(ctx).history(ctx, monthId);
  const plan = history[0] ?? null;
  const basis = plan?.basis ?? "paid_revenue";

  const range = { from: dateToDay(m.start), to: dateToDay(m.closed) };
  const sum = m.daysClosed > 0 ? summarize(ds.orders, ds.insights, ds.finance, range) : null;
  let actual = sum?.revenue ?? 0;
  if (basis === "net_sales" && m.daysClosed > 0) {
    const net = (await statementFor(ctx, ds, st, m.start, m.closed)).statement.lines.find((l) => l.key === "net_sales")?.amount;
    actual = net ?? actual;
  }
  let state: DataState = "complete";
  if (basis === "gross_profit") {
    if (!ctxCan(ctx, "finance.read")) state = "unavailable";
    else if (m.daysClosed > 0) {
      const g = (await statementFor(ctx, ds, st, m.start, m.closed)).statement.gross;
      actual = g.profit ?? 0;
      state = g.profit === null ? "unavailable" : g.state === "complete" && metaHold(ds, st).held ? "stale" : g.state;
    }
  }
  const orders = sum?.count ?? 0;
  const goal = plan?.goal ?? 0;
  const c = computeTarget({ goal, actual, orders, daysInMonth: m.daysInMonth, daysClosed: m.daysClosed, weights: plan?.dayWeights ?? null });
  // Aktual belum diketahui: semua turunannya ikut kosong, bukan dihitung dari nol.
  const known = state !== "unavailable";
  const maybe = (n: number | null): string | null => (known && n !== null ? money(n) : null);
  return {
    month: m.id,
    basis,
    goal: money(goal),
    actual: maybe(c.actual),
    actual_state: state,
    pct: known ? (c.pct ?? 0) : null,
    remaining: maybe(c.remaining),
    days_left: c.daysLeft,
    can_edit: ctxCan(ctx, "targets.write"),
    revision: plan?.version ?? 0,
    days_in_month: m.daysInMonth,
    days_closed: m.daysClosed,
    orders,
    expected_to_date: money(c.expectedToDate),
    gap: maybe(c.gap),
    status: known ? c.status : null,
    projection: maybe(c.projection),
    avg_order: maybe(c.avgOrder),
    orders_per_day_needed: known ? c.ordersPerDayNeeded : null,
    configured: plan !== null,
    spend_limit: plan?.spendLimit == null ? null : money(plan.spendLimit),
    test_limit: plan?.testLimit == null ? null : money(plan.testLimit),
    day_weights: plan?.dayWeights ?? null,
  };
}

const revisionView = (h: PlanVersion) => ({
  revision: h.version,
  goal: money(h.goal),
  reason: h.reason,
  changed_at: h.changedAt,
  changed_by: h.changedBy,
  basis: h.basis,
  spend_limit: h.spendLimit === null ? null : money(h.spendLimit),
  custom_weights: h.dayWeights !== null,
});

async function respond(ctx: AuthContext, monthId: string, init?: ResponseInit): Promise<Response> {
  const { ds, st } = await loadContext(ctx);
  const m = monthWindow(monthId, getClock().now());
  const env = buildEnvelope(ctx, ds, st, { from: m.start, to: m.closed });
  const body: TargetResponse = {
    ...env,
    target: await buildTargetDetail(ctx, ds, st, monthId),
    history: (await getPlanStore(ctx).history(ctx, monthId)).map(revisionView),
    pnl: await buildTargetPnl(ctx, env, ds, st, m),
  };
  return json(body, init);
}

export async function getTargets(ctx: AuthContext, req?: Request): Promise<Response> {
  const month = req ? (queryObject(new URL(req.url).searchParams).month ?? currentMonth(getClock().now()).id) : currentMonth(getClock().now()).id;
  if (!isMonthId(month)) return errorJson(422, "VALIDATION", "month harus berformat YYYY-MM.");
  return respond(ctx, month);
}

// Integer rupiah; terima number atau string digit. Desimal, negatif dan notasi lain ditolak.
const rupiahField = (label: string, min: number) =>
  z
    .union([z.number(), z.string().regex(/^\d{1,12}$/, `${label} harus bilangan bulat rupiah`)])
    .transform((v) => Number(v))
    .pipe(z.number().int(`${label} harus bilangan bulat`).min(min, `${label} minimal Rp${min.toLocaleString("id-ID")}`).max(999_999_999_999, `${label} maksimal Rp999.999.999.999`));

const updateSchema = z.object({
  goal: rupiahField("goal", 100_000),
  reason: z.string().trim().max(200).optional(),
  revision: z.number().int().min(0),
  spend_limit: rupiahField("spend_limit", 0).nullable().optional(),
  test_limit: rupiahField("test_limit", 0).nullable().optional(),
  basis: z.enum(["paid_revenue", "net_sales", "gross_profit"]).optional(),
  day_weights: z.array(z.number().int().min(0).max(10_000)).max(31).nullable().optional(),
});

async function save(ctx: AuthContext, monthId: string, req: Request, forceRevision?: number): Promise<Response> {
  // PUT wajib mengirim revisi yang dilihatnya; POST (rencana pertama) selalu revisi 0.
  const body = await parseBody(req, forceRevision === undefined ? updateSchema : updateSchema.extend({ revision: updateSchema.shape.revision.optional() }));
  if (!body.ok) return body.response;
  const v = body.value;
  const now = getClock().now();
  const m = monthWindow(monthId, now);
  if (v.day_weights && !weightsValid(v.day_weights, m.daysInMonth)) {
    return errorJson(422, "VALIDATION", `day_weights harus ${m.daysInMonth} angka bulat tidak negatif dengan jumlah tepat 10000 (100%).`);
  }
  // Mengubah bulan yang sudah berakhir adalah koreksi periode: alasan wajib. (Demo hanya menyimpan bulan berjalan: bulan lain 404 dari penyimpanan.)
  if (ctx.storeUuid && monthId < currentMonth(now).id && !v.reason) {
    return errorJson(422, "VALIDATION", "Bulan yang sudah berakhir hanya bisa dikoreksi dengan alasan.");
  }
  const r = await getPlanStore(ctx).save(
    ctx,
    monthId,
    {
      goal: v.goal,
      spendLimit: v.spend_limit,
      testLimit: v.test_limit,
      basis: v.basis,
      dayWeights: v.day_weights,
      reason: v.reason || null,
      expectedVersion: forceRevision ?? v.revision ?? 0,
    },
    toWibIso(now),
  );
  if ("unsupported" in r) return errorJson(404, "NOT_FOUND", "Target untuk bulan ini tidak ditemukan.");
  if (!r.ok) return errorJson(409, "CONFLICT", "Target sudah diubah oleh pengguna lain. Muat ulang untuk melihat revisi terbaru.");
  return respond(ctx, monthId, forceRevision === 0 ? { status: 201 } : undefined);
}

export async function putTarget(ctx: AuthContext, id: string, req: Request): Promise<Response> {
  if (!isMonthId(id)) return errorJson(404, "NOT_FOUND", "Target untuk bulan ini tidak ditemukan.");
  return save(ctx, id, req);
}

const createSchema = z.object({ month: z.string().refine(isMonthId, "month harus berformat YYYY-MM") });

/** POST /targets: buat rencana pertama bulan itu (revisi 0 → 1). Bulan yang sudah punya rencana ditolak 409. */
export async function postTarget(ctx: AuthContext, req: Request): Promise<Response> {
  const raw = (await req.clone().json().catch(() => null)) as unknown;
  const month = createSchema.safeParse(raw);
  if (!month.success) return errorJson(422, "VALIDATION", "month harus berformat YYYY-MM.");
  return save(ctx, month.data.month, req, 0);
}
