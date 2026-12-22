import { describe, expect, it } from "vitest";
import { cpaLimits, DEFAULT_TEST_CAPACITY, FIXTURE_PARAMS, keputusanIklanSchema, matureWindows, parseSaranParams, PRD_PARAMS, suggest, SARAN_PRIORITY, type PeriodStat, type SaranInput, type SaranParams } from "@/domain/saran";

const NOW = Date.UTC(2026, 11, 15, 16, 59); // 15 Des 2026 23.59 WIB
const P: SaranParams = { ...PRD_PARAMS, windowDays: 7, maturityLagDays: 7 };

const stat = (o: Partial<PeriodStat> & { range: PeriodStat["range"] }): PeriodStat => ({
  spend: 500_000,
  impressions: 20_000,
  clicks: 400,
  paid: 12,
  revenue: 1_200_000,
  cpa: 40_000,
  ctr: 2,
  frequency: 1.5,
  ...o,
});
const w = matureWindows(29, P);
// PRD: penjualan bersih 100.000, HPP 15.000, variabel 10.000 -> batas 75.000, target 50.000 (kontribusi 25.000).
const ECON = { netSalesPerOrder: 100_000, hppPerOrder: 15_000, variablePerOrder: 10_000 };

const base = (o: Partial<SaranInput> = {}): SaranInput => ({
  adId: "AD-001",
  adName: "Materi A",
  productName: "Produk A",
  asOfDay: 29,
  nowMs: NOW,
  current: stat({ range: w.current, cpa: 40_000 }),
  previous: stat({ range: w.previous, cpa: 42_000 }),
  economics: ECON,
  economicsReason: null,
  budget: { limit: 10_000_000, spent: 4_000_000 },
  metaHoldReasons: [],
  attributionAmbiguous: false,
  fatigueHeld: false,
  lastAppliedAtMs: null,
  ...o,
});

describe("batas CPA dari ekonomi per order (PRD 17)", () => {
  it("Rp100.000 - HPP 15.000 - variabel 10.000: batas 75.000, target 50.000, ROAS impas 1,33 dan target 2,00", () => {
    const l = cpaLimits(ECON, 25_000);
    expect(l.cpaLimit).toBe(75_000);
    expect(l.cpaTarget).toBe(50_000);
    expect(l.roasBreakEven).toBe(1.33);
    expect(l.roasTarget).toBe(2);
  });
  it("margin tidak positif: target null", () => {
    const l = cpaLimits({ netSalesPerOrder: 20_000, hppPerOrder: 15_000, variablePerOrder: 10_000 }, 25_000);
    expect(l.cpaLimit).toBeLessThan(0);
    expect(l.cpaTarget).toBeNull();
    expect(l.roasBreakEven).toBeNull();
  });
});

describe("rentang matang dua periode", () => {
  it("PRD: tujuh hari, tunggu tujuh hari", () => {
    expect(matureWindows(29, PRD_PARAMS)).toEqual({ current: { from: 16, to: 22 }, previous: { from: 9, to: 15 } });
  });
  it("profil simulasi selaras rentang 1-15 Des dan 16-30 Nov", () => {
    expect(matureWindows(29, FIXTURE_PARAMS)).toEqual({ current: { from: 15, to: 29 }, previous: { from: 0, to: 14 } });
  });
});

describe("U11 CPA memenuhi syarat naik tetapi pagu habis", () => {
  const eligible = base({ current: stat({ range: w.current, cpa: 40_000 }), previous: stat({ range: w.previous, cpa: 42_000 }) });
  it("tanpa pagu habis: naikkan 10% dan tidak mengubah platform", () => {
    const r = suggest(eligible, P);
    expect(r.action).toBe("increase");
    expect(r.proposal).toMatchObject({ kind: "increase", stepPct: 10 });
    expect(r.platformChange).toBe(false);
  });
  it("pagu habis: peringatan pagu menang, tanpa usulan kenaikan", () => {
    const r = suggest({ ...eligible, budget: { limit: 4_000_000, spent: 4_000_000 } }, P);
    expect(r.action).toBe("budget_exhausted");
    expect(r.proposal).toBeNull();
    expect(r.alerts.map((a) => a.action)).toContain("budget_exhausted");
    expect(r.platformChange).toBe(false);
  });
  it("pagu habis tetap memperingatkan walau data belum matang atau Meta tertunda", () => {
    const r = suggest({ ...eligible, budget: { limit: 1_000_000, spent: 1_200_000 }, metaHoldReasons: ["META_STALE"] }, P);
    expect(r.action).toBe("data_hold");
    expect(r.alerts.map((a) => a.action)).toEqual(["budget_exhausted"]);
  });
  it("pagu belum diatur: kenaikan tidak diusulkan, bukti yang kurang disebut", () => {
    const r = suggest({ ...eligible, budget: { limit: null, spent: 100 } }, P);
    expect(r.action).toBe("maintain");
    expect(r.neededEvidence.join(" ")).toMatch(/Pagu iklan bulan ini belum diatur/);
  });
});

