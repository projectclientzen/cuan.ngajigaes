import { describe, expect, it } from "vitest";
import { fmtDate, fmtDateTime, mult, num, parseMoney, pct, rp, rpShort } from "@/domain/format";

describe("format", () => {
  it("rupiah", () => {
    expect(rp(52007000)).toBe("Rp52.007.000");
    expect(rp(0)).toBe("Rp0");
    expect(rp(-1500)).toBe("−Rp1.500");
  });
  it("angka, persen, kali", () => {
    expect(num(523)).toBe("523");
    expect(pct(65)).toBe("65,0%");
    expect(pct(46.667, 2)).toBe("46,67%");
    expect(mult(3.43)).toBe("3,43×");
    expect(mult(2)).toBe("2,00×");
  });
  it("rupiah ringkas", () => {
    expect(rpShort(3200000)).toBe("Rp3,2 jt");
    expect(rpShort(950000)).toBe("Rp950.000");
  });
  it("parse uang API", () => {
    expect(parseMoney("52007000")).toBe(52007000);
    expect(parseMoney(null)).toBeNull();
    expect(parseMoney("12.5")).toBeNull();
  });
  it("tanggal WIB", () => {
    expect(fmtDate("2026-12-15T23:59:00+07:00")).toBe("15 Des 2026");
    expect(fmtDateTime("2026-12-15T09:30:00+07:00")).toBe("15 Des 2026 · 09.30 WIB");
    // 17.30 UTC tanggal 15 sudah 00.30 WIB tanggal 16.
    expect(fmtDateTime("2026-12-15T17:30:00Z")).toBe("16 Des 2026 · 00.30 WIB");
  });
});
