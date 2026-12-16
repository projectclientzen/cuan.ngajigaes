import { z } from "zod";
import { can } from "@/domain/permissions";
import { dateToDay, money, summarize, toWibIso, wibDate } from "@/domain/metrics";
import { computeTarget, daysInMonth } from "@/domain/target";
import type { TargetDetail, TargetResponse } from "@/types/api";
import { errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, getClock, loadContext, type Dataset } from "./dataset";
import { demoState, updateTarget, type DemoState } from "./demo-state";
import { parseBody } from "./params";

export const TARGET_ID = "2026-12";

/** Bulan berjalan dan hari selesai. Pada demo, hari ini (15 Des 23.59 WIB) dihitung sebagai hari yang sudah ditutup. */
export function currentMonth(now: Date) {
  const closed = wibDate(now);
  const [y, m, d] = closed.split("-").map(Number) as [number, number, number];
  return { id: `${y}-${String(m).padStart(2, "0")}`, start: `${y}-${String(m).padStart(2, "0")}-01`, closed, daysInMonth: daysInMonth(y, m), daysClosed: d };
}

export function buildTargetDetail(ctx: AuthContext, ds: Dataset, st: DemoState): TargetDetail {
  const m = currentMonth(getClock().now());
  const s = summarize(ds.orders, ds.insights, ds.finance, { from: dateToDay(m.start), to: dateToDay(m.closed) });
  const goal = st.target.goal;
  const c = computeTarget({ goal, actual: s.revenue, orders: s.count, daysInMonth: m.daysInMonth, daysClosed: m.daysClosed });
  return {
    month: m.id,
    basis: "paid_revenue",
    goal: money(goal),
    actual: money(c.actual),
    pct: c.pct ?? 0,
    remaining: money(c.remaining),
    days_left: c.daysLeft,
    daily_need: c.dailyNeed === null ? null : money(c.dailyNeed),
    can_edit: can(ctx.role, "targets.write"),
    revision: st.target.revision,
    days_in_month: m.daysInMonth,
    days_closed: m.daysClosed,
    orders: s.count,
    expected_to_date: money(c.expectedToDate),
    gap: money(c.gap),
    status: c.status,
    projection: c.projection === null ? null : money(c.projection),
    avg_order: c.avgOrder === null ? null : money(c.avgOrder),
    orders_per_day_needed: c.ordersPerDayNeeded,
  };
}

async function respond(ctx: AuthContext, init?: ResponseInit): Promise<Response> {
  const { ds, st } = await loadContext(ctx.storeId);
  const m = currentMonth(getClock().now());
  const body: TargetResponse = {
    ...buildEnvelope(ctx, ds, st, { from: m.start, to: m.closed }),
    target: buildTargetDetail(ctx, ds, st),
    history: st.target.history.map((h) => ({ ...h, goal: money(h.goal) })),
  };
  return json(body, init);
}

export const getTargets = (ctx: AuthContext) => respond(ctx);

const updateSchema = z.object({
  // Integer rupiah; terima number atau string digit. Desimal, negatif dan notasi lain ditolak.
  goal: z
    .union([z.number(), z.string().regex(/^\d{1,12}$/, "goal harus bilangan bulat rupiah")])
    .transform((v) => Number(v))
    .pipe(z.number().int("goal harus bilangan bulat").min(100_000, "goal minimal Rp100.000").max(999_999_999_999, "goal maksimal Rp999.999.999.999")),
  reason: z.string().trim().max(200).optional(),
  revision: z.number().int().min(0),
});

export async function putTarget(ctx: AuthContext, id: string, req: Request): Promise<Response> {
  if (id !== TARGET_ID) return errorJson(404, "NOT_FOUND", "Target untuk bulan ini tidak ditemukan.");
  const body = await parseBody(req, updateSchema);
  if (!body.ok) return body.response;
  const st = await demoState();
  const r = updateTarget(st, {
    goal: body.value.goal,
    reason: body.value.reason || null,
    revision: body.value.revision,
    changedAt: toWibIso(getClock().now()),
    changedBy: ctx.user.name,
  });
  if (!r.ok) return errorJson(409, "CONFLICT", "Target sudah diubah oleh pengguna lain. Muat ulang untuk melihat revisi terbaru.");
  return respond(ctx);
}
