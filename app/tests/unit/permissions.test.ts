import { describe, expect, it } from "vitest";
import { can, effectivePermissions, exportPermissions, isRole, permissionsOf, ROLES } from "@/domain/permissions";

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

describe("peran ganda: gabungan izin dan larangan eksplisit (PRD 02)", () => {
  it("satu peran: hasil sama persis dengan sebelumnya", () => {
    for (const r of ROLES) expect(permissionsOf([r])).toEqual(permissionsOf(r));
  });
  it("gabungan marketing + keuangan memuat izin keduanya, tanpa ganda", () => {
    const p = permissionsOf(["marketing", "finance"]);
    for (const x of [...permissionsOf("marketing"), ...permissionsOf("finance")]) expect(p).toContain(x);
    expect(new Set(p).size).toBe(p.length);
    expect(p).not.toContain("targets.write");
    expect(p).not.toContain("broadcasts.write");
  });
  it("marketing tidak melihat identitas penuh kecuali peran lain mengizinkan", () => {
    expect(permissionsOf(["marketing", "viewer"])).not.toContain("orders.contact.read");
    expect(permissionsOf(["marketing", "cs"])).toContain("orders.contact.read");
  });
  it("CS tetap tidak bisa tandai lunas atau ekspor identitas penuh walau juga keuangan; pemilik dikecualikan", () => {
    const roles = ["cs", "finance"] as const;
    const p = permissionsOf(roles);
    expect(p).not.toContain("orders.mark_paid");
    expect(p).toContain("finance.write");
    expect(exportPermissions(roles, p)).not.toContain("orders.contact.read");
    expect(exportPermissions(roles, p)).toContain("orders.contact.masked");
    const boss = permissionsOf(["owner", "cs"]);
    expect(boss).toContain("orders.mark_paid");
    expect(exportPermissions(["owner", "cs"], boss)).toContain("orders.contact.read");
  });
  it("cakupan terbatas tetap memotong izin selebar toko pada gabungan peran", () => {
    const p = effectivePermissions(["marketing", "finance"], true);
    for (const x of ["ads.read", "finance.read", "ads.reconcile.review"] as const) expect(p).not.toContain(x);
  });
});
