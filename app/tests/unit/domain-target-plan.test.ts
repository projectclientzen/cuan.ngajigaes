import { describe, expect, it } from "vitest";
import { computeTarget, dailyTargets, expectedByDay, splitTarget, WEIGHT_TOTAL, weightsValid } from "@/domain/target";

const base = { daysInMonth: 30 };

describe("computeTarget: kasus batas (P3)", () => {
  it("U09/F03: Rp90 juta, aktual Rp42 juta, hari 15/30 → 46,67%, tertinggal Rp3 juta, Rp3,2 juta per hari, 40 order per hari", () => {
    const c = computeTarget({ ...base, goal: 90_000_000, actual: 42_000_000, orders: 525, daysClosed: 15 }); // rata-rata Rp80.000
    expect(c.pct).toBeCloseTo(46.67, 2);
    expect(c.gap).toBe(-3_000_000);
    expect(c.status).toBe("behind");
    expect(c.remaining).toBe(48_000_000);
    expect(c.dailyNeed).toBe(3_200_000);
    expect(c.projection).toBe(84_000_000);
    expect(c.ordersPerDayNeeded).toBe(40);
  });

  it("tanpa data: aktual dan order nol → persen 0, kebutuhan order kosong (rata-rata tidak ada), tanpa NaN", () => {
    const c = computeTarget({ ...base, goal: 90_000_000, actual: 0, orders: 0, daysClosed: 15 });
    expect(c.pct).toBe(0);
    expect(c.avgOrder).toBeNull();
    expect(c.ordersPerDayNeeded).toBeNull();
    expect(c.projection).toBe(0);
    expect(Number.isNaN(c.pct!)).toBe(false);
  });

  it("target belum diatur: tidak ada persen, kebutuhan harian, status atau kebutuhan order", () => {
    const c = computeTarget({ ...base, goal: 0, actual: 5_000_000, orders: 50, daysClosed: 10 });
    expect(c).toMatchObject({ pct: null, dailyNeed: null, status: null, ordersPerDayNeeded: null, remaining: 0 });
  });

  it("belum ada hari tutup: proyeksi kosong, laju target nol, kebutuhan harian memakai seluruh hari", () => {
    const c = computeTarget({ ...base, goal: 30_000_000, actual: 0, orders: 0, daysClosed: 0 });
    expect(c.projection).toBeNull();
    expect(c.expectedToDate).toBe(0);
    expect(c.daysLeft).toBe(30);
    expect(c.dailyNeed).toBe(1_000_000);
  });

  it("akhir bulan: sisa hari nol tidak membagi nol; kebutuhan harian kosong bila masih kurang", () => {
    const short = computeTarget({ ...base, goal: 90_000_000, actual: 80_000_000, orders: 1000, daysClosed: 30 });
    expect(short.daysLeft).toBe(0);
    expect(short.dailyNeed).toBeNull();
    expect(short.ordersPerDayNeeded).toBeNull();
    expect(short.remaining).toBe(10_000_000);
    expect(short.projection).toBe(80_000_000);
    const met = computeTarget({ ...base, goal: 90_000_000, actual: 95_000_000, orders: 1000, daysClosed: 30 });
    expect(met.dailyNeed).toBe(0);
  });

  it("target terlampaui: persen asli (> 100), sisa dan kebutuhan harian nol", () => {
    const c = computeTarget({ ...base, goal: 50_000_000, actual: 60_000_000, orders: 600, daysClosed: 20 });
    expect(c.pct).toBeCloseTo(120, 5);
    expect(c).toMatchObject({ remaining: 0, dailyNeed: 0, exceeded: true, ordersPerDayNeeded: 0 });
  });

  it("kebutuhan harian dibulatkan ke atas, bukan ke bawah atau terdekat", () => {
    const c = computeTarget({ ...base, goal: 100, actual: 0, orders: 0, daysClosed: 27 });
    expect(c.dailyNeed).toBe(34); // 100 / 3 = 33,33 → 34
    expect(computeTarget({ ...base, goal: 1_000_001, actual: 0, orders: 0, daysClosed: 20 }).dailyNeed).toBe(100_001); // 1.000.001 / 10
  });

  it("jumlah hari selesai di luar batas dipotong ke 0..hari dalam bulan", () => {
    expect(computeTarget({ ...base, goal: 90, actual: 0, orders: 0, daysClosed: 99 }).daysLeft).toBe(0);
    expect(computeTarget({ ...base, goal: 90, actual: 0, orders: 0, daysClosed: -5 }).daysLeft).toBe(30);
  });
});

