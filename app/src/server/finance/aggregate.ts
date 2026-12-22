// Agregat harian per toko per tanggal WIB (migrasi 0970). Turunan dari orders, order_items dan cost_versions; dibangun
// ulang per tanggal yang ditandai kotor oleh trigger. Bila tidak bisa dipastikan segar, pemanggil memakai tabel mentah.
import type { Pool } from "pg";
import { rows, withTx } from "../db/tx";
import { COST_RANGES, JOIN_COST, ROW_COST } from "./sql";

const STALE_SQL = `
  select d::date::text as day
    from generate_series($2::date, $3::date, interval '1 day') d
    left join agg_days a on a.store_id = $1 and a.day = d::date
   where a.store_id is null or a.built_gen <> a.dirty_gen
      or a.built_cost_gen <> (select gen from agg_cost_gen)`;

/** Satu pembangunan ulang per pool dan toko; permintaan lain menunggu hasil yang sama. */
const running = new WeakMap<Pool, Map<string, Promise<void>>>();

async function staleDays(pool: Pool, store: string, from: string, to: string): Promise<string[]> {
  return (await rows<{ day: string }>(pool, STALE_SQL, [store, from, to])).map((r) => r.day);
}

async function rebuild(pool: Pool, store: string, days: string[]): Promise<void> {
  // Baris tanggal dibuat di luar transaksi pembangunan: saat menunggu penulis lain, kita belum memegang kunci apa pun.
  await pool.query("insert into agg_days (store_id, day) select $1, d from unnest($2::date[]) d order by d on conflict do nothing", [store, days]);
  await withTx(async (tx) => {
    // SKIP LOCKED: pembangun tidak pernah menunggu penulis, jadi tidak bisa membentuk deadlock. Tanggal yang dilewati
    // tetap kotor dan pembaca memakai tabel mentah. Selama baris terkunci, penulis tanggal itu tidak bisa COMMIT.
    const locked = (
      await rows<{ day: string }>(tx, "select day::text as day from agg_days where store_id = $1 and day = any($2::date[]) order by day for update skip locked", [store, days])
    ).map((r) => r.day);
    if (locked.length === 0) return;
    // Generasi HPP dibaca SEBELUM menghitung: bila HPP berubah di tengah jalan, tanggal ini terbaca kotor lagi.
    const gen = (await rows<{ gen: string }>(tx, "select gen::text as gen from agg_cost_gen"))[0]!.gen;
    const args = [store, locked];
    await tx.query("delete from agg_sales_daily where store_id = $1 and day = any($2::date[])", args);
    await tx.query("delete from agg_missing_daily where store_id = $1 and day = any($2::date[])", args);
    // Satu baris per order dulu (tanpa fan-out order_items), baru dijumlah per tanggal dan produk item pertama.
    await tx.query(
      `insert into agg_sales_daily (store_id, day, product_id, orders, revenue, hpp, missing, missing_items)
       with ord as (
         select o.id, o.paid_on, o.paid_at, o.goods_net from orders o where o.store_id = $1 and o.paid_on = any($2::date[])
       ), ${COST_RANGES}, per_order as (
         select o.id,
                (select i0.product_id from order_items i0 where i0.order_id = o.id order by i0.external_line limit 1) as product_id,
                coalesce(sum(i.qty * ${ROW_COST}) filter (where ${ROW_COST} is not null), 0)::int8 as cost,
                (count(*) filter (where i.id is not null and ${ROW_COST} is null))::int as missing_items,
                (count(i.id) = 0)::int as no_item
           from ord o
           left join order_items i on i.order_id = o.id
           ${JOIN_COST}
          group by o.id
       )
       select $1, o.paid_on, po.product_id, count(*), sum(o.goods_net), sum(po.cost), sum(po.missing_items + po.no_item), sum(po.missing_items)
         from ord o join per_order po on po.id = o.id
        group by o.paid_on, po.product_id`,
      args,
    );
    await tx.query(
      `insert into agg_missing_daily (store_id, day, product_id, no_item, items)
       with ${COST_RANGES}
       select $1, o.paid_on, i.product_id, false, count(*)
         from orders o
         join order_items i on i.order_id = o.id
         ${JOIN_COST}
        where o.store_id = $1 and o.paid_on = any($2::date[]) and ${ROW_COST} is null
        group by o.paid_on, i.product_id
       union all
       select $1, o.paid_on, null, true, count(*)
         from orders o
        where o.store_id = $1 and o.paid_on = any($2::date[]) and not exists (select 1 from order_items i where i.order_id = o.id)
        group by o.paid_on`,
      args,
    );
    await tx.query(
      `update agg_days a
          set created_orders = coalesce(c.n, 0), created_value = coalesce(c.value, 0), created_pending = coalesce(c.pending, 0),
              built_gen = a.dirty_gen, built_cost_gen = $3::bigint
         from unnest($2::date[]) d(day)
         left join (
           select o.ordered_on, count(*) as n, sum(o.goods_net) as value, count(*) filter (where o.paid_at is null) as pending
             from orders o
            where o.store_id = $1 and o.order_status <> 'draft' and o.ordered_on = any($2::date[])
            group by o.ordered_on
         ) c on c.ordered_on = d.day
        where a.store_id = $1 and a.day = d.day`,
      [store, locked, gen],
    );
  }, pool);
}

/**
 * true bila seluruh tanggal [from, to] toko ini segar di tabel agregat (dibangun ulang bila perlu). false = pakai tabel
 * mentah: agregat sedang dipegang penulis, atau pembangunan gagal (dicatat; hasil layar tetap benar dari tabel mentah).
 */
export async function ensureAggregates(pool: Pool, store: string, from: string, to: string): Promise<boolean> {
  try {
    if ((await staleDays(pool, store, from, to)).length === 0) return true;
    let byStore = running.get(pool);
    if (!byStore) running.set(pool, (byStore = new Map()));
    // Tunggu pembangunan yang sedang jalan untuk toko ini; lalu klaim giliran (tanpa await di antaranya).
    while (byStore.has(store)) await byStore.get(store);
    const job = (async () => {
      const stale = await staleDays(pool, store, from, to);
      if (stale.length > 0) await rebuild(pool, store, stale);
    })();
    const flight = byStore;
    flight.set(store, job.catch(() => undefined).finally(() => flight.delete(store)));
    await job;
    return (await staleDays(pool, store, from, to)).length === 0;
  } catch (e) {
    console.error("[agregat] pembangunan gagal, memakai tabel mentah:", e instanceof Error ? e.message : e);
    return false;
  }
}
