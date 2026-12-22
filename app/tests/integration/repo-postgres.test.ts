import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { dateToDay, summarize } from "@/domain/metrics";
import { createDemoRepository } from "@/server/repo/demo";
import { createPostgresRepository } from "@/server/repo/postgres";
import { NotAvailableError, StoreNotFoundError } from "@/server/repo/types";

const seededUrl = inject("seededUrl");

let pool: Pool;
const demo = createDemoRepository();
const pg = () => createPostgresRepository({ fixtures: true, db: () => pool });

beforeAll(() => {
  pool = new Pool({ connectionString: seededUrl, max: 4 });
});
afterAll(async () => {
  await pool.end();
});

// P4: baris dari PostgreSQL membawa identitas Meta dan klasifikasi atribusi tambahan; bagian bersama tetap harus identik.
const AD_EXTRAS = ["productKey", "ext", "adsetExt", "campaignExt", "freqMissing", "attr", "waAssist", "ambiguousAds"];
const stripAdExtras = <T extends object>(l: readonly T[]): T[] =>
  l.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !AD_EXTRAS.includes(k))) as T);

describe("repository Postgres == repository demo (toko demo)", () => {
  const repo = pg();

  it("produk, kontak, iklan, insight, tugas, parameter, target dan pagu identik", async () => {
    expect((await repo.getProducts("store-demo")).map((p) => ({ ...p, key: undefined }))).toEqual(await demo.getProducts("demo"));
    // Kunci kontak Postgres = UUID (R-37), demo = indeks data sintetis: dibandingkan lewat posisinya dalam daftar.
    expect((await repo.getContacts("store-demo")).map((c, id) => ({ ...c, id }))).toEqual(await demo.getContacts("demo"));
    expect(stripAdExtras(await repo.getAds("store-demo"))).toEqual(await demo.getAds("demo"));
    const ads = await repo.getAds("store-demo");
    expect(ads.map((a) => a.ext)).toEqual(["120000100", "120000101", "120000102", "120000103", "120000104", "120000105"]);
    expect(ads.some((a) => a.freqMissing)).toBe(false);
    expect(await repo.getInsights("store-demo")).toEqual(await demo.getInsights("demo"));
    expect(await repo.getTasks("store-demo")).toEqual(await demo.getTasks("demo"));
    expect(await repo.getFinanceParams("store-demo")).toEqual(await demo.getFinanceParams("demo"));
    expect(await repo.getGoalBase("store-demo")).toBe(await demo.getGoalBase("demo"));
    expect(await repo.getAdBudget("store-demo")).toBe(await demo.getAdBudget("demo"));
    expect(await repo.getPipelineCount("store-demo")).toBe(await demo.getPipelineCount("demo"));
    expect(await repo.getSourcesBase("store-demo")).toEqual(await demo.getSourcesBase("demo"));
  });

  it("995 order identik (urutan array bebas), termasuk ID iklan 0 yang valid dan null", async () => {
    const byId = <T extends { id: string }>(l: readonly T[]) => [...l].sort((a, b) => a.id.localeCompare(b.id));
    const position = new Map((await repo.getContacts("store-demo")).map((c, i) => [c.id, i]));
    const a = byId(stripAdExtras(await repo.getOrders("store-demo"))).map((o) => ({ ...o, contact: position.get(o.contact) ?? -1 }));
    const b = byId(await demo.getOrders("demo"));
    expect(a.length).toBe(995);
    expect(a).toEqual(b);
    expect(a.some((o) => o.ad === 0)).toBe(true);
    expect(a.filter((o) => o.ad === null).length).toBe(171);
  });

  it("angka kontrol P1 (1-15 Des) dari Postgres: 523 order, Rp52.007.000, belanja Rp12.729.000, laba Rp28.176.825", async () => {
    const [orders, insights, fin] = await Promise.all([repo.getOrders("store-demo"), repo.getInsights("store-demo"), repo.getFinanceParams("store-demo")]);
    const range = { from: dateToDay("2026-12-01"), to: dateToDay("2026-12-15") };
    const s = summarize(orders, insights, fin, range);
    expect(s).toMatchObject({ count: 523, revenue: 52_007_000, spend: 12_729_000, cost: 6_276_000, fees: 1_300_175, overhead: 3_525_000, profit: 28_176_825 });
    expect(s.revenue - s.cost).toBe(45_731_000);
    expect(orders.filter((o) => o.status === "Lunas" && o.day >= range.from && o.ad !== null).length).toBe(438);
  });
});

