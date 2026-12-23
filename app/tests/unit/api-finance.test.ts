// API keuangan pada mode demo (tanpa PostgreSQL): angka kontrol P1, peran, biaya manual, HPP read-only, ekspor, target berversi.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, params, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getFinance } from "@/app/api/v1/finance/route";
import { GET as getFunds } from "@/app/api/v1/finance/funds/route";
import { GET as getExpenses, POST as postExpense } from "@/app/api/v1/finance/expenses/route";
import { POST as voidExpense } from "@/app/api/v1/finance/expenses/[id]/void/route";
import { GET as getCosts, POST as postCost } from "@/app/api/v1/finance/costs/route";
import { POST as reconcile } from "@/app/api/v1/finance/payouts/[id]/reconcile/route";
import { POST as postExport } from "@/app/api/v1/exports/route";
import { GET as getOverview } from "@/app/api/v1/overview/route";
import { GET as getTargets, POST as postTargets } from "@/app/api/v1/targets/route";
import { PUT as putTarget } from "@/app/api/v1/targets/[id]/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { resetDemoState } from "@/server/demo-state";
import { resetDemoFinance } from "@/server/finance/demo";
import { resetDemoPlans } from "@/server/plans";
import type { ApiError, FinanceCostsResponse, FinanceExpense, FinanceExpensesResponse, FinanceFundsResponse, FinanceResponse, OverviewResponse, TargetResponse } from "@/types/api";

beforeEach(() => {
  resetDemoState();
  resetDemoFinance();
  resetDemoPlans();
  actAs("owner");
});

const body = async <T>(r: Response) => (await r.json()) as T;
const line = (f: FinanceResponse, key: string) => f.statement.lines.find((l) => l.key === key)!;
const fin = async (q = "") => body<FinanceResponse>(await getFinance(get(`/finance${q}`)));
const newExpense = (b: Record<string, unknown> = {}) =>
  postExpense(send("POST", "/finance/expenses", { category: "tools", amount: 100_000, booked_on: "2026-12-10", external_ref: "INV-001", ...b }));

