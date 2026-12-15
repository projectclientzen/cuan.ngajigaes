import { describe, expect, it } from "vitest";
import {
  addDays,
  buildTrendPoints,
  daysBetween,
  formatAxis,
  formatPointValue,
  niceScale,
  niceStep,
  shortDate,
  tickPlan,
  toRuns,
  visibleTicks,
  yPercent,
} from "@/components/ui/TrendChart/chartMath";
import { smoothPath, valuesToPoints } from "@/components/ui/Sparkline/curve";

describe("niceScale", () => {
  it("skala uang 0..5 jt dengan 6 gridline untuk data sampai ±4,8 jt", () => {
    const s = niceScale([2_500_000, 4_800_000, null, 3_100_000]);
    expect(s.min).toBe(0);
    expect(s.max).toBe(5_000_000);
    expect(s.values).toEqual([0, 1e6, 2e6, 3e6, 4e6, 5e6]);
  });
  it("memakai langkah 250 rb untuk rentang kecil", () => {
    const s = niceScale([1_100_000]);
    expect(s.step).toBe(250000);
    expect(s.max).toBe(1_250_000);
  });
  it("mendukung nilai negatif dengan nol sebagai gridline", () => {
    const s = niceScale([-1_500_000, 2_000_000]);
    expect(s.min).toBeLessThan(0);
    expect(s.values).toContain(0);
    expect(s.max).toBeGreaterThanOrEqual(2_000_000);
    expect(s.min).toBeLessThanOrEqual(-1_500_000);
    expect(s.values).toHaveLength(6);
  });
  it("hitungan memakai langkah bulat", () => {
    const s = niceScale([3, 47], "count");
    expect(s.step).toBe(10);
    expect(s.max).toBe(50);
    expect(niceScale([0, 0], "count").max).toBe(5);
  });
  it("semua nol / kosong tidak menghasilkan NaN", () => {
    const s = niceScale([0, 0, null]);
    expect(s.max).toBeGreaterThan(0);
    expect(Number.isFinite(s.step)).toBe(true);
    expect(niceScale([]).values).toHaveLength(6);
  });
  it("niceStep naik berurutan", () => {
    expect(niceStep(0.9e6)).toBe(1e6);
    expect(niceStep(1.1e6)).toBe(2e6);
    expect(niceStep(2.2e6)).toBe(2.5e6);
  });
});

describe("format sumbu dan nilai", () => {
  it("label sumbu", () => {
    expect(formatAxis(0, "money")).toBe("0");
    expect(formatAxis(5_000_000, "money")).toBe("5 jt");
    expect(formatAxis(250_000, "money")).toBe("0,25 jt");
    expect(formatAxis(-1_000_000, "money")).toBe("−1 jt");
    expect(formatAxis(40, "count")).toBe("40");
  });
  it("nilai tooltip", () => {
    expect(formatPointValue(4_231_000, "money")).toBe("Rp4.231.000");
    expect(formatPointValue(null, "money")).toBe("Belum ada data");
    expect(formatPointValue(-500, "money")).toBe("−Rp500");
    expect(formatPointValue(27, "count")).toBe("27");
  });
  it("yPercent", () => {
    expect(yPercent(5, 0, 5)).toBe(0);
    expect(yPercent(0, 0, 5)).toBe(100);
    expect(yPercent(0, -5, 5)).toBe(50);
  });
});

describe("tanggal dan pasangan periode", () => {
  it("shortDate dan aritmetika hari", () => {
    expect(shortDate("2026-12-15")).toBe("15 Des");
    expect(addDays("2026-12-01", -15)).toBe("2026-11-16");
    expect(daysBetween("2026-12-01", "2026-12-15")).toBe(14);
  });
  it("buildTrendPoints memasangkan 15 hari dengan 15 hari sebelumnya dan mengisi null", () => {
    const rows = [
      { date: "2026-11-16", value: 10 },
      { date: "2026-12-01", value: 20 },
      { date: "2026-12-15", value: 30 },
    ];
    const pts = buildTrendPoints(rows, "2026-12-01", "2026-12-15");
    expect(pts).toHaveLength(15);
    expect(pts[0]).toEqual({ date: "2026-12-01", value: 20, previousDate: "2026-11-16", previousValue: 10 });
    expect(pts[14]?.date).toBe("2026-12-15");
    expect(pts[14]?.previousDate).toBe("2026-11-30");
    expect(pts[14]?.previousValue).toBeNull();
    expect(pts[1]?.value).toBeNull();
  });
  it("satu hari menghasilkan satu titik", () => {
    expect(buildTrendPoints([], "2026-12-15", "2026-12-15")).toEqual([
      { date: "2026-12-15", value: null, previousDate: "2026-12-14", previousValue: null },
    ]);
  });
});

describe("ticks dan garis putus", () => {
  it("toRuns memutus di null", () => {
    expect(toRuns([1, 2, null, 3, null, null, 4, 5])).toEqual([
      { start: 0, end: 1 },
      { start: 3, end: 3 },
      { start: 6, end: 7 },
    ]);
    expect(toRuns([null, null])).toEqual([]);
  });
  it("15 titik: desktop tiap 2 hari, ≤900px tiap 4 hari + terakhir", () => {
    const p = tickPlan(15);
    const idx = (a: boolean[]) => a.flatMap((v, i) => (v ? [i] : []));
    expect(idx(p.wide)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(idx(p.narrow)).toEqual([0, 4, 8, 12, 14]);
  });
  it("tick terakhir selalu tampil dan tidak berdempetan", () => {
    const v = visibleTicks(16, 4);
    expect(v[15]).toBe(true);
    expect(v[12]).toBe(true);
    expect(visibleTicks(14, 4)[12]).toBe(false);
  });
});

describe("kurva", () => {
  it("smoothPath kubik dengan kontrol 41%/59%", () => {
    expect(smoothPath([[0, 10], [100, 20]])).toBe("M0 10 C41 10 59 20 100 20");
    expect(smoothPath([])).toBe("");
  });
  it("valuesToPoints: deret datar di tengah, maksimum di atas", () => {
    expect(valuesToPoints([5, 5, 5], 10, 20)[1]).toEqual([5, 10]);
    expect(valuesToPoints([0, 10], 10, 20)).toEqual([[0, 20], [10, 0]]);
  });
});

import { tickStepFor } from "@/components/ui/TrendChart/chartMath";
describe("tickStepFor", () => {
  it("menyesuaikan kelipatan dengan lebar plot", () => {
    expect(tickStepFor(15, 630)).toBe(2);
    expect(tickStepFor(15, 273)).toBe(4);
    expect(tickStepFor(15, 270)).toBe(4);
    expect(tickStepFor(15, 0)).toBe(2);
    expect(tickStepFor(1, 300)).toBe(1);
  });
});
