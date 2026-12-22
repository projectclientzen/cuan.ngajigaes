// Cache daftar order dan agregat saat ada tulisan: hasil selalu memuat semua commit sebelum permintaan datang.
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ensureAggregates } from "@/server/finance/aggregate";
import { createPostgresRepository } from "@/server/repo/postgres";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { tempDatabase } from "./helpers";

const serverUrl = inject("serverUrl");

describe("kesegaran saat ada tulisan", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let pool: Pool;
  let store: string;

  beforeAll(async () => {
    db = await tempDatabase(serverUrl);
    await migrate(db.url);
    await seedTestData(db.url, Object.fromEntries(SEED_USERS.map((u) => [u.login, "sandi-uji-segar-123456"])));
    pool = new Pool({ connectionString: db.url });
    store = (await pool.query<{ id: string }>("select id from stores where code = 'store-demo'")).rows[0]!.id;
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  it("daftar order: tiap bacaan yang dimulai sesudah tulisan memuat tulisan itu", async () => {
    const repo = createPostgresRepository({ fixtures: true, db: () => pool });
    const id = (await repo.getOrders("store-demo"))[0]!.id;
    const amount = async () => (await repo.getOrders("store-demo")).find((o) => o.id === id)!.amount;
    const pending: Promise<void>[] = [];
    for (let i = 1; i <= 15; i++) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("update orders set goods_net = $3, invoice_total = $3 where store_id = $1 and external_id = $2", [store, id, 1000 + i]);
        await c.query("update order_items set line_net = $3 where store_id = $1 and order_id = (select id from orders where store_id = $1 and external_id = $2)", [store, id, 1000 + i]);
        await c.query("commit");
      } finally {
        c.release();
      }
      // Tidak ditunggu dulu: pemuatan sebelumnya masih jalan saat tulisan berikutnya masuk.
      pending.push(amount().then((n) => expect(n).toBeGreaterThanOrEqual(1000 + i)));
      pending.push(amount().then((n) => expect(n).toBeGreaterThanOrEqual(1000 + i)));
      await new Promise((r) => setTimeout(r, i % 3));
    }
    await Promise.all(pending);
    expect(await amount()).toBe(1015);
  });

  it("agregat: tanggal yang dikotori lagi selama pembangunan tetap dipakai dan memuat tulisan sebelum panggilan", async () => {
    const day = "2026-12-05";
    const touch = (status: string) => pool.query("update orders set order_status = $3 where id = (select id from orders where store_id = $1 and paid_on = $2 order by external_id limit 1)", [store, day, status]);
    await touch("shipped");
    // Tulisan kedua masuk tepat sesudah pembangunan di-commit, sebelum pemeriksaan akhir.
    let injected = false;
    const racing = new Proxy(pool, {
      get(target, key) {
        if (key === "connect")
          return async () => {
            const c: PoolClient = await target.connect();
            const query = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
            const release = c.release.bind(c);
            return Object.assign(Object.create(c) as PoolClient, {
              query: async (...a: unknown[]) => {
                const out = await query(...a);
                if (a[0] === "COMMIT" && !injected) {
                  injected = true;
                  await touch("completed");
                }
                return out;
              },
              release,
            });
          };
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    expect(await ensureAggregates(racing, store, day, day)).toBe(true);
    expect(injected).toBe(true);
    const r = await pool.query<{ behind: boolean }>("select built_gen < dirty_gen as behind from agg_days where store_id = $1 and day = $2", [store, day]);
    expect(r.rows[0]!.behind).toBe(true);
  });
});
