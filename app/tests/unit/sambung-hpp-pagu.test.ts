// Penyambungan P3 produk ke keuangan dan Meta (mode demo): HPP berversi menurut tanggal bayar, kontribusi, izin finance.read,
// pagu dana tes dari rencana bulanan, dan penahan Meta nyata. Angka kontrol P1 tidak boleh bergeser.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getFinance } from "@/app/api/v1/finance/route";
import { GET as getProducts } from "@/app/api/v1/products/route";
import { GET as getProduct } from "@/app/api/v1/products/[id]/route";
import { POST as exportProducts } from "@/app/api/v1/products/export/route";
import { GET as getExperiments } from "@/app/api/v1/experiments/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { GET as getTargets } from "@/app/api/v1/targets/route";
import demoJson from "@/demo/demo.json";
import { costOnDate } from "@/domain/finance";
import { loadDataset } from "@/server/dataset";
import { resetDemoState } from "@/server/demo-state";
import { resetDemoFinance, setDemoCostVersions } from "@/server/finance/demo";
import { getFinanceSource } from "@/server/finance/source";
import { resetProdukDemo } from "@/server/produk/store";
import { resetDemoPlans } from "@/server/plans";
import type { FinanceResponse, TargetResponse } from "@/types/api";
import type { ExperimentListResponse, ProductDetailResponse, ProductListResponse } from "@/types/produk";

beforeEach(() => {
  resetDemoState();
  resetDemoFinance();
  resetDemoPlans();
  resetProdukDemo();
  actAs("owner");
});

const body = async <T>(r: Response) => (await r.json()) as T;
const list = async (q = "") => body<ProductListResponse>(await getProducts(get(`/products${q}`)));
const detail = async (id: string) => body<ProductDetailResponse>(await getProduct(get(`/products/${id}`), params(id)));
const hppOfFinance = async () => Number((await body<FinanceResponse>(await getFinance(get("/finance")))).statement.lines.find((l) => l.key === "hpp")!.amount);
const v = (id: string, effective_on: string, unit_cost: number) => ({ id, effective_at: `${effective_on}T00:00:00+07:00`, unit_cost, zero_confirmed: unit_cost === 0, reason: "uji" });

describe("costOnDate (murni)", () => {
  const versions = [v("a", "2026-11-01", 12_000), v("b", "2026-12-08", 20_000), v("c", "2026-12-20", 30_000)];
  it("memilih versi terbaru yang sudah berlaku pada tanggal itu", () => {
    expect(costOnDate(versions, "2026-10-31")).toBeNull();
    expect(costOnDate(versions, "2026-11-01")?.id).toBe("a");
    expect(costOnDate(versions, "2026-12-07")?.id).toBe("a");
    expect(costOnDate(versions, "2026-12-08")?.id).toBe("b");
    expect(costOnDate(versions, "2026-12-19")?.id).toBe("b");
    expect(costOnDate(versions, "2026-12-20")?.id).toBe("c");
  });
  it("urutan masukan tidak berpengaruh dan nol yang dikonfirmasi tetap versi sah", () => {
    expect(costOnDate([...versions].reverse(), "2026-12-10")?.id).toBe("b");
    expect(costOnDate([v("z", "2026-12-01", 0)], "2026-12-02")?.unit_cost).toBe(0);
    expect(costOnDate([], "2026-12-02")).toBeNull();
  });
});