describe("GET /finance: angka kontrol 1–15 Des 2026", () => {
  it("urutan laporan dan nilai sama dengan prototype/README: omzet, HPP, laba kotor, fee, belanja, kontribusi, beban, laba operasional", async () => {
    const f = await fin();
    expect(f.statement.lines.map((l) => l.key)).toEqual([
      "paid_revenue", "refunds", "net_sales", "hpp", "gross_profit", "variable_costs", "ad_spend", "contribution_after_ads", "operating_costs", "operating_profit",
    ]);
    const v = (k: string) => line(f, k).amount;
    expect(v("paid_revenue")).toBe("52007000");
    expect(v("refunds")).toBe("0");
    expect(v("net_sales")).toBe("52007000");
    expect(v("hpp")).toBe("6276000");
    expect(v("gross_profit")).toBe("45731000");
    expect(v("variable_costs")).toBe("1300175");
    expect(v("ad_spend")).toBe("12729000");
    expect(v("contribution_after_ads")).toBe("31701825");
    expect(v("operating_costs")).toBe("3525000");
    expect(v("operating_profit")).toBe("28176825");
    expect(f.statement.contribution_before_ads).toBe("44430825");
    expect(f.statement.provisional).toBe(false);
    expect(f.statement.causes).toEqual([]);
    expect(f.counts).toMatchObject({ paid_orders: 523, pending_orders: 22, refunds: 0 });
    expect(f.simulation).toBe(true);
    expect(f.note).toContain("Biaya transaksi 2,5%");
  });

  it("anggaran Desember: pagu Rp24 juta, terpakai Rp12.729.000, sisa Rp11.271.000; top-up kosong", async () => {
    const f = await fin();
    expect(f.budget).toMatchObject({ month: "2026-12", limit: "24000000", spent: "12729000", remaining: "11271000", exhausted: false, topups: "0", topup_count: 0 });
    expect(f.budget.used_pct).toBeCloseTo(53.04, 2);
    expect(f.funds_available).toBe(false);
  });

  it("KPI: empat kartu dengan deret harian dan pembanding periode sebelumnya", async () => {
    const f = await fin();
    expect(f.kpis.map((k) => k.key)).toEqual(["paid_revenue", "paid_orders", "ad_spend", "operating_profit"]);
    const rev = f.kpis[0]!;
    expect(rev.value).toBe("52007000");
    expect(rev.series).toHaveLength(15);
    expect(rev.previous).not.toBeNull();
    expect(f.kpis[1]!.value).toBe(523);
    expect(f.kpis[3]!.value).toBe("28176825");
    expect(f.previous_range).toEqual({ from: "2026-11-16", to: "2026-11-30", state: "complete" });
  });

  it("compare=none menghilangkan pembanding; periode di luar jendela data ditolak 422", async () => {
    const f = await fin("?compare=none");
    expect(f.previous_range).toBeNull();
    expect(f.kpis[0]!.previous).toBeNull();
    expect((await getFinance(get("/finance?from=2026-10-01&to=2026-10-05"))).status).toBe(422);
    expect((await getFinance(get("/finance?from=2026-12-15&to=2026-12-01"))).status).toBe(422);
  });

  it("satu hari: perhitungan tidak berbagi dengan hari lain", async () => {
    const one = await fin("?from=2026-12-15&to=2026-12-15");
    const all = await fin();
    expect(Number(line(one, "paid_revenue").amount)).toBeLessThan(Number(line(all, "paid_revenue").amount));
    expect(line(one, "operating_costs").amount).toBe("235000");
  });

  it("Ringkasan memakai laporan yang sama (satu sumber laba)", async () => {
    const f = await fin();
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.metrics.operating_profit.value).toBe(line(f, "operating_profit").amount);
    // Keputusan MZ 23 Des 2026: Ringkasan memakai gross profit = omzet − belanja, sama dengan blok `gross` di /finance
    // (bukan baris "Laba kotor" laporan).
    expect(o.metrics.gross_profit.value).toBe(f.gross.profit);
  });
});

