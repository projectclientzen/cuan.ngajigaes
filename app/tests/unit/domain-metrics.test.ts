import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { adApiId, adPeriodStats, adsTotals, ADS_EVAL_RANGE, evaluateAd, parseAdId } from "@/domain/ads";
import { dailySeries, dateToDay, dayToDate, productBreakdown, resolvePeriod, summarize, toWibIso, wibDate } from "@/domain/metrics";
import { getRepository } from "@/server/repo";
import type { RawAd, RawInsight, RawOrder, RawProduct, RawFinanceParams } from "@/server/repo/types";
import { adRows } from "@/server/ads";
import { loadDataset, type Dataset } from "@/server/dataset";

const fixture = <T>(name: string): T => JSON.parse(readFileSync(resolve(process.cwd(), "../prototype/data/api", name), "utf8")) as T;

let orders: readonly RawOrder[];
let insights: readonly RawInsight[];
let ads: readonly RawAd[];
let products: readonly RawProduct[];
let fin: RawFinanceParams;
let ds: Dataset;

beforeAll(async () => {
  const r = getRepository();
  [orders, insights, ads, products, fin] = await Promise.all([r.getOrders("demo"), r.getInsights("demo"), r.getAds("demo"), r.getProducts("demo"), r.getFinanceParams("demo")]);
  ds = await loadDataset("demo");
});

const DEC = { from: 15, to: 29 };
const NOV = { from: 0, to: 14 };

describe("tanggal", () => {
  it("indeks hari <-> tanggal WIB", () => {
    expect(dayToDate(0)).toBe("2026-11-16");
    expect(dayToDate(29)).toBe("2026-12-15");
    expect(dayToDate(-1)).toBe("2026-11-15");
    expect(dateToDay("2026-12-01")).toBe(15);
  });
  it("wibDate dan toWibIso memakai offset +07:00", () => {
    const d = new Date("2026-12-15T16:59:00Z");
    expect(wibDate(d)).toBe("2026-12-15");
    expect(toWibIso(d)).toBe("2026-12-15T23:59:00+07:00");
    expect(wibDate(new Date("2026-12-15T17:00:00Z"))).toBe("2026-12-16");
  });
});

describe("resolvePeriod", () => {
  it("rentang sama panjang tepat sebelum from", () => {
    const r = resolvePeriod("2026-12-01", "2026-12-15", "previous");
    expect(r.ok && r.value.previous).toEqual({ from: 0, to: 14 });
  });
  it("compare=none tanpa pembanding", () => {
    const r = resolvePeriod("2026-12-15", "2026-12-15", "none");
    expect(r.ok && r.value.previous).toBeNull();
  });
  it("menolak from>to, di luar jendela, format dan tanggal mustahil", () => {
    expect(resolvePeriod("2026-12-10", "2026-12-01").ok).toBe(false);
    expect(resolvePeriod("2026-11-15", "2026-12-01").ok).toBe(false);
    expect(resolvePeriod("2026-12-01", "2026-12-16").ok).toBe(false);
    expect(resolvePeriod("2026-02-30", "2026-12-01").ok).toBe(false);
    expect(resolvePeriod("1 Des", "2026-12-01").ok).toBe(false);
  });
});