describe("HPP berversi pada layar produk (demo)", () => {
  it("tanpa perubahan: HPP produk = Rp12.000 dan jumlah per produk = HPP laporan Rp6.276.000", async () => {
    const l = await list();
    expect(l.rows.every((r) => r.unit_cost.value === "12000" && r.unit_cost.state === "complete")).toBe(true);
    const costs = await getFinanceSource().productCosts({ storeId: "demo" } as never, "2026-12-01", "2026-12-15");
    expect([...costs.values()].reduce((a, c) => a + c.cogs, 0)).toBe(6_276_000);
    expect(await hppOfFinance()).toBe(6_276_000);
  });

  it("dua versi: order dihitung dengan versi pada tanggal bayarnya, produk dan laporan memakai angka yang sama", async () => {
    const ds = await loadDataset("demo");
    const idx = [...ds.productById.keys()].sort((a, b) => a - b).find((i) => ds.orders.some((o) => o.product === i && o.status === "Lunas" && o.date >= "2026-12-01" && o.date <= "2026-12-15"))!;
    await setDemoCostVersions("demo", idx, [v("v1", "2026-11-01", 12_000), v("v2", "2026-12-08", 20_000)]);

    const paid = ds.orders.filter((o) => o.product === idx && o.status === "Lunas" && o.date >= "2026-12-01" && o.date <= "2026-12-15");
    const before = paid.filter((o) => o.date < "2026-12-08").length;
    const after = paid.length - before;
    expect(before).toBeGreaterThan(0);
    expect(after).toBeGreaterThan(0);
    const expected = before * 12_000 + after * 20_000;

    const costs = await getFinanceSource().productCosts({ storeId: "demo" } as never, "2026-12-01", "2026-12-15");
    expect(costs.get(idx)!.cogs).toBe(expected);
    expect(costs.get(idx)!.versions.map((x) => x.id)).toEqual(["v2", "v1"]);

    // Kontribusi produk = omzet − HPP berversi − fee − belanja; HPP berlaku sekarang (15 Des) = versi baru.
    const row = (await list()).rows.find((r) => r.id === `product-${idx}`)!;
    expect(row.unit_cost.value).toBe("20000");
    const fees = Math.round(Number(row.paid_revenue) * ds.finance.feeRate);
    expect(Number(row.contribution.value)).toBe(Number(row.paid_revenue) - expected - fees - Number(row.spend.value));

    // Laporan keuangan membaca sumber yang sama: HPP total berubah sebesar selisih produk ini.
    expect(await hppOfFinance()).toBe(6_276_000 + after * 8_000);

    // Detail menampilkan riwayat, versi berlaku sekarang ditandai.
    const d = await detail(`product-${idx}`);
    expect(d.cost.source).toBe("finance");
    expect(d.cost.versions?.map((x) => x.id)).toEqual(["v2", "v1"]);
    expect(d.cost.current_id).toBe("v2");
  });

  it("produk tanpa versi: HPP kosong (bukan nol), kontribusi tidak tersedia, laporan keuangan menandai HPP kosong", async () => {
    const ds = await loadDataset("demo");
    const idx = [...ds.productById.keys()].find((i) => ds.orders.some((o) => o.product === i && o.status === "Lunas" && o.date <= "2026-12-15" && o.date >= "2026-12-01"))!;
    await setDemoCostVersions("demo", idx, []);
    const row = (await list()).rows.find((r) => r.id === `product-${idx}`)!;
    expect(row.unit_cost).toEqual({ value: null, state: "unavailable", reason: "COST_MISSING" });
    expect(row.contribution).toEqual({ value: null, state: "unavailable", reason: "COST_MISSING" });
    const d = await detail(`product-${idx}`);
    expect(d.checklist.find((c) => c.key === "hpp")!.done).toBe(false);
    const f = await body<FinanceResponse>(await getFinance(get("/finance")));
    expect(f.statement.provisional).toBe(true);
  });

  it("nol yang dikonfirmasi adalah angka sah Rp0, bukan kosong", async () => {
    const ds = await loadDataset("demo");
    const idx = [...ds.productById.keys()][0]!;
    await setDemoCostVersions("demo", idx, [v("nol", "2026-11-01", 0)]);
    const row = (await list()).rows.find((r) => r.id === `product-${idx}`)!;
    expect(row.unit_cost).toEqual({ value: "0", state: "complete" });
    expect(row.contribution.value).not.toBeNull();
  });

  it("peran tanpa finance.read: tidak ada HPP, kontribusi maupun riwayat di layar, detail, CSV", async () => {
    actAs("marketing");
    const row = (await list()).rows[0]!;
    expect(row.unit_cost).toMatchObject({ value: null, reason: "FORBIDDEN_FIELD" });
    expect(row.contribution).toMatchObject({ value: null, reason: "FORBIDDEN_FIELD" });
    const d = await detail("product-1");
    expect(d.cost.versions).toBeNull();
    expect(d.cost.current_id).toBeNull();
    expect(d.bundle.unit_cost).toMatchObject({ value: null, reason: "FORBIDDEN_FIELD" });
    const csv = await (await exportProducts(send("POST", "/products/export", { filters: {} }))).text();
    expect(csv).not.toContain("12000");
  });
});

