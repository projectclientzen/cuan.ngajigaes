// Agregat harian (migrasi 0970): angkanya harus sama dengan kueri mentah, sesudah setiap jenis perubahan.
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { RANGES, freshDays, snapshot, storesOf, type Store } from "../../scripts/lib/setara";
import { one, tempDatabase } from "./helpers";

const serverUrl = inject("serverUrl");

describe("agregat harian setara dengan kueri mentah", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let pool: Pool;
  let stores: Store[];
  let demo: Store;
  const DEC: [string, string] = ["2026-12-01", "2026-12-15"];

  beforeAll(async () => {
    db = await tempDatabase(serverUrl);
    await migrate(db.url);
    await seedTestData(db.url, Object.fromEntries(SEED_USERS.map((u) => [u.login, "sandi-uji-agregat-123456"])));
    pool = new Pool({ connectionString: db.url });
    stores = await storesOf(pool);
    demo = stores.find((s) => s.code === "store-demo")!;
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  async function setara(): Promise<void> {
    for (const s of stores) {
      for (const [from, to] of RANGES) {
        expect(await snapshot(pool, s, from, to, true), `${s.code} ${from}..${to}`).toEqual(await snapshot(pool, s, from, to, false));
        // Bukan jalur fallback: seluruh tanggal rentang segar di agregat.
        expect(await freshDays(pool, s, from, to)).toBe((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1);
      }
    }
  }
  const revenue = async (): Promise<number> => {
    const r = (await snapshot(pool, demo, ...DEC, true)) as { daily: { paidRevenue: number }[] };
    return r.daily.reduce((a, d) => a + d.paidRevenue, 0);
  };
  const dirty = async (): Promise<string[]> =>
    (await pool.query<{ day: string }>("select day::text as day from agg_days where store_id = $1 and built_gen <> dirty_gen order by day", [demo.id])).rows.map((r) => r.day);
  /** Order lunas baru dengan satu item (order seed punya alokasi biaya, jadi itemnya tidak boleh dihapus). */
  const paidOrder = async (n: number) => {
    const r = await pool.query<{ id: string; day: string }>(
      `with o as (
         insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
         values ($1, 'AGG' || $2::int, $3::timestamptz, 'confirmed', 'paid', $3::timestamptz, 90000, 90000) returning id, paid_on
       ), i as (
         insert into order_items (store_id, order_id, product_id, external_line, qty, line_net)
         select $1, o.id, (select product_id from product_map where store_id = $1 order by external_variant_id limit 1), 'L1', 1, 90000 from o
       )
       select id, paid_on::text as day from o`,
      [demo.id, n, `2026-12-${String((n % 14) + 1).padStart(2, "0")}T12:00:00+07:00`],
    );
    await setara();
    return r.rows[0]!;
  };

  it("data seed: setara, dan angka kontrol Rp52.007.000 tetap", async () => {
    await setara();
    expect(await revenue()).toBe(52_007_000);
  });

  it("refund terkonfirmasi (dengan HPP pulih)", async () => {
    const o = await paidOrder(3);
    const c = await pool.connect();
    try {
      await c.query("begin");
      const r = await one<{ id: string }>(
        c,
        `insert into refunds (store_id, order_id, external_ref, amount, refunded_at, status, evidence_ref)
         values ($1, $2, 'AGG-R1', 20000, '2026-12-09 23:30+07', 'confirmed', 'sim') returning id`,
        [demo.id, o.id],
      );
      await c.query(
        "insert into refund_lines (store_id, order_id, refund_id, item_id, amount, cost_reversed) select $1, $2, $3, id, 20000, 5000 from order_items where order_id = $2 limit 1",
        [demo.id, o.id, r.id],
      );
      await c.query("commit");
    } finally {
      c.release();
    }
    await setara();
  });

  it("order baru menjadi lunas: tanggalnya ditandai kotor dalam transaksi yang sama", async () => {
    const before = await revenue();
    const r = await pool.query<{ goods_net: string }>(
      `update orders set payment_status = 'paid', paid_at = '2026-12-04 00:05+07'
        where id = (select id from orders where store_id = $1 and paid_at is null and order_status <> 'draft' order by external_id limit 1)
        returning goods_net::text`,
      [demo.id],
    );
    expect(await dirty()).toContain("2026-12-04");
    await setara();
    expect(await revenue()).toBe(before + Number(r.rows[0]!.goods_net));
  });

  it("SKU tak terpetakan, order tanpa item, order draft/batal, hapus order", async () => {
    const a = await paidOrder(5);
    const b = await paidOrder(11);
    const c = await paidOrder(17);
    const d = await paidOrder(23);
    await pool.query("update order_items set product_id = null where order_id = $1", [a.id]);
    await setara();
    await pool.query("delete from order_items where order_id = $1", [b.id]);
    await setara();
    await pool.query("update orders set order_status = case when id = $1 then 'draft' else 'cancelled' end where id in ($1, $2)", [c.id, d.id]);
    await setara();
    await pool.query(
      `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, goods_net, invoice_total)
       values ($1, 'AGG-HAPUS', '2026-12-13 10:00+07', 'confirmed', 'pending', 1000, 1000)`,
      [demo.id],
    );
    await setara();
    await pool.query("delete from orders where store_id = $1 and external_id = 'AGG-HAPUS'", [demo.id]);
    await setara();
  });

  it("order multi-item dibebankan ke item pertama menurut external_line, termasuk bila item itu tak terpetakan", async () => {
    await setara();
    const [pa, pb] = (await pool.query<{ product_id: string }>("select product_id from product_map where store_id = $1 order by external_variant_id limit 2", [demo.id])).rows.map((r) => r.product_id);
    const perProduct = async (): Promise<Map<string | null, number>> =>
      new Map(
        (
          await pool.query<{ product_id: string | null; revenue: string }>(
            "select product_id, sum(revenue)::text as revenue from agg_sales_daily where store_id = $1 and day = '2026-12-08' group by product_id",
            [demo.id],
          )
        ).rows.map((r) => [r.product_id, Number(r.revenue)]),
      );
    const order = (ext: string, net: number, first: string | null, second: string) =>
      pool.query(
        `with o as (
           insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
           values ($1, $2, '2026-12-08T12:00:00+07:00', 'confirmed', 'paid', '2026-12-08T12:00:00+07:00', $3::int8, $3::int8) returning id
         )
         insert into order_items (store_id, order_id, product_id, external_line, qty, line_net)
         select $1, o.id, x.product, x.line, 1, case x.line when 'L1' then $3::int8 - 1 else 1 end from o, (values ($5::uuid, 'L2'), ($4::uuid, 'L1')) x(product, line)`,
        [demo.id, ext, net, first, second],
      );
    const before = await perProduct();
    await order("AGG-MULTI-1", 90000, pb!, pa!);
    await order("AGG-MULTI-2", 50000, null, pa!);
    await setara(); // jalur mentah == agregat
    const after = await perProduct();
    const delta = (k: string | null) => (after.get(k) ?? 0) - (before.get(k) ?? 0);
    expect([delta(pa!), delta(pb!), delta(null)]).toEqual([0, 90000, 50000]);
  });

  it("versi HPP baru membuat semua tanggal dibangun ulang", async () => {
    const before = await snapshot(pool, demo, ...DEC, true);
    await pool.query(
      `insert into cost_versions (product_id, effective_at, unit_cost, reason)
       select product_id, '2026-12-03 00:00+07', 33333, 'uji' from product_map where store_id = $1 order by external_variant_id limit 1`,
      [demo.id],
    );
    expect(await freshDays(pool, demo, ...DEC)).toBe(0);
    await setara();
    expect(await snapshot(pool, demo, ...DEC, true)).not.toEqual(before);
  });

  it("transaksi yang dibatalkan tidak menandai apa pun", async () => {
    await setara();
    const o = await paidOrder(2);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("update orders set order_status = 'draft' where id = $1", [o.id]);
      await c.query("rollback");
    } finally {
      c.release();
    }
    expect(await dirty()).toEqual([]);
  });

  it("tanggal sedang dipegang penulis: pembaca tidak menunggu dan memakai tabel mentah", async () => {
    await setara();
    const o = await paidOrder(7);
    await pool.query("update orders set order_status = 'shipped' where id = $1", [o.id]); // tanggal jadi kotor
    await pool.query("delete from order_items where order_id = $1", [o.id]);
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from agg_days where store_id = $1 and day = $2 for update", [demo.id, o.day]);
      expect(await snapshot(pool, demo, ...DEC, true)).toEqual(await snapshot(pool, demo, ...DEC, false));
      expect(await dirty()).toContain(o.day);
      await holder.query("rollback");
    } finally {
      holder.release();
    }
    await setara();
  });

  it("banyak pembaca bersamaan dengan penulis: hasil akhir setara", async () => {
    const orders = [];
    for (const n of [30, 31, 32, 33, 34, 35]) orders.push(await paidOrder(n));
    await Promise.all([
      ...orders.map((o) => pool.query("delete from order_items where order_id = $1", [o.id])),
      ...Array.from({ length: 12 }, () => snapshot(pool, demo, ...DEC, true)),
    ]);
    await setara();
  });
});
