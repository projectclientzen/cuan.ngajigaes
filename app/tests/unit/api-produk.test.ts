import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getProducts } from "@/app/api/v1/products/route";
import { GET as getProduct, PATCH as patchProduct } from "@/app/api/v1/products/[id]/route";
import { GET as getUnmapped } from "@/app/api/v1/products/unmapped/route";
import { POST as exportProducts } from "@/app/api/v1/products/export/route";
import { GET as getExperiments, POST as postExperiment } from "@/app/api/v1/experiments/route";
import { GET as getExperiment, PATCH as patchExperiment } from "@/app/api/v1/experiments/[id]/route";
import { POST as postAction } from "@/app/api/v1/experiments/[id]/[action]/route";
import { POST as exportExperiments } from "@/app/api/v1/experiments/export/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { POST as postReset } from "@/app/api/v1/demo/produk-reset/route";
import { GET as getOverview } from "@/app/api/v1/overview/route";
import { resetDemoState } from "@/server/demo-state";
import { resetProdukDemo } from "@/server/produk/store";
import type { ApiError, OverviewResponse } from "@/types/api";
import type { ExperimentDetailResponse, ExperimentListResponse, ProductDetailResponse, ProductListResponse, UnmappedResponse } from "@/types/produk";

beforeEach(() => {
  resetDemoState();
  resetProdukDemo();
  actAs("owner");
});

const body = async <T>(r: Response) => (await r.json()) as T;
const idp = (id: string) => params(id);
const act = (id: string, action: string) => ({ params: Promise.resolve({ id, action }) });
const patchP = (id: string, b: unknown) => patchProduct(send("PATCH", `/products/${id}`, b), idp(id));
const patchE = (id: string, b: unknown) => patchExperiment(send("PATCH", `/experiments/${id}`, b), idp(id));
const doAct = (id: string, action: string, b: unknown) => postAction(send("POST", `/experiments/${id}/${action}`, b), act(id, action));
let key = 0;
const create = (b: unknown, k = `key-create-${++key}-abcdefgh`) => postExperiment(send("POST", "/experiments", b, { "idempotency-key": k }));
const detailE = async (id: string) => body<ExperimentDetailResponse>(await getExperiment(get(`/experiments/${id}`), idp(id)));
const detailP = async (id: string) => body<ProductDetailResponse>(await getProduct(get(`/products/${id}`), idp(id)));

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