describe("isolasi toko pada repository", () => {
  const repo = pg();

  it("toko B hanya melihat datanya sendiri", async () => {
    const [p, o, c] = await Promise.all([repo.getProducts("store-b"), repo.getOrders("store-b"), repo.getContacts("store-b")]);
    expect(p.map((x) => x.name)).toEqual(["Kelas Tajwid Dasar", "Jurnal Hafalan Anak", "Paket Doa Harian"]);
    expect(o.length).toBe(40);
    expect(c.length).toBe(20);
    const demoOrders = await repo.getOrders("store-demo");
    // ID NG15795 ada di dua toko tetapi barisnya berbeda (jumlah dan produk)
    expect(o.find((x) => x.id === "NG15795")).toBeDefined();
    expect(demoOrders.find((x) => x.id === "NG15795")).not.toEqual(o.find((x) => x.id === "NG15795"));
    expect(await repo.getAds("store-b")).toEqual([]);
    expect(await repo.getGoalBase("store-b")).toBe(20_000_000);
    expect((await repo.getSourcesBase("store-b")).meta.status).toBe("pending_validation");
    const s = summarize(o, [], await repo.getFinanceParams("store-b"), { from: dateToDay("2026-12-01"), to: dateToDay("2026-12-15") });
    expect(s.revenue).toBe(3_138_000);
  });

  it("toko tidak dikenal ditolak di setiap metode", async () => {
    const r = pg();
    const methods = ["getProducts", "getAds", "getOrders", "getContacts", "getInsights", "getTasks", "getFinanceParams", "getPipelineCount", "getSourcesBase", "getGoalBase", "getAdBudget"] as const;
    for (const m of methods) await expect(r[m]("toko-gaib")).rejects.toBeInstanceOf(StoreNotFoundError);
    await expect(r.getOrders("' or 1=1 --")).rejects.toBeInstanceOf(StoreNotFoundError);
    await expect(r.getOrders("demo")).rejects.toBeInstanceOf(StoreNotFoundError); // kode toko demo mode bukan toko Postgres
    await expect(demo.getOrders("store-b")).rejects.toBeInstanceOf(StoreNotFoundError);
  });

  it("mode tanpa fixture (live) menolak data yang tabel aslinya belum ada", async () => {
    const live = createPostgresRepository({ fixtures: false, db: () => pool });
    await expect(live.getAds("store-demo")).rejects.toBeInstanceOf(NotAvailableError);
    await expect(live.getGoalBase("store-demo")).rejects.toBeInstanceOf(NotAvailableError);
    // data inti tetap terbaca dari tabel asli
    expect((await live.getProducts("store-demo")).length).toBe(6);
    expect((await live.getOrders("store-demo")).every((o) => o.ad === null)).toBe(true);
  });
});

describe("API P1 lewat APP_MODE=test (Postgres) sama dengan APP_MODE=demo", () => {
  const ENV_KEYS = ["APP_MODE", "DATABASE_URL"] as const;
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => ENV_KEYS.forEach((k) => (saved[k] = process.env[k])));
  afterAll(async () => {
    ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
    vi.resetModules();
  });

  async function run(mode: "demo" | "test", storeId: string) {
    vi.resetModules();
    process.env.APP_MODE = mode;
    if (mode === "test") process.env.DATABASE_URL = seededUrl;
    else delete process.env.DATABASE_URL;
    const [{ buildOverview }, { listOrders }, { buildAdsInsights }, { demoUserByRole }, metrics, { simulationContext }] = await Promise.all([
      import("@/server/overview"),
      import("@/server/orders"),
      import("@/server/ads"),
      import("@/demo/users"),
      import("@/domain/metrics"),
      import("@/server/auth"),
    ]);
    const ctx = simulationContext(demoUserByRole("owner"), storeId);
    const p = metrics.resolvePeriod("2026-12-01", "2026-12-15");
    if (!p.ok) throw new Error(p.message);
    const overview = await buildOverview(ctx, p.value);
    const orders = (await listOrders(ctx, { from: "2026-12-01", to: "2026-12-15", status: "paid", limit: "20" }).then((r) => r.json())) as Record<string, unknown>;
    const ads = await buildAdsInsights(ctx, p.value);
    return { overview, orders, ads };
  }
  const norm = (v: unknown) => {
    const j = JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
    delete j.scope; // store_id berbeda ("demo" vs "store-demo")
    delete j.sync; // P4: status sinkron Meta dan pemisahan atribusi hanya ada pada mode test (PostgreSQL)
    delete j.attribution;
    // reach per iklan diambil langsung dari laporan periode pada mode test; demo tidak punya
    // saran P7 butuh HPP berversi dari PostgreSQL per UUID toko; konteks simulasi tanpa UUID tidak memilikinya (diuji di saran-pg.test.ts)
    if (Array.isArray(j.rows)) for (const r of j.rows as Record<string, unknown>[]) { delete r.reach; delete r.suggestion; }
    if (Array.isArray(j.priorities)) j.priorities = (j.priorities as Record<string, unknown>[]).filter((x) => x.kind !== "review_ad");
    return j;
  };

  it("ringkasan, daftar order lunas dan iklan identik", async () => {
    const a = await run("demo", "demo");
    const b = await run("test", "store-demo");
    expect(norm(b.overview)).toEqual(norm(a.overview));
    expect(norm(b.orders)).toEqual(norm(a.orders));
    expect(norm(b.ads)).toEqual(norm(a.ads));
    const m = b.overview.metrics;
    expect(m.paid_revenue.value).toBe("52007000");
    expect(m.paid_orders.value).toBe(523);
    expect((b.orders as { total_count: number }).total_count).toBe(523);
    expect(b.overview.scope.store_id).toBe("store-demo");
  });
});
