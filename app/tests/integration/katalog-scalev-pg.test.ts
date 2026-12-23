// Sinkron katalog Scalev ke PostgreSQL: produk baru draft, idempoten, data internal tidak ditimpa, varian hilang
// ditandai, dry-run dan kegagalan tidak menulis, koneksi live lewat fetch tiruan, dan impor YAML tidak menggandakan.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { impor } from "../../scripts/aktivasi/jalankan";
import { migrate } from "../../scripts/lib/migrate";
import { katalogSintetis } from "../../src/server/scalev/catalog";
import { rencanaNyata, sinkronSemuaToko, sinkronToko, type TokoKatalog } from "../../src/server/scalev/catalog-sync";
import { PgWoowaStore } from "../../src/server/woowa/pg";
import { scheduleCatalogJob } from "../../workers/scalev";
import { connect, one, tempDatabase } from "./helpers";
import { cloneSeeded, fx, ingest, uid, type ScalevCtx } from "./scalev-helpers";

const TEST = { mode: "test" as const, connectorsEnabled: false };
const LIVE = { mode: "live" as const, connectorsEnabled: true };
process.env.NG_TEST_SCALEV_KEY = "kunci-baca-tiruan";
process.env.NG_KATALOG_FIXTURE = "1";

describe("sinkron katalog", () => {
  let ctx: ScalevCtx;
  let toko: TokoKatalog;
  let tokoB: TokoKatalog;
  const q = async <R extends object>(sql: string, v: unknown[] = []) => (await ctx.pool.query<R>(sql, v)).rows;
  const produk = (variant: string) =>
    q<Record<string, string | null>>(
      `select p.sku, p.name, p.price::text, p.readiness, p.sales_status, m.source, m.jenis, (m.missing_at is not null)::text as hilang
         from product_map m join products p on p.id = m.product_id where m.store_id = $1 and m.external_variant_id = $2`,
      [toko.id, variant],
    ).then((r) => r[0]);
  const jumlah = async () =>
    (await q<{ p: number; m: number; s: number; a: number; o: number }>(
      "select (select count(*)::int from products) p, (select count(*)::int from product_map) m, (select count(*)::int from sync_runs) s, (select count(*)::int from audit_log) a, (select count(*)::int from change_outbox) o",
    ))[0]!;

  /** Katalog live tiruan: fetch dipalsukan, koneksi toko diubah menjadi live dengan rahasia dari env. */
  let katalog: unknown = null;
  let status = 200;
  const fetchImpl = (async (u: URL | string) => {
    expect(String(u)).toContain("store_id=store_simdemo");
    return new Response(JSON.stringify(katalog), { status, headers: { "retry-after": "0" } });
  }) as typeof fetch;
  const live = (terapkan = true) => sinkronToko(ctx.pool, toko, { env: LIVE, terapkan, fetchImpl });
  const item = (id: string, name: string, price: number | null, variant = id) => ({ id: `P${id}`, name, item_type: "digital", label: "E-book", variants: [{ id: variant, price }] });

  beforeAll(async () => {
    ctx = await cloneSeeded();
    const t = await q<TokoKatalog>("select id, code, external_id from stores order by code");
    toko = t.find((x) => x.code === "store-demo")!;
    tokoB = t.find((x) => x.code === "store-b")!;
  });
  afterAll(async () => {
    await ctx.drop();
  });

  it("dry-run menghitung tanpa menulis apa pun", async () => {
    const sebelum = await jumlah();
    const r = await sinkronToko(ctx.pool, toko, { env: TEST, terapkan: false });
    expect(r).toMatchObject({ disimpan: false, simulasi: true, varian: 4, baru: 4, berubah: 0, hilang: 0, tidak_cocok: 6 });
    expect(await jumlah()).toEqual(sebelum);
  });

  it("tanpa NG_KATALOG_FIXTURE katalog contoh tidak bisa diterapkan; dry-run tetap boleh", async () => {
    const sebelum = await jumlah();
    delete process.env.NG_KATALOG_FIXTURE;
    try {
      await expect(sinkronToko(ctx.pool, toko, { env: TEST, terapkan: true })).rejects.toThrow("Penerapan katalog hanya di APP_MODE=live. Untuk melihat katalog Scalev nyata di staging: npm run katalog:scalev -- --sumber=scalev (baca saja)");
      expect((await sinkronSemuaToko(ctx.pool, { env: TEST, terapkan: true })).hasil).toEqual([]);
      expect(await sinkronToko(ctx.pool, toko, { env: TEST, terapkan: false })).toMatchObject({ disimpan: false, baru: 4 });
      expect(await jumlah()).toEqual(sebelum);
    } finally {
      process.env.NG_KATALOG_FIXTURE = "1";
    }
  });

  it("varian baru menjadi produk draft tidak aktif; order lama yang menunggu ikut terhubung; idempoten", async () => {
    const order = uid("KAT");
    await ingest(ctx, fx("payment-received", order, uid("evt"), { data: { created_at: "2026-12-10T09:00:00+07:00", goods_net: 49000, invoice_total: 49000, order_status: "confirmed", items: [{ line_id: "L1", variant_id: "SIM-V1", quantity: 1, net: 49000 }] } }));

    const r = await sinkronToko(ctx.pool, toko, { env: TEST, terapkan: true });
    expect(r).toMatchObject({ disimpan: true, baru: 4, berubah: 0, hilang: 0 });
    expect(await produk("SIM-V1")).toEqual({ sku: "SCV-SIM-V1", name: "Adab Harian (contoh simulasi)", price: "49000", readiness: "draft", sales_status: "inactive", source: "scalev", jenis: "E-book", hilang: "false" });
    expect((await produk("SIM-V3"))!.name).toBe("Belajar Tahsin (contoh simulasi) · Pendampingan");
    expect((await q("select 1 from order_items where store_id = $1 and external_variant_id = 'SIM-V1' and product_id is null", [toko.id]))).toHaveLength(0);

    const sebelum = await jumlah();
    const lagi = await sinkronToko(ctx.pool, toko, { env: TEST, terapkan: true });
    expect(lagi).toMatchObject({ baru: 0, berubah: 0, hilang: 0 });
    const sesudah = await jumlah();
    expect([sesudah.p, sesudah.m, sesudah.o]).toEqual([sebelum.p, sebelum.m, sebelum.o]);
    expect(sesudah.s).toBe(sebelum.s + 1); // waktu sinkron tetap tercatat
  });

  it("varian yang sama di toko lain memakai produk yang sama", async () => {
    const sebelum = await jumlah();
    expect(await sinkronToko(ctx.pool, tokoB, { env: TEST, terapkan: true })).toMatchObject({ baru: 4 });
    expect((await jumlah()).p).toBe(sebelum.p);
  });

  it("--sumber=scalev: rencana dari katalog nyata (klien tiruan) dengan kecocokan varian order, tanpa menulis", async () => {
    const dipanggil: (string | null)[] = [];
    const client = {
      listProducts: async (a: { storeId: string | null }) => {
        dipanggil.push(a.storeId);
        return { data: [item("SIM-V1", "Adab Harian Nyata", 59000), item("900", "Produk Baru", 10000)], next_cursor: null };
      },
      getProduct: async () => null,
    };
    const sebelum = await jumlah();
    const r = await rencanaNyata(ctx.pool, client, { env: TEST, kode: "store-demo" });
    expect(dipanggil).toEqual(["sim-store-demo"]);
    expect(r.galat).toEqual([]);
    expect(r.hasil[0]).toMatchObject({
      simulasi: false, disimpan: false, baru: 1, berubah: 1, hilang: 3, filter_toko: "sim-store-demo",
      rincian: { baru: ["Produk Baru"], berubah: ["Adab Harian Nyata"] },
    });
    const varianOrder = (await q<{ v: string }>("select distinct external_variant_id as v from order_items where store_id = $1", [toko.id])).map((x) => x.v);
    expect(r.hasil[0]!.varian_order).toEqual({ total: varianOrder.length, cocok: varianOrder.filter((v) => v === "SIM-V1" || v === "900").length });
    expect(r.hasil[0]!.varian_order.cocok).toBeGreaterThan(0);
    expect(await jumlah()).toEqual(sebelum);
    // Katalog nyata tidak bisa diterapkan di luar live, juga dengan flag fixture.
    await expect(sinkronToko(ctx.pool, toko, { env: TEST, terapkan: true, katalog: await katalogSintetis() })).rejects.toThrow(/hanya di APP_MODE=live/);
    await expect(rencanaNyata(ctx.pool, client, { env: TEST, storeId: "9" })).rejects.toThrow(/--toko/);
    expect((await rencanaNyata(ctx.pool, { ...client, listProducts: async () => ({ data: [], next_cursor: null }) }, { env: TEST, kode: "store-demo" })).galat[0]!.pesan).toMatch(/kosong/);
  });

  it("skrip: tanpa token galat jelas, --terapkan ditolak bersama --sumber, dry-run biasa berlabel sintetis", () => {
    const skrip = (...args: string[]) =>
      spawnSync("node_modules/.bin/tsx", ["scripts/katalog-scalev.ts", ...args], { env: { ...process.env, APP_MODE: "test", DATABASE_URL: ctx.url, SCALEV_API_KEY: "" }, encoding: "utf8" });
    const tanpaToken = skrip("--sumber=scalev");
    expect(tanpaToken.status).toBe(1);
    expect(tanpaToken.stderr).toContain("SCALEV_API_KEY belum ada");
    expect(skrip("--sumber=scalev", "--terapkan").stderr).toContain("tanpa --terapkan");
    expect(skrip("--toko", "store-demo").stdout).toContain("katalog SINTETIS, bukan data Scalev");
  });

  it("live: nama dan harga diperbarui, data internal tidak ditimpa, varian hilang hanya ditandai", async () => {
    // ID fixture "sim-store-demo" bukan bentuk ID Scalev; jalur HTTP memvalidasinya.
    await q("update stores set external_id = 'store_simdemo' where id = $1", [toko.id]);
    toko = { ...toko, external_id: "store_simdemo" };
    await q("update connections set mode = 'live', secret_ref = 'env:NG_TEST_SCALEV_KEY', capabilities = '{\"api_base\": \"https://scalev.tiruan/v3\"}' where store_id = $1 and provider = 'scalev'", [toko.id]);
    await q("update products set readiness = 'ready', sales_status = 'active', checklist = '{\"delivery\": true}', attributes = '{\"color\": \"#000000\"}' where sku = 'SCV-SIM-V1'");

    // "0" adalah pemetaan manual hasil seed: diambil alih lewat ID varian.
    katalog = { data: [item("SIM-V1", "Adab Harian Edisi 2", 59000), item("0", "Nama dari Scalev", 111000)], next_cursor: null };
    const r = await live();
    expect(r).toMatchObject({ simulasi: false, baru: 0, berubah: 2, hilang: 3, tidak_cocok: 5 });
    expect(await produk("SIM-V1")).toMatchObject({ name: "Adab Harian Edisi 2", price: "59000", readiness: "ready", sales_status: "active", hilang: "false" });
    expect(await q("select checklist, attributes from products where sku = 'SCV-SIM-V1'")).toEqual([{ checklist: { delivery: true }, attributes: { color: "#000000" } }]);
    expect(await produk("0")).toMatchObject({ sku: "SIM-STORE-DEMO-0", name: "Nama dari Scalev", price: "111000", source: "scalev" });
    expect(await produk("SIM-V2")).toMatchObject({ source: "scalev", hilang: "true" });
    expect(await produk("1")).toMatchObject({ source: "manual", hilang: "false" }); // pemetaan manual tidak ditandai

    // tanpa harga: harga lokal dipertahankan; varian yang muncul lagi dipulihkan
    katalog = { data: [item("SIM-V1", "Adab Harian Edisi 2", null), item("0", "Nama dari Scalev", 111000), item("SIM-V2", "Tahsin", 99000)], next_cursor: null };
    expect(await live()).toMatchObject({ hilang: 0, berubah: 2, tanpa_harga: 1 });
    expect(await produk("SIM-V1")).toMatchObject({ price: "59000" });
    expect(await produk("SIM-V2")).toMatchObject({ hilang: "false" });
  });

  it("pemilih produk siaran: hanya produk toko itu, dengan jenis dan tanda hilang", async () => {
    await q("update product_map set missing_at = now() where store_id = $1 and external_variant_id = 'SIM-V2'", [toko.id]);
    const nama = (await new PgWoowaStore(ctx.pool, toko.id).listProducts()).map((p) => p.name);
    expect(nama).toContain("Adab Harian Edisi 2 · E-book");
    expect(nama).toContain("Tahsin · E-book (hilang di Scalev)");
    expect(nama).toHaveLength((await q("select 1 from product_map where store_id = $1", [toko.id])).length);
    await q("update product_map set missing_at = null where store_id = $1 and external_variant_id = 'SIM-V2'", [toko.id]);
  });

  it("gagal (respons tak dikenal, katalog kosong, 500): tidak ada produk berubah, run gagal tercatat", async () => {
    const sebelum = await jumlah();
    for (const [body, kode, pesan] of [[{ aneh: true }, 200, /tidak dikenal/], [{ data: [], next_cursor: null }, 200, /kosong/], [{}, 500, /membalas 500/]] as const) {
      katalog = body;
      status = kode;
      await expect(live()).rejects.toThrow(pesan);
    }
    status = 200;
    const sesudah = await jumlah();
    expect([sesudah.p, sesudah.m, sesudah.o]).toEqual([sebelum.p, sebelum.m, sebelum.o]);
    expect((await q<{ n: number }>("select count(*)::int n from sync_runs where status = 'failed'"))[0]!.n).toBe(3);
  });

  it("live hanya lewat koneksi live, konektor menyala dan ID toko Scalev", async () => {
    await expect(sinkronToko(ctx.pool, toko, { env: { mode: "live", connectorsEnabled: false }, terapkan: true })).rejects.toThrow(/CONNECTORS_ENABLED/);
    await expect(sinkronToko(ctx.pool, tokoB, { env: LIVE, terapkan: true })).rejects.toThrow(/koneksi Scalev live/);
    await expect(sinkronToko(ctx.pool, { ...toko, external_id: null }, { env: LIVE, terapkan: true, fetchImpl })).rejects.toThrow(/id_scalev/);
    // Semua toko di live = hanya yang punya koneksi live.
    katalog = { data: [item("SIM-V1", "Adab Harian Edisi 2", null)], next_cursor: null };
    const r = await sinkronSemuaToko(ctx.pool, { env: LIVE, terapkan: false, fetchImpl });
    expect(r.hasil.map((h) => h.toko)).toEqual(["store-demo"]);
    expect(r.galat).toEqual([]);
  });

  it("job harian hanya dijadwalkan bila konektor menyala, sekali per hari", async () => {
    const now = new Date("2026-12-22T01:00:00Z");
    expect(await scheduleCatalogJob(ctx.pool, now, { connectorsEnabled: false })).toBe(false);
    expect(await scheduleCatalogJob(ctx.pool, now, { connectorsEnabled: true })).toBe(true);
    expect(await scheduleCatalogJob(ctx.pool, now, { connectorsEnabled: true })).toBe(false);
  });
});

