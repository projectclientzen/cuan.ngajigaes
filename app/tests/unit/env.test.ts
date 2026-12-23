import { describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { loadEnv } from "@/server/env";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";

const SECRET = LIVE_SESSION_SECRET;
const MFA_KEY = LIVE_MFA_KEY;

describe("loadEnv", () => {
  it("default demo tanpa secret memakai secret acak per proses", () => {
    const e = loadEnv({});
    expect(e.mode).toBe("demo");
    expect(e.simulation).toBe(true);
    expect(e.sessionSecret.length).toBeGreaterThanOrEqual(32);
  });
  it("demo/test mematikan konektor dan pengiriman walau flag true", () => {
    for (const mode of ["demo", "test"]) {
      const e = loadEnv({ APP_MODE: mode, WOOWA_SEND_ENABLED: "true", CONNECTORS_ENABLED: "true" });
      expect(e.woowaSendEnabled).toBe(false);
      expect(e.connectorsEnabled).toBe(false);
    }
  });
  it("live tanpa konfigurasi wajib melempar error", () => {
    expect(() => loadEnv({ APP_MODE: "live" })).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv({ APP_MODE: "live", SESSION_SECRET: SECRET })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ APP_MODE: "live", SESSION_SECRET: SECRET, DATABASE_URL: "postgres://x" })).toThrow(/MFA_ENCRYPTION_KEY/);
  });
  it("live lengkap menghormati flag", () => {
    const e = loadEnv({ APP_MODE: "live", SESSION_SECRET: SECRET, DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY, CONNECTORS_ENABLED: "true" });
    expect(e.simulation).toBe(false);
    expect(e.connectorsEnabled).toBe(true);
    expect(e.woowaSendEnabled).toBe(false);
  });
  it("live menolak IDENTITY_KEY kosong, pendek atau dari contoh, dan kata sandi DB contoh", () => {
    const live = { APP_MODE: "live", SESSION_SECRET: SECRET, DATABASE_URL: "postgres://x", MFA_ENCRYPTION_KEY: MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY };
    expect(() => loadEnv(live)).not.toThrow();
    for (const IDENTITY_KEY of [undefined, "", "pendek", "GANTI_minimal_32_karakter_xxxxxxxx"]) {
      expect(() => loadEnv({ ...live, IDENTITY_KEY })).toThrow(/IDENTITY_KEY/);
    }
    expect(() => loadEnv({ ...live, DATABASE_URL: "postgres://u:GANTI_hex_acak_32_byte@db:5432/x" })).toThrow(/DATABASE_URL/);
  });
  it("menolak mode tidak dikenal dan secret pendek", () => {
    expect(() => loadEnv({ APP_MODE: "prod" })).toThrow();
    expect(() => loadEnv({ SESSION_SECRET: "pendek" })).toThrow(/32/);
  });
  it("kunci MFA: demo menurunkan dari secret, nilai eksplisit harus 32 byte base64", () => {
    const a = loadEnv({ SESSION_SECRET: SECRET });
    expect(a.mfaKey.length).toBe(32);
    expect(loadEnv({ SESSION_SECRET: SECRET }).mfaKey.equals(a.mfaKey)).toBe(true);
    expect(loadEnv({ SESSION_SECRET: SECRET, MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") }).mfaKey.equals(Buffer.alloc(32, 7))).toBe(true);
    expect(() => loadEnv({ MFA_ENCRYPTION_KEY: "pendek" })).toThrow(/32 byte/);
    expect(() => loadEnv({ MFA_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString("base64") })).toThrow(/32 byte/);
  });
  it("production wajib APP_MODE eksplisit", () => {
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrow(/APP_MODE/);
  });

  it("RECONCILE_POSTPURCHASE_MAX_AGE_HOURS: bawaan 24, bisa diatur, nilai tidak valid ditolak", () => {
    expect(loadEnv({}).reconcilePostpurchaseMaxAgeHours).toBe(24);
    expect(loadEnv({ RECONCILE_POSTPURCHASE_MAX_AGE_HOURS: "" }).reconcilePostpurchaseMaxAgeHours).toBe(24);
    expect(loadEnv({ RECONCILE_POSTPURCHASE_MAX_AGE_HOURS: "6" }).reconcilePostpurchaseMaxAgeHours).toBe(6);
    for (const bad of ["0", "-1", "abc", "721"]) {
      expect(() => loadEnv({ RECONCILE_POSTPURCHASE_MAX_AGE_HOURS: bad })).toThrow(/RECONCILE_POSTPURCHASE_MAX_AGE_HOURS/);
    }
  });
});

describe("instrumentation", () => {
  it("env live tidak sah mematikan proses web", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("APP_MODE", "live");
    vi.stubEnv("SESSION_SECRET", "");
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(register()).rejects.toThrow("exit 1");
    } finally {
      exit.mockRestore();
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
