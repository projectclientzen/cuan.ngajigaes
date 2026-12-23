// Rencana target bulanan berversi. Dua penyimpanan dengan kontrak sama:
//  - PostgreSQL (test/live): tabel monthly_plans append-only, kunci optimis lewat versi, outbox + audit satu transaksi.
//  - Demo: memori proses (nilai awal dari repository), memakai updateTarget pada demo-state untuk revisi dan SSE.
// Versi terbesar adalah yang aktif. Hanya versi yang dilihat penyunting (`expectedVersion`) yang boleh dilanjutkan.
import type { TargetBasis } from "@/types/api";
import { audit } from "./audit";
import type { AuthContext } from "./auth";
import { appendOutbox } from "./db/outbox";
import { getPool } from "./db/pool";
import { maybeOne, pgCode, rows, toSafeInt, withTx } from "./db/tx";
import { getClock } from "./dataset";
import { demoState, updateTarget } from "./demo-state";
import { currentMonth } from "./month";
import { getRepository } from "./repo";

export type PlanBasis = TargetBasis;

export interface PlanVersion {
  version: number;
  goal: number;
  /** Pagu iklan bulanan. null = belum diatur. */
  spendLimit: number | null;
  /** Pagu dana tes. */
  testLimit: number | null;
  basis: PlanBasis;
  /** Basis poin per hari (jumlah 10000). null = merata. */
  dayWeights: number[] | null;
  reason: string | null;
  changedAt: string;
  changedBy: string;
}

export interface PlanInput {
  goal: number;
  /** undefined = pertahankan nilai versi sebelumnya; null = hapus. */
  spendLimit?: number | null;
  testLimit?: number | null;
  basis?: PlanBasis;
  dayWeights?: number[] | null;
  reason: string | null;
  /** Versi yang dilihat penyunting; 0 bila belum ada rencana untuk bulan itu. */
  expectedVersion: number;
}

export type PlanSave = { ok: true; plan: PlanVersion } | { ok: false; conflict: true } | { ok: false; unsupported: true };

export interface PlanStore {
  /** Seluruh versi bulan itu, terbaru lebih dulu. Kosong bila belum ada rencana. */
  history(ctx: AuthContext, month: string): Promise<PlanVersion[]>;
  save(ctx: AuthContext, month: string, input: PlanInput, at: string): Promise<PlanSave>;
}

const monthStart = (month: string): string => `${month}-01`;

function iso(d: Date): string {
  return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 19) + "+07:00";
}

// ---------------------------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------------------------
interface PlanRow {
  version: number;
  revenue_goal: string;
  spend_limit: string | null;
  test_limit: string | null;
  basis: PlanBasis;
  day_weights: number[] | null;
  reason: string | null;
  created_at: Date;
  changed_by_name: string | null;
}

const fromRow = (r: PlanRow): PlanVersion => ({
  version: r.version,
  goal: toSafeInt(r.revenue_goal),
  spendLimit: r.spend_limit === null ? null : toSafeInt(r.spend_limit),
  testLimit: r.test_limit === null ? null : toSafeInt(r.test_limit),
  basis: r.basis,
  dayWeights: r.day_weights,
  reason: r.reason,
  changedAt: iso(r.created_at),
  changedBy: r.changed_by_name ?? "Sistem",
});

const SELECT = `select p.version, p.revenue_goal::int8 as revenue_goal, p.spend_limit::int8 as spend_limit, p.test_limit::int8 as test_limit,
       p.basis, p.day_weights, p.reason, p.created_at, u.display_name as changed_by_name
  from monthly_plans p left join users u on u.id = p.changed_by`;