describe("angka kontrol 1-15 Des", () => {
  it("cocok dengan P1", () => {
    const s = summarize(orders, insights, fin, DEC);
    expect(s.revenue).toBe(52_007_000);
    expect(s.count).toBe(523);
    expect(s.spend).toBe(12_729_000);
    expect(s.cost).toBe(6_276_000);
    expect(s.gross).toBe(45_731_000);
    expect(s.fees).toBe(1_300_175);
    expect(s.overhead).toBe(3_525_000);
    expect(s.profit).toBe(28_176_825);
    expect(s.mer).toBeCloseTo(52_007_000 / 12_729_000, 6);
  });

  it("periode sebelumnya cocok dengan overview.json", () => {
    const j = fixture<{ previous: Record<string, string | number> }>("overview.json");
    const p = summarize(orders, insights, fin, NOV);
    expect(String(p.revenue)).toBe(j.previous.paid_revenue);
    expect(p.count).toBe(j.previous.paid_orders);
    expect(String(p.spend)).toBe(j.previous.ad_spend);
    expect(String(p.gross)).toBe(j.previous.gross_profit);
    expect(String(p.profit)).toBe(j.previous.operating_profit);
  });

  it("seri 30 hari cocok dengan overview.json", () => {
    const j = fixture<{ series: Record<string, string | number>[] }>("overview.json");
    const s = dailySeries(orders, insights, fin, { from: 0, to: 29 });
    expect(s).toHaveLength(30);
    s.forEach((pt, i) => {
      const e = j.series[i]!;
      expect(pt.date).toBe(e.date);
      expect(String(pt.summary.revenue)).toBe(e.paid_revenue);
      expect(pt.summary.count).toBe(e.paid_orders);
      expect(String(pt.summary.gross)).toBe(e.gross_profit);
      expect(String(pt.summary.spend)).toBe(e.ad_spend);
      expect(String(pt.summary.profit)).toBe(e.operating_profit);
    });
  });

  it("pembanding sebagian di luar data hanya menghitung hari yang ada", () => {
    // 10-15 Des (6 hari) → sebelumnya 4-9 Des (ada); 16-18 Nov → sebelumnya 13-15 Nov (di luar data).
    const out = summarize(orders, insights, fin, { from: -3, to: -1 });
    expect(out.dataDays).toBe(0);
    expect(out.revenue).toBe(0);
    expect(out.overhead).toBe(0);
    const partial = summarize(orders, insights, fin, { from: -2, to: 1 });
    expect(partial.days).toBe(4);
    expect(partial.dataDays).toBe(2);
    expect(partial.overhead).toBe(2 * fin.overheadDaily);
  });
});

describe("atribusi", () => {
  it("438 teratribusi + 85 tanpa atribusi; ID iklan 0 valid", () => {
    const t = adsTotals(ads, orders, insights, DEC);
    expect(t.attributedPaid).toBe(438);
    expect(t.unattributedPaid).toBe(85);
    expect(adPeriodStats(0, orders, insights, DEC).paid).toBeGreaterThan(0);
    expect(orders.some((o) => o.ad === 0 && o.status === "Lunas")).toBe(true);
  });
  it("ringkasan iklan", () => {
    const t = adsTotals(ads, orders, insights, DEC);
    expect(t.spend).toBe(12_729_000);
    expect(t.cpa).toBe(Math.round(12_729_000 / 438));
    expect(t.cpa).toBe(29_062);
    expect(t.roas).toBeCloseTo(3.43, 2);
    expect(t.spendWithoutOrders).toBe(365_000);
  });
  it("format ID iklan", () => {
    expect(adApiId(0)).toBe("AD-001");
    expect(parseAdId("AD-006")).toBe(5);
    expect(parseAdId("AD-1")).toBeNull();
    expect(parseAdId("ad-001")).toBeNull();
  });
});

