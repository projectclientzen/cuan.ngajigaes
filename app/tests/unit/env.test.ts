import { describe, expect, it } from "vitest";
import { loadEnv } from "@/server/env";

const SECRET = "x".repeat(32);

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
  });
  it("live lengkap menghormati flag", () => {
    const e = loadEnv({ APP_MODE: "live", SESSION_SECRET: SECRET, DATABASE_URL: "postgres://x", CONNECTORS_ENABLED: "true" });
    expect(e.simulation).toBe(false);
    expect(e.connectorsEnabled).toBe(true);
    expect(e.woowaSendEnabled).toBe(false);
  });
  it("menolak mode tidak dikenal dan secret pendek", () => {
    expect(() => loadEnv({ APP_MODE: "prod" })).toThrow();
    expect(() => loadEnv({ SESSION_SECRET: "pendek" })).toThrow(/32/);
  });
  it("production wajib APP_MODE eksplisit", () => {
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrow(/APP_MODE/);
  });
});
