import { describe, expect, it } from "vitest";
import { assertSafeDatabaseUrl, databaseName, redactUrl, withDatabase } from "@/server/db/url";
import { hashPassword, verifyPassword } from "@/server/db/password";

describe("assertSafeDatabaseUrl", () => {
  it("menolak PostgreSQL lokal di port 5432 (milik pengguna) di luar live", () => {
    expect(() => assertSafeDatabaseUrl("postgres://u@127.0.0.1:5432/x", {})).toThrow(/5432/);
    expect(() => assertSafeDatabaseUrl("postgres://u@localhost/x", {})).toThrow(/5432/);
    expect(() => assertSafeDatabaseUrl("postgres://u@[::1]:5432/x", {})).toThrow(/5432/);
  });
  it("mengizinkan cluster uji, host lain dan override eksplisit", () => {
    expect(() => assertSafeDatabaseUrl("postgres://u@127.0.0.1:54329/x", {})).not.toThrow();
    expect(() => assertSafeDatabaseUrl("postgres://u@db.ci.internal:5432/x", {})).not.toThrow();
    expect(() => assertSafeDatabaseUrl("postgres://u@127.0.0.1:5432/x", { NG_ALLOW_LOCAL_5432: "1" })).not.toThrow();
    expect(() => assertSafeDatabaseUrl("postgres://u@127.0.0.1:5432/x", { APP_MODE: "live" })).not.toThrow();
  });
  it("menolak skema selain postgres", () => {
    expect(() => assertSafeDatabaseUrl("mysql://u@127.0.0.1:3306/x", {})).toThrow(/postgres/);
  });
  it("redact dan ganti nama database", () => {
    expect(redactUrl("postgres://u:rahasia@h:1/db")).not.toContain("rahasia");
    expect(withDatabase("postgres://u:p@h:1/a", "b")).toBe("postgres://u:p@h:1/b");
    expect(databaseName("postgres://u:p@h:1/ngajigaes_test")).toBe("ngajigaes_test");
  });
});

describe("hashPassword", () => {
  it("verifikasi benar dan salah; hash berbeda untuk sandi yang sama (salt)", async () => {
    const a = await hashPassword("sandi-uji-12345");
    const b = await hashPassword("sandi-uji-12345");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("sandi-uji-12345", a)).toBe(true);
    expect(await verifyPassword("salah", a)).toBe(false);
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "bukan-hash")).toBe(false);
  });
  it("menolak sandi terlalu pendek", async () => {
    await expect(hashPassword("pendek")).rejects.toThrow();
  });
});
