import { describe, expect, it } from "vitest";
import {
  allocateProportional,
  buildStatement,
  classOfCategory,
  computeBudget,
  emptyDay,
  isExpenseCategory,
  lineAmount,
  type DayAgg,
} from "@/domain/finance";

const day = (date: string, p: Partial<DayAgg> = {}): DayAgg => ({ ...emptyDay(date), adSpend: 0, ...p });

/** Dua hari: omzet Rp10jt, refund Rp400rb pada hari ke-2 (tanggal konfirmasi), HPP Rp1,6jt, biaya variabel Rp500rb, iklan Rp3jt, beban Rp1,2jt (contoh PRD 13). */
const prd13 = (): DayAgg[] => [
  day("2026-12-01", { paidOrders: 100, paidRevenue: 10_000_000, hppGross: 1_600_000, variable: { transaction_fee: 500_000 }, variableRows: 1, operating: { subscription: 1_200_000 }, operatingRows: 1, adSpend: 3_000_000 }),
  day("2026-12-02", { refundCount: 1, refundAmount: 400_000, costReversed: 0, operating: { vps: 0 }, operatingRows: 1 }),
];

describe("buildStatement: urutan laporan PRD 13", () => {
  it("contoh PRD: omzet 10jt → bersih 9,6jt → laba kotor 8jt → kontribusi 7,5jt/4,5jt → laba operasional 3,3jt", () => {
    const s = buildStatement(prd13(), { adSpendState: "complete" });
    expect(s.lines.map((l) => l.key)).toEqual([
      "paid_revenue", "refunds", "net_sales", "hpp", "gross_profit", "variable_costs", "ad_spend", "contribution_after_ads", "operating_costs", "operating_profit",
    ]);
    expect(lineAmount(s, "paid_revenue")).toBe(10_000_000);
    expect(lineAmount(s, "refunds")).toBe(400_000);
    expect(lineAmount(s, "net_sales")).toBe(9_600_000);
    expect(lineAmount(s, "hpp")).toBe(1_600_000);
    expect(lineAmount(s, "gross_profit")).toBe(8_000_000);
    expect(s.contribution_before_ads).toBe(7_500_000);
    expect(lineAmount(s, "contribution_after_ads")).toBe(4_500_000);
    expect(lineAmount(s, "operating_profit")).toBe(3_300_000);
    expect(s.provisional).toBe(false);
    expect(s.causes).toEqual([]);
  });

  it("refund dikurangkan pada tanggal konfirmasi: rentang tanpa hari refund tidak melihatnya (refund lintas bulan)", () => {
    const [d1, d2] = prd13();
    expect(lineAmount(buildStatement([d1!], { adSpendState: "complete" }), "net_sales")).toBe(10_000_000);
    const s2 = buildStatement([d2!], { adSpendState: "complete" });
    expect(lineAmount(s2, "paid_revenue")).toBe(0);
    expect(lineAmount(s2, "net_sales")).toBe(-400_000);
  });

  it("HPP hanya dipulihkan sebesar yang benar-benar pulih (cost_reversed)", () => {
    const s = buildStatement([day("2026-12-01", { paidRevenue: 1_000_000, paidOrders: 2, hppGross: 200_000, variableRows: 1, operatingRows: 1 }), day("2026-12-02", { refundCount: 1, refundAmount: 500_000, costReversed: 50_000, operatingRows: 1 })], { adSpendState: "complete" });
    expect(lineAmount(s, "hpp")).toBe(150_000);
  });

  it("nol sah dibedakan dari kosong: biaya Rp0 tercatat = lengkap, tanpa baris = sementara", () => {
    const base = { paidOrders: 3, paidRevenue: 300_000, hppGross: 30_000 };
    const zero = buildStatement([day("2026-12-01", { ...base, variable: { transaction_fee: 0 }, variableRows: 1, operating: { tools: 0 }, operatingRows: 1 })], { adSpendState: "complete" });
    expect(zero.provisional).toBe(false);
    expect(zero.lines.find((l) => l.key === "variable_costs")).toMatchObject({ amount: 0, state: "complete" });
    const none = buildStatement([day("2026-12-01", base)], { adSpendState: "complete" });
    expect(none.provisional).toBe(true);
    expect(none.causes.map((c) => c.code)).toEqual(["VARIABLE_NOT_RECORDED", "OPERATING_NOT_RECORDED"]);
    expect(none.lines.find((l) => l.key === "variable_costs")).toMatchObject({ amount: null, state: "incomplete", reason: "NOT_RECORDED" });
    expect(none.lines.find((l) => l.key === "operating_costs")).toMatchObject({ amount: null, state: "incomplete" });
  });

  it("HPP belum diisi → laba kotor sementara dengan daftar yang kurang", () => {
    const s = buildStatement([day("2026-12-01", { paidOrders: 2, paidRevenue: 200_000, hppGross: 10_000, itemsMissingCost: 3, variableRows: 1, operatingRows: 1 })], {
      adSpendState: "complete",
      missingCosts: [{ sku: "SKU-9", name: "Produk Baru", items: 3 }],
    });
    expect(s.provisional).toBe(true);
    expect(s.causes[0]).toMatchObject({ code: "HPP_MISSING", line: "hpp", count: 3 });
    expect(s.causes[0]!.label).toContain("3 item");
    expect(s.lines.find((l) => l.key === "gross_profit")!.state).toBe("incomplete");
    expect(s.lines.find((l) => l.key === "operating_profit")!.state).toBe("incomplete");
    expect(s.missing_costs).toEqual([{ sku: "SKU-9", name: "Produk Baru", items: 3 }]);
  });

  it("belanja iklan: tertunda → stale (nilai lama tetap), belum tersedia → null, tidak diubah menjadi Rp0", () => {
    const d = [day("2026-12-01", { paidOrders: 1, paidRevenue: 100_000, variableRows: 1, operatingRows: 1, adSpend: 40_000 })];
    const stale = buildStatement(d, { adSpendState: "stale" });
    expect(stale.lines.find((l) => l.key === "ad_spend")).toMatchObject({ amount: 40_000, state: "stale", reason: "META_STALE" });
    expect(stale.causes.map((c) => c.code)).toEqual(["AD_SPEND_STALE"]);
    expect(stale.provisional).toBe(true);
    const none = buildStatement(d.map((x) => ({ ...x, adSpend: null })), { adSpendState: "unavailable" });
    expect(none.lines.find((l) => l.key === "ad_spend")).toMatchObject({ amount: null, state: "unavailable", reason: "META_UNAVAILABLE" });
    expect(none.causes.map((c) => c.code)).toEqual(["AD_SPEND_UNAVAILABLE"]);
  });

  it("belanja nol yang sah (sumber sehat, tanpa insight) bukan penyebab sementara", () => {
    const s = buildStatement([day("2026-12-01", { paidOrders: 1, paidRevenue: 100_000, variableRows: 1, operatingRows: 1, adSpend: 0 })], { adSpendState: "complete" });
    expect(s.lines.find((l) => l.key === "ad_spend")).toMatchObject({ amount: 0, state: "complete" });
    expect(s.provisional).toBe(false);
  });

  it("sebagian hari tanpa data belanja → partial", () => {
    const s = buildStatement([day("2026-12-01", { variableRows: 0, operatingRows: 1, adSpend: 10 }), day("2026-12-02", { operatingRows: 1, adSpend: null })], { adSpendState: "complete" });
    expect(s.causes.find((c) => c.code === "AD_SPEND_PARTIAL")).toMatchObject({ count: 1 });
    expect(s.lines.find((l) => l.key === "ad_spend")!.state).toBe("partial");
  });

  it("tanpa hari sama sekali: tidak ada pembagian, tidak ada penyebab palsu", () => {
    const s = buildStatement([], { adSpendState: "complete" });
    expect(lineAmount(s, "paid_revenue")).toBe(0);
    expect(s.causes).toEqual([]);
    expect(s.counts.paid_orders).toBe(0);
  });

  it("label biaya transaksi berubah menjadi biaya variabel bila ada kategori lain", () => {
    const only = buildStatement([day("2026-12-01", { paidOrders: 1, variable: { transaction_fee: 5 }, variableRows: 1, operatingRows: 1 })], { adSpendState: "complete" });
    expect(only.lines.find((l) => l.key === "variable_costs")!.label).toBe("Biaya transaksi");
    const mix = buildStatement([day("2026-12-01", { paidOrders: 1, variable: { transaction_fee: 5, commission: 7 }, variableRows: 2, operatingRows: 1 })], { adSpendState: "complete" });
    expect(mix.lines.find((l) => l.key === "variable_costs")).toMatchObject({ label: "Biaya variabel", amount: 12 });
    expect(mix.variable_breakdown).toEqual([{ category: "transaction_fee", amount: 5 }, { category: "commission", amount: 7 }]);
  });
});