describe("invarian omzet: jumlah per produk + belum terpetakan = omzet toko", () => {
  const storeRevenue = async (q = "") => Number((await body<FinanceResponse>(await getFinance(get(`/finance${q}`)))).statement.lines.find((l) => l.key === "paid_revenue")!.amount);
  it("periode bawaan dan periode lain pada demo", async () => {
    for (const [q, pq] of [["", ""], ["?from=2026-12-05&to=2026-12-12", "?from=2026-12-05&to=2026-12-12"], ["?from=2026-11-16&to=2026-11-30", "?from=2026-11-16&to=2026-11-30"]] as const) {
      const l = await list(pq);
      const perProduct = l.rows.reduce((a, r) => a + Number(r.paid_revenue), 0);
      expect(perProduct + Number(l.unmapped!.paid_revenue)).toBe(await storeRevenue(q));
    }
    expect((await list()).rows.reduce((a, r) => a + Number(r.paid_revenue), 0)).toBe(52_007_000);
  });
  it("order yang produknya tidak ada di katalog masuk ke omzet belum terpetakan, bukan hilang", async () => {
    // Ubah produk 40 order lunas pertama menjadi tidak dikenal (-1), lalu pulihkan.
    const orders = (demoJson as unknown as { orders: { status: string; product: number }[] }).orders;
    const changed = orders.filter((o) => o.status === "Lunas").slice(0, 40).map((o) => [o, o.product] as const);
    for (const [o] of changed) o.product = -1;
    const restore = () => changed.forEach(([o, prev]) => (o.product = prev));
    try {
      const l = await list();
      expect(Number(l.unmapped!.paid_revenue)).toBeGreaterThan(0);
      expect(l.rows.reduce((a, r) => a + Number(r.paid_revenue), 0) + Number(l.unmapped!.paid_revenue)).toBe(52_007_000);
    } finally {
      restore();
    }
  });
});

describe("pagu dana tes dari rencana bulanan keuangan", () => {
  const funds = async () => (await body<ExperimentListResponse>(await getExperiments(get("/experiments")))).funds!;

  it("tanpa dana tes: memakai pagu iklan rencana (Rp24 juta) dan menyebut asalnya", async () => {
    expect(await funds()).toMatchObject({ budget: "24000000", source: "spend_limit" });
  });

  it("test_limit rencana menjadi pagu dana tes; revisi rencana langsung terbaca", async () => {
    const t = await body<TargetResponse>(await getTargets(get("/targets")));
    const r = await putTarget(send("PUT", "/targets/2026-12", { goal: Number(t.target.goal), test_limit: 6_000_000, revision: t.target.revision, reason: "Dana tes dipisah" }), params("2026-12"));
    expect(r.status).toBe(200);
    expect(await funds()).toMatchObject({ budget: "6000000", reserved: "10000000", available: "-4000000", source: "test_limit" });
  });

  it("tidak membaca getAdBudget lagi di layar produk: pagu 0 bila rencana tak punya pagu apa pun", async () => {
    const t = await body<TargetResponse>(await getTargets(get("/targets")));
    // pagu iklan dikosongkan lewat revisi rencana; dana tes tetap kosong
    const r = await putTarget(send("PUT", "/targets/2026-12", { goal: Number(t.target.goal), spend_limit: null, revision: t.target.revision, reason: "Pagu dikosongkan" }), params("2026-12"));
    expect(r.status).toBe(200);
    expect(await funds()).toMatchObject({ budget: "0", source: "none" });
  });
});

describe("Meta tertunda menahan saran produk dan eksperimen", () => {
  it("skenario tertunda: belanja produk berlabel sementara, alasan META_STALE, rekomendasi mati", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const l = await list();
    expect(l.recommendations).toEqual({ enabled: false, reasons: ["META_STALE"] });
    const withSpend = l.rows.find((r) => Number(r.spend.value) > 0)!;
    expect(withSpend.spend).toMatchObject({ state: "stale", reason: "META_STALE" });
    expect(withSpend.contribution).toMatchObject({ state: "stale", reason: "META_STALE" });
  });
});