describe("iklan vs ads-insights.json", () => {
  it("spend, paid, cpa, roas per baris cocok", () => {
    const j = fixture<{ items: { ad_id: string; spend: string; impressions: number; link_clicks: number; frequency: number | null; frequency_previous: number | null; paid_orders: number; paid_revenue: string; cpa_paid: string | null }[] }>("ads-insights.json");
    const rows = adRows(ds, ADS_EVAL_RANGE, false);
    expect(rows).toHaveLength(j.items.length);
    for (const e of j.items) {
      const r = rows.find((x) => x.id === e.ad_id)!;
      expect(r.spend).toBe(e.spend);
      expect(r.impressions).toBe(e.impressions);
      expect(r.link_clicks).toBe(e.link_clicks);
      expect(r.paid_orders).toBe(e.paid_orders);
      expect(r.attributed_revenue).toBe(e.paid_revenue);
      expect(r.cpa).toBe(e.cpa_paid);
      expect(r.frequency).toBe(e.frequency);
      expect(r.frequency_previous).toBe(e.frequency_previous);
      expect(r.roas).toBeCloseTo(Number(e.paid_revenue) / Number(e.spend), 6);
    }
  });
  it("evaluasi 1-15 Des", () => {
    const ev = Object.fromEntries(adRows(ds, ADS_EVAL_RANGE, false).map((r) => [r.id, r.evaluation]));
    expect(ev).toEqual({ "AD-001": "ok", "AD-002": "watch", "AD-003": "ok", "AD-004": "fatigue", "AD-005": "watch", "AD-006": "insufficient" });
    expect(adRows(ds, ADS_EVAL_RANGE, false).find((r) => r.id === "AD-006")!.cpa).toBeNull();
  });
  it("Meta tertunda menahan semua evaluasi", () => {
    expect(new Set(adRows(ds, ADS_EVAL_RANGE, true).map((r) => r.evaluation))).toEqual(new Set(["held"]));
  });
  it("rentang selain 1-15 Des penuh = data belum cukup, frekuensi null", () => {
    const rows = adRows(ds, { from: 22, to: 29 }, false);
    expect(rows.every((r) => r.frequency === null && r.frequency_previous === null)).toBe(true);
    expect(rows.every((r) => r.evaluation === "insufficient")).toBe(true);
  });
});

describe("evaluateAd", () => {
  const base = { metaStale: false, evalRange: true, paid: 50, cpa: 1000, prevCpa: 1000, ctr: 2, prevCtr: 2, frequency: 2, prevFrequency: 2, roas: 4 };
  it("fatigue butuh ketiga sinyal sekaligus", () => {
    expect(evaluateAd({ ...base, cpa: 1200, ctr: 1.6, frequency: 2.4 }).evaluation).toBe("fatigue");
    expect(evaluateAd({ ...base, cpa: 1200, ctr: 1.6, frequency: 2.3 }).evaluation).toBe("ok");
    expect(evaluateAd({ ...base, cpa: 1100, ctr: 1.6, frequency: 2.4 }).evaluation).toBe("ok");
  });
  it("ambang ROAS 3,5", () => {
    expect(evaluateAd({ ...base, roas: 3.5 }).evaluation).toBe("ok");
    expect(evaluateAd({ ...base, roas: 3.49 }).evaluation).toBe("watch");
    expect(evaluateAd({ ...base, roas: null }).evaluation).toBe("watch");
  });
  it("paid < 10 → insufficient", () => {
    expect(evaluateAd({ ...base, paid: 9 }).evaluation).toBe("insufficient");
  });
  it("catatan fatigue menyebut frekuensi", () => {
    expect(evaluateAd({ ...base, cpa: 1200, ctr: 1.6, frequency: 3.7, prevFrequency: 2.4 }).note).toContain("Frekuensi naik dari 2,4 ke 3,7");
  });
});

describe("produk", () => {
  it("urut omzet menurun; belanja per produk dari iklannya; jumlah = total", () => {
    const rows = productBreakdown(products, ads, orders, insights, DEC);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.revenue).toBeGreaterThanOrEqual(rows[i]!.revenue);
    expect(rows.reduce((s, r) => s + r.revenue, 0)).toBe(52_007_000);
    expect(rows.reduce((s, r) => s + r.units, 0)).toBe(523);
    expect(rows.reduce((s, r) => s + r.spend, 0)).toBe(12_729_000);
    // produk 3 punya dua iklan (AD-004 + AD-006)
    expect(rows.find((r) => r.product.id === 3)!.spend).toBe(2_614_000 + 365_000);
  });
});