describe("kategori biaya", () => {
  it("jenis ditentukan kategori", () => {
    expect(classOfCategory("transaction_fee")).toBe("variable");
    expect(classOfCategory("vps")).toBe("operating");
    expect(isExpenseCategory("tools")).toBe(true);
    expect(isExpenseCategory("ad_spend")).toBe(false);
  });
});

describe("computeBudget: pagu, terpakai, sisa", () => {
  it("contoh desain: pagu 24jt, terpakai 12,729jt, sisa 11,271jt", () => {
    const b = computeBudget(24_000_000, 12_729_000);
    expect(b).toMatchObject({ remaining: 11_271_000, exhausted: false });
    expect(b.used_pct).toBeCloseTo(53.04, 2);
  });
  it("pagu habis atau terlampaui: sisa 0 dan peringatan; persentase boleh > 100", () => {
    expect(computeBudget(1_000_000, 1_000_000)).toMatchObject({ remaining: 0, exhausted: true });
    const o = computeBudget(1_000_000, 1_500_000);
    expect(o).toMatchObject({ remaining: 0, exhausted: true });
    expect(o.used_pct).toBe(150);
  });
  it("pagu nol atau kosong tidak membagi nol; terpakai kosong tidak ditebak", () => {
    expect(computeBudget(0, 5).used_pct).toBeNull();
    expect(computeBudget(null, 5)).toMatchObject({ remaining: null, used_pct: null, exhausted: false });
    expect(computeBudget(100, null)).toMatchObject({ remaining: null, used_pct: null, exhausted: false });
  });
});

