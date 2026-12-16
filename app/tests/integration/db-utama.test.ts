import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, loadMigrations } from "../../scripts/lib/migrate";
import { assertSafeDatabaseUrl, resolveDatabaseUrl } from "../../src/server/db/url";

// Memeriksa DB uji utama (ngajigaes_test) hasil `npm run db:migrate && npm run db:seed:test`,
// yaitu perintah yang dipakai pengembang. Dilewati bila DB itu belum dimigrasi.
describe("DB uji utama (db:migrate + db:seed:test)", async () => {
  const url = resolveDatabaseUrl();
  assertSafeDatabaseUrl(url ?? "postgres://x@127.0.0.1:54329/x");
  let state: "ok" | "belum-migrasi" = "belum-migrasi";
  let c: Client | undefined;
  if (url) {
    c = new Client({ connectionString: url });
    await c.connect();
    const r = await c.query("select to_regclass('public.schema_migrations') as t");
    if (r.rows[0].t) state = "ok";
    else await c.end();
  }

  it.skipIf(state !== "ok")("semua migrasi terpasang dan seed berisi dua toko, 995 + 40 order, 523 lunas 1-15 Des", async () => {
    const applied = (await c!.query<{ name: string }>("select name from schema_migrations order by name")).rows.map((r) => r.name);
    const files = loadMigrations(MIGRATIONS_DIR).map((f) => f.name);
    for (const f of files) expect(applied).toContain(f);
    const seeded = await c!.query("select count(*)::int as n from stores");
    if (seeded.rows[0].n === 0) throw new Error("Migrasi ada tetapi data uji kosong. Jalankan: npm run db:seed:test");
    const r = await c!.query(
      `select s.code, count(*)::int as n,
              count(*) filter (where o.paid_on between '2026-12-01' and '2026-12-15')::int as paid,
              coalesce(sum(o.goods_net) filter (where o.paid_on between '2026-12-01' and '2026-12-15'), 0)::text as rp
         from orders o join stores s on s.id = o.store_id group by s.code order by s.code`,
    );
    expect(r.rows).toEqual([
      { code: "store-b", n: 40, paid: 35, rp: "3138000" },
      { code: "store-demo", n: 995, paid: 523, rp: "52007000" },
    ]);
    await c!.end();
  });
});