describe("prioritas aturan", () => {
  it("1 kualitas data mengalahkan semua saran performa", () => {
    for (const code of ["META_STALE", "META_PARTIAL", "META_ACCESS_ERROR"]) {
      const r = suggest(base({ metaHoldReasons: [code] }), P);
      expect(r.action).toBe("data_hold");
      expect(r.holdCodes).toContain(code);
      expect(r.priority).toBe(1);
      expect(r.proposal).toBeNull();
    }
    expect(suggest(base({ attributionAmbiguous: true }), P).action).toBe("data_hold");
    const noHpp = suggest(base({ economics: null, economicsReason: "COST_MISSING" }), P);
    expect(noHpp.action).toBe("data_hold");
    expect(noHpp.summary).toMatch(/HPP produk belum diisi/);
    expect(suggest(base({ current: null }), P).action).toBe("data_hold");
  });
  it("2 batas rugi: belanja matang >= 2x target CPA tanpa paid, tanpa syarat sampel", () => {
    const r = suggest(base({ current: stat({ range: w.current, paid: 0, impressions: 300, spend: 100_000, cpa: null, ctr: 1 }) }), P);
    expect(r.action).toBe("loss_limit");
    expect(r.summary).toMatch(/2x target CPA/);
    // 99.999 < 2 x 50.000
    expect(suggest(base({ current: stat({ range: w.current, paid: 0, spend: 99_999, cpa: null }) }), P).action).not.toBe("loss_limit");
  });
  it("2 margin tidak positif: tahan scale", () => {
    const r = suggest(base({ economics: { netSalesPerOrder: 20_000, hppPerOrder: 15_000, variablePerOrder: 10_000 } }), P);
    expect(r.action).toBe("hold_scale");
  });
  it("3 turunkan: CPA > 120% target pada dua periode matang", () => {
    const r = suggest(base({ current: stat({ range: w.current, cpa: 70_000 }), previous: stat({ range: w.previous, cpa: 65_000 }) }), P);
    expect(r.action).toBe("reduce");
    expect(r.proposal).toMatchObject({ kind: "reduce", stepPct: 10 });
    expect(r.checks.length).toBeGreaterThan(2);
  });
  it("3 turunkan: hanya satu periode di atas ambang tidak cukup", () => {
    const r = suggest(base({ current: stat({ range: w.current, cpa: 70_000 }), previous: stat({ range: w.previous, cpa: 55_000 }) }), P);
    expect(r.action).not.toBe("reduce");
  });
  it("3 turunkan: kontribusi negatif (CPA melewati batas CPA)", () => {
    const r = suggest(base({ current: stat({ range: w.current, cpa: 80_000 }), previous: stat({ range: w.previous, cpa: 90_000 }) }), P);
    expect(r.action).toBe("reduce");
    expect(r.reasons[0]!.code).toBe("CONTRIBUTION_NEGATIVE");
  });
  it("4 fatigue: frekuensi +20%, CTR -20%, CPA +20% (CPA di antara target dan 120%)", () => {
    const r = suggest(
      base({
        current: stat({ range: w.current, cpa: 58_000, ctr: 1.5, frequency: 2.4 }),
        previous: stat({ range: w.previous, cpa: 48_000, ctr: 2, frequency: 2 }),
      }),
      P,
    );
    expect(r.action).toBe("fatigue");
    expect(r.summary).toMatch(/hipotesis/);
    expect(r.proposal).toBeNull();
  });
  it("4 fatigue butuh ketiga sinyal; hanya dua tidak memicu", () => {
    const r = suggest(
      base({
        current: stat({ range: w.current, cpa: 58_000, ctr: 1.9, frequency: 2.4 }),
        previous: stat({ range: w.previous, cpa: 48_000, ctr: 2, frequency: 2 }),
      }),
      P,
    );
    expect(r.action).toBe("maintain");
  });
  it("5 naikkan: CPA <= 90% target, kontribusi positif dan sisa pagu", () => {
    const r = suggest(base({ current: stat({ range: w.current, cpa: 45_000 }), previous: stat({ range: w.previous, cpa: 44_000 }) }), P);
    expect(r.action).toBe("increase");
  });
  it("5 naikkan ditahan bila CPA 91% target", () => {
    const r = suggest(base({ current: stat({ range: w.current, cpa: 46_000 }), previous: stat({ range: w.previous, cpa: 46_000 }) }), P);
    expect(r.action).toBe("maintain");
  });
  it("5 naikkan butuh frekuensi untuk memastikan tanpa fatigue", () => {
    const r = suggest(base({ fatigueHeld: true }), P);
    expect(r.action).toBe("maintain");
    expect(r.neededEvidence.join(" ")).toMatch(/Frekuensi dan jangkauan/);
  });
  it("6 pertahankan: sampel tipis menyebut bukti yang kurang (paid 4/10)", () => {
    const r = suggest(base({ current: stat({ range: w.current, paid: 4, cpa: 40_000 }) }), P);
    expect(r.action).toBe("maintain");
    expect(r.neededEvidence.join(" ")).toMatch(/4\/10 order lunas/);
  });
  it("sampel tipis pada impresi saja juga menahan saran relatif", () => {
    const r = suggest(base({ previous: stat({ range: w.previous, impressions: 1_999, cpa: 42_000 }) }), P);
    expect(r.action).toBe("maintain");
    expect(r.neededEvidence.join(" ")).toMatch(/1\.999\/2\.000 impresi/);
  });
  it("pembanding sebelumnya tidak ada: pertahankan dengan bukti yang kurang", () => {
    const r = suggest(base({ previous: null }), P);
    expect(r.action).toBe("maintain");
    expect(r.neededEvidence[0]).toMatch(/pembanding/i);
  });
  it("urutan prioritas numerik 1..6", () => {
    expect(SARAN_PRIORITY.data_hold).toBeLessThan(SARAN_PRIORITY.budget_exhausted);
    expect(SARAN_PRIORITY.reduce).toBeLessThan(SARAN_PRIORITY.fatigue);
    expect(SARAN_PRIORITY.fatigue).toBeLessThan(SARAN_PRIORITY.increase);
    expect(SARAN_PRIORITY.increase).toBeLessThan(SARAN_PRIORITY.maintain);
  });
});

