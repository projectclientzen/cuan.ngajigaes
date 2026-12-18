// F16: status data final / sementara / parsial pada grafik dan kartu (fungsi murni dan keluaran HTML komponen).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { classifyDay, classifyDays, compactDates, statusNotes, wibDay } from "../../src/domain/data-status";
import { MetricCard } from "../../src/components/ui/MetricCard/MetricCard";
import { TrendChart } from "../../src/components/ui/TrendChart/TrendChart";
import { buildTrendPoints, isNonFinal, statusBlocks, styledSegments } from "../../src/components/ui/TrendChart/chartMath";

const NOW = "2026-12-15T23:59:00+07:00";
const base = { today: wibDay(NOW), usesMeta: false };

describe("classifyDay", () => {
  it("hari lampau final; hari berjalan sementara", () => {
    expect(classifyDay("2026-12-14", base).status).toBe("final");
    expect(classifyDay("2026-12-15", base)).toMatchObject({ status: "provisional", reason: expect.stringMatching(/belum tutup/) });
  });

  it("wibDay memakai tanggal WIB, bukan UTC", () => {
    expect(wibDay("2026-12-15T20:00:00Z")).toBe("2026-12-16");
    expect(wibDay("2026-12-15T23:59:00+07:00")).toBe("2026-12-15");
  });

  it("metrik non-Meta tidak ikut parsial saat Meta tertunda", () => {
    expect(classifyDay("2026-12-14", { ...base, metaState: "stale", metaLastSuccessAt: "2026-12-10T10:00:00+07:00" }).status).toBe("final");
  });

  it("Meta tertunda: hari sejak sinkron terakhir parsial (termasuk hari sinkronnya), sebelumnya final", () => {
    const i = { ...base, usesMeta: true, metaState: "stale", metaLastSuccessAt: "2026-12-13T09:00:00+07:00" };
    expect(classifyDay("2026-12-12", i).status).toBe("final");
    for (const d of ["2026-12-13", "2026-12-14", "2026-12-15"]) expect(classifyDay(d, i)).toMatchObject({ status: "partial", reason: expect.stringMatching(/tertunda/) });
  });

  it("Meta error tanpa sinkron sukses: semua hari parsial", () => {
    expect(classifyDay("2026-12-01", { ...base, usesMeta: true, metaState: "error", metaLastSuccessAt: null }).status).toBe("partial");
  });

  it("hari kosong pada sinkron harian dan hari berjalan parsial ditandai parsial; sumber sehat tidak", () => {
    const i = { ...base, usesMeta: true, metaState: "connected", missingDays: ["2026-12-09"], todayPartial: true };
    expect(classifyDay("2026-12-09", i)).toMatchObject({ status: "partial", reason: expect.stringMatching(/belum masuk/) });
    expect(classifyDay("2026-12-15", i)).toMatchObject({ status: "partial", reason: expect.stringMatching(/sebagian/) });
    expect(classifyDay("2026-12-08", i).status).toBe("final");
  });

  it("hari berjalan tanpa Meta parsial tetap sementara; today null tidak menandai apa pun", () => {
    expect(classifyDay("2026-12-15", { today: null, usesMeta: false }).status).toBe("final");
    expect(classifyDay("2026-12-15", { today: "2026-12-15", usesMeta: true, metaState: "connected" }).status).toBe("provisional");
  });
});

describe("catatan teks", () => {
  it("compactDates menggabungkan hari berurutan", () => {
    expect(compactDates(["2026-12-14", "2026-12-15"])).toBe("14–15 Des");
    expect(compactDates(["2026-12-03", "2026-12-15"])).toBe("3 Des, 15 Des");
    expect(compactDates(["2026-11-30", "2026-12-01"])).toBe("30 Nov–1 Des");
  });
  it("statusNotes: parsial lebih dulu, lalu sementara; kosong bila semua final", () => {
    const infos = classifyDays(["2026-12-13", "2026-12-14", "2026-12-15"], { ...base, usesMeta: true, metaState: "stale", metaLastSuccessAt: "2026-12-14T08:00:00+07:00" });
    const notes = statusNotes([...infos].map(([date, info]) => ({ date, info })));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^Parsial: 14–15 Des \(sinkron meta tertunda/);
    expect(statusNotes([{ date: "2026-12-10", info: classifyDay("2026-12-10", base) }])).toEqual([]);
    const mixed = statusNotes(
      ["2026-12-14", "2026-12-15"].map((date) => ({ date, info: classifyDay(date, { ...base, usesMeta: true, missingDays: ["2026-12-14"] }) })),
    );
    expect(mixed.map((m) => m.split(":")[0])).toEqual(["Parsial", "Sementara"]);
  });
});

