import { describe, expect, it } from "vitest";
import { monthLabel } from "@/features/target/TargetDialog";
import { currentMonth } from "@/server/month";

describe("bulan bisnis memakai WIB", () => {
  it.each([
    ["2026-12-31T17:00:00Z", "2027-01", "Januari"], // 1 Jan 00.00 WIB
    ["2026-12-31T23:59:59Z", "2027-01", "Januari"], // 1 Jan 06.59 WIB
    ["2027-01-01T00:00:00Z", "2027-01", "Januari"], // 1 Jan 07.00 WIB
    ["2026-12-31T16:59:59Z", "2026-12", "Desember"], // 31 Des 23.59 WIB
  ])("%s → %s", (utc, id, nama) => {
    expect(currentMonth(new Date(utc)).id).toBe(id);
    expect(monthLabel(currentMonth(new Date(utc)).id)).toBe(nama);
  });
});