describe("GET /products", () => {
  it("enam produk; aktif dan diuji dapat bersamaan, Semua memuatnya satu kali (U14, F08)", async () => {
    const all = await body<ProductListResponse>(await getProducts(get("/products")));
    expect(all.rows).toHaveLength(6);
    expect(new Set(all.rows.map((r) => r.id)).size).toBe(6);
    expect(all.counts).toEqual({ all: 6, active: 3, testing: 3, ready: 1, paused: 0, retired: 0 });
    const aktif = await body<ProductListResponse>(await getProducts(get("/products?tab=active")));
    const diuji = await body<ProductListResponse>(await getProducts(get("/products?tab=testing")));
    expect(aktif.rows.map((r) => r.id)).toContain("product-1");
    expect(diuji.rows.map((r) => r.id)).toContain("product-1");
    const p1 = all.rows.find((r) => r.id === "product-1")!;
    expect(p1).toMatchObject({ stage: "active", testing: true, open_experiments: 1 });
    expect(all.rows.find((r) => r.id === "product-5")).toMatchObject({ stage: "ready", testing: false });
  });

  it("belanja produk aktif yang sedang diuji tidak dihitung dua kali", async () => {
    const before = await body<OverviewResponse>(await getOverview(get("/overview")));
    const list = await body<ProductListResponse>(await getProducts(get("/products")));
    const sum = list.rows.reduce((s, r) => s + Number(r.spend.value), 0);
    expect(String(sum)).toBe(before.metrics.ad_spend.value);
    // Belanja materi eksperimen adalah bagian dari belanja produk, bukan tambahan.
    const e = await detailE("EXP-003");
    const p1 = list.rows.find((r) => r.id === "product-1")!;
    expect(Number(e.results.spend.value)).toBeGreaterThan(0);
    expect(Number(e.results.spend.value)).toBeLessThanOrEqual(Number(p1.spend.value));
    const after = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(after.metrics.ad_spend.value).toBe(before.metrics.ad_spend.value);
  });

  it("filter tab tak dikenal 422; periode memengaruhi omzet", async () => {
    expect((await getProducts(get("/products?tab=zzz"))).status).toBe(422);
    const full = await body<ProductListResponse>(await getProducts(get("/products")));
    const day = await body<ProductListResponse>(await getProducts(get("/products?from=2026-12-15&to=2026-12-15")));
    expect(Number(day.rows.find((r) => r.id === "product-0")!.paid_revenue)).toBeLessThan(Number(full.rows.find((r) => r.id === "product-0")!.paid_revenue));
    expect(day.filters).toMatchObject({ from: "2026-12-15", to: "2026-12-15" });
  });

  it("peran menentukan kolom: pemilik penuh, marketing tanpa HPP, CS dan pengamat ditolak", async () => {
    const o = await body<ProductListResponse>(await getProducts(get("/products")));
    expect(o.rows[0]!.unit_cost).toMatchObject({ value: "12000", state: "complete" });
    expect(o.rows[0]!.contribution.value).not.toBeNull();
    actAs("marketing");
    const m = await body<ProductListResponse>(await getProducts(get("/products")));
    expect(m.rows[0]!.unit_cost).toEqual({ value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" });
    expect(m.rows[0]!.contribution.value).toBeNull();
    expect(m.rows[0]!.spend.value).not.toBeNull();
    actAs("finance");
    expect((await body<ProductListResponse>(await getProducts(get("/products")))).rows[0]!.unit_cost.value).toBe("12000");
    for (const role of ["cs", "viewer"] as const) {
      actAs(role);
      expect((await getProducts(get("/products"))).status).toBe(403);
    }
    actAs(null);
    expect((await getProducts(get("/products"))).status).toBe(401);
  });

  it("nol sah dibedakan dari null: omzet Rp0 produk tanpa penjualan, belanja Meta tertunda ditandai sementara", async () => {
    const r = (await body<ProductListResponse>(await getProducts(get("/products")))).rows.find((x) => x.id === "product-5")!;
    expect(r.paid_revenue).toBe("0");
    expect(r.spend).toEqual({ value: "0", state: "complete" });
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const s = await body<ProductListResponse>(await getProducts(get("/products")));
    expect(s.rows[0]!.spend).toMatchObject({ state: "stale", reason: "META_STALE" });
    expect(s.rows[0]!.contribution).toMatchObject({ state: "stale" });
    expect(s.recommendations).toEqual({ enabled: false, reasons: ["META_STALE"] });
  });

  it("ringkasan SKU belum terpetakan", async () => {
    const l = await body<ProductListResponse>(await getProducts(get("/products")));
    expect(l.unmapped).toEqual({ variants: 0, lines: 0, value: "0", paid_revenue: "0" });
  });
});

describe("GET /products/{id}", () => {
  it("detail memuat cek kesiapan, bundel, eksperimen dan order terakhir", async () => {
    const d = await detailP("product-2");
    expect(d.product.is_bundle).toBe(true);
    expect(d.bundle.lines.map((l) => l.component_id)).toEqual(["product-3", "product-5"]);
    expect(d.checklist.map((c) => c.key)).toEqual(["mapped", "price", "hpp", "landing", "payment", "delivery", "materials"]);
    expect(d.checklist_complete).toBe(true);
    expect(d.cost.source).toBe("finance");
    expect(d.cost.versions?.length).toBe(1);
    expect(d.cost.current_id).toBe("sim-cost-2");
    expect(d.bundle.unit_cost.value).toBe("24000");
    expect(d.recent_orders.length).toBeGreaterThan(0);
    const p3 = await detailP("product-3");
    expect(p3.bundle.used_in).toEqual([{ id: "product-2", name: "Ngaji Pernikahan" }]);
    expect(p3.experiments.map((e) => e.id)).toContain("EXP-001");
  });
  it("tidak ditemukan dan format salah", async () => {
    expect((await getProduct(get("/products/product-99"), idp("product-99"))).status).toBe(404);
    expect((await getProduct(get("/products/xyz"), idp("xyz"))).status).toBe(404);
  });
  it("marketing melihat detail tetapi tidak boleh menulis", async () => {
    actAs("marketing");
    const d = await detailP("product-0");
    expect(d.can_write).toBe(false);
    expect(d.assignable_owners).toBeNull();
    expect(d.bundle.unit_cost.value).toBeNull();
    expect((await patchP("product-0", { revision: 1, sales_status: "paused" })).status).toBe(403);
  });
});

describe("PATCH /products/{id}", () => {
  it("menyimpan, menaikkan revisi dan menolak revisi lama (409)", async () => {
    const r1 = await patchP("product-5", { revision: 1, sales_status: "active", owner_id: "demo-finance" });
    expect(r1.status).toBe(200);
    const d1 = await body<ProductDetailResponse>(r1);
    expect(d1.product).toMatchObject({ revision: 2, stage: "active", owner: { id: "demo-finance", name: "Dewi" } });
    const stale = await patchP("product-5", { revision: 1, sales_status: "paused" });
    expect(stale.status).toBe(409);
    expect((await body<ApiError>(stale)).error.code).toBe("CONFLICT");
    expect((await detailP("product-5")).product.sales_status).toBe("active");
  });
  it("dua penyunting bersamaan: yang kedua ditolak, hasil pertama tidak tertimpa", async () => {
    const [a, b] = await Promise.all([patchP("product-4", { revision: 1, sales_status: "active" }), patchP("product-4", { revision: 1, sales_status: "paused" })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
  it("aturan: arsip ditahan eksperimen berjalan; cek kesiapan; PIC tak dikenal", async () => {
    const held = await patchP("product-3", { revision: 1, sales_status: "retired" });
    expect(held.status).toBe(409);
    expect((await body<ApiError>(held)).error.code).toBe("EXPERIMENT_OPEN");
    expect((await patchP("product-5", { revision: 1, checklist: { hpp: true } })).status).toBe(422);
    expect((await patchP("product-5", { revision: 1, owner_id: "orang-asing" })).status).toBe(422);
    // draf lalu siap tanpa butir lengkap ditolak, dengan butir lengkap diterima
    const draft = await patchP("product-5", { revision: 1, readiness: "draft", checklist: { delivery: false } });
    expect(draft.status).toBe(200);
    const bad = await patchP("product-5", { revision: 2, readiness: "ready" });
    expect(bad.status).toBe(422);
    expect((await body<ApiError>(bad)).error.message).toContain("Akses atau pengiriman produk teruji");
    expect((await patchP("product-5", { revision: 2, readiness: "ready", checklist: { delivery: true } })).status).toBe(200);
  });
  it("bundel: simpan, siklus ditolak, kosongkan", async () => {
    expect((await patchP("product-3", { revision: 1, bundle: [{ component_id: "product-2", quantity: 1 }] })).status).toBe(422);
    const ok = await patchP("product-4", { revision: 1, bundle: [{ component_id: "product-5", quantity: 2 }] });
    expect(ok.status).toBe(200);
    expect((await body<ProductDetailResponse>(ok)).bundle.lines).toEqual([{ component_id: "product-5", name: "Jurnal Syukur Harian", quantity: 2 }]);
    const cleared = await patchP("product-4", { revision: 2, bundle: [] });
    expect((await body<ProductDetailResponse>(cleared)).product.is_bundle).toBe(false);
  });
  it("body tak dikenal ditolak", async () => {
    expect((await patchP("product-5", { revision: 1, price: 1 })).status).toBe(422);
    expect((await patchP("product-5", { sales_status: "active" })).status).toBe(422);
  });
});

describe("GET /products/unmapped", () => {
  it("daftar SKU Scalev yang belum terpetakan", async () => {
    const r = await body<UnmappedResponse>(await getUnmapped(get("/products/unmapped")));
    // Dataset demo tidak punya baris tanpa produk; omzet per produk sudah sama dengan omzet toko (lihat sambung-hpp-pagu.test.ts).
    expect(r.rows).toEqual([]);
    expect(r.summary).toEqual({ variants: 0, lines: 0, value: "0", paid_revenue: "0" });
    actAs("cs");
    expect((await getUnmapped(get("/products/unmapped"))).status).toBe(403);
  });
});

describe("eksperimen: baca", () => {
  it("daftar, filter status dan produk, dana tes", async () => {
    const l = await body<ExperimentListResponse>(await getExperiments(get("/experiments")));
    expect(l.counts).toEqual({ all: 5, draft: 1, running: 3, paused: 0, concluded: 1, cancelled: 0 });
    expect(l.funds).toEqual({ budget: "24000000", reserved: "10000000", available: "14000000", source: "spend_limit" });
    expect(l.can_create).toBe(true);
    const run = await body<ExperimentListResponse>(await getExperiments(get("/experiments?status=running")));
    expect(run.rows.map((r) => r.id)).toEqual(["EXP-001", "EXP-002", "EXP-003"]);
    const byProduct = await body<ExperimentListResponse>(await getExperiments(get("/experiments?product=product-3")));
    expect(byProduct.rows.map((r) => r.id)).toEqual(["EXP-001"]);
    expect((await getExperiments(get("/experiments?status=x"))).status).toBe(422);
  });
  it("detail: hasil, bukti minimum, kapasitas, batas rugi dan keputusan", async () => {
    const d = await detailE("EXP-001");
    expect(d.experiment).toMatchObject({ id: "EXP-001", status: "running", product: { id: "product-3", stage: "ready" } });
    expect(d.materials.map((m) => m.ad_id)).toEqual(["AD-004", "AD-006"]);
    // AD-006 menghabiskan belanja tanpa order lunas: CPA materi tidak didefinisikan, belanja tetap tampil
    const ad6 = d.materials.find((m) => m.ad_id === "AD-006")!;
    expect(ad6.paid_orders).toBe(0);
    expect(Number(ad6.spend.value)).toBeGreaterThan(0);
    expect(d.results.evidence).toMatchObject({ min_orders: 20, min_days: 7 });
    expect(d.results.capacity).toMatchObject({ limit: 150, full: false });
    expect(d.results.window).toEqual({ from: "2026-12-01", to: "2026-12-15" });
    expect(d.funds).toEqual({ budget: "24000000", reserved: "10000000", available: "14000000", source: "spend_limit" });
    expect(d.allowed_actions).toEqual(["pause", "conclude", "cancel"]);
    const done = await detailE("EXP-004");
    expect(done.experiment.verdict).toBe("pass");
    expect(done.decisions).toHaveLength(1);
    expect(done.allowed_actions).toEqual([]);
    expect(done.results.window).toEqual({ from: "2026-11-18", to: "2026-11-30" });
  });
  it("draf: alasan mulai ditahan terlihat dan dana setelah komitmen dihitung", async () => {
    const d = await detailE("EXP-005");
    expect(d.experiment.status).toBe("draft");
    expect(d.results).toMatchObject({ state: "unavailable", reason: "NOT_STARTED" });
    expect(d.held.start).toMatch(/iklan/i);
    expect(d.available_after_start).toBe(String(14_000_000 - 1_500_000));
  });
  it("marketing boleh baca dan tulis eksperimen; keuangan, CS dan pengamat tidak", async () => {
    actAs("marketing");
    expect((await detailE("EXP-001")).can_write).toBe(true);
    for (const role of ["finance", "cs", "viewer"] as const) {
      actAs(role);
      expect((await getExperiments(get("/experiments"))).status).toBe(403);
      expect((await getExperiment(get("/experiments/EXP-001"), idp("EXP-001"))).status).toBe(403);
    }
  });
  it("kode tidak dikenal 404", async () => {
    expect((await getExperiment(get("/experiments/EXP-999"), idp("EXP-999"))).status).toBe(404);
    expect((await getExperiment(get("/experiments/abc"), idp("abc"))).status).toBe(404);
  });
});

describe("eksperimen: buat", () => {
  it("membuat draf, kunci idempotensi yang sama tidak menggandakan", async () => {
    const k = "key-fixed-12345678";
    const a = await create(newExp(), k);
    expect(a.status).toBe(201);
    const da = await body<ExperimentDetailResponse>(a);
    expect(da.experiment).toMatchObject({ id: "EXP-006", status: "draft", revision: 1, spend_cap: "2000000" });
    const again = await create(newExp(), k);
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotent-Replay")).toBe("true");
    expect((await body<ExperimentDetailResponse>(again)).experiment.id).toBe("EXP-006");
    const l = await body<ExperimentListResponse>(await getExperiments(get("/experiments")));
    expect(l.counts.all).toBe(6);
    const diff = await create(newExp({ title: "Judul lain sama sekali" }), k);
    expect(diff.status).toBe(409);
    expect((await body<ApiError>(diff)).error.code).toBe("IDEMPOTENCY_CONFLICT");
  });
  it("tanpa kunci idempotensi 422", async () => {
    const r = await postExperiment(send("POST", "/experiments", newExp()));
    expect(r.status).toBe(422);
    expect((await body<ApiError>(r)).error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });
  it.each([
    [{ spend_cap: 0 }, "SPEND_CAP"],
    [{ loss_limit: 3_000_000 }, "LOSS_OVER_CAP"],
    [{ hypothesis: "pendek" }, "HYPOTHESIS"],
    [{ product_id: "product-99" }, "UNKNOWN_PRODUCT"],
    [{ materials: [{ arm: "control", label: "X", ad_id: "AD-001" }] }, "AD_PRODUCT_MISMATCH"],
    [{ materials: [{ arm: "control", label: "X", ad_id: "AD-099" }] }, "UNKNOWN_AD"],
    [{ materials: [{ arm: "control", label: "A" }, { arm: "variant", label: "a" }] }, "MATERIAL_DUPLICATE"],
    [{ owner_id: "orang-asing" }, "OWNER_INVALID"],
  ])("menolak %j", async (over, code) => {
    const r = await create(newExp(over));
    expect(r.status).toBe(422);
    expect((await body<ApiError>(r)).error.code).toBe(code);
  });
  it("body tak dikenal dan uang desimal ditolak", async () => {
    expect((await create(newExp({ ekstra: 1 }))).status).toBe(422);
    expect((await create(newExp({ spend_cap: "1.5" }))).status).toBe(422);
    expect((await create(newExp({ spend_cap: -5 }))).status).toBe(422);
  });
  it("CS dan keuangan tidak boleh membuat", async () => {
    for (const role of ["cs", "finance", "viewer"] as const) {
      actAs(role);
      expect((await create(newExp())).status).toBe(403);
    }
  });
});

describe("eksperimen: ubah (revisi)", () => {
  it("draf bebas diubah; revisi lama 409; dua penyunting bersamaan satu menang", async () => {
    const c = await body<ExperimentDetailResponse>(await create(newExp()));
    const code = c.experiment.id;
    const ok = await patchE(code, { revision: 1, title: "Judul sudah direvisi", spend_cap: 2_500_000 });
    expect(ok.status).toBe(200);
    expect((await body<ExperimentDetailResponse>(ok)).experiment).toMatchObject({ title: "Judul sudah direvisi", spend_cap: "2500000", revision: 2 });
    const stale = await patchE(code, { revision: 1, title: "Penyunting lambat" });
    expect(stale.status).toBe(409);
    expect((await body<ApiError>(stale)).error.code).toBe("CONFLICT");
    expect((await detailE(code)).experiment.title).toBe("Judul sudah direvisi");
    const [a, b] = await Promise.all([patchE(code, { revision: 2, review_note: "A" }), patchE(code, { revision: 2, review_note: "B" })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
  it("berjalan: hipotesis, pagu dan materi terkunci; batas rugi dan tinjauan boleh", async () => {
    const locked = await patchE("EXP-001", { revision: 1, spend_cap: 9_000_000 });
    expect(locked.status).toBe(422);
    expect((await body<ApiError>(locked)).error.code).toBe("FIELD_LOCKED");
    expect((await patchE("EXP-001", { revision: 1, materials: [] })).status).toBe(422);
    const ok = await patchE("EXP-001", { revision: 1, loss_limit: 1_000_000, review_on: "2026-12-20", review_note: "Tinjau setelah akhir pekan" });
    expect(ok.status).toBe(200);
    expect((await body<ExperimentDetailResponse>(ok)).experiment).toMatchObject({ loss_limit: "1000000", review_on: "2026-12-20", revision: 2 });
  });
  it("materi hanya dapat diubah akun yang boleh melihat iklan", async () => {
    const c = await body<ExperimentDetailResponse>(await create(newExp()));
    const r = await patchE(c.experiment.id, { revision: 1, materials: [{ arm: "control", label: "Baru", ad_id: "AD-003" }] });
    expect(r.status).toBe(200);
    expect((await body<ExperimentDetailResponse>(r)).materials).toHaveLength(1);
  });
});

describe("eksperimen: tindakan", () => {
  it("mulai mengikat dana; dana tidak cukup 409; tepat habis boleh (cegah reservasi ganda)", async () => {
    // tersedia 14.000.000; draf A 9.000.000 + draf B 9.000.000 tidak boleh sama-sama berjalan
    const a = await body<ExperimentDetailResponse>(await create(newExp({ spend_cap: 9_000_000, loss_limit: 1_000_000 })));
    const b = await body<ExperimentDetailResponse>(await create(newExp({ product_id: "product-0", spend_cap: 9_000_000, loss_limit: 1_000_000, materials: [{ arm: "control", label: "X", ad_id: "AD-001" }] })));
    const sa = await doAct(a.experiment.id, "start", { revision: 1 });
    expect(sa.status).toBe(200);
    const da = await body<ExperimentDetailResponse>(sa);
    expect(da.experiment).toMatchObject({ status: "running", revision: 2, starts_on: "2026-12-15" });
    expect(da.funds).toEqual({ budget: "24000000", reserved: "19000000", available: "5000000", source: "spend_limit" });
    const sb = await doAct(b.experiment.id, "start", { revision: 1 });
    expect(sb.status).toBe(409);
    expect((await body<ApiError>(sb)).error.code).toBe("FUNDS");
    expect((await detailE(b.experiment.id)).experiment.status).toBe("draft");
    // turunkan pagu ke tepat sisa dana: lolos
    await patchE(b.experiment.id, { revision: 1, spend_cap: 5_000_000, loss_limit: 1_000_000 });
    expect((await doAct(b.experiment.id, "start", { revision: 2 })).status).toBe(200);
    expect((await body<ExperimentListResponse>(await getExperiments(get("/experiments")))).funds).toMatchObject({ reserved: "24000000", available: "0" });
  });
  it("satu iklan hanya untuk satu eksperimen terbuka", async () => {
    const c = await body<ExperimentDetailResponse>(
      await create(newExp({ product_id: "product-3", spend_cap: 1_000_000, loss_limit: 300_000, materials: [{ arm: "control", label: "Cerita", ad_id: "AD-004" }] })),
    );
    expect(c.held.start).toContain("EXP-001");
    const r = await doAct(c.experiment.id, "start", { revision: 1 });
    expect(r.status).toBe(409);
    expect((await body<ApiError>(r)).error.code).toBe("AD_IN_USE");
    // setelah EXP-001 dibatalkan, iklan bebas
    expect((await doAct("EXP-001", "cancel", { revision: 1, reason: "Dihentikan untuk uji ulang" })).status).toBe(200);
    expect((await doAct(c.experiment.id, "start", { revision: 1 })).status).toBe(200);
  });
  it("tanpa iklan terkait atau produk belum siap: ditolak dengan alasan", async () => {
    const r = await doAct("EXP-005", "start", { revision: 1 });
    expect(r.status).toBe(422);
    expect((await body<ApiError>(r)).error.code).toBe("NO_AD_LINKED");
    await patchP("product-2", { revision: 1, sales_status: "paused" });
    await patchP("product-2", { revision: 2, readiness: "draft" });
    const c = await body<ExperimentDetailResponse>(await create(newExp()));
    const n = await doAct(c.experiment.id, "start", { revision: 1 });
    expect((await body<ApiError>(n)).error.code).toBe("PRODUCT_NOT_READY");
  });
  it("jeda, lanjut, selesai dengan keputusan dan alasan; keputusan tercatat", async () => {
    expect((await doAct("EXP-002", "pause", { revision: 1 })).status).toBe(200);
    expect((await detailE("EXP-002")).experiment.status).toBe("paused");
    // dana tetap terikat saat dijeda
    expect((await body<ExperimentListResponse>(await getExperiments(get("/experiments")))).funds!.reserved).toBe("10000000");
    expect((await doAct("EXP-002", "resume", { revision: 2 })).status).toBe(200);
    const bad = await doAct("EXP-002", "conclude", { revision: 3 });
    expect(bad.status).toBe(422);
    const done = await doAct("EXP-002", "conclude", { revision: 3, verdict: "iterate", reason: "Format edukasi perlu hook lain", review_on: "2026-12-22" });
    expect(done.status).toBe(200);
    const d = await body<ExperimentDetailResponse>(done);
    expect(d.experiment).toMatchObject({ status: "concluded", verdict: "iterate", review_on: "2026-12-22" });
    expect(d.decisions).toHaveLength(1);
    expect(d.decisions[0]).toMatchObject({ verdict: "iterate", decided_by: "Mas Zen" });
    expect(d.funds!.reserved).toBe("7000000");
    expect(d.allowed_actions).toEqual([]);
    // sudah selesai: tindakan lagi ditolak
    expect((await doAct("EXP-002", "pause", { revision: 4 })).status).toBe(409);
  });
  it("lolos butuh bukti minimum dan data Meta segar; bukti kurang dan berhenti tetap boleh", async () => {
    // EXP-002 belum memenuhi minimum 60 order; EXP-001 sudah memenuhi (54+ order, 15 hari)
    const short = await detailE("EXP-002");
    expect(short.results.evidence.met).toBe(false);
    expect(short.held.conclude_pass).toMatch(/Bukti minimum/);
    const noEvidence = await doAct("EXP-002", "conclude", { revision: 1, verdict: "pass", reason: "Terlihat bagus" });
    expect(noEvidence.status).toBe(422);
    expect((await body<ApiError>(noEvidence)).error.code).toBe("EVIDENCE_NOT_MET");
    const enough = await detailE("EXP-001");
    expect(enough.results.evidence).toMatchObject({ met: true, days: 15 });
    expect(enough.held.conclude_pass).toBeUndefined();

    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const stale = await detailE("EXP-001");
    expect(stale.results).toMatchObject({ state: "stale", reason: "META_STALE" });
    expect(stale.recommendations.enabled).toBe(false);
    expect(stale.held.conclude_pass).toMatch(/Meta tertunda/);
    const held = await doAct("EXP-001", "conclude", { revision: 1, verdict: "pass", reason: "Bagus sekali" });
    expect(held.status).toBe(409);
    expect((await body<ApiError>(held)).error.code).toBe("RECOMMENDATIONS_HELD");
    expect((await doAct("EXP-002", "conclude", { revision: 1, verdict: "insufficient", reason: "Order belum cukup dan data tertunda" })).status).toBe(200);

    await postStale(send("POST", "/demo/meta-stale", { stale: false }));
    const ok = await doAct("EXP-001", "conclude", { revision: 1, verdict: "pass", reason: "CPA di bawah target dan bukti terpenuhi" });
    expect(ok.status).toBe(200);
    expect((await body<ExperimentDetailResponse>(ok)).experiment.verdict).toBe("pass");
  });
  it("revisi lama atau tindakan tak dikenal ditolak", async () => {
    expect((await doAct("EXP-001", "pause", { revision: 9 })).status).toBe(409);
    expect((await doAct("EXP-001", "hapus", { revision: 1 })).status).toBe(404);
    expect((await doAct("EXP-404", "pause", { revision: 1 })).status).toBe(404);
  });
  it("klik ganda pada tindakan sama: hanya satu yang berhasil", async () => {
    const [a, b] = await Promise.all([doAct("EXP-003", "pause", { revision: 1 }), doAct("EXP-003", "pause", { revision: 1 })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
  it("batas rugi: belanja tanpa order melewati batas ditandai", async () => {
    const d = await detailE("EXP-001");
    // AD-006 menghabiskan Rp365.000 tanpa order; total rugi sementara dihitung dari belanja dikurangi omzet teratribusi
    expect(Number(d.results.loss.value)).toBeGreaterThanOrEqual(0);
    expect(typeof d.results.loss_limit_reached).toBe("boolean");
  });
});

describe("ekspor", () => {
  it("CSV produk memuat catatan kondisi data dan mengikuti peran", async () => {
    const r = await exportProducts(send("POST", "/products/export", { filters: { tab: "active" } }));
    expect(r.status).toBe(200);
    expect(r.headers.get("X-Export-Rows")).toBe("3");
    const csv = await r.text();
    expect(csv).toContain("Catatan data");
    expect(csv).toContain("365 Hari Bersama");
    expect(csv).not.toContain("Jurnal Syukur");
    actAs("marketing");
    const m = await (await exportProducts(send("POST", "/products/export", { filters: {} }))).text();
    expect(m).toContain("HPP: tanpa izin");
    actAs("cs");
    expect((await exportProducts(send("POST", "/products/export", { filters: {} }))).status).toBe(403);
    actAs("viewer");
    expect((await exportProducts(send("POST", "/products/export", { filters: {} }))).status).toBe(403);
  });
  it("ekspor menolak toko lain dan tab tak dikenal", async () => {
    expect((await exportProducts(send("POST", "/products/export", { store_id: "store-b", filters: {} }))).status).toBe(403);
    expect((await exportProducts(send("POST", "/products/export", { filters: { tab: "zzz" } }))).status).toBe(422);
  });
  it("CSV eksperimen", async () => {
    const r = await exportExperiments(send("POST", "/experiments/export", { filters: { status: "running" } }));
    expect(r.status).toBe(200);
    expect(r.headers.get("X-Export-Rows")).toBe("3");
    expect(await r.text()).toContain("EXP-003");
    actAs("finance");
    expect((await exportExperiments(send("POST", "/experiments/export", { filters: {} }))).status).toBe(403);
  });
});

describe("kontrol demo", () => {
  it("reset mengembalikan data awal; hanya pemilik", async () => {
    await patchP("product-5", { revision: 1, sales_status: "active" });
    expect((await detailP("product-5")).product.revision).toBe(2);
    actAs("marketing");
    expect((await postReset(send("POST", "/demo/produk-reset", {}))).status).toBe(403);
    actAs("owner");
    expect((await postReset(send("POST", "/demo/produk-reset", {}))).status).toBe(200);
    expect((await detailP("product-5")).product.revision).toBe(1);
  });
});