const pgPlans: PlanStore = {
  async history(ctx, month) {
    const r = await rows<PlanRow>(
      getPool(),
      `${SELECT} where p.store_id = $1 and p.product_id is null and p.month = $2::date order by p.version desc`,
      [ctx.storeUuid, monthStart(month)],
    );
    return r.map(fromRow);
  },

  async save(ctx, month, input) {
    const store = ctx.storeUuid!;
    try {
      return await withTx(async (tx) => {
        // Tanpa FOR UPDATE: tabel append-only, peran web tidak punya hak UPDATE (1160). Dua penyunting yang menulis versi
        // yang sama ditahan unique index monthly_plans_version; yang kalah mendapat konflik (23505 di bawah).
        const cur = await maybeOne<PlanRow>(
          tx,
          `${SELECT} where p.store_id = $1 and p.product_id is null and p.month = $2::date order by p.version desc limit 1`,
          [store, monthStart(month)],
        );
        const latest = cur?.version ?? 0;
        if (input.expectedVersion !== latest) return { ok: false as const, conflict: true as const };
        const prev = cur ? fromRow(cur) : null;
        const next: Omit<PlanVersion, "changedAt" | "changedBy"> = {
          version: latest + 1,
          goal: input.goal,
          spendLimit: input.spendLimit === undefined ? (prev?.spendLimit ?? null) : input.spendLimit,
          testLimit: input.testLimit === undefined ? (prev?.testLimit ?? null) : input.testLimit,
          basis: input.basis ?? prev?.basis ?? "paid_revenue",
          dayWeights: input.dayWeights === undefined ? (prev?.dayWeights ?? null) : input.dayWeights,
          reason: input.reason,
        };
        const ins = await maybeOne<{ created_at: Date }>(
          tx,
          `insert into monthly_plans (store_id, month, basis, revenue_goal, spend_limit, test_limit, day_weights, version, reason, changed_by, approved_by)
           values ($1, $2::date, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $10) returning created_at`,
          [store, monthStart(month), next.basis, next.goal, next.spendLimit, next.testLimit, next.dayWeights === null ? null : JSON.stringify(next.dayWeights), next.version, next.reason, ctx.user.id],
        );
        await audit(tx, {
          action: "target.save",
          entity: "target",
          entityId: month,
          storeUuid: store,
          actorId: ctx.user.id,
          reason: input.reason,
          before: prev ? { version: prev.version, goal: prev.goal, spend_limit: prev.spendLimit, basis: prev.basis } : null,
          after: { version: next.version, goal: next.goal, spend_limit: next.spendLimit, basis: next.basis, weights: next.dayWeights ? "custom" : "even" },
        });
        await appendOutbox(tx, store, "target", month);
        return { ok: true as const, plan: { ...next, changedAt: iso(ins!.created_at), changedBy: ctx.user.name } };
      });
    } catch (e) {
      // Penyunting lain menulis versi yang sama di antara baca dan tulis.
      if (pgCode(e) === "23505") return { ok: false, conflict: true };
      throw e;
    }
  },
};

// ---------------------------------------------------------------------------------------------
// Demo (memori)
// ---------------------------------------------------------------------------------------------
interface Extras {
  spendLimit: number | null;
  testLimit: number | null;
  basis: PlanBasis;
  dayWeights: number[] | null;
}
const g = globalThis as { __ngDemoPlanExtras?: Map<string, Map<number, Extras>> };
const extrasOf = (store: string): Map<number, Extras> => {
  const m = (g.__ngDemoPlanExtras ??= new Map());
  let s = m.get(store);
  if (!s) m.set(store, (s = new Map()));
  return s;
};

/** Untuk tes. */
export function resetDemoPlans(): void {
  g.__ngDemoPlanExtras = undefined;
}

const demoPlans: PlanStore = {
  async history(ctx, month) {
    const st = await demoState(ctx.storeId);
    // Demo hanya menyimpan rencana untuk bulan berjalan data simulasi.
    if (month !== (await demoMonth())) return [];
    const ex = extrasOf(ctx.storeId);
    const base: Extras = { spendLimit: await getRepository().getAdBudget(ctx.storeId), testLimit: null, basis: "paid_revenue", dayWeights: null };
    let carried = base;
    // Hitung nilai tiap revisi dari yang tertua; revisi tanpa catatan tambahan mewarisi nilai sebelumnya.
    const asc = [...st.target.history].sort((a, b) => a.revision - b.revision);
    const out = asc.map<PlanVersion>((h) => {
      carried = ex.get(h.revision) ?? carried;
      return { version: h.revision, goal: h.goal, spendLimit: carried.spendLimit, testLimit: carried.testLimit, basis: carried.basis, dayWeights: carried.dayWeights, reason: h.reason, changedAt: h.changed_at, changedBy: h.changed_by };
    });
    return out.reverse();
  },

  async save(ctx, month, input, at) {
    if (month !== (await demoMonth())) return { ok: false, unsupported: true };
    const st = await demoState(ctx.storeId);
    const prev = (await demoPlans.history(ctx, month))[0]!;
    const r = updateTarget(st, { goal: input.goal, reason: input.reason, revision: input.expectedVersion, changedAt: at, changedBy: ctx.user.name });
    if (!r.ok) return { ok: false, conflict: true };
    const extras: Extras = {
      spendLimit: input.spendLimit === undefined ? prev.spendLimit : input.spendLimit,
      testLimit: input.testLimit === undefined ? prev.testLimit : input.testLimit,
      basis: input.basis ?? prev.basis,
      dayWeights: input.dayWeights === undefined ? prev.dayWeights : input.dayWeights,
    };
    extrasOf(ctx.storeId).set(st.target.revision, extras);
    return { ok: true, plan: (await demoPlans.history(ctx, month))[0]! };
  },
};

async function demoMonth(): Promise<string> {
  return currentMonth(getClock().now()).id;
}

export function getPlanStore(ctx: AuthContext): PlanStore {
  return ctx.storeUuid ? pgPlans : demoPlans;
}
