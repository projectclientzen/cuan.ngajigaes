// Pengukuran 3 lapis (keputusan MZ 23 Des 2026): uang nyata (ringkasan), klaim Meta (iklan), dan sisa di luar iklan.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs, currentTestSession, get, send } from "./api-helpers";

vi.mock("@/server/session", () => ({ getSession: async () => currentTestSession() }));

import { GET as getAds } from "@/app/api/v1/ads/insights/route";
import { GET as getOutside } from "@/app/api/v1/ads/outside/route";
import { POST as postStale } from "@/app/api/v1/demo/meta-stale/route";
import { POST as postExport } from "@/app/api/v1/exports/route";
import demo from "@/demo/demo.json";
import { demoMetaClaim } from "@/demo/meta-purchase";
import { adPeriodStats, metaClaim } from "@/domain/ads";
import { outsideDay, outsideTotals } from "@/domain/outside-ads";
import { resetDemoState } from "@/server/demo-state";
import type { AdsInsightsResponse, OutsideAdsResponse } from "@/types/api";

const inRange = (d: string) => d >= "2026-12-01" && d <= "2026-12-15";
const claims = demo.insights.filter((i) => inRange(i.date)).map((i) => ({ date: i.date, spend: i.spend, ...demoMetaClaim(i.ad, i.spend) }));
const value = (date?: string) => claims.filter((c) => !date || c.date === date).reduce((s, c) => s + c.purchaseValue, 0);
const revenue = (date?: string) => demo.orders.filter((o) => o.status === "Lunas" && inRange(o.date) && (!date || o.date === date)).reduce((s, o) => s + o.amount, 0);
const ads = async () => (await (await getAds(get("/ads/insights"))).json()) as AdsInsightsResponse;
const outside = async () => (await (await getOutside(get("/ads/outside"))).json()) as OutsideAdsResponse;

beforeEach(() => {
  resetDemoState();
  actAs("owner");
});

describe("klaim Meta (domain)", () => {
  it("ROAS, CPA dan estimasi profit dari angka Meta; belum tersimpan = null, bukan nol", () => {
    expect(metaClaim(100_000, 4, 450_000)).toEqual({ purchases: 4, purchase_value: "450000", roas: 4.5, cpa: "25000", profit: "350000" });
    expect(metaClaim(100_000, 0, 0)).toEqual({ purchases: 0, purchase_value: "0", roas: 0, cpa: null, profit: "-100000" });
    expect(metaClaim(100_000, null, null)).toEqual({ purchases: null, purchase_value: null, roas: null, cpa: null, profit: null });
  });
  it("satu hari tanpa nilai pembelian membuat total iklan tidak diketahui", () => {
    const day = { day: 16, ad: 0, spend: 10, impressions: 1, linkClicks: 1 };
    const range = { from: 16, to: 17 };
    expect(adPeriodStats(0, [], [{ ...day, purchases: 1, purchaseValue: 50 }], range)).toMatchObject({ metaPurchases: 1, metaValue: 50 });
    expect(adPeriodStats(0, [], [{ ...day, purchases: 1, purchaseValue: 50 }, { ...day, day: 17 }], range)).toMatchObject({ metaPurchases: null, metaValue: null });
  });
});

describe("di luar iklan (domain)", () => {
  it("sisa = omzet − nilai pembelian, boleh negatif; hari tertunda atau tanpa nilai tidak punya angka", () => {
    expect(outsideDay("2026-12-01", 100, 130, false)).toMatchObject({ rest: "-30", state: "complete", over: true });
    expect(outsideDay("2026-12-01", 100, 40, false)).toMatchObject({ rest: "60", over: false });
    expect(outsideDay("2026-12-01", 100, 40, true)).toMatchObject({ rest: null, ad_purchase_value: null, state: "pending", over: false });
    expect(outsideDay("2026-12-01", 100, null, false)).toMatchObject({ rest: null, ad_purchase_value: null, state: "unavailable" });
  });
  it("total periode hanya menjumlah hari lengkap dan menyebut berapa hari", () => {
    const days = [outsideDay("2026-12-01", 100, 130, false), outsideDay("2026-12-02", 100, 40, false), outsideDay("2026-12-03", 900, 0, true)];
    expect(outsideTotals(days)).toEqual({ revenue: "200", ad_purchase_value: "170", rest: "30", days_counted: 2, days_total: 3, days_over: 1 });
    expect(outsideTotals([days[2]!])).toMatchObject({ revenue: null, ad_purchase_value: null, rest: null, days_counted: 0 });
  });
});

describe("API demo", () => {
  it("iklan: angka menurut Meta per baris dan total", async () => {
    const r = await ads();
    expect(r.summary.meta.purchase_value).toBe(String(value()));
    expect(r.summary.meta.profit).toBe(String(value() - Number(r.summary.spend)));
    for (const x of r.rows) expect(x.meta.profit).toBe(String(Number(x.meta.purchase_value) - Number(x.spend)));
  });

  it("tingkat kampanye menjumlah klaim yang sama", async () => {
    const r = (await (await getAds(get("/ads/insights?level=campaign"))).json()) as AdsInsightsResponse;
    expect(r.rows.reduce((s, x) => s + Number(x.meta.purchase_value), 0)).toBe(value());
  });

  it("per hari: omzet lunas − klaim Meta; klaim lebih besar dari omzet tidak dipotong ke nol", async () => {
    const r = await outside();
    expect(r.days).toHaveLength(15);
    for (const d of r.days) expect(Number(d.rest)).toBe(revenue(d.date) - value(d.date));
    expect(r.days.some((d) => d.over && Number(d.rest) < 0)).toBe(true);
    expect(r.totals).toMatchObject({ revenue: String(revenue()), ad_purchase_value: String(value()), rest: String(revenue() - value()), days_counted: 15, days_total: 15 });
    expect(r.previous_days.length).toBeGreaterThan(0);
  });

  it("Meta tertunda: hari terdampak berstatus tertunda tanpa angka", async () => {
    await postStale(send("POST", "/demo/meta-stale", { stale: true }));
    const r = await outside();
    const last = r.days.at(-1)!;
    expect(last).toMatchObject({ state: "pending", rest: null, ad_purchase_value: null });
    expect(r.totals.days_counted).toBeLessThan(r.totals.days_total);
  });

  it("CS dan viewer tidak boleh; ekspor memuat sisa per hari", async () => {
    const r = await postExport(send("POST", "/exports", { kind: "outside", filters: {} }));
    const csv = await r.text();
    expect(csv).toContain("Sisa omzet organik & lainnya");
    expect(csv).toContain(`2026-12-15;${revenue("2026-12-15")};${value("2026-12-15")};${revenue("2026-12-15") - value("2026-12-15")}`);
    for (const role of ["cs", "viewer"] as const) {
      actAs(role);
      expect((await getOutside(get("/ads/outside"))).status).toBe(403);
      expect((await postExport(send("POST", "/exports", { kind: "outside", filters: {} }))).status).toBe(403);
    }
  });
});
