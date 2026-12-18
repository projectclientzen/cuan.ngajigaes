import { describe, expect, it } from "vitest";
import { addDays } from "@/domain/meta";
import {
  appHash,
  compareRecon,
  csvTotalsProblem,
  defaultReconRange,
  evidenceProblem,
  fmtDec4,
  fullReport,
  isReconFresh,
  parseDec4,
  validateReconRange,
  type AppInsightRow,
} from "@/domain/rekonsiliasi";

const app: AppInsightRow[] = [
  { adExt: "111", date: "2026-12-08", spend: "100000.0000", impressions: 5000, linkClicks: 100 },
  { adExt: "111", date: "2026-12-09", spend: "50000.5000", impressions: 2500, linkClicks: 40 },
  { adExt: "222", date: "2026-12-08", spend: "0.0000", impressions: 0, linkClicks: 0 },
];
const totals = { spend: "150000.5", impressions: 7500, linkClicks: 140 };

describe("desimal 4 digit", () => {
  it("parse dan format tanpa float", () => {
    expect(parseDec4("125000.5")).toBe(1_250_005_000n);
    expect(fmtDec4(1_250_005_000n)).toBe("125000.5");
    expect(parseDec4("1.23456")).toBeNull();
    expect(parseDec4("1,000")).toBeNull();
    expect(parseDec4("-1")).toBeNull();
    expect(fmtDec4(-50n)).toBe("-0.005");
  });
});

describe("rentang 7 hari tutup", () => {
  it("harus tepat 7 hari dan berakhir sebelum hari ini", () => {
    expect(validateReconRange("2026-12-08", "2026-12-14", "2026-12-15")).toBeNull();
    expect(validateReconRange("2026-12-09", "2026-12-15", "2026-12-15")).toMatch(/sebelum hari ini/);
    expect(validateReconRange("2026-12-08", "2026-12-13", "2026-12-15")).toMatch(/tepat 7 hari/);
    expect(validateReconRange("2026-12-08", "bukan", "2026-12-15")).toMatch(/YYYY-MM-DD/);
    expect(defaultReconRange("2026-12-15")).toEqual({ from: "2026-12-08", to: "2026-12-14" });
  });
  it("segar 14 hari", () => {
    expect(isReconFresh("2026-12-14", "2026-12-15")).toBe(true);
    expect(isReconFresh("2026-12-01", addDays("2026-12-01", 14))).toBe(true);
    expect(isReconFresh("2026-12-01", addDays("2026-12-01", 15))).toBe(false);
  });
});

describe("compareRecon", () => {
  it("cocok bila belanja, impresi dan klik sama", () => {
    const c = compareRecon({ expected: totals, expectedRows: null, app });
    expect(c.matched).toBe(true);
    expect(c.discrepancyCount).toBe(0);
    expect(c.actual).toEqual({ spend: "150000.5", impressions: 7500, linkClicks: 140 });
  });
  it("selisih belanja Rp1 memblokir (presisi sumber, bukan toleransi)", () => {
    const c = compareRecon({ expected: { ...totals, spend: "150001.5" }, expectedRows: null, app });
    expect(c.matched).toBe(false);
    expect(c.lines).toEqual([{ kind: "total", key: "akun", field: "spend", expected: "150001.5", actual: "150000.5", diff: "-1" }]);
  });
  it("impresi atau klik berbeda dicatat terpisah; impresi null di aplikasi = tidak bisa diverifikasi", () => {
    const c = compareRecon({ expected: { ...totals, impressions: 7400, linkClicks: 141 }, expectedRows: null, app });
    expect(c.lines.map((l) => [l.field, l.diff])).toEqual([["impressions", "100"], ["link_clicks", "-1"]]);
    const n = compareRecon({ expected: totals, expectedRows: null, app: [{ ...app[0]!, impressions: null }, app[1]!] });
    expect(n.actual.impressions).toBeNull();
    expect(n.lines.find((l) => l.field === "impressions")).toMatchObject({ actual: null, diff: null });
  });
  it("per iklan per hari: selisih satu baris, baris hanya di aplikasi, baris hanya di ekspor", () => {
    const rows = [
      { adExt: "111", date: "2026-12-08", spend: "100000", impressions: 5000, linkClicks: 100 },
      { adExt: "111", date: "2026-12-09", spend: "40000.5", impressions: null, linkClicks: null },
      { adExt: "333", date: "2026-12-10", spend: "10000", impressions: null, linkClicks: null },
    ];
    const c = compareRecon({ expected: totals, expectedRows: rows, app });
    expect(c.lines.filter((l) => l.kind === "ad_day").map((l) => [l.key, l.field, l.expected, l.actual, l.diff])).toEqual([
      ["111|2026-12-09", "spend", "40000.5", "50000.5", "10000"],
      ["333|2026-12-10", "spend", "10000", null, "-10000"],
    ]);
    // baris aplikasi tanpa belanja dan tanpa padanan tidak dihitung selisih
    expect(c.lines.some((l) => l.key.startsWith("222|"))).toBe(false);
  });
  it("memotong daftar baris tetapi menghitung semuanya", () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ adExt: String(1000 + i), date: "2026-12-08", spend: "10", impressions: null, linkClicks: null }));
    const c = compareRecon({ expected: { spend: "0", impressions: 0, linkClicks: 0 }, expectedRows: many, app: [] });
    expect(c.lines.length).toBe(200);
    expect(c.discrepancyCount).toBe(300);
    expect(c.truncated).toBe(true);
  });
  it("sidik jari berubah bila satu nilai berubah, tidak bergantung urutan", () => {
    const h = appHash(app);
    expect(appHash([...app].reverse())).toBe(h);
    expect(appHash([{ ...app[0]!, spend: "100001" }, app[1]!, app[2]!])).not.toBe(h);
  });
});

