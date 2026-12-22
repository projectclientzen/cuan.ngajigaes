// Kesetaraan agregat harian (migrasi 0970) dengan kueri mentah. Dipakai tes integrasi dan scripts/perf-setara.ts.
import type { Pool } from "pg";
import type { AuthContext } from "../../src/server/auth";
import { createPgFinanceSource } from "../../src/server/finance/pg";

export const RANGES: readonly (readonly [string, string])[] = [
  ["2026-11-16", "2026-12-15"],
  ["2026-12-01", "2026-12-15"],
  ["2026-11-16", "2026-11-30"],
  ["2026-12-07", "2026-12-07"],
  ["2026-12-16", "2026-12-31"],
];

export interface Store {
  code: string;
  id: string;
}

export async function storesOf(pool: Pool): Promise<Store[]> {
  return (await pool.query<Store>("select code, id from stores order by code")).rows;
}

/** Semua angka laporan yang berasal dari agregat, untuk satu toko dan rentang. `aggregate` false = tabel mentah. */
export async function snapshot(pool: Pool, store: Store, from: string, to: string, aggregate: boolean): Promise<unknown> {
  const src = createPgFinanceSource({ db: () => pool, pool: aggregate ? () => pool : null });
  const ctx = { storeId: store.code, storeUuid: store.id } as AuthContext;
  const [daily, missing, costs, economy] = await Promise.all([
    src.daily(ctx, from, to),
    src.missingCosts(ctx, from, to),
    src.productCosts(ctx, from, to),
    src.productEconomy(ctx, from, to),
  ]);
  return { daily, missing, costs: [...costs], economy: { ...economy, products: [...economy.products] } };
}

/** Jumlah tanggal [from, to] toko ini yang segar di agregat. */
export async function freshDays(pool: Pool, store: Store, from: string, to: string): Promise<number> {
  const r = await pool.query<{ n: number }>(
    `select count(*)::int as n from agg_days a, agg_cost_gen g
      where a.store_id = $1 and a.day between $2::date and $3::date and a.built_gen = a.dirty_gen and a.built_cost_gen = g.gen`,
    [store.id, from, to],
  );
  return r.rows[0]!.n;
}
