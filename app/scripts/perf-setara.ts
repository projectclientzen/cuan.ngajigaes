// npx tsx scripts/perf-setara.ts — kesetaraan agregat vs kueri mentah pada DB beban (perf:seed, 100.000 order), sebelum dan
// sesudah koreksi (refund, HPP baru, item tak terpetakan/terhapus, order batal/draft). Mengubah HANYA DB ngajigaes_perf.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { RANGES, freshDays, snapshot, storesOf, type Store } from "./lib/setara";

const url = readFileSync(resolve(".pgdata/perf-database-url"), "utf8").trim();
if (!/\/ngajigaes_perf[a-z0-9_]*$/.test(url)) throw new Error("Hanya untuk DB ngajigaes_perf.");

async function compare(pool: Pool, stores: Store[], label: string): Promise<void> {
  for (const store of stores) {
    for (const [from, to] of RANGES) {
      let t = performance.now();
      const raw = await snapshot(pool, store, from, to, false);
      const rawMs = Math.round(performance.now() - t);
      t = performance.now();
      const agg = await snapshot(pool, store, from, to, true);
      const aggMs = Math.round(performance.now() - t);
      assert.deepStrictEqual(agg, raw, `${label} ${store.code} ${from}..${to}`);
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      assert.equal(await freshDays(pool, store, from, to), days, `agregat dipakai: ${store.code} ${from}..${to}`);
      console.log(`${label.padEnd(16)} ${store.code.padEnd(11)} ${from}..${to} setara (mentah ${rawMs} ms, agregat ${aggMs} ms)`);
    }
  }
}

async function main() {
  const pool = new Pool({ connectionString: url, options: "-c work_mem=32MB" });
  try {
    const stores = await storesOf(pool);
    await compare(pool, stores, "awal");
    const c = await pool.connect();
    try {
      await c.query("begin");
      const sid = stores.find((s) => s.code === "store-demo")!.id;
      await c.query(
        `with o as (select id, store_id, goods_net, row_number() over (order by external_id) n from orders
                     where store_id = $1 and payment_status = 'paid' and external_id like 'PF%'),
              r as (insert into refunds (store_id, order_id, external_ref, amount, refunded_at, status, evidence_ref)
                    select store_id, id, 'SET' || n, goods_net / 2, timestamptz '2026-12-02 23:30+07' + (n % 13) * interval '1 day', 'confirmed', 'sim'
                      from o where n % 1009 = 1 on conflict do nothing returning id, store_id, order_id, amount)
         insert into refund_lines (store_id, order_id, refund_id, item_id, amount, cost_reversed)
         select r.store_id, r.order_id, r.id, i.id, r.amount, 700 from r join order_items i on i.order_id = r.order_id`,
        [sid],
      );
      await c.query(
        `insert into cost_versions (product_id, effective_at, unit_cost, reason)
         select product_id, timestamptz '2026-12-11 00:00+07', 23456, 'uji kesetaraan' from product_map where store_id = $1 order by external_variant_id desc limit 1
         on conflict do nothing`,
        [sid],
      );
      await c.query("update order_items i set product_id = null from orders o where o.id = i.order_id and o.store_id = $1 and o.external_id in ('PF200','PF3000','PF50000')", [sid]);
      await c.query("delete from order_items i using orders o where o.id = i.order_id and o.store_id = $1 and o.external_id in ('PF201','PF3001','PF50001')", [sid]);
      await c.query("update orders set order_status = 'draft' where store_id = $1 and external_id in ('PF300','PF60000')", [sid]);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
    await compare(pool, stores, "sesudah koreksi");
    console.log("SETARA: semua rentang dan toko.");
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
