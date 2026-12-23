// P3 produk dan eksperimen pada PostgreSQL (mode test): batasan basis data, kunci revisi, reservasi dana,
// iklan eksklusif, isolasi toko dan cakupan produk. Memakai DB sementara sendiri supaya tidak mengubah data tes lain.
import type { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { withDatabase } from "../../src/server/db/url";
import { loginWithPassword } from "../../src/server/auth-login";
import type { ApiError } from "../../src/types/api";
import type { ExperimentDetailResponse, ExperimentListResponse, ProductDetailResponse, ProductListResponse, UnmappedResponse } from "../../src/types/produk";
import { lolosMfa, fakeSession, get, MFA_KEY, newPool, send, useTestMode, type FakeSession } from "./auth-helpers";
import { connect, expectPgError, one, rolledBack } from "./helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const OWNER = "owner@ngajigaes.test";
const MARKETING = "marketing@ngajigaes.test";
const MARKETING_PRODUK = "marketing.produk@ngajigaes.test";
const CS = "cs@ngajigaes.test";
const FINANCE = "finance@ngajigaes.test";

let dbName: string;
let url: string;
let pool: Pool;
let passwords: Record<string, string>;
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
const actParams = (id: string, action: string) => ({ params: Promise.resolve({ id, action }) });
const body = async <T>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  dbName = `ng_it_produk_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  url = withDatabase(serverUrl, dbName);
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

async function loginAs(login: string): Promise<FakeSession> {
  const r = await loginWithPassword(pool, { login, password: passwords[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  await lolosMfa(pool, r.sessionId);
  return s;
}

const routes = async () => ({
  products: (await import("../../src/app/api/v1/products/route")).GET,
  product: await import("../../src/app/api/v1/products/[id]/route"),
  unmapped: (await import("../../src/app/api/v1/products/unmapped/route")).GET,
  experiments: await import("../../src/app/api/v1/experiments/route"),
  experiment: await import("../../src/app/api/v1/experiments/[id]/route"),
  action: (await import("../../src/app/api/v1/experiments/[id]/[action]/route")).POST,
  store: (await import("../../src/app/api/v1/session/store/route")).POST,
});

let key = 0;
const newExp = (over: Record<string, unknown> = {}) => ({
  product_id: "product-2",
  title: "Tes hook kelas pernikahan",
  hypothesis: "Hook yang menyebut biaya menikah menarik klik lebih murah daripada hook doa.",
  variable: "Hook",
  kind: "creative",
  spend_cap: 2_000_000,
  loss_limit: 600_000,
  materials: [{ arm: "control", label: "Siap Menikah", ad_id: "AD-003" }],
  ...over,
});

// ---------- batasan basis data ----------

describe("batasan basis data (0350)", () => {
  const ids = async (c: Client) => {
    const r = await c.query<{ id: string; sku: string }>(
      "select p.id, p.sku from products p join product_map pm on pm.product_id = p.id join stores s on s.id = pm.store_id where s.code = 'store-demo' order by length(pm.external_variant_id), pm.external_variant_id",
    );
    return r.rows.map((x) => x.id);
  };

  it("bundel: diri sendiri, siklus langsung dan tidak langsung ditolak; komposisi sah diterima", async () => {
    await rolledBack(url, async (c) => {
      const p = await ids(c);
      await c.query("delete from bundle_lines");
      await expectPgError(c, "23514", "insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $1, 1)", [p[0]]);
      await c.query("insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 1)", [p[0], p[1]]);
      await c.query("insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 2)", [p[1], p[2]]);
      await expectPgError(c, "23514", "insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 1)", [p[1], p[0]]);
      await expectPgError(c, "23514", "insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 1)", [p[2], p[0]]);
      await expectPgError(c, "23505", "insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 1)", [p[0], p[1]]);
      await expectPgError(c, "23514", "insert into bundle_lines (bundle_id, component_id, quantity) values ($1, $2, 0)", [p[0], p[3]]);
    });
  });

  it("eksperimen: batas rugi ≤ pagu, selesai wajib keputusan, mulai wajib tanggal, produk harus di toko yang sama", async () => {
    await rolledBack(url, async (c) => {
      const store = await one<{ id: string }>(c, "select id from stores where code = 'store-demo'");
      const prod = await one<{ product_id: string }>(c, "select product_id from product_map where store_id = $1 limit 1", [store.id]);
      const other = await one<{ product_id: string }>(c, "select product_id from product_map where store_id = (select id from stores where code = 'store-b') limit 1");
      const sql = (code: string, cap: number, loss: number, status = "draft") =>
        `insert into experiments (store_id, code, product_id, title, hypothesis, variable, spend_cap, loss_limit, status)
         values ($1, '${code}', $2, 'Judul tes', 'Hipotesis yang cukup panjang.', 'Variabel', ${cap}, ${loss}, '${status}')`;
      const mine = [store.id, prod.product_id];
      await expectPgError(c, "23514", sql("EXP-900", 1000, 2000), mine);
      await expectPgError(c, "23514", sql("EXP-900", 2000, 1000, "concluded"), mine);
      await expectPgError(c, "23514", sql("EXP-900", 2000, 1000, "running"), mine);
      await expectPgError(c, "23514", sql("EXP-9", 2000, 1000), mine);
      await expectPgError(c, "23503", sql("EXP-900", 2000, 1000), [store.id, other.product_id]);
      await expectPgError(c, "23505", sql("EXP-001", 2000, 1000), mine);
      await c.query(sql("EXP-900", 2000, 1000), mine);
    });
  });

  it("satu iklan tidak bisa menjadi materi dua eksperimen terbuka (23P01), draf boleh berbagi", async () => {
    await rolledBack(url, async (c) => {
      const store = await one<{ id: string }>(c, "select id from stores where code = 'store-demo'");
      const prod = await one<{ product_id: string }>(c, "select product_id from product_map where store_id = $1 limit 1", [store.id]);
      const mk = async (code: string, status: string) =>
        (await one<{ id: string }>(c, `insert into experiments (store_id, code, product_id, title, hypothesis, variable, spend_cap, loss_limit, status, starts_on)
          values ($1, $2, $3, 'Judul tes', 'Hipotesis yang cukup panjang.', 'Variabel', 2000, 1000, $4, case when $4 = 'draft' then null else date '2026-12-01' end) returning id`, [store.id, code, prod.product_id, status])).id;
      const mat = (exp: string, ad: string) => c.query("insert into experiment_materials (store_id, experiment_id, label, ad_ref) values ($1, $2, $3, $4)", [store.id, exp, "m-" + ad + exp.slice(0, 4), ad]);
      const a = await mk("EXP-901", "running");
      await mat(a, "AD-777");
      const d1 = await mk("EXP-902", "draft");
      const d2 = await mk("EXP-903", "draft");
      await mat(d1, "AD-777");
      await mat(d2, "AD-777");
      await expectPgError(c, "23P01", "update experiments set status = 'running', starts_on = date '2026-12-02' where id = $1", [d1]);
      const b = await mk("EXP-904", "running");
      await expectPgError(c, "23P01", "insert into experiment_materials (store_id, experiment_id, label, ad_ref) values ($1, $2, 'lain', 'AD-777')", [store.id, b]);
      await c.query("update experiments set status = 'cancelled' where id = $1", [a]);
      await c.query("update experiments set status = 'running', starts_on = date '2026-12-02' where id = $1", [d1]);
    });
  });

  it("keputusan eksperimen append-only", async () => {
    await rolledBack(url, async (c) => {
      const d = await one<{ id: string }>(c, "select id from experiment_decisions limit 1");
      await expectPgError(c, "55000", "update experiment_decisions set reason = 'ubah' where id = $1", [d.id]);
      await expectPgError(c, "55000", "delete from experiment_decisions where id = $1", [d.id]);
    });
  });

  it("order_items.external_variant_id dan indeks SKU belum terpetakan ada", async () => {
    const c = await connect(url);
    try {
      const col = await c.query("select 1 from information_schema.columns where table_name = 'order_items' and column_name = 'external_variant_id'");
      expect(col.rowCount).toBe(1);
      const idx = await c.query("select 1 from pg_indexes where indexname = 'order_items_unmapped'");
      expect(idx.rowCount).toBe(1);
    } finally {
      await c.end();
    }
  });
});

// ---------- rute di atas PostgreSQL ----------

describe("produk melalui rute (PostgreSQL)", () => {
  it("daftar produk: seed menghasilkan hitungan yang sama dengan mode demo (U14, F08)", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const l = await body<ProductListResponse>(await r.products(get("/products")));
    expect(l.counts).toEqual({ all: 6, active: 3, testing: 3, ready: 1, paused: 0, retired: 0 });
    const p1 = l.rows.find((x) => x.id === "product-1")!;
    expect(p1).toMatchObject({ stage: "active", testing: true, open_experiments: 1, owner: { name: "Rani" } });
    expect(l.rows.find((x) => x.id === "product-2")).toMatchObject({ is_bundle: true });
    expect(l.rows[0]!.unit_cost.value).toBe("12000");
    const diuji = await body<ProductListResponse>(await r.products(get("/products?tab=testing")));
    expect(diuji.rows.map((x) => x.id).sort()).toEqual(["product-1", "product-3", "product-4"]);
  });

  it("PATCH produk: tersimpan, revisi naik, audit dan outbox tercatat; revisi lama 409 tanpa mengubah data", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const before = await pool.query<{ n: string }>("select count(*)::text as n from change_outbox where entity_kind = 'product'");
    const ok = await r.product.PATCH(send("PATCH", "/products/product-5", { revision: 1, sales_status: "active" }), idParams("product-5"));
    expect(ok.status).toBe(200);
    expect((await body<ProductDetailResponse>(ok)).product).toMatchObject({ revision: 2, stage: "active" });
    const after = await pool.query<{ n: string }>("select count(*)::text as n from change_outbox where entity_kind = 'product'");
    expect(Number(after.rows[0]!.n)).toBe(Number(before.rows[0]!.n) + 1);
    const audit = await pool.query("select action, before_redacted, after_redacted from audit_log where action = 'product.update' order by at desc limit 1");
    expect(audit.rows[0]!.after_redacted).toMatchObject({ sales_status: "active", revision: 2 });
    const stale = await r.product.PATCH(send("PATCH", "/products/product-5", { revision: 1, sales_status: "paused" }), idParams("product-5"));
    expect(stale.status).toBe(409);
    const row = await pool.query<{ sales_status: string; revision: number }>("select sales_status, revision from products where sku = 'SIM-STORE-DEMO-5'");
    expect(row.rows[0]).toEqual({ sales_status: "active", revision: 2 });
  });

  it("dua PATCH bersamaan dengan revisi sama: tepat satu berhasil", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const [a, b] = await Promise.all([
      r.product.PATCH(send("PATCH", "/products/product-4", { revision: 1, sales_status: "active" }), idParams("product-4")),
      r.product.PATCH(send("PATCH", "/products/product-4", { revision: 1, sales_status: "paused" }), idParams("product-4")),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const row = await pool.query<{ revision: number }>("select revision from products where sku = 'SIM-STORE-DEMO-4'");
    expect(row.rows[0]!.revision).toBe(2);
  });

  it("bundel tersimpan di basis data, siklus ditolak (trigger dan aturan)", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const ok = await r.product.PATCH(send("PATCH", "/products/product-0", { revision: 1, bundle: [{ component_id: "product-1", quantity: 2 }] }), idParams("product-0"));
    expect(ok.status).toBe(200);
    const lines = await pool.query("select quantity from bundle_lines bl join products p on p.id = bl.bundle_id where p.sku = 'SIM-STORE-DEMO-0'");
    expect(lines.rows).toEqual([{ quantity: 2 }]);
    const cyc = await r.product.PATCH(send("PATCH", "/products/product-1", { revision: 1, bundle: [{ component_id: "product-0", quantity: 1 }] }), idParams("product-1"));
    expect(cyc.status).toBe(422);
    expect((await body<ApiError>(cyc)).error.code).toBe("BUNDLE_CYCLE");
    const d = await body<ProductDetailResponse>(await r.product.GET(get("/products/product-1"), idParams("product-1")));
    expect(d.bundle.used_in.map((x) => x.id)).toEqual(["product-0"]);
  });

  it("eksperimen: buat, idempotensi, ubah dengan revisi, jeda dan keputusan tercatat append-only", async () => {
    const r = await routes();
    await loginAs(MARKETING);
    const k = `pg-idem-${++key}-abcdefgh`;
    const mk = () => r.experiments.POST(send("POST", "/experiments", newExp(), { "idempotency-key": k }));
    const a = await mk();
    expect(a.status).toBe(201);
    const code = (await body<ExperimentDetailResponse>(a)).experiment.id;
    expect(code).toBe("EXP-006");
    const again = await mk();
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotent-Replay")).toBe("true");
    expect((await pool.query("select 1 from experiments where title = 'Tes hook kelas pernikahan'")).rowCount).toBe(1);
    const diff = await r.experiments.POST(send("POST", "/experiments", newExp({ title: "Judul lain sama sekali" }), { "idempotency-key": k }));
    expect(diff.status).toBe(409);

    const patch = (rev: number, b: Record<string, unknown>) => r.experiment.PATCH(send("PATCH", `/experiments/${code}`, { revision: rev, ...b }), idParams(code));
    expect((await patch(1, { title: "Judul direvisi", loss_limit: 700_000 })).status).toBe(200);
    expect((await patch(1, { title: "Penyunting lambat" })).status).toBe(409);
    const t = await pool.query("select title, revision from experiments where code = $1 and store_id = (select id from stores where code = 'store-demo')", [code]);
    expect(t.rows[0]).toEqual({ title: "Judul direvisi", revision: 2 });

    const act = (id: string, action: string, b: Record<string, unknown>) => r.action(send("POST", `/experiments/${id}/${action}`, b), actParams(id, action));
    expect((await act(code, "start", { revision: 2 })).status).toBe(200);
    expect((await act(code, "pause", { revision: 3 })).status).toBe(200);
    expect((await act(code, "resume", { revision: 4 })).status).toBe(200);
    const done = await act(code, "conclude", { revision: 5, verdict: "stop", reason: "Rugi melewati batas dalam dua hari", review_on: "2026-12-30" });
    expect(done.status).toBe(200);
    const d = await body<ExperimentDetailResponse>(done);
    expect(d.experiment).toMatchObject({ status: "concluded", verdict: "stop", review_on: "2026-12-30", revision: 6 });
    expect(d.decisions).toMatchObject([{ verdict: "stop", decided_by: "Rani" }]);
    const dec = await pool.query("select decided_by from experiment_decisions where experiment_id = (select id from experiments where code = $1 and store_id = (select id from stores where code = 'store-demo'))", [code]);
    expect(dec.rowCount).toBe(1);
    const acts = (await pool.query<{ action: string }>("select action from audit_log where entity = 'experiment' and entity_id = $1 order by at, id", [code])).rows.map((x) => x.action);
    expect(acts).toEqual(["experiment.create", "experiment.update", "experiment.running", "experiment.paused", "experiment.running", "experiment.concluded"]);
    expect((await patch(6, { title: "Setelah selesai" })).status).toBe(422);
  });

  it("reservasi dana: dua eksperimen dimulai bersamaan, hanya yang muat yang lolos", async () => {
    const r = await routes();
    await loginAs(OWNER);
    // tersedia 14.000.000 (pagu 24 juta, terikat 10 juta oleh seed); dua pagu 9 juta tidak boleh keduanya berjalan
    const mk = async (over: Record<string, unknown>) =>
      (await body<ExperimentDetailResponse>(await r.experiments.POST(send("POST", "/experiments", newExp({ spend_cap: 9_000_000, loss_limit: 1_000_000, ...over }), { "idempotency-key": `pg-fund-${++key}-abcdefgh` })))).experiment.id;
    const a = await mk({ product_id: "product-2", materials: [{ arm: "control", label: "A", ad_id: "AD-003" }] });
    const b = await mk({ product_id: "product-0", materials: [{ arm: "control", label: "B", ad_id: "AD-001" }] });
    const act = (id: string) => r.action(send("POST", `/experiments/${id}/start`, { revision: 1 }), actParams(id, "start"));
    const res = await Promise.all([act(a), act(b)]);
    expect(res.map((x) => x.status).sort()).toEqual([200, 409]);
    const failed = res.find((x) => x.status === 409)!;
    expect((await body<ApiError>(failed)).error.code).toBe("FUNDS");
    const reserved = await pool.query<{ r: string }>("select coalesce(sum(spend_cap), 0)::text as r from experiments where status in ('running','paused') and store_id = (select id from stores where code = 'store-demo')");
    expect(Number(reserved.rows[0]!.r)).toBeLessThanOrEqual(24_000_000);
    const list = await body<ExperimentListResponse>(await r.experiments.GET(get("/experiments")));
    expect(Number(list.funds!.available)).toBeGreaterThanOrEqual(0);
  });

  it("iklan yang sama pada dua eksperimen: yang kedua ditolak AD_IN_USE bahkan bila dimulai bersamaan", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const mk = async () =>
      (await body<ExperimentDetailResponse>(await r.experiments.POST(send("POST", "/experiments", newExp({ product_id: "product-4", spend_cap: 500_000, loss_limit: 100_000, materials: [{ arm: "control", label: "Umroh", ad_id: "AD-005" }] }), { "idempotency-key": `pg-ad-${++key}-abcdefgh` })))).experiment.id;
    // AD-005 dipakai EXP-002 yang masih berjalan
    const c = await mk();
    const res = await r.action(send("POST", `/experiments/${c}/start`, { revision: 1 }), actParams(c, "start"));
    expect(res.status).toBe(409);
    expect((await body<ApiError>(res)).error.code).toBe("AD_IN_USE");
    const row = await pool.query("select status from experiments where code = $1 and store_id = (select id from stores where code = 'store-demo')", [c]);
    expect(row.rows[0]!.status).toBe("draft");
  });

  it("SKU belum terpetakan: dibaca dari order_items tanpa produk, hanya toko sendiri", async () => {
    const r = await routes();
    const c = await connect(url);
    try {
      const mkOrder = async (store: string, ext: string, variant: string | null, qty: number, net: number) => {
        const s = await one<{ id: string }>(c, "select id from stores where code = $1", [store]);
        const o = await one<{ id: string }>(
          c,
          "insert into orders (store_id, external_id, ordered_at, goods_net, invoice_total, order_status) values ($1, $2, '2026-12-10T10:00:00+07', $3, $3, 'pending') returning id",
          [s.id, ext, net],
        );
        await c.query("insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, external_variant_id) values ($1, $2, null, 'L1', $3, $4, $5)", [s.id, o.id, qty, net, variant]);
      };
      await mkOrder("store-demo", "NG990001", "SCV-X-1", 2, 158_000);
      await mkOrder("store-demo", "NG990002", "SCV-X-1", 1, 79_000);
      await mkOrder("store-demo", "NG990003", null, 1, 49_000);
      await mkOrder("store-b", "NG990004", "SCV-B-ONLY", 5, 500_000);
    } finally {
      await c.end();
    }
    await loginAs(OWNER);
    const u = await body<UnmappedResponse>(await r.unmapped(get("/products/unmapped")));
    expect(u.rows).toEqual([
      { variant_id: "SCV-X-1", lines: 2, orders: 2, quantity: 3, value: "237000", first_seen: "2026-12-10", last_seen: "2026-12-10" },
      { variant_id: null, lines: 1, orders: 1, quantity: 1, value: "49000", first_seen: "2026-12-10", last_seen: "2026-12-10" },
    ]);
    expect(u.summary).toEqual({ variants: 2, lines: 3, value: "286000", paid_revenue: "0" });
    expect(JSON.stringify(u)).not.toContain("SCV-B-ONLY");
    // ringkasan sama muncul di daftar produk
    expect((await body<ProductListResponse>(await r.products(get("/products")))).unmapped).toEqual(u.summary);
    // toko B melihat yang miliknya sendiri
    expect((await r.store(send("POST", "/session/store", { store_id: "store-b" }))).status).toBe(200);
    const b = await body<UnmappedResponse>(await r.unmapped(get("/products/unmapped")));
    expect(b.rows.map((x) => x.variant_id)).toEqual(["SCV-B-ONLY"]);
  });
});

describe("isolasi toko dan cakupan (U12/F13 untuk produk)", () => {
  it("kode EXP-001 sama di dua toko tidak bocor lintas toko; produk toko lain tidak terbaca", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const a = await body<ExperimentDetailResponse>(await r.experiment.GET(get("/experiments/EXP-001"), idParams("EXP-001")));
    expect(a.experiment.title).toBe("Hook istri melawan hook suami");
    expect((await r.store(send("POST", "/session/store", { store_id: "store-b" }))).status).toBe(200);
    const b = await body<ExperimentDetailResponse>(await r.experiment.GET(get("/experiments/EXP-001"), idParams("EXP-001")));
    expect(b.experiment.title).toBe("Paket Doa Harian: tes harga");
    const list = await body<ProductListResponse>(await r.products(get("/products")));
    expect(list.rows.map((x) => x.name).sort()).toEqual(["Jurnal Hafalan Anak", "Kelas Tajwid Dasar", "Paket Doa Harian"]);
    expect(list.counts.all).toBe(3);
    // parameter toko lain ditolak dan permintaan ke toko sesi lain tidak membocorkan data
    expect((await r.products(get("/products?store_id=store-demo"))).status).toBe(403);
    expect((await r.experiments.GET(get("/experiments", { "x-store-id": "store-demo" }))).status).toBe(403);
  });

  it("pengguna toko B tidak memiliki akses ke toko demo; CS tidak melihat katalog", async () => {
    const r = await routes();
    await loginAs("cs.b@ngajigaes.test");
    expect((await r.products(get("/products"))).status).toBe(403);
    expect((await r.experiments.GET(get("/experiments"))).status).toBe(403);
    await loginAs(CS);
    expect((await r.unmapped(get("/products/unmapped"))).status).toBe(403);
    await loginAs(FINANCE);
    expect((await r.experiments.GET(get("/experiments"))).status).toBe(403);
    const fin = await body<ProductListResponse>(await r.products(get("/products")));
    expect(fin.rows[0]!.unit_cost.value).toBe("12000");
  });

  it("akun terbatas produk hanya melihat produk dan eksperimen yang di-grant, tanpa belanja", async () => {
    const r = await routes();
    await loginAs(MARKETING_PRODUK);
    const l = await body<ProductListResponse>(await r.products(get("/products")));
    expect(l.rows.map((x) => x.id)).toEqual(["product-0", "product-1"]);
    expect(l.counts.all).toBe(2);
    expect(l.unmapped).toBeNull();
    expect(l.rows[0]!.spend).toEqual({ value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" });
    expect((await r.product.GET(get("/products/product-3"), idParams("product-3"))).status).toBe(404);
    expect((await r.product.PATCH(send("PATCH", "/products/product-0", { revision: 1, sales_status: "paused" }), idParams("product-0"))).status).toBe(403);
    const e = await body<ExperimentListResponse>(await r.experiments.GET(get("/experiments")));
    // tes sebelumnya menambah eksperimen pada product-0; yang penting: hanya produk di cakupan, tidak ada EXP-001/002/005
    expect(e.rows.every((x) => ["product-0", "product-1"].includes(x.product_id))).toBe(true);
    expect(e.rows.map((x) => x.id)).toEqual(expect.arrayContaining(["EXP-003", "EXP-004"]));
    expect(e.rows.map((x) => x.id)).not.toEqual(expect.arrayContaining(["EXP-001"]));
    expect(e.counts.all).toBe(e.rows.length);
    expect(e.funds).toBeNull();
    expect((await r.experiment.GET(get("/experiments/EXP-001"), idParams("EXP-001"))).status).toBe(404);
    const detail = await body<ExperimentDetailResponse>(await r.experiment.GET(get("/experiments/EXP-003"), idParams("EXP-003")));
    expect(detail.results).toMatchObject({ state: "unavailable", reason: "FORBIDDEN_FIELD" });
    expect(detail.materials.every((m) => m.ad_id === null)).toBe(true);
    expect(detail.ad_options).toBeNull();
    // membuat eksperimen pada produk di luar cakupan ditolak; materi beriklan butuh akses iklan
    const out = await r.experiments.POST(send("POST", "/experiments", newExp({ product_id: "product-3", materials: [] }), { "idempotency-key": "pg-scope-1-abcdefgh" }));
    expect(out.status).toBe(422);
    const linked = await r.experiments.POST(send("POST", "/experiments", newExp({ product_id: "product-1", materials: [{ arm: "control", label: "X", ad_id: "AD-002" }] }), { "idempotency-key": "pg-scope-2-abcdefgh" }));
    expect(linked.status).toBe(403);
    // aksi pada eksperimen di luar cakupan
    const act = await r.action(send("POST", "/experiments/EXP-001/pause", { revision: 1 }), actParams("EXP-001", "pause"));
    expect(act.status).toBe(404);
  });
});
