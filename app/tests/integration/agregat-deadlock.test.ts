// Urutan kunci agg_days (migrasi 0971) dan retry 40P01 (withTxRetry).
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { RANGES, snapshot, storesOf, type Store } from "../../scripts/lib/setara";
import { withTx, withTxRetry } from "../../src/server/db/tx";
import { tempDatabase } from "./helpers";

const serverUrl = inject("serverUrl");
const D1 = "2026-12-02"; // hari order dibuat
const D2 = "2026-12-05"; // hari lunas

describe("agregat harian: tanpa deadlock antar penulis", () => {
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let pool: Pool;
  let demo: Store;

  beforeAll(async () => {
    db = await tempDatabase(serverUrl);
    await migrate(db.url);
    await seedTestData(db.url, Object.fromEntries(SEED_USERS.map((u) => [u.login, "sandi-uji-deadlock-123456"])));
    pool = new Pool({ connectionString: db.url });
    demo = (await storesOf(pool)).find((s) => s.code === "store-demo")!;
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  const unpaid = async (ext: string): Promise<string> =>
    (
      await pool.query<{ id: string }>(
        `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, goods_net, invoice_total)
         values ($1, $2, $3, 'pending', 'unpaid', 1000, 1000) returning id`,
        [demo.id, ext, `${D1}T12:00:00+07:00`],
      )
    ).rows[0]!.id;
  const pay = (tx: PoolClient, id: string) => tx.query("update orders set payment_status = 'paid', paid_at = $2 where id = $1", [id, `${D2}T12:00:00+07:00`]);
  const waiting = async (n: number): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      const r = await pool.query<{ n: number }>("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
      if (r.rows[0]!.n >= n) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`Tidak ada ${n} transaksi yang menunggu kunci.`);
  };

  /** Penjaga memegang hari D1; `first` lalu `second` COMMIT bersamaan; penjaga dilepas. Keduanya harus sukses. */
  async function race(first: (tx: PoolClient) => Promise<unknown>, second: (tx: PoolClient) => Promise<unknown>): Promise<void> {
    await pool.query("select ng_agg_mark($1, $2), ng_agg_mark($1, $3)", [demo.id, D1, D2]);
    const gate = await pool.connect();
    let done: Promise<PromiseSettledResult<unknown>[]>;
    try {
      await gate.query("begin");
      await gate.query("select 1 from agg_days where store_id = $1 and day = $2 for update", [demo.id, D1]);
      const a = withTx(first, pool);
      a.catch(() => undefined);
      await waiting(1);
      const b = withTx(second, pool);
      done = Promise.allSettled([a, b]);
      await waiting(2);
    } finally {
      await gate.query("rollback");
      gate.release();
    }
    expect((await done).map((r) => (r.status === "fulfilled" ? "ok" : String(r.reason)))).toEqual(["ok", "ok"]);
    for (const [from, to] of RANGES) expect(await snapshot(pool, demo, from, to, true)).toEqual(await snapshot(pool, demo, from, to, false));
  }

  it("unpaid jadi lunas bersamaan dengan order yang langsung disisipkan lunas", async () => {
    const id = await unpaid("DL-A");
    await race(
      (tx) => pay(tx, id),
      (tx) =>
        tx.query(
          `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total)
           values ($1, 'DL-B', $2, 'confirmed', 'paid', $3, 2000, 2000)`,
          [demo.id, `${D1}T13:00:00+07:00`, `${D2}T13:00:00+07:00`],
        ),
    );
  });

  it("unpaid jadi lunas bersamaan dengan perubahan item order lunas (pasangan hari sama)", async () => {
    const paid = await unpaid("DL-C");
    await pool.query("insert into order_items (store_id, order_id, external_line, qty, line_net) values ($1, $2, 'L1', 1, 1000)", [demo.id, paid]);
    await withTx((tx) => pay(tx, paid), pool);
    const other = await unpaid("DL-D");
    await race(
      (tx) => pay(tx, other),
      async (tx) => {
        await tx.query("update order_items set qty = 2 where order_id = $1", [paid]);
        await tx.query("update orders set order_status = 'shipped' where id = $1", [paid]);
      },
    );
  });

  it("withTxRetry: korban 40P01 diulang dan sukses; galat lain tidak diulang", async () => {
    let tries = 0;
    let arrived = 0;
    let open!: () => void;
    const both = new Promise<void>((r) => (open = r));
    const cross = (x: number, y: number) =>
      withTxRetry(async (tx) => {
        tries++;
        await tx.query("select pg_advisory_xact_lock($1)", [x]);
        if (++arrived === 2) open();
        await both;
        await tx.query("select pg_advisory_xact_lock($1)", [y]);
      }, pool);
    await Promise.all([cross(1, 2), cross(2, 1)]);
    expect(tries).toBe(3);

    let n = 0;
    await expect(
      withTxRetry(async (tx) => {
        n++;
        await tx.query("select 1/0");
      }, pool),
    ).rejects.toThrow(/division/);
    expect(n).toBe(1);
  });
});