describe("bobot harian", () => {
  const even30 = Array.from({ length: 30 }, () => 1);
  it("weightsValid: panjang bulan, bilangan bulat ≥ 0, jumlah tepat 10000", () => {
    const w = [...Array(29).fill(333), 343]; // 29×333 + 343 = 10000
    expect(w.reduce((a, b) => a + b, 0)).toBe(WEIGHT_TOTAL);
    expect(weightsValid(w, 30)).toBe(true);
    expect(weightsValid(w, 31)).toBe(false);
    expect(weightsValid(w.map((x, i) => (i === 0 ? x - 1 : x)), 30)).toBe(false);
    expect(weightsValid(w.map((x, i) => (i === 0 ? -1 : i === 1 ? x + 334 : x)), 30)).toBe(false);
    expect(weightsValid(w.map((x, i) => (i === 0 ? 1.5 : x)), 30)).toBe(false);
  });

  it("pola musiman: dua hari pertama berbobot 25% menggeser target kumulatif", () => {
    const w = [2500, 2500, ...Array(28).fill(0)];
    w[2] = 5000; // total 10000
    expect(weightsValid(w, 30)).toBe(true);
    expect(expectedByDay(100_000_000, 1, 30, w)).toBe(25_000_000);
    expect(expectedByDay(100_000_000, 2, 30, w)).toBe(50_000_000);
    expect(expectedByDay(100_000_000, 3, 30, w)).toBe(100_000_000);
    // tanpa bobot = merata
    expect(expectedByDay(90_000_000, 15, 30, null)).toBe(45_000_000);
    expect(computeTarget({ goal: 100_000_000, actual: 40_000_000, orders: 400, daysInMonth: 30, daysClosed: 2, weights: w }).gap).toBe(-10_000_000);
  });

  it("dailyTargets: jumlahnya tepat target; sisa pembulatan ke hari berbobot terbesar", () => {
    const d = dailyTargets(100, 30, even30);
    expect(d.reduce((a, b) => a + b, 0)).toBe(100);
    expect(d).toHaveLength(30);
    const weighted = dailyTargets(1_000_000, 3, [3333, 3333, 3334].concat([]).slice(0, 3));
    expect(weighted.reduce((a, b) => a + b, 0)).toBe(1_000_000);
    expect(dailyTargets(0, 30).every((x) => x === 0)).toBe(true);
  });
});

describe("target induk dan anak", () => {
  it("pecahan produk cocok dengan induk atau menyisakan pos belum dialokasikan; tidak dijumlahkan dengan induk", () => {
    expect(splitTarget(100_000_000, [60_000_000, 40_000_000])).toEqual({ allocated: 100_000_000, unallocated: 0, ok: true });
    expect(splitTarget(100_000_000, [60_000_000, 25_000_000])).toEqual({ allocated: 85_000_000, unallocated: 15_000_000, ok: true });
    expect(splitTarget(100_000_000, [])).toEqual({ allocated: 0, unallocated: 100_000_000, ok: true });
  });
  it("pecahan melebihi induk ditolak (ok=false), tidak pernah menjadi sisa negatif", () => {
    expect(splitTarget(100_000_000, [70_000_000, 40_000_000])).toEqual({ allocated: 110_000_000, unallocated: 0, ok: false });
  });
});
