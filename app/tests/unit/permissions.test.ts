import { describe, expect, it } from "vitest";
import { can, isRole, permissionsOf, ROLES } from "@/domain/permissions";

describe("permissions", () => {
  it("pemilik punya semua izin", () => {
    expect(permissionsOf("owner")).toContain("demo.control");
    expect(can("owner", "targets.write")).toBe(true);
  });
  it("CS: identitas penuh, tanpa keuangan dan iklan", () => {
    expect(can("cs", "orders.contact.read")).toBe(true);
    expect(can("cs", "finance.read")).toBe(false);
    expect(can("cs", "ads.read")).toBe(false);
    expect(can("cs", "targets.write")).toBe(false);
  });
  it("marketing: kontak tersamarkan, tidak penuh", () => {
    expect(can("marketing", "orders.contact.masked")).toBe(true);
    expect(can("marketing", "orders.contact.read")).toBe(false);
    expect(can("marketing", "ads.read")).toBe(true);
  });
  it("keuangan: laporan ya, ubah target tidak", () => {
    expect(can("finance", "finance.read")).toBe(true);
    expect(can("finance", "targets.write")).toBe(false);
  });
  it("pengamat hanya agregat tanpa data mentah dan ekspor", () => {
    expect(can("viewer", "overview.read")).toBe(true);
    expect(can("viewer", "orders.read")).toBe(false);
    expect(can("viewer", "export.create")).toBe(false);
  });
  it("hanya pemilik mengontrol demo dan pengaturan", () => {
    for (const r of ROLES.filter((x) => x !== "owner")) {
      expect(can(r, "demo.control")).toBe(false);
      expect(can(r, "settings.read")).toBe(false);
    }
  });
  it("isRole", () => {
    expect(isRole("cs")).toBe(true);
    expect(isRole("admin")).toBe(false);
  });
});
