import { describe, expect, it } from "vitest";
import { computeTarget, daysInMonth } from "@/domain/target";

const dec = { actual: 52_007_000, orders: 523, daysInMonth: 31, daysClosed: 15 };

describe("computeTarget", () => {
  it("Rp80 juta: 65,0% dan Rp1.749.563 per hari", () => {
    const c = computeTarget({ ...dec, goal: 80_000_000 });
    expect(c.pct).toBeCloseTo(65.0, 1);
    expect(c.remaining).toBe(27_993_000);
    expect(c.daysLeft).toBe(16);
    expect(c.dailyNeed).toBe(1_749_563);
    expect(c.expectedToDate).toBe(Math.round((80_000_000 * 15) / 31));
    expect(c.status).toBe("ahead");
    expect(c.projection).toBe(Math.round((52_007_000 / 15) * 31));
    expect(c.avgOrder).toBe(Math.round(52_007_000 / 523));
    expect(c.ordersPerDayNeeded).toBe(Math.ceil(27_993_000 / 16 / (52_007_000 / 523)));
  });
  it("Rp60 juta: Rp499.563 per hari", () => {
    expect(computeTarget({ ...dec, goal: 60_000_000 }).dailyNeed).toBe(499_563);
  });
  it("kasus PRD: 90 jt, aktual 42 jt, hari 15/30", () => {
    const c = computeTarget({ goal: 90_000_000, actual: 42_000_000, orders: 420, daysInMonth: 30, daysClosed: 15 });
    expect(c.pct).toBeCloseTo(46.67, 2);
    expect(c.dailyNeed).toBe(3_200_000);
    expect(c.projection).toBe(84_000_000);
    expect(c.expectedToDate).toBe(45_000_000);
    expect(c.gap).toBe(-3_000_000);
    expect(c.status).toBe("behind");
  });
  it("target terlampaui: kebutuhan harian dan sisa nol, pct > 100", () => {
    const c = computeTarget({ ...dec, goal: 40_000_000 });
    expect(c.exceeded).toBe(true);
    expect(c.pct).toBeGreaterThan(100);
    expect(c.remaining).toBe(0);
    expect(c.dailyNeed).toBe(0);
    expect(c.ordersPerDayNeeded).toBe(0);
  });
  it("hari terakhir: tanpa pembagian nol", () => {
    const c = computeTarget({ goal: 80_000_000, actual: 70_000_000, orders: 700, daysInMonth: 31, daysClosed: 31 });
    expect(c.daysLeft).toBe(0);
    expect(c.dailyNeed).toBeNull();
    expect(c.ordersPerDayNeeded).toBeNull();
    expect(c.remaining).toBe(10_000_000);
    expect(c.projection).toBe(70_000_000);
    // terlampaui pada hari terakhir tetap 0
    expect(computeTarget({ goal: 60_000_000, actual: 70_000_000, orders: 700, daysInMonth: 31, daysClosed: 31 }).dailyNeed).toBe(0);
  });
  it("belum ada hari selesai: proyeksi kosong, tanpa NaN", () => {
    const c = computeTarget({ goal: 30_000_000, actual: 0, orders: 0, daysInMonth: 30, daysClosed: 0 });
    expect(c.projection).toBeNull();
    expect(c.avgOrder).toBeNull();
    expect(c.ordersPerDayNeeded).toBeNull();
    expect(c.dailyNeed).toBe(1_000_000);
    expect(c.status).toBe("on_track");
  });
  it("target kosong (0): semua turunan null", () => {
    const c = computeTarget({ ...dec, goal: 0 });
    expect(c.pct).toBeNull();
    expect(c.dailyNeed).toBeNull();
    expect(c.status).toBeNull();
    expect(c.ordersPerDayNeeded).toBeNull();
    expect(c.remaining).toBe(0);
  });
  it("selisih kecil (±2%) = on_track", () => {
    const c = computeTarget({ goal: 90_000_000, actual: 45_500_000, orders: 455, daysInMonth: 30, daysClosed: 15 });
    expect(c.status).toBe("on_track");
  });
  it("daysInMonth", () => {
    expect(daysInMonth(2026, 12)).toBe(31);
    expect(daysInMonth(2026, 11)).toBe(30);
    expect(daysInMonth(2028, 2)).toBe(29);
  });
});