describe("jeda setelah perubahan dilaksanakan", () => {
  const ok = base({ current: stat({ range: w.current, cpa: 40_000 }), previous: stat({ range: w.previous, cpa: 42_000 }) });
  it("perubahan 24 jam lalu: kenaikan berikutnya menunggu 72 jam", () => {
    const r = suggest({ ...ok, lastAppliedAtMs: NOW - 24 * 3_600_000 }, P);
    expect(r.action).toBe("maintain");
    expect(r.neededEvidence.join(" ")).toMatch(/72 jam/);
  });
  it("perubahan 10 hari lalu masih di dalam rentang saat ini: tunggu bukti matang baru", () => {
    const r = suggest({ ...ok, lastAppliedAtMs: Date.UTC(2026, 11, 5) }, P);
    expect(r.action).toBe("maintain");
  });
  it("perubahan jauh sebelum kedua rentang: kenaikan boleh diusulkan lagi", () => {
    const r = suggest({ ...ok, lastAppliedAtMs: Date.UTC(2026, 10, 17) }, P);
    expect(r.action).toBe("increase");
  });
});

describe("parameter dan versi aturan", () => {
  it("setiap saran membawa versi aturan dan tanggal tinjau", () => {
    const r = suggest(base(), P);
    expect(r.ruleVersion).toBe("saran-v1");
    expect(r.reviewAt).toBe("2026-12-18"); // 15 Des + 3 hari
    expect(suggest(base({ metaHoldReasons: ["META_STALE"] }), P).reviewAt).toBe("2026-12-16");
  });
  it("ambang dapat dikonfigurasi: minPaid 3 membuat sampel tipis cukup", () => {
    const loose: SaranParams = { ...P, version: "saran-uji", minPaid: 3 };
    const r = suggest(base({ current: stat({ range: w.current, paid: 4, cpa: 40_000 }) }), loose);
    expect(r.action).toBe("increase");
    expect(r.ruleVersion).toBe("saran-uji");
  });
  it("parseSaranParams menolak nilai tidak sah", () => {
    expect(parseSaranParams(PRD_PARAMS).ok).toBe(true);
    expect(parseSaranParams({ ...PRD_PARAMS, minPaid: 0 }).ok).toBe(false);
    expect(parseSaranParams({ ...PRD_PARAMS, windowDays: 400 }).ok).toBe(false);
    expect(parseSaranParams({ foo: 1 }).ok).toBe(false);
  });
});