describe("impor keputusan setelah dan sebelum sinkron", () => {
  const contoh = readFileSync(resolve(__dirname, "../../../eksekusi/keputusan/keputusan.contoh.yaml"), "utf8");
  let db: Awaited<ReturnType<typeof tempDatabase>>;
  let c: Client;
  let env: Record<string, string>;
  let kode: string;
  let varian: [string, string][];
  const sinkron = async () => {
    const t = (await c.query<TokoKatalog>("select id, code, external_id from stores where code = $1", [kode])).rows[0]!;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: db.url });
    try {
      await c.query("insert into connections (store_id, provider, mode, secret_ref, capabilities) values ($1, 'scalev', 'live', 'env:NG_TEST_SCALEV_KEY', '{\"api_base\": \"https://scalev.tiruan/v3\", \"store_id\": \"9\"}') on conflict do nothing", [t.id]);
      const data = varian.map(([sku, v]) => ({ id: `P-${sku}`, name: `Scalev ${sku}`, item_type: "digital", variants: [{ id: v, price: 12345 }] }));
      return await sinkronToko(pool, t, { env: LIVE, terapkan: true, fetchImpl: (async () => Response.json({ data, next_cursor: null })) as typeof fetch });
    } finally {
      await pool.end();
    }
  };

  beforeAll(async () => {
    db = await tempDatabase(inject("serverUrl"));
    await migrate(db.url);
    c = await connect(db.url);
    env = { APP_MODE: "test", DATABASE_URL: db.url };
    // Ambil toko dan ID varian dari berkas contoh sendiri, lewat impor dry-run tidak cukup: urai langsung.
    const { periksaBerkas } = await import("../../scripts/aktivasi/skema");
    const k = periksaBerkas(contoh).data!;
    kode = k["B1.1"][0]!.kode;
    varian = k["B3.1"].flatMap((p) => (p.varian_scalev[kode] ? [[p.sku, p.varian_scalev[kode]] as [string, string]] : []));
    // Toko harus ada sebelum sinkron pertama.
    await c.query("insert into stores (code, name) values ($1, $2)", [kode, k["B1.1"][0]!.nama]);
  });
  afterAll(async () => {
    await c.end();
    await db.drop();
  });

  it("produk hasil sinkron dipakai ulang lewat ID varian, nama dan harga ikut Scalev, tidak ada duplikat", async () => {
    expect(await sinkron()).toMatchObject({ baru: varian.length });
    const n = (await one<{ n: number }>(c, "select count(*)::int n from products")).n;

    const h = await impor(contoh, { terapkan: true, env });
    expect(h.perubahan.filter((p) => p.butir === "B3.1").map((p) => p.teks).filter((t) => t.startsWith("buat"))).toEqual([]);
    expect(h.catatan.some((x) => x.includes("mengikuti nama/harga Scalev"))).toBe(true);
    const tersinkron = (await c.query("select p.sku, p.price::int as price, p.sales_status from product_map m join products p on p.id = m.product_id join stores s on s.id = m.store_id where s.code = $1 and m.source = 'scalev' order by p.sku", [kode])).rows;
    expect(tersinkron).toEqual(varian.map(([sku]) => ({ sku, price: 12345, sales_status: "active" })).sort((a, b) => a.sku.localeCompare(b.sku)));
    expect((await one<{ n: number }>(c, "select count(*)::int n from products")).n).toBeGreaterThanOrEqual(n);
    expect((await one<{ n: number }>(c, "select count(*)::int n from products where sku like 'SCV-%' and id in (select product_id from product_map m join stores s on s.id = m.store_id where s.code = $1)", [kode])).n).toBe(0);
    // HPP dari berkas tetap masuk
    expect((await one<{ n: number }>(c, "select count(distinct product_id)::int n from cost_versions")).n).toBeGreaterThan(0);

    // diulang: tidak ada perubahan produk
    expect((await impor(contoh, { terapkan: true, env })).perubahan.filter((p) => p.butir === "B3.1")).toEqual([]);
    expect(await sinkron()).toMatchObject({ baru: 0, hilang: 0 });
  });
});