describe("allocateProportional: alokasi biaya ke item", () => {
  it("jumlah alokasi sama persis dengan biaya; sisa pembulatan ke baris terbesar", () => {
    const a = allocateProportional(100, [{ key: "a", weight: 1 }, { key: "b", weight: 1 }, { key: "c", weight: 1 }]);
    expect([...a.values()].reduce((x, y) => x + y, 0)).toBe(100);
    expect(a.get("a")).toBe(34); // seri → baris paling awal
    const b = allocateProportional(1000, [{ key: "kecil", weight: 30_000 }, { key: "besar", weight: 70_001 }]);
    expect(b.get("kecil")! + b.get("besar")!).toBe(1000);
    expect(b.get("besar")).toBeGreaterThan(b.get("kecil")!);
  });
  it("fee 2,5% atas order dua item (Rp99.000 + Rp79.000 dengan diskon): total cocok", () => {
    const fee = Math.round((99_000 + 79_000 - 8_000) * 0.025); // goods_net Rp170.000
    const a = allocateProportional(fee, [{ key: "i1", weight: 91_000 }, { key: "i2", weight: 79_000 }]);
    expect(a.get("i1")! + a.get("i2")!).toBe(fee);
  });
  it("tanpa baris, bobot nol seluruhnya, dan nilai besar tidak kehilangan presisi", () => {
    expect(allocateProportional(10, []).size).toBe(0);
    const z = allocateProportional(10, [{ key: "a", weight: 0 }, { key: "b", weight: 0 }]);
    expect(z.get("a")).toBe(10);
    const big = allocateProportional(9_999_999_999_999, [{ key: "a", weight: 9_999_999_999_999 }, { key: "b", weight: 1 }]);
    expect(big.get("a")! + big.get("b")!).toBe(9_999_999_999_999);
  });
  it("menolak total negatif atau pecahan", () => {
    expect(() => allocateProportional(-1, [{ key: "a", weight: 1 }])).toThrow(RangeError);
    expect(() => allocateProportional(1.5, [{ key: "a", weight: 1 }])).toThrow(RangeError);
  });
});
