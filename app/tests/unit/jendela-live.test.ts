import { afterEach, describe, expect, it, vi } from "vitest";
import { isEvalRange } from "@/domain/ads";
import { clampToData, dateToDay, defaultPeriod, resolvePeriod } from "@/domain/metrics";

describe("jendela data dan periode bawaan", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("demo/test tetap 16 Nov–15 Des 2026, bawaan 1–15 Des", () => {
    vi.stubEnv("APP_MODE", "test");
    expect(defaultPeriod()).toEqual({ from: "2026-12-01", to: "2026-12-15" });
    expect(resolvePeriod("2026-12-01", "2026-12-16").ok).toBe(false);
  });

  it("live: bulan berjalan sampai hari ini (WIB); masa depan ditolak, bulan lalu boleh", () => {
    vi.stubEnv("APP_MODE", "live");
    vi.useFakeTimers({ now: new Date("2027-02-09T18:00:00Z") }); // 10 Feb 01.00 WIB
    expect(defaultPeriod()).toEqual({ from: "2027-02-01", to: "2027-02-10" });
    expect(resolvePeriod("2027-01-01", "2027-02-10").ok).toBe(true);
    expect(resolvePeriod("2027-02-01", "2027-02-11").ok).toBe(false);
    // Sebelum indeks hari 0 (16 Nov 2026) tidak dipotong.
    expect(clampToData({ from: dateToDay("2026-11-01"), to: dateToDay("2026-11-02") })).not.toBeNull();
  });

  it("evaluasi iklan: fixture hanya 1–15 Des; live rentang yang berakhir minimal 8 hari lalu", () => {
    const r = (from: string, to: string) => ({ from: dateToDay(from), to: dateToDay(to) });
    vi.stubEnv("APP_MODE", "test");
    expect(isEvalRange(r("2026-12-01", "2026-12-15"))).toBe(true);
    expect(isEvalRange(r("2026-12-02", "2026-12-15"))).toBe(false);
    vi.stubEnv("APP_MODE", "live");
    vi.useFakeTimers({ now: new Date("2027-02-09T18:00:00Z") }); // 10 Feb WIB
    expect(isEvalRange(r("2027-01-27", "2027-02-02"))).toBe(true);
    expect(isEvalRange(r("2027-01-28", "2027-02-03"))).toBe(false);
  });
});
