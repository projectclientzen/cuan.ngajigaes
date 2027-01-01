import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_RANGE_DAYS, resolvePeriod } from "@/domain/metrics";
import { addDaysIso, periodLabel, presets, rangeError, readPeriod } from "@/features/period";
import { parsePeriod } from "@/server/params";

const live = (utc: string) => {
  vi.stubEnv("APP_MODE", "live");
  vi.useFakeTimers({ now: new Date(utc) });
};
const range = (label: string) => presets().find((p) => p.label === label);

describe("periode pilihan sendiri", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("preset live pada 1 Jan 00.30 WIB memakai tanggal WIB", () => {
    live("2026-12-31T17:30:00Z");
    expect(range("Bulan ini")).toMatchObject({ from: "2027-01-01", to: "2027-01-01" });
    expect(range("Bulan lalu")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(range("7 hari terakhir")).toMatchObject({ from: "2026-12-26", to: "2027-01-01" });
    expect(range("30 hari terakhir")).toMatchObject({ from: "2026-12-03", to: "2027-01-01" });
  });

  it("bulan lalu di bulan Maret berhenti di akhir Februari", () => {
    live("2027-03-31T03:00:00Z");
    expect(range("Bulan lalu")).toMatchObject({ from: "2027-02-01", to: "2027-02-28" });
  });

  it("demo tetap preset demo", () => {
    vi.stubEnv("APP_MODE", "test");
    expect(presets().map((p) => p.label)).toEqual(["1 – 15 Des 2026", "9 – 15 Des 2026", "15 Des 2026"]);
  });

  it("validasi rentang: urutan, hari ini WIB, batas awal dan panjang", () => {
    live("2027-03-09T17:30:00Z"); // 10 Mar 00.30 WIB
    expect(rangeError("2027-03-01", "2027-03-10")).toBeNull();
    expect(rangeError("", "2027-03-10")).toBe("Isi tanggal Dari dan Sampai.");
    expect(rangeError("2027-03-05", "2027-03-01")).toMatch(/Dari tidak boleh setelah/);
    expect(rangeError("2027-03-01", "2027-03-11")).toMatch(/melewati hari ini \(10 Mar 2027\)/);
    expect(rangeError("2024-12-31", "2025-01-05")).toMatch(/mulai 1 Jan 2025/);
    const to = "2027-03-10";
    expect(rangeError(addDaysIso(to, -(MAX_RANGE_DAYS - 1)), to)).toBeNull();
    expect(rangeError(addDaysIso(to, -MAX_RANGE_DAYS), to)).toMatch(/366 hari/);
  });

  it("server menegakkan 366 hari dengan 400 yang jelas; pembanding sama panjang", async () => {
    live("2027-03-10T03:00:00Z");
    const ok = resolvePeriod("2027-02-01", "2027-02-10");
    expect(ok.ok && ok.value.previous && ok.value.previous.to - ok.value.previous.from + 1).toBe(10);
    expect(parsePeriod({ from: addDaysIso("2027-03-10", -365), to: "2027-03-10" }).ok).toBe(true);
    const p = parsePeriod({ from: addDaysIso("2027-03-10", -366), to: "2027-03-10" });
    expect(p.ok).toBe(false);
    if (p.ok) return;
    expect(p.response.status).toBe(400);
    expect(await p.response.json()).toMatchObject({ error: { code: "RANGE_TOO_LONG", message: "Rentang periode paling panjang 366 hari." } });
  });

  it("label tanggal dan pembacaan URL", () => {
    vi.stubEnv("APP_MODE", "test");
    expect(periodLabel("2026-12-03", "2026-12-07")).toBe("3 – 7 Des 2026");
    expect(periodLabel("2026-12-28", "2027-01-03")).toBe("28 Des 2026 – 3 Jan 2027");
    expect(readPeriod(new URLSearchParams("from=2026-12-03&to=2026-12-07"))).toEqual({ from: "2026-12-03", to: "2026-12-07" });
  });
});
