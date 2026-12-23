// Gerbang sebelum konektor live: kunci penyedia hanya boleh keluar ke host penyedia, dengan referensi rahasia
// milik penyedia itu, dan koneksi yang dimatikan tidak dipanggil. Tanpa jaringan.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMetaClientForConnection } from "@/server/meta/http-client";
import { FakeMetaSource } from "@/server/meta/source";
import { createReadClientForConnection, HttpScalevReadClient } from "@/server/scalev/read-client";

const LIVE = { mode: "live" as const, connectorsEnabled: true };
const scalev = (over: object = {}) => ({ id: "c", mode: "live" as const, secret_ref: "env:SCALEV_API_KEY", capabilities: {}, ...over });
const meta = (secret_ref: string) => ({ id: "c", mode: "live" as const, secret_ref, capabilities: { graph_version: "v21.0" } });

afterEach(() => vi.unstubAllEnvs());

describe("Scalev: kunci API tidak bisa dibelokkan", () => {
  it("basis URL dari database atau env ke host lain ditolak sebelum ada permintaan", () => {
    vi.stubEnv("SCALEV_API_KEY", "kunci-uji");
    for (const api_base of [
      "https://penyerang.example/v3",
      "https://api.scalev.com.penyerang.example/v3",
      "https://api.scalev.com@penyerang.example/v3",
      "https://api.scalev.com:8443/v3",
      "http://api.scalev.com/v3",
    ]) {
      expect(() => createReadClientForConnection(scalev({ capabilities: { api_base } }), LIVE), api_base).toThrow(/api\.scalev\.com|https/);
    }
    vi.stubEnv("SCALEV_API_BASE_URL", "https://penyerang.example/v3");
    expect(() => createReadClientForConnection(scalev(), LIVE)).toThrow(/api\.scalev\.com/);
    expect(() => new HttpScalevReadClient({ baseUrl: "https://penyerang.example/v3", apiKey: "k", enabled: true })).toThrow(/api\.scalev\.com/);
  });

  it("referensi rahasia milik bagian lain server tidak bisa dipakai sebagai kunci API", () => {
    vi.stubEnv("SESSION_SECRET", "rahasia-sesi-yang-tidak-boleh-keluar");
    for (const secret_ref of ["env:SESSION_SECRET", "env:DATABASE_URL", "env:META_ACCESS_TOKEN", "local:berkas", null]) {
      expect(() => createReadClientForConnection(scalev({ secret_ref }), LIVE), String(secret_ref)).toThrow(/env:SCALEV_/);
    }
    vi.stubEnv("SCALEV_API_KEY", "kunci-uji");
    expect(createReadClientForConnection(scalev(), LIVE)).toBeInstanceOf(HttpScalevReadClient);
  });

  it("koneksi yang dimatikan di Pengaturan tidak dipanggil, juga oleh pekerjaan yang sudah antre", () => {
    vi.stubEnv("SCALEV_API_KEY", "kunci-uji");
    expect(() => createReadClientForConnection(scalev({ enabled: false }), LIVE)).toThrow(/dimatikan/);
  });
});

describe("Meta: token tidak bisa dibelokkan", () => {
  it("hanya referensi env:META_* yang dibaca", () => {
    vi.stubEnv("SESSION_SECRET", "rahasia-sesi-yang-tidak-boleh-keluar");
    vi.stubEnv("META_ACCESS_TOKEN", "token-uji");
    const sim = () => new FakeMetaSource();
    for (const ref of ["env:SESSION_SECRET", "env:SCALEV_API_KEY", "local:berkas"]) {
      expect(() => createMetaClientForConnection(meta(ref), LIVE, sim), ref).toThrow(/env:META_/);
    }
    expect(() => createMetaClientForConnection(meta("env:META_ACCESS_TOKEN"), LIVE, sim)).not.toThrow();
  });
});
