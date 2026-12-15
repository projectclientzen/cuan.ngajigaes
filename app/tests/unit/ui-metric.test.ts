import { describe, expect, it } from "vitest";
import { changePct, changeView, valueSize } from "@/components/ui/MetricCard/metric";
import { goalPct, trackWidth } from "@/components/ui/GoalCard/goal";
import { pageWindow, pagerText } from "@/components/ui/DataTable/pagination";

describe("changePct", () => {
  it("persen perubahan", () => {
    expect(changePct(52_007_000, 41_688_000)).toBeCloseTo(24.75, 1);
  });
  it("tidak sebanding bila pembanding 0/null atau nilai hilang", () => {
    expect(changePct(10, 0)).toBeNull();
    expect(changePct(10, null)).toBeNull();
    expect(changePct(null, 10)).toBeNull();
  });
  it("pembanding negatif memakai nilai mutlak", () => {
    expect(changePct(100, -100)).toBe(200);
  });
});

describe("changeView", () => {
  it("naik menguntungkan hijau, turun merah", () => {
    expect(changeView(24.8)).toMatchObject({ direction: "up", tone: "green", text: "24,8%", verb: "naik" });
    expect(changeView(-5)).toMatchObject({ direction: "down", tone: "red", text: "5,0%" });
  });
  it("kenaikan belanja kuning, penurunan netral", () => {
    expect(changeView(25.3, "cost").tone).toBe("amber");
    expect(changeView(-3, "cost").tone).toBe("gray");
  });
  it("perubahan 0 menjadi datar abu-abu", () => {
    expect(changeView(0.02)).toMatchObject({ direction: "flat", tone: "gray" });
  });
});

describe("valueSize", () => {
  it("mengecilkan nominal panjang agar tidak terpotong", () => {
    expect(valueSize("Rp52.007.000")).toBe("md");
    expect(valueSize("Rp123.456.789.000")).toBe("sm");
    expect(valueSize("Rp1.234.567.890.123")).toBe("xs");
  });
});

describe("goal", () => {
  it("persen boleh lebih dari 100, batang berhenti di 100", () => {
    expect(goalPct(96_000_000, 80_000_000)).toBe(120);
    expect(trackWidth(120)).toBe(100);
    expect(trackWidth(-5)).toBe(0);
    expect(trackWidth(null)).toBe(0);
  });
  it("target kosong/0 tidak menghasilkan persen", () => {
    expect(goalPct(10, null)).toBeNull();
    expect(goalPct(10, 0)).toBeNull();
    expect(goalPct(null, 10)).toBeNull();
  });
});

describe("pager", () => {
  it("teks 1–10 dari 523", () => {
    const w = pageWindow(0, 10, 523);
    expect(w.text).toBe("1–10 dari 523");
    expect(w.hasPrev).toBe(false);
    expect(w.hasNext).toBe(true);
  });
  it("halaman terakhir dan kosong", () => {
    expect(pageWindow(52, 10, 523)).toMatchObject({ from: 521, to: 523, hasNext: false, hasPrev: true });
    expect(pageWindow(0, 10, 0).text).toBe("0 dari 0");
    expect(pagerText(1, 10, 1234)).toBe("1–10 dari 1.234");
  });
});