describe("akses per peran", () => {
  it("pemilik dan keuangan boleh; marketing, CS dan pengamat ditolak 403; tanpa sesi 401", async () => {
    for (const role of ["owner", "finance"] as const) {
      actAs(role);
      expect((await getFinance(get("/finance"))).status, role).toBe(200);
      expect((await getExpenses(get("/finance/expenses"))).status, role).toBe(200);
      expect((await getCosts(get("/finance/costs"))).status, role).toBe(200);
      expect((await getFunds(get("/finance/funds"))).status, role).toBe(200);
    }
    for (const role of ["marketing", "cs", "viewer"] as const) {
      actAs(role);
      for (const r of [await getFinance(get("/finance")), await getExpenses(get("/finance/expenses")), await getCosts(get("/finance/costs")), await getFunds(get("/finance/funds"))]) {
        expect(r.status, role).toBe(403);
        const text = await r.text();
        expect(text).not.toMatch(/52007000|Omzet|paid_revenue/); // tanpa data sensitif di respons penolakan
      }
      expect((await newExpense()).status, role).toBe(403);
      expect((await postCost(send("POST", "/finance/costs", {}))).status, role).toBe(403);
      expect((await reconcile(send("POST", "/finance/payouts/x/reconcile", {}), params("x"))).status, role).toBe(403);
    }
    actAs(null);
    expect((await getFinance(get("/finance"))).status).toBe(401);
  });

  it("F13: parameter toko lain ditolak 403 tanpa data", async () => {
    for (const q of ["?store_id=store-b", "?store=other"]) {
      const r = await getFinance(get(`/finance${q}`));
      expect(r.status).toBe(403);
      expect((await body<ApiError>(r)).error.code).toBe("FORBIDDEN_STORE");
    }
    const ex = await postExport(send("POST", "/exports", { kind: "finance", store_id: "store-b", filters: {} }));
    expect(ex.status).toBe(403);
  });

  it("ekspor keuangan: CSV berisi laporan dan biaya; CS dan pengamat ditolak", async () => {
    const r = await postExport(send("POST", "/exports", { kind: "finance", filters: { from: "2026-12-01", to: "2026-12-15" } }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/csv");
    const csv = await r.text();
    expect(csv).toContain("Omzet lunas");
    expect(csv).toContain("52007000");
    expect(csv).toContain("Laba operasional");
    expect(csv).toContain("28176825");
    expect(csv).toContain("SIM-FEE-2026-12-01");
    for (const role of ["cs", "viewer", "marketing"] as const) {
      actAs(role);
      expect((await postExport(send("POST", "/exports", { kind: "finance", filters: {} }))).status, role).toBe(403);
    }
  });
});

describe("Meta tertunda: laba sementara, nilai lama tetap tampil", () => {
  it("F06/U10: belanja stale, laba ditandai sementara dengan penyebab, omzet tetap lengkap", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const f = await fin();
    expect(line(f, "ad_spend")).toMatchObject({ amount: "12729000", state: "stale", reason: "META_STALE" });
    expect(line(f, "operating_profit").state).toBe("stale");
    expect(line(f, "paid_revenue").state).toBe("complete");
    expect(f.statement.provisional).toBe(true);
    expect(f.statement.causes.map((c) => c.code)).toEqual(["AD_SPEND_STALE"]);
    expect(f.sources.meta.status).toBe("stale");
    expect(f.budget.state).toBe("stale");
    const o = await body<OverviewResponse>(await getOverview(get("/overview")));
    expect(o.metrics.operating_profit.state).toBe("stale");
    await postStale(send("POST", "/demo/meta-stale", { stale: false }));
    expect((await fin()).statement.provisional).toBe(false);
  });
});

describe("biaya manual (demo, memori)", () => {
  it("catat biaya operasional: masuk laba rugi pada tanggal pembukuan, sisa laporan tetap", async () => {
    const r = await newExpense({ category: "vps", amount: 150_000, booked_on: "2026-12-10", external_ref: "INV-VPS-12" });
    expect(r.status).toBe(201);
    const e = (await body<{ expense: FinanceExpense; created: boolean }>(r)).expense;
    expect(e).toMatchObject({ category: "vps", cost_class: "operating", amount: "150000", source: "manual", external_ref: "INV-VPS-12", voided: false });
    const f = await fin();
    expect(line(f, "operating_costs").amount).toBe("3675000");
    expect(line(f, "operating_profit").amount).toBe("28026825");
    expect(line(f, "gross_profit").amount).toBe("45731000");
    // di luar periode tidak ikut
    expect(line(await fin("?from=2026-12-01&to=2026-12-09"), "operating_costs").amount).toBe("2115000");
  });

  it("biaya variabel masuk baris biaya variabel dan mengubah labelnya", async () => {
    await newExpense({ category: "commission", amount: 200_000, external_ref: "KOM-1" });
    const f = await fin();
    expect(line(f, "variable_costs")).toMatchObject({ amount: "1500175", label: "Biaya variabel" });
    expect(f.statement.variable_breakdown.map((b) => b.category)).toEqual(["transaction_fee", "commission"]);
  });

  it("satu biaya dicatat sekali: referensi sama dan isi sama → idempoten 200; isi berbeda → 409", async () => {
    expect((await newExpense()).status).toBe(201);
    const again = await newExpense();
    expect(again.status).toBe(200);
    expect((await body<{ created: boolean }>(again)).created).toBe(false);
    const conflict = await newExpense({ amount: 999 });
    expect(conflict.status).toBe(409);
    expect((await body<ApiError>(conflict)).error.code).toBe("DUPLICATE_REF");
    const list = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?kelas=operating&from=2026-12-10&to=2026-12-10")));
    expect(list.rows.filter((x) => x.external_ref === "INV-001")).toHaveLength(1);
  });

  it("validasi: kategori, jumlah, tanggal, referensi", async () => {
    const bad: Record<string, unknown>[] = [
      { category: "ad_spend" },
      { category: "hpp" },
      { amount: -1 },
      { amount: 1.5 },
      { amount: "abc" },
      { amount: 10_000_000_000_000 },
      { booked_on: "2026-12-32" },
      { booked_on: "2099-01-01" },
      { booked_on: "kemarin" },
      { external_ref: undefined },
      { external_ref: "" },
    ];
    for (const b of bad) {
      const r = await postExpense(send("POST", "/finance/expenses", { category: "tools", amount: 1000, booked_on: "2026-12-10", external_ref: "X", ...b }));
      expect(r.status, JSON.stringify(b)).toBe(422);
    }
    const r = await postExpense(send("POST", "/finance/expenses", "bukan json"));
    expect(r.status).toBe(422);
  });

  it("Rp0 sah sebagai konfirmasi tidak ada biaya; bukti saja (tanpa referensi) diterima", async () => {
    const r = await postExpense(send("POST", "/finance/expenses", { category: "commission", amount: 0, booked_on: "2026-12-10", evidence_ref: "Konfirmasi: tidak ada komisi" }));
    expect(r.status).toBe(201);
    expect(line(await fin(), "variable_costs").amount).toBe("1300175");
  });

  it("batalkan dengan alasan: keluar dari laporan, tetap terlihat di daftar; dua kali 409; baris simulasi tidak bisa dibatalkan", async () => {
    const e = (await body<{ expense: FinanceExpense }>(await newExpense({ amount: 500_000, category: "salary", external_ref: "GAJI-1" }))).expense;
    expect(line(await fin(), "operating_costs").amount).toBe("4025000");
    expect((await voidExpense(send("POST", "x", { reason: "x" }), params(e.id))).status).toBe(422);
    expect((await voidExpense(send("POST", "x", { reason: "Salah input" }), params(e.id))).status).toBe(200);
    expect(line(await fin(), "operating_costs").amount).toBe("3525000");
    const list = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?from=2026-12-10&to=2026-12-10")));
    expect(list.rows.find((x) => x.id === e.id)).toMatchObject({ voided: true, void_reason: "Salah input" });
    expect((await voidExpense(send("POST", "x", { reason: "Salah input" }), params(e.id))).status).toBe(409);
    expect((await voidExpense(send("POST", "x", { reason: "Coba" }), params("sim-fee-2026-12-01"))).status).toBe(404);
  });

  it("daftar: total, cursor dan filter jenis", async () => {
    const all = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?limit=10")));
    expect(all.rows).toHaveLength(10);
    expect(all.total_count).toBe(30); // 15 hari × (fee harian + beban harian)
    expect(all.total_amount).toBe("4825175");
    expect(all.next_cursor).toBe("10");
    const page2 = await body<FinanceExpensesResponse>(await getExpenses(get(`/finance/expenses?limit=10&cursor=${all.next_cursor}`)));
    expect(page2.rows[0]!.id).not.toBe(all.rows[0]!.id);
    const op = await body<FinanceExpensesResponse>(await getExpenses(get("/finance/expenses?kelas=operating")));
    expect(op.total_count).toBe(15);
    expect(op.total_amount).toBe("3525000");
    expect((await getExpenses(get("/finance/expenses?kelas=lain"))).status).toBe(422);
    expect((await getExpenses(get("/finance/expenses?cursor=abc"))).status).toBe(422);
  });
});

describe("HPP, pencairan dan rekonsiliasi pada demo", () => {
  it("HPP simulasi seragam dan read-only; nol tanpa konfirmasi ditolak lebih dulu", async () => {
    const c = await body<FinanceCostsResponse>(await getCosts(get("/finance/costs")));
    expect(c.editable).toBe(false);
    expect(c.rows).toHaveLength(6);
    expect(c.rows.every((r) => r.current?.unit_cost === "12000")).toBe(true);
    const mk = (b: Record<string, unknown>) => postCost(send("POST", "/finance/costs", { product_id: "product-0", unit_cost: 15_000, effective_on: "2026-12-01", reason: "Naik", ...b }));
    expect((await mk({})).status).toBe(409);
    expect((await mk({ unit_cost: 0 })).status).toBe(422);
    expect((await mk({ unit_cost: 5, zero_confirmed: true })).status).toBe(422);
    expect((await mk({ reason: "" })).status).toBe(422);
  });

  it("pencairan tidak tersedia pada demo dan tidak ditebak dari omzet", async () => {
    const r = await body<FinanceFundsResponse>(await getFunds(get("/finance/funds")));
    expect(r).toMatchObject({ available: false, paid: null, settled: null, bank_received: null, difference: null, payouts: [] });
    expect(r.reason).toContain("belum tersedia");
    const rc = await reconcile(send("POST", "/finance/payouts/x/reconcile", { outcome: "matched", reason: "ok ok" }), params("x"));
    expect(rc.status).toBe(404);
  });
});

describe("target berversi (demo)", () => {
  const put = (b: unknown, id = "2026-12") => putTarget(send("PUT", `/targets/${id}`, b), params(id));
  const targets = async (q = "") => body<TargetResponse>(await getTargets(get(`/targets${q}`)));

  it("revisi menyimpan pagu, basis dan bobot; versi naik dan riwayat mencatat pelaku", async () => {
    const w = [...Array(30).fill(322), 340]; // 31 hari: 30×322 + 340 = 10000
    expect(w.reduce((a: number, b: number) => a + b, 0)).toBe(10_000);
    const r = await put({ goal: 90_000_000, revision: 1, reason: "Kampanye Natal", spend_limit: 30_000_000, test_limit: 2_000_000, basis: "net_sales", day_weights: w });
    expect(r.status).toBe(200);
    const t = await targets();
    expect(t.target).toMatchObject({ goal: "90000000", revision: 2, basis: "net_sales", spend_limit: "30000000", test_limit: "2000000", configured: true });
    expect(t.target.day_weights).toEqual(w);
    expect(t.history[0]).toMatchObject({ revision: 2, reason: "Kampanye Natal", changed_by: "Mas Zen", basis: "net_sales", spend_limit: "30000000", custom_weights: true });
    expect(t.history[1]).toMatchObject({ revision: 1, spend_limit: "24000000", custom_weights: false });
    // pagu baru tampil di laporan keuangan
    expect((await fin()).budget).toMatchObject({ limit: "30000000", remaining: "17271000" });
  });

  it("revisi tanpa mengirim pagu/bobot mempertahankan nilai sebelumnya", async () => {
    await put({ goal: 90_000_000, revision: 1, reason: "a", spend_limit: 30_000_000 });
    await put({ goal: 95_000_000, revision: 2, reason: "b" });
    const t = await targets();
    expect(t.target).toMatchObject({ goal: "95000000", spend_limit: "30000000", revision: 3 });
  });

  it("edit serentak: revisi lama ditolak 409 dan tidak menimpa", async () => {
    expect((await put({ goal: 70_000_000, revision: 1 })).status).toBe(200);
    const stale = await put({ goal: 10_000_000, revision: 1 });
    expect(stale.status).toBe(409);
    expect((await targets()).target.goal).toBe("70000000");
  });

  it("422: bobot salah (jumlah, panjang, negatif), pagu negatif, basis tak dikenal", async () => {
    const bad = [
      { day_weights: Array(31).fill(322) },
      { day_weights: Array(30).fill(333) },
      { day_weights: [...Array(30).fill(0), 10_000].map((x, i) => (i === 0 ? -1 : x)) },
      { spend_limit: -5 },
      { spend_limit: 1.5 },
      { basis: "profit" },
    ];
    for (const b of bad) expect((await put({ goal: 80_000_000, revision: 1, ...b })).status, JSON.stringify(b)).toBe(422);
    expect((await targets()).target.revision).toBe(1);
  });

  it("bulan tanpa rencana: configured=false dan aksi Atur target; bulan ini tak bisa dibuat ulang lewat POST", async () => {
    const nov = await targets("?month=2026-11");
    expect(nov.target).toMatchObject({ month: "2026-11", configured: false, goal: "0", revision: 0, pct: 0, remaining: "0", status: null });
    expect(nov.history).toEqual([]);
    expect((await getTargets(get("/targets?month=2026-13"))).status).toBe(422);
    expect((await getTargets(get("/targets?month=desember"))).status).toBe(422);
    const dup = await postTargets(send("POST", "/targets", { month: "2026-12", goal: 50_000_000 }));
    expect(dup.status).toBe(409);
    const other = await postTargets(send("POST", "/targets", { month: "2027-01", goal: 50_000_000 }));
    expect(other.status).toBe(404); // demo hanya menyimpan bulan berjalan
    expect((await postTargets(send("POST", "/targets", { goal: 50_000_000 }))).status).toBe(422);
  });

  it("basis penjualan bersih: aktual sama dengan omzet bila tanpa refund; pembanding identik dengan basis omzet", async () => {
    const before = (await targets()).target;
    await put({ goal: 80_000_000, revision: 1, basis: "net_sales", reason: "Dasar bersih" });
    const after = (await targets()).target;
    expect(after.basis).toBe("net_sales");
    expect(after.actual).toBe(before.actual);
    expect(after.remaining).toBe(before.remaining);
  });

  it("bobot memengaruhi laju target (selisih terhadap target kumulatif), bukan sisa target", async () => {
    const even = (await targets()).target;
    // 100% bobot pada dua hari pertama → target kumulatif sampai hari ke-15 = seluruh target
    const w = [5000, 5000, ...Array(29).fill(0)];
    await put({ goal: 80_000_000, revision: 1, reason: "Awal bulan", day_weights: w });
    const t = (await targets()).target;
    expect(t.expected_to_date).toBe("80000000");
    expect(Number(t.gap)).toBe(52_007_000 - 80_000_000);
    expect(t.status).toBe("behind");
    expect(t.remaining).toBe(even.remaining);
  });

  it("CS tidak boleh membaca atau mengubah target; pengamat membaca tetapi tidak mengubah", async () => {
    actAs("cs");
    expect((await getTargets(get("/targets"))).status).toBe(403);
    actAs("viewer");
    expect((await getTargets(get("/targets"))).status).toBe(200);
    expect((await put({ goal: 80_000_000, revision: 1 })).status).toBe(403);
  });
});

describe("GET /targets: PnL harian", () => {
  const targets = async () => body<TargetResponse>(await getTargets(get("/targets")));

  it("per hari sampai hari berjalan; akumulasi mengikuti dasar target (bawaan omzet lunas)", async () => {
    const p = (await targets()).pnl!;
    expect(p).toMatchObject({ show_finance: true, show_spend: true });
    expect(p.days.map((d) => d.date)).toEqual(Array.from({ length: 15 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`));
    expect(p.days.at(-1)).toMatchObject({ today: true, cumulative: "52007000", gross_profit: expect.any(String) });
  });

  it("dasar gross profit: akumulasi = omzet lunas − belanja Meta", async () => {
    await putTarget(send("PUT", "/targets/2026-12", { goal: 80_000_000, revision: 1, basis: "gross_profit" }), params("2026-12"));
    const r = await targets();
    expect(r.pnl!.days.at(-1)!.cumulative).toBe("39278000"); // 52.007.000 − 12.729.000
    expect(r.pnl!.days.at(-1)!.cumulative).toBe(r.target.actual);
  });

  it("kolom mengikuti izin: marketing hanya belanja, pengamat tanpa tabel", async () => {
    actAs("marketing");
    const p = (await targets()).pnl!;
    expect(p).toMatchObject({ show_finance: false, show_spend: true });
    expect(p.days[0]).toMatchObject({ revenue: null, gross_profit: null, cumulative: null });
    expect(p.days[0]!.ad_spend).not.toBeNull();
    actAs("viewer");
    expect((await targets()).pnl).toBeNull();
  });

  it("Meta tertunda: belanja, gross profit dan omzet dan akumulasi omzet tetap", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const last = (await targets()).pnl!.days.at(-1)!;
    expect(last).toMatchObject({ ad_spend: null, gross_profit: null, cumulative: "52007000" });
    expect(last.revenue).not.toBeNull();
  });
});