describe("keputusan pemilik B1.6–B1.8", () => {
  const codes = (r: ReturnType<typeof suggest>) => r.reasons.map((x) => x.code);

  it("tanpa keputusan: nilai bawaan PRD, tidak ada alasan keputusan", () => {
    const r = suggest(base(), P);
    expect(r.limits?.cpaTarget).toBe(50_000);
    expect(codes(r).some((c) => c.startsWith("KEPUTUSAN_"))).toBe(false);
  });

  it("B1.8 target CPA mengganti hitungan margin dan mengubah saran", () => {
    const r = suggest(base({ targetCpaDecided: 30_000 }), P);
    expect(r.action).toBe("reduce"); // 40.000 dan 42.000 > 120% x 30.000
    expect(r.limits).toMatchObject({ cpaLimit: 75_000, cpaTarget: 30_000, contributionPerOrder: 45_000 });
    expect(r.reasons.at(-1)).toMatchObject({ code: "KEPUTUSAN_TARGET_CPA" });
    expect(r.reasons.at(-1)!.text).toMatch(/Rp30\.000 dari keputusan pemilik B1\.8/);
  });

  it("B1.8 di atas batas margin dibatasi ke batas margin dan dijelaskan", () => {
    const r = suggest(base({ targetCpaDecided: 90_000 }), P);
    expect(r.limits?.cpaTarget).toBe(75_000);
    expect(r.reasons.at(-1)!.text).toMatch(/Rp90\.000 dibatasi ke batas margin/);
  });

  const unpaid = (spend: number, o: Partial<SaranInput> = {}) => base({ current: stat({ range: w.current, spend, paid: 0, cpa: null, revenue: 0 }), ...o });

  it("B1.7 rupiah: batas tetap menggantikan kelipatan target CPA", () => {
    const fixed = { lossLimitDecided: { rupiah: 300_000 } };
    expect(suggest(unpaid(150_000), P).action).toBe("loss_limit"); // bawaan 2 x 50.000
    expect(suggest(unpaid(150_000, fixed), P).action).not.toBe("loss_limit");
    const r = suggest(unpaid(300_000, fixed), P);
    expect(r.action).toBe("loss_limit");
    expect(r.summary).toMatch(/batas rugi per tes Rp300\.000/);
    expect(r.reasons.at(-1)!.text).toMatch(/Rp300\.000 dari keputusan pemilik B1\.7/);
  });

  it("B1.7 kelipatan: berlaku lewat parameter dan disebut di alasan", () => {
    const r = suggest(unpaid(150_000, { lossLimitDecided: { rupiah: null } }), { ...P, lossLimitMultiple: 3 });
    expect(r.action).toBe("loss_limit");
    expect(r.reasons.at(-1)!.text).toMatch(/3x target CPA dari keputusan pemilik B1\.7/);
  });

  const fatigue = (testSlots: SaranInput["testSlots"]) =>
    suggest(
      base({
        current: stat({ range: w.current, cpa: 58_000, ctr: 1.5, frequency: 2 }),
        previous: stat({ range: w.previous, cpa: 45_000, ctr: 2, frequency: 1.5 }),
        testSlots,
      }),
      P,
    );

  it("B1.6 kapasitas penuh: materi pengganti menunggu satu tes selesai", () => {
    const r = fatigue({ running: 2, limit: 2, decided: true });
    expect(r.action).toBe("fatigue");
    expect(r.reasons.find((x) => x.code === "KEPUTUSAN_KAPASITAS_TES")!.text).toMatch(/2\/2 terpakai \(keputusan pemilik B1\.6\)/);
    expect(r.checks.join()).toMatch(/Kapasitas tes penuh/);
  });

  it("B1.6 belum diputuskan: usulan bawaan 2 dan masih ada ruang", () => {
    const r = fatigue({ running: 1, limit: DEFAULT_TEST_CAPACITY, decided: false });
    expect(r.reasons.find((x) => x.code === "KEPUTUSAN_KAPASITAS_TES")!.text).toMatch(/1\/2 terpakai \(usulan bawaan/);
    expect(r.checks).toContain("Siapkan materi pengganti untuk diuji");
  });

  it("butir rusak diabaikan sendiri-sendiri", () => {
    expect(keputusanIklanSchema.parse({ "B1.6": "dua", "B1.7": { rupiah: 5 }, "B1.8": [1], "B2.2": "x" })).toEqual({ "B1.6": undefined, "B1.7": { rupiah: 5 }, "B1.8": undefined });
  });
});
