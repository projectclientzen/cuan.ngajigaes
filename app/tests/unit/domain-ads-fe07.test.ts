import { describe, expect, it } from "vitest";
import { adPeriodStats, adsTotals } from "@/domain/ads";
import type { InsightFact, OrderFact } from "@/domain/metrics";

// F05: contoh FE07 (PRD frontend 6). Iklan A belanja Rp300.000, 400 klik tautan, 6 paid, penjualan bersih teratribusi Rp600.000.
// Iklan B belanja Rp200.000, 180 klik, tanpa paid. Total Rp500.000, 6 paid, CPA Rp83.333, ROAS 1,20×. B tetap terlihat.
describe("F05 contoh FE07", () => {
  const ads = [
    { id: 0, name: "Materi A", product: 0, campaign: "C", frequency: 1, prevFreq: 1 },
    { id: 1, name: "Materi B", product: 0, campaign: "C", frequency: 1, prevFreq: 1 },
  ];
  const insights: InsightFact[] = [
    { day: 20, ad: 0, spend: 300_000, impressions: 20_000, linkClicks: 400 },
    { day: 20, ad: 1, spend: 200_000, impressions: 12_000, linkClicks: 180 },
  ];
  const orders: OrderFact[] = Array.from({ length: 6 }, (_, i) => ({ id: `NG${i}`, day: 20, product: 0, amount: 100_000, ad: 0, status: "Lunas" as const }));
  const range = { from: 20, to: 20 };

  it("total, CPA dan ROAS sesuai contoh", () => {
    const t = adsTotals(ads, orders, insights, range);
    expect(t.spend).toBe(500_000);
    expect(t.attributedPaid).toBe(6);
    expect(t.cpa).toBe(83_333);
    expect(t.roas).toBeCloseTo(1.2, 10);
    expect(t.spendWithoutOrders).toBe(200_000);
  });
  it("iklan A: CPA Rp50.000, ROAS 2,00×. Iklan B tetap terlihat: belanja Rp200.000, CPA belum terukur (null), ROAS 0", () => {
    const a = adPeriodStats(0, orders, insights, range);
    expect(a).toMatchObject({ spend: 300_000, clicks: 400, paid: 6, cpa: 50_000 });
    expect(a.roas).toBeCloseTo(2, 10);
    const b = adPeriodStats(1, orders, insights, range);
    expect(b).toMatchObject({ spend: 200_000, clicks: 180, paid: 0, cpa: null, roas: 0 });
  });
});