describe("csvTotalsProblem", () => {
  const rows = [
    { adExt: "111", date: "2026-12-08", spend: "100000", impressions: 5000, linkClicks: 100 },
    { adExt: "111", date: "2026-12-09", spend: "50000.5", impressions: 2500, linkClicks: 40 },
  ];
  it("lolos bila jumlah sama", () => expect(csvTotalsProblem(rows, totals, "2026-12-08", "2026-12-14")).toBeNull());
  it("menolak tanggal di luar rentang dan jumlah tak sama", () => {
    expect(csvTotalsProblem([{ ...rows[0]!, date: "2026-12-20" }], totals, "2026-12-08", "2026-12-14")).toMatch(/di luar rentang/);
    expect(csvTotalsProblem(rows, { ...totals, spend: "1" }, "2026-12-08", "2026-12-14")).toMatch(/belanja berkas/);
    expect(csvTotalsProblem(rows, { ...totals, impressions: 1 }, "2026-12-08", "2026-12-14")).toMatch(/impresi berkas/);
  });
});

describe("evidenceProblem", () => {
  it("menerima referensi biasa dan menolak yang menyerupai rahasia", () => {
    expect(evidenceProblem("ekspor-ads-manager-8-14des.csv sha256:ab12")).toBeNull();
    expect(evidenceProblem("TIKET-1204")).toBeNull();
    expect(evidenceProblem("ab")).toMatch(/3–200/);
    expect(evidenceProblem("EAAB" + "x".repeat(40))).toMatch(/rahasia/);
    expect(evidenceProblem("lihat access_token=abc")).toMatch(/rahasia/);
    expect(evidenceProblem("baris1\nbaris2")).toMatch(/satu baris/);
  });
});

describe("fullReport", () => {
  const matched = { status: "matched" as const, matched_fresh: true, data_changed: false };
  it("siap hanya bila semua terpenuhi", () => expect(fullReport({ holdReasons: [], dailyComplete: true, recon: matched })).toEqual({ ready: true, reasons: [] }));
  it("demo tanpa status sinkron: kelengkapan harian tidak diperiksa", () => expect(fullReport({ holdReasons: [], dailyComplete: null, recon: matched }).ready).toBe(true));
  it("setiap kondisi menahan dengan alasan sendiri", () => {
    expect(fullReport({ holdReasons: [], dailyComplete: true, recon: { status: "none", matched_fresh: false, data_changed: false } }).reasons).toEqual(["RECON_NONE"]);
    expect(fullReport({ holdReasons: [], dailyComplete: true, recon: { status: "pending_review", matched_fresh: false, data_changed: false } }).reasons).toEqual(["RECON_PENDING"]);
    expect(fullReport({ holdReasons: [], dailyComplete: true, recon: { status: "mismatch", matched_fresh: false, data_changed: false } }).reasons).toEqual(["RECON_MISMATCH"]);
    expect(fullReport({ holdReasons: [], dailyComplete: true, recon: { ...matched, matched_fresh: false } }).reasons).toEqual(["RECON_STALE"]);
    expect(fullReport({ holdReasons: [], dailyComplete: true, recon: { ...matched, matched_fresh: false, data_changed: true } }).reasons).toEqual(["RECON_DATA_CHANGED"]);
    expect(fullReport({ holdReasons: ["META_STALE"], dailyComplete: false, recon: matched }).reasons).toEqual(["META_STALE", "DAILY_INCOMPLETE"]);
  });
});