describe("geometri garis", () => {
  it("styledSegments: ruas menuju titik non-final ikut putus-putus dan bagian final tetap penuh", () => {
    const segs = styledSegments({ start: 0, end: 4 }, ["final", "final", "final", "provisional", "provisional"]);
    expect(segs).toEqual([
      { start: 0, end: 2, style: "final" },
      { start: 2, end: 4, style: "provisional" },
    ]);
  });
  it("status campuran: parsial mengalahkan sementara pada ruas bersama; semua final = satu segmen", () => {
    expect(styledSegments({ start: 0, end: 2 }, ["final", "provisional", "partial"]).map((s) => s.style)).toEqual(["provisional", "partial"]);
    expect(styledSegments({ start: 0, end: 3 }, ["final", "final", "final", "final"])).toEqual([{ start: 0, end: 3, style: "final" }]);
    expect(styledSegments({ start: 2, end: 2 }, ["final", "final", "final"])).toEqual([]);
  });
  it("statusBlocks mengelompokkan hari berurutan bersatus sama", () => {
    expect(statusBlocks(["final", "partial", "partial", "provisional", "final", "provisional"])).toEqual([
      { start: 1, end: 2, status: "partial" },
      { start: 3, end: 3, status: "provisional" },
      { start: 5, end: 5, status: "provisional" },
    ]);
  });
  it("buildTrendPoints menempelkan info hanya pada titik non-final", () => {
    const infos = classifyDays(["2026-12-14", "2026-12-15"], base);
    const pts = buildTrendPoints([{ date: "2026-12-14", value: 1 }, { date: "2026-12-15", value: 2 }], "2026-12-14", "2026-12-15", (d) => infos.get(d));
    expect(pts[0]!.info).toBeUndefined();
    expect(pts[1]!.info?.status).toBe("provisional");
    expect(isNonFinal(pts[1])).toBe(true);
  });
});

describe("keluaran komponen", () => {
  const points = (usesMeta: boolean, extra: object = {}) => {
    const infos = classifyDays(["2026-12-13", "2026-12-14", "2026-12-15"], { ...base, usesMeta, ...extra });
    return buildTrendPoints(
      [{ date: "2026-12-13", value: 100_000 }, { date: "2026-12-14", value: 120_000 }, { date: "2026-12-15", value: 80_000 }],
      "2026-12-13",
      "2026-12-15",
      (d) => infos.get(d),
    );
  };

  it("grafik: legenda, catatan, aria-label titik dan pola garis memuat status sebagai teks", () => {
    const html = renderToStaticMarkup(createElement(TrendChart, { points: points(false), metricLabel: "omzet lunas" }));
    expect(html).toContain("Sementara");
    expect(html).toContain('data-testid="chart-status-note"');
    expect(html).toMatch(/Sementara: 15 Des \(hari berjalan belum tutup/);
    expect(html).toMatch(/aria-label="15 Des, [^"]*\(data sementara: Hari berjalan belum tutup/);
    expect(html).not.toMatch(/aria-label="14 Des, [^"]*\(data /);
    expect(html).toContain('stroke-dasharray="7 5"');
  });

  it("grafik parsial memakai pola berbeda dari sementara dan menyebut penyebabnya", () => {
    const html = renderToStaticMarkup(
      createElement(TrendChart, { points: points(true, { metaState: "stale", metaLastSuccessAt: "2026-12-14T08:00:00+07:00" }), metricLabel: "belanja iklan" }),
    );
    expect(html).toContain('stroke-dasharray="2 5"');
    expect(html).toMatch(/Parsial: 14–15 Des \(sinkron meta tertunda/);
    expect(html).toMatch(/\(data parsial: Sinkron Meta tertunda/);
  });

  it("semua final: tidak ada legenda, catatan atau pola putus-putus tambahan", () => {
    const infos = classifyDays(["2026-12-10", "2026-12-11"], base);
    const pts = buildTrendPoints([{ date: "2026-12-10", value: 1 }, { date: "2026-12-11", value: 2 }], "2026-12-10", "2026-12-11", (d) => infos.get(d));
    const html = renderToStaticMarkup(createElement(TrendChart, { points: pts, metricLabel: "omzet lunas" }));
    expect(html).not.toContain("chart-status-note");
    expect(html).not.toMatch(/stroke-dasharray="(7 5|2 5)"/);
  });

  it("kartu KPI: teks pembaca layar menyebut hari sementara pada grafik mini", () => {
    const infos = classifyDays(["2026-12-13", "2026-12-14", "2026-12-15"], base);
    const html = renderToStaticMarkup(
      createElement(MetricCard, { label: "Omzet lunas", icon: null, hue: "#09866c", value: "Rp1.000", spark: [1, 2, 3], sparkInfo: ["2026-12-13", "2026-12-14", "2026-12-15"].map((d) => infos.get(d)) }),
    );
    expect(html).toMatch(/Grafik mini: 1 hari belum final, hari berjalan belum tutup/);
    expect(html).toContain("stroke-dasharray");
  });
});
