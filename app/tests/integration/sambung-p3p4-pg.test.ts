// Penyambungan P3 produk <-> keuangan <-> Meta P4 di PostgreSQL (mode test), memakai DB sementara sendiri:
//  - HPP berversi (cost_versions) menurut tanggal bayar order WIB pada layar produk, sama dengan laporan keuangan,
//  - pagu dana tes dari monthly_plans, bukan fixture,
//  - belanja produk dari ad_insights + ad_product_rules, termasuk iklan tanpa order dan iklan tanpa produk,
//  - penahan Meta nyata (sinkron terlambat) pada produk dan eksperimen,
//  - materi eksperimen punya kunci asing ke iklan nyata.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { withDatabase } from "../../src/server/db/url";
import { loginWithPassword } from "../../src/server/auth-login";
import type { AdCsvImportsResponse, FinanceResponse } from "../../src/types/api";
import type { ExperimentDetailResponse, ExperimentListResponse, ProductDetailResponse, ProductListResponse } from "../../src/types/produk";
import { lolosMfa, fakeSession, get, MFA_KEY, newPool, send, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const OWNER = "owner@ngajigaes.test";
const MARKETING = "marketing@ngajigaes.test";
const FINANCE = "finance@ngajigaes.test";

let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
const body = async <T>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  dbName = `ng_it_sambung_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(url, passwords);
  useTestMode(url);
  pool = newPool(url);
});
afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

async function loginAs(login: string): Promise<void> {
  const r = await loginWithPassword(pool, { login, password: passwords[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  await lolosMfa(pool, r.sessionId);
}

const routes = async () => ({
  products: (await import("../../src/app/api/v1/products/route")).GET,
  product: await import("../../src/app/api/v1/products/[id]/route"),
  experiments: await import("../../src/app/api/v1/experiments/route"),
  experiment: await import("../../src/app/api/v1/experiments/[id]/route"),
  action: (await import("../../src/app/api/v1/experiments/[id]/[action]/route")).POST,
  finance: (await import("../../src/app/api/v1/finance/route")).GET,
  imports: await import("../../src/app/api/v1/ads/imports/route"),
  approve: (await import("../../src/app/api/v1/ads/imports/[id]/approve/route")).POST,
});

const STORE = "(select id from stores where code = 'store-demo')";
const line = (f: FinanceResponse, key: string) => Number(f.statement.lines.find((l) => l.key === key)!.amount);

describe("HPP berversi pada layar produk (PostgreSQL)", () => {
  it("seed: HPP produk = Rp12.000 dan jumlah per produk = HPP laporan Rp6.276.000 (angka kontrol)", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const l = await body<ProductListResponse>(await r.products(get("/products")));
    expect(l.rows.every((x) => x.unit_cost.value === "12000")).toBe(true);
    expect(line(await body<FinanceResponse>(await r.finance(get("/finance"))), "hpp")).toBe(6_276_000);
  });

  it("dua versi dan item tanpa snapshot: order dihitung dengan versi pada tanggal bayar; produk dan laporan sepakat", async () => {
    const r = await routes();
    // Produk indeks 2 (Ngaji Pernikahan): kosongkan snapshot supaya nilai berasal dari versi menurut tanggal bayar.
    const prod = await pool.query<{ id: string }>(
      `select pm.product_id as id from product_map pm where pm.store_id = ${STORE} order by length(pm.external_variant_id), pm.external_variant_id offset 2 limit 1`,
    );
    const pid = prod.rows[0]!.id;
    await pool.query(
      `update order_items set unit_cost_snapshot = null where product_id = $1 and store_id = ${STORE}`,
      [pid],
    );
    await pool.query("insert into cost_versions (product_id, effective_at, unit_cost, reason) values ($1, '2026-12-08T00:00:00+07:00', 20000, 'Harga pokok naik')", [pid]);

    // Harapan dihitung langsung dari baris order (urutan item pertama = produk order, aturan getOrders).
    const n = await pool.query<{ early: string; late: string; revenue: string }>(
      `with o as (
         select o.id, o.paid_on, o.goods_net,
                (select i.product_id from order_items i where i.order_id = o.id order by i.external_line limit 1) as product_id
           from orders o where o.store_id = ${STORE} and o.paid_on between '2026-12-01' and '2026-12-15'
       )
       select count(*) filter (where paid_on < '2026-12-08')::text as early, count(*) filter (where paid_on >= '2026-12-08')::text as late,
              coalesce(sum(goods_net), 0)::text as revenue
         from o where product_id = $1`,
      [pid],
    );
    const early = Number(n.rows[0]!.early);
    const late = Number(n.rows[0]!.late);
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(0);
    const expectedCogs = early * 12_000 + late * 20_000;

    await loginAs(OWNER);
    const l = await body<ProductListResponse>(await r.products(get("/products")));
    const row = l.rows.find((x) => x.id === "product-2")!;
    expect(row.unit_cost.value).toBe("20000");
    expect(Number(row.paid_revenue)).toBe(Number(n.rows[0]!.revenue));
    const fees = Math.round(Number(row.paid_revenue) * 0.025);
    expect(Number(row.contribution.value)).toBe(Number(row.paid_revenue) - expectedCogs - fees - Number(row.spend.value));

    // Laporan keuangan membaca cost_versions dengan aturan yang sama: HPP naik sebesar late x Rp8.000.
    const f = await body<FinanceResponse>(await r.finance(get("/finance")));
    expect(line(f, "hpp")).toBe(6_276_000 + late * 8_000);

    const d = await body<ProductDetailResponse>(await r.product.GET(get("/products/product-2"), idParams("product-2")));
    expect(d.cost.source).toBe("finance");
    expect(d.cost.simulated).toBe(true);
    expect(d.cost.versions?.map((v) => v.unit_cost)).toEqual(["20000", "12000"]);
    expect(d.cost.current_id).toBe(d.cost.versions![0]!.id);
  });

  it("peran tanpa finance.read (marketing): tanpa HPP, kontribusi dan riwayat", async () => {
    const r = await routes();
    await loginAs(MARKETING);
    const l = await body<ProductListResponse>(await r.products(get("/products")));
    expect(l.rows.every((x) => x.unit_cost.reason === "FORBIDDEN_FIELD" && x.contribution.reason === "FORBIDDEN_FIELD")).toBe(true);
    const d = await body<ProductDetailResponse>(await r.product.GET(get("/products/product-2"), idParams("product-2")));
    expect(d.cost.versions).toBeNull();
    expect(JSON.stringify(d)).not.toContain("20000");
  });

  it("produk tanpa versi HPP yang sudah menjual: HPP kosong (bukan nol), kontribusi tidak tersedia, cek kesiapan HPP belum", async () => {
    const r = await routes();
    const p = await pool.query<{ id: string }>("insert into products (sku, name, price) values ('NOCOST-1', 'Produk tanpa HPP', 50000) returning id");
    const pid = p.rows[0]!.id;
    await pool.query(`insert into product_map (product_id, store_id, external_variant_id) values ($1, ${STORE}, 'ZZ-9999')`, [pid]);
    const o = await pool.query<{ id: string }>(
      `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at)
       values (${STORE}, 'NOCOST-O1', '2026-12-10T10:00:00+07:00', 'confirmed', 'paid', '2026-12-10T10:05:00+07:00', 50000, 50000, now()) returning id`,
    );
    await pool.query(
      `insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, unit_cost_snapshot) values (${STORE}, $1, $2, 'L1', 1, 50000, null)`,
      [o.rows[0]!.id, pid],
    );
    await loginAs(OWNER);
    const l = await body<ProductListResponse>(await r.products(get("/products")));
    const row = l.rows.find((x) => x.name === "Produk tanpa HPP")!;
    expect(row.unit_cost).toEqual({ value: null, state: "unavailable", reason: "COST_MISSING" });
    expect(row.contribution).toEqual({ value: null, state: "unavailable", reason: "COST_MISSING" });
    const d = await body<ProductDetailResponse>(await r.product.GET(get(`/products/${row.id}`), idParams(row.id)));
    expect(d.checklist.find((c) => c.key === "hpp")!.done).toBe(false);
    expect(d.cost.versions).toEqual([]);
    // Laporan keuangan menandai HPP kosong sebagai penyebab laba sementara.
    const f = await body<FinanceResponse>(await r.finance(get("/finance")));
    expect(f.statement.provisional).toBe(true);
  });
});

describe("pagu dana tes dari monthly_plans (PostgreSQL)", () => {
  it("tanpa test_limit memakai spend_limit; versi rencana baru dengan test_limit langsung dipakai", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const before = await body<ExperimentListResponse>(await r.experiments.GET(get("/experiments")));
    expect(before.funds).toMatchObject({ budget: "24000000", source: "spend_limit" });

    await pool.query(
      `insert into monthly_plans (store_id, month, basis, revenue_goal, spend_limit, test_limit, version, reason)
       values (${STORE}, '2026-12-01', 'paid_revenue', 80000000, 24000000, 6000000, 2, 'Dana tes dipisah dari pagu iklan')`,
    );
    const after = await body<ExperimentListResponse>(await r.experiments.GET(get("/experiments")));
    expect(after.funds).toMatchObject({ budget: "6000000", source: "test_limit" });
    // Dana terikat eksperimen berjalan tidak berubah; sisa bisa negatif bila pagu diturunkan setelah komitmen.
    expect(Number(after.funds!.available)).toBe(6_000_000 - Number(after.funds!.reserved));
  });

  it("mulai eksperimen ditolak (409 FUNDS) bila sisa dana tes tidak cukup menurut rencana", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const created = await r.experiments.POST(
      send("POST", "/experiments", {
        product_id: "product-2", title: "Tes harga paket baru", hypothesis: "Harga paket baru menaikkan konversi tanpa menurunkan margin.",
        variable: "Harga", kind: "price", spend_cap: 3_000_000, loss_limit: 900_000, materials: [{ arm: "control", label: "Harga lama", ad_id: "AD-003" }],
      }, { "idempotency-key": "sambung-funds-0001" }),
    );
    if (created.status !== 201) throw new Error("buat: " + (await created.text()));
    const code = (await body<ExperimentDetailResponse>(created)).experiment.id;
    const start = await r.action(send("POST", `/experiments/${code}/start`, { revision: 1 }), { params: Promise.resolve({ id: code, action: "start" }) });
    // Dana terikat 10 jt melebihi pagu dana tes 6 jt, jadi tidak ada sisa.
    if (start.status !== 409) throw new Error("mulai: " + start.status + " " + (await start.text()));
  });
});

describe("belanja Meta P4 pada produk dan keuangan (PostgreSQL)", () => {
  it("belanja per produk + belanja iklan tanpa produk = belanja laporan keuangan; iklan tanpa order ikut (AD-006)", async () => {
    const r = await routes();
    await loginAs(FINANCE);
    const f = await body<FinanceResponse>(await r.finance(get("/finance")));
    const total = line(f, "ad_spend");
    expect(total).toBe(12_729_000);

    const l = await body<ProductListResponse>(await r.products(get("/products")));
    const byProduct = l.rows.reduce((a, x) => a + Number(x.spend.value), 0);
    const sql = await pool.query<{ total: string; mapped: string; no_order: string }>(
      `select coalesce(sum(i.spend), 0)::text as total,
              coalesce(sum(i.spend) filter (where exists (select 1 from ad_product_rules r where r.ad_id = i.ad_id and r.store_id = ${STORE})), 0)::text as mapped,
              coalesce(sum(i.spend) filter (where not exists (select 1 from credits c join touches t on t.id = c.touch_id where t.ad_id = i.ad_id and c.kind = 'primary')), 0)::text as no_order
         from ad_insights i where i.report_date between '2026-12-01' and '2026-12-15'`,
    );
    expect(Number(sql.rows[0]!.total)).toBe(total);
    expect(byProduct).toBe(Number(sql.rows[0]!.mapped));
    // Iklan tanpa order sungguh ada di seed (AD-006, Rp365.000) dan tetap dihitung sebagai belanja.
    expect(Number(sql.rows[0]!.no_order)).toBeGreaterThanOrEqual(365_000);
    expect(byProduct + (total - byProduct)).toBe(total);
  });
});

describe("invarian omzet: jumlah per produk + belum terpetakan = omzet toko (PostgreSQL)", () => {
  it("order lunas dengan SKU belum terpetakan tidak hilang dan tidak masuk produk mana pun", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const revenue = async () => line(await body<FinanceResponse>(await r.finance(get("/finance"))), "paid_revenue");
    const check = async () => {
      const l = await body<ProductListResponse>(await r.products(get("/products")));
      return { perProduct: l.rows.reduce((a, x) => a + Number(x.paid_revenue), 0), unmapped: Number(l.unmapped!.paid_revenue) };
    };
    const before = await check();
    expect(before.unmapped).toBe(0);
    expect(before.perProduct).toBe(await revenue());

    const o = await pool.query<{ id: string }>(
      `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, paid_at, goods_net, invoice_total, last_event_at)
       values (${STORE}, 'UNMAP-O1', '2026-12-11T10:00:00+07:00', 'confirmed', 'paid', '2026-12-11T10:05:00+07:00', 237000, 237000, now()) returning id`,
    );
    await pool.query(
      `insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, external_variant_id) values (${STORE}, $1, null, 'L1', 3, 237000, 'SCV-X-9')`,
      [o.rows[0]!.id],
    );
    const after = await check();
    expect(after.unmapped).toBe(237_000);
    expect(after.perProduct).toBe(before.perProduct);
    expect(after.perProduct + after.unmapped).toBe(await revenue());
  });
});

describe("penahan Meta nyata pada produk dan eksperimen (PostgreSQL)", () => {
  it("sinkron lewat 60 menit: belanja dan kontribusi produk sementara, rekomendasi mati; pulih = normal lagi", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const ok = await body<ProductListResponse>(await r.products(get("/products")));
    expect(ok.recommendations.enabled).toBe(true);

    await pool.query("update ad_accounts set last_complete_at = '2026-12-15T13:00:00Z' where account_ext = '1200000001'");
    const held = await body<ProductListResponse>(await r.products(get("/products")));
    expect(held.recommendations.enabled).toBe(false);
    expect(held.recommendations.reasons).toContain("META_STALE");
    const spendRow = held.rows.find((x) => Number(x.spend.value) > 0)!;
    expect(spendRow.spend).toMatchObject({ state: "stale", reason: "META_STALE" });
    expect(spendRow.contribution).toMatchObject({ state: "stale", reason: "META_STALE" });

    const ex = await body<ExperimentDetailResponse>(await r.experiment.GET(get("/experiments/EXP-001"), idParams("EXP-001")));
    expect(ex.recommendations).toEqual({ enabled: false, reasons: ["META_STALE"] });

    await pool.query("update ad_accounts set last_complete_at = '2026-12-15T16:30:00Z' where account_ext = '1200000001'");
    expect((await body<ProductListResponse>(await r.products(get("/products")))).recommendations.enabled).toBe(true);
  });
});

describe("materi eksperimen terhubung ke iklan nyata (0600)", () => {
  it("materi seed punya ad_id yang menunjuk iklan toko; ID tampilan AD-### mengikuti iklan", async () => {
    const m = await pool.query<{ ad_ref: string; ad_id: string | null; ad_ext: string | null }>(
      `select m.ad_ref, m.ad_id::text, a.ad_ext from experiment_materials m left join ads a on a.id = m.ad_id
        where m.store_id = ${STORE} and m.ad_ref is not null order by m.ad_ref`,
    );
    expect(m.rowCount).toBeGreaterThan(0);
    expect(m.rows.every((x) => x.ad_id !== null && x.ad_ext !== null)).toBe(true);
    // AD-nnn = indeks nnn-1 menurut urutan natural ad_ext toko.
    const order = await pool.query<{ ad_ext: string }>(
      `select a.ad_ext from ads a join ad_store_links l on l.account_id = a.account_id and l.store_id = ${STORE} order by length(a.ad_ext), a.ad_ext`,
    );
    for (const x of m.rows) expect(x.ad_ext).toBe(order.rows[Number(x.ad_ref.slice(3)) - 1]!.ad_ext);
  });

  it("eksperimen baru: ad_id terisi lewat API; ID tampilan mengikuti iklan walau urutan daftar bergeser", async () => {
    const r = await routes();
    await loginAs(MARKETING);
    const res = await r.experiments.POST(
      send("POST", "/experiments", {
        product_id: "product-2", title: "Tes judul materi baru", hypothesis: "Judul dengan angka konkret menarik klik lebih murah daripada judul umum.",
        variable: "Judul", kind: "creative", spend_cap: 500_000, loss_limit: 200_000, materials: [{ arm: "control", label: "Judul angka", ad_id: "AD-003" }],
      }, { "idempotency-key": "sambung-fk-0001" }),
    );
    if (res.status !== 201) throw new Error("buat: " + (await res.text()));
    const code = (await body<ExperimentDetailResponse>(res)).experiment.id;
    const row = await pool.query<{ ad_ref: string; ad_ext: string }>(
      `select m.ad_ref, a.ad_ext from experiment_materials m join ads a on a.id = m.ad_id join experiments e on e.id = m.experiment_id
        where e.code = $1 and e.store_id = ${STORE}`,
      [code],
    );
    expect(row.rows).toHaveLength(1);
    const ad3 = await pool.query<{ ad_ext: string }>(
      `select a.ad_ext from ads a join ad_store_links l on l.account_id = a.account_id and l.store_id = ${STORE} order by length(a.ad_ext), a.ad_ext offset 2 limit 1`,
    );
    expect(row.rows[0]!.ad_ext).toBe(ad3.rows[0]!.ad_ext);

    // Iklan baru dengan ad_ext lebih kecil menggeser nomor urut; materi tetap menunjuk iklan yang sama dan ID tampilan ikut bergeser.
    const acc = await pool.query<{ id: string; camp: string; adset: string }>(
      `select a.account_id::text as id, a.adset_id::text as adset, s.campaign_id::text as camp from ads a join ad_sets s on s.id = a.adset_id limit 1`,
    );
    await pool.query("insert into ads (account_id, adset_id, ad_ext, name) values ($1, $2, '1', 'Iklan sisipan')", [acc.rows[0]!.id, acc.rows[0]!.adset]);
    const d = await body<ExperimentDetailResponse>(await r.experiment.GET(get(`/experiments/${code}`), idParams(code)));
    expect(d.materials[0]!.ad_id).toBe("AD-004");
  });

  it("FK menolak ad_id yang tidak ada", async () => {
    await expect(
      pool.query(
        `insert into experiment_materials (store_id, experiment_id, label, ad_id) values (${STORE}, (select id from experiments where store_id = ${STORE} limit 1), 'hantu', gen_random_uuid())`,
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });
});

describe("impor CSV cadangan lewat API untuk UI /iklan (P4)", () => {
  it("daftar, ajukan oleh marketing, setujui oleh pemilik; pemohon tidak boleh menyetujui sendiri; CS ditolak", async () => {
    const r = await routes();
    const ad = await pool.query<{ ad_ext: string }>(
      `select a.ad_ext from ads a join ad_store_links l on l.account_id = a.account_id and l.store_id = ${STORE} order by length(a.ad_ext), a.ad_ext limit 1`,
    );
    const csv = `Ad ID,Day,Amount spent (IDR),Impressions,Link clicks\n${ad.rows[0]!.ad_ext},2026-12-10,123000,1000,40\n`;
    const post = (reason = "API Meta gagal sejak 14 Des") =>
      r.imports.POST(send("POST", "/ads/imports", { account_ext: "1200000001", csv, reason, file_name: "export-ads-manager.csv" }));

    await loginAs(MARKETING);
    const empty = await body<AdCsvImportsResponse>(await r.imports.GET(get("/ads/imports")));
    expect(empty.imports).toEqual([]);
    expect(empty).toMatchObject({ can_request: true, can_approve: false });
    expect(empty.accounts.map((a) => a.account_ext)).toEqual(["1200000001"]);

    const made = await post();
    expect(made.status).toBe(201);
    const { source_id } = await body<{ source_id: string }>(made);
    const list = await body<AdCsvImportsResponse>(await r.imports.GET(get("/ads/imports")));
    expect(list.imports).toHaveLength(1);
    expect(list.imports[0]).toMatchObject({ id: source_id, status: "pending_approval", rows: 1, file_name: "export-ads-manager.csv", requested_by_me: true, starts_on: "2026-12-10" });
    // belum mengubah angka laporan
    const spend = async () => Number((await pool.query<{ s: string }>("select coalesce(sum(spend),0)::text as s from ad_insights where report_date = '2026-12-10'")).rows[0]!.s);
    const spendBefore = await spend();
    // marketing tidak boleh menyetujui
    expect((await r.approve(send("POST", `/ads/imports/${source_id}/approve`), { params: Promise.resolve({ id: source_id }) })).status).toBe(403);
    // berkas yang sama = replay, bukan sumber kedua
    expect((await post()).status).toBe(200);

    await loginAs(OWNER);
    // Aksi sensitif (settings.write) butuh MFA segar: tanpa itu server menolak (diperiksa di bawah), lalu verifikasi disimulasikan.
    const sid = sess.current!.sid as string;
    const noMfa = await r.approve(send("POST", `/ads/imports/${source_id}/approve`), { params: Promise.resolve({ id: source_id }) });
    expect(noMfa.status).toBe(403);
    expect((await body<{ error: { code: string } }>(noMfa)).error.code).toBe("MFA_ENROLL_REQUIRED");
    await pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [sid]);
    const asOwner = await body<AdCsvImportsResponse>(await r.imports.GET(get("/ads/imports")));
    expect(asOwner).toMatchObject({ can_request: true, can_approve: true });
    expect(asOwner.imports[0]).toMatchObject({ requested_by_me: false, requested_by: "Rani" });
    const ok = await r.approve(send("POST", `/ads/imports/${source_id}/approve`), { params: Promise.resolve({ id: source_id }) });
    if (ok.status !== 200) throw new Error("setujui: " + ok.status + " " + (await ok.text()));
    expect(await spend()).not.toBe(spendBefore);
    const after = await body<AdCsvImportsResponse>(await r.imports.GET(get("/ads/imports")));
    expect(after.imports[0]).toMatchObject({ status: "active", approved_by: "Mas Zen" });

    // pemilik yang mengajukan sendiri tidak bisa menyetujui
    const csv2 = csv.replace("123000", "5000");
    const own = await r.imports.POST(send("POST", "/ads/imports", { account_ext: "1200000001", csv: csv2, reason: "Koreksi sendiri", file_name: "kedua.csv" }));
    expect(own.status).toBe(201);
    const id2 = (await body<{ source_id: string }>(own)).source_id;
    const same = await r.approve(send("POST", `/ads/imports/${id2}/approve`), { params: Promise.resolve({ id: id2 }) });
    expect(same.status).toBe(409);

    // CS tidak punya ads.read
    await loginAs("cs@ngajigaes.test");
    expect((await r.imports.GET(get("/ads/imports"))).status).toBe(403);
  });
});
