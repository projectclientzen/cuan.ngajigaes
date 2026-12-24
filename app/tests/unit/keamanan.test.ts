// KEAMANAN M2: header, CSP, CSRF lintas asal, atribut cookie sesi live, rahasia lemah dan akun simulasi di live.
import { unstable_doesMiddlewareMatch } from "next/dist/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config } from "@/proxy";
import { RESERVED_LOGIN_RE } from "@/server/auth-login";
import { loadEnv, weakSecretReason } from "@/server/env";
import { API_CSP, baseSecurityHeaders, buildCsp, crossOriginReason, hstsEnabled, makeNonce, PERMISSIONS_POLICY } from "@/server/security-headers";
import { sessionOptions } from "@/server/session";
import { LIVE_IDENTITY_KEY, LIVE_MFA_KEY, LIVE_SESSION_SECRET } from "../kunci-uji-live";

describe("CSP halaman", () => {
  const csp = buildCsp({ nonce: "NONCE123" });
  const dir = (name: string) => csp.split("; ").find((d) => d.startsWith(name + " "))!;

  it("skrip hanya dari self dan nonce; tanpa unsafe-inline dan unsafe-eval di produksi", () => {
    expect(dir("script-src")).toBe("script-src 'self' 'nonce-NONCE123' 'strict-dynamic'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-(inline|eval)/);
  });
  it("dev menambah unsafe-eval untuk React refresh, produksi tidak", () => {
    expect(buildCsp({ nonce: "n", dev: true })).toMatch(/script-src[^;]*'unsafe-eval'/);
  });
  it("tidak bisa dibingkai, tanpa objek, base dan form hanya self, font same-origin", () => {
    expect(dir("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(dir("object-src")).toBe("object-src 'none'");
    expect(dir("base-uri")).toBe("base-uri 'self'");
    expect(dir("form-action")).toBe("form-action 'self'");
    expect(dir("font-src")).toBe("font-src 'self'");
    expect(dir("connect-src")).toBe("connect-src 'self'");
    // Satu-satunya asal luar: CDN gambar produk Scalev, host persis, hanya di img-src.
    expect(dir("img-src")).toBe("img-src 'self' data: blob: https://cdn.scalev.id https://cdn.scalev.com");
    expect(csp.split("; ").filter((d) => /https?:\/\//.test(d))).toEqual([dir("img-src")]);
    expect(csp).not.toContain("*");
  });
  it("upgrade-insecure-requests hanya bila diminta (di belakang TLS)", () => {
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(buildCsp({ nonce: "n", upgradeInsecure: true })).toContain("upgrade-insecure-requests");
  });
  it("nonce berbeda tiap permintaan dan cukup panjang", () => {
    const a = makeNonce();
    const b = makeNonce();
    expect(a).not.toBe(b);
    expect(atob(a).length).toBe(16);
  });
  it("CSP API menutup semuanya", () => {
    expect(API_CSP).toContain("default-src 'none'");
    expect(API_CSP).toContain("frame-ancestors 'none'");
  });
});

describe("header dasar", () => {
  const h = Object.fromEntries(baseSecurityHeaders().map((x) => [x.key, x.value]));
  it("anti-bingkai, nosniff, referrer, permissions-policy", () => {
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Permissions-Policy"]).toBe(PERMISSIONS_POLICY);
    for (const f of ["camera", "microphone", "geolocation", "payment"]) expect(PERMISSIONS_POLICY).toContain(`${f}=()`);
    expect(h["Cross-Origin-Opener-Policy"]).toBe("same-origin");
  });
  it("HSTS hanya bila diminta; menyala otomatis hanya di APP_MODE=live", () => {
    expect(h["Strict-Transport-Security"]).toBeUndefined();
    expect(baseSecurityHeaders({ hsts: true }).find((x) => x.key === "Strict-Transport-Security")?.value).toMatch(/^max-age=\d{8,}/);
    expect(hstsEnabled({ APP_MODE: "live" })).toBe(true);
    for (const m of ["demo", "test", undefined]) expect(hstsEnabled({ APP_MODE: m })).toBe(false);
  });
});

describe("CSRF lintas asal pada rute API", () => {
  const base = { method: "POST", pathname: "/api/v1/targets", origin: null, host: "app.example.id", forwardedHost: null, secFetchSite: null };
  it("GET/HEAD/OPTIONS tidak diperiksa", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) expect(crossOriginReason({ ...base, method, origin: "https://jahat.example" })).toBeNull();
  });
  it("Origin sama dengan Host lolos; beda host, beda subdomain dan Origin rusak ditolak", () => {
    expect(crossOriginReason({ ...base, origin: "https://app.example.id" })).toBeNull();
    expect(crossOriginReason({ ...base, origin: "https://jahat.example" })).not.toBeNull();
    expect(crossOriginReason({ ...base, origin: "https://app.example.id.jahat.example" })).not.toBeNull();
    expect(crossOriginReason({ ...base, origin: "https://sub.app.example.id" })).not.toBeNull();
    expect(crossOriginReason({ ...base, origin: "bukan-url" })).not.toBeNull();
    expect(crossOriginReason({ ...base, origin: "null" })).not.toBeNull();
  });
  it("di belakang proksi: X-Forwarded-Host pertama boleh menjadi pembanding", () => {
    const behind = { ...base, host: "127.0.0.1:3100", forwardedHost: "app.example.id, proksi.dalam" };
    expect(crossOriginReason({ ...behind, origin: "https://app.example.id" })).toBeNull();
    expect(crossOriginReason({ ...behind, origin: "https://jahat.example" })).not.toBeNull();
  });
  it("tanpa Origin: Sec-Fetch-Site cross-site/same-site ditolak, same-origin/none dan klien non-browser lolos", () => {
    expect(crossOriginReason({ ...base, secFetchSite: "cross-site" })).not.toBeNull();
    expect(crossOriginReason({ ...base, secFetchSite: "same-site" })).not.toBeNull();
    expect(crossOriginReason({ ...base, secFetchSite: "same-origin" })).toBeNull();
    expect(crossOriginReason({ ...base, secFetchSite: "none" })).toBeNull();
    expect(crossOriginReason(base)).toBeNull();
  });
  it("semua metode ubah-keadaan diperiksa; webhook server-ke-server dan halaman dikecualikan", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(crossOriginReason({ ...base, method, origin: "https://jahat.example" })).not.toBeNull();
    expect(crossOriginReason({ ...base, pathname: "/api/webhooks/scalev/abc", origin: "https://jahat.example" })).toBeNull();
    expect(crossOriginReason({ ...base, pathname: "/ringkasan", origin: "https://jahat.example" })).toBeNull();
  });
});

describe("cookie sesi", () => {
  it("live: Secure, HttpOnly, SameSite=Lax, path /, tanpa Domain, nama __Host- walau NODE_ENV bukan production", () => {
    const o = sessionOptions({ mode: "live", sessionSecret: LIVE_SESSION_SECRET }, "development");
    expect(o.cookieName).toBe("__Host-ng_session");
    expect(o.cookieOptions).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    expect(o.cookieOptions).not.toHaveProperty("domain");
    expect(o.ttl).toBeLessThanOrEqual(60 * 60 * 12);
  });
  it("demo/test: tetap HttpOnly dan Lax; Secure mengikuti NODE_ENV agar jalan di http lokal", () => {
    expect(sessionOptions({ mode: "demo", sessionSecret: "s" }, "development").cookieOptions).toMatchObject({ httpOnly: true, sameSite: "lax", secure: false });
    expect(sessionOptions({ mode: "test", sessionSecret: "s" }, "production").cookieOptions).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true });
    expect(sessionOptions({ mode: "demo", sessionSecret: "s" }, "development").cookieName).toBe("ng_session");
  });
});

describe("rahasia mode live", () => {
  const live = { APP_MODE: "live", DATABASE_URL: "postgres://x", SESSION_SECRET: LIVE_SESSION_SECRET, MFA_ENCRYPTION_KEY: LIVE_MFA_KEY, IDENTITY_KEY: LIVE_IDENTITY_KEY };
  it("menerima rahasia acak", () => {
    expect(loadEnv(live).mode).toBe("live");
    expect(weakSecretReason(LIVE_SESSION_SECRET)).toBeNull();
  });
  it("menolak SESSION_SECRET lemah di live: diulang, entropi rendah, pola, kata contoh", () => {
    for (const weak of ["x".repeat(40), "abababababababababababababababab", "1234567890123456789012345678901234567890", "ganti-dengan-rahasia-acak-yang-panjang-sekali", "e2e-only-secret-not-for-use-0123456789abcdef", "Password1234Password1234Password1234"]) {
      expect(() => loadEnv({ ...live, SESSION_SECRET: weak }), weak).toThrow(/SESSION_SECRET terlalu lemah/);
    }
  });
  it("secret pendek tetap ditolak di semua mode; secret lemah tetap boleh di demo/test (data sintetis)", () => {
    expect(() => loadEnv({ ...live, SESSION_SECRET: "pendek" })).toThrow(/32/);
    expect(loadEnv({ APP_MODE: "test", SESSION_SECRET: "x".repeat(40) }).mode).toBe("test");
    expect(loadEnv({ SESSION_SECRET: "e2e-only-secret-not-for-use-0123456789abcdef" }).mode).toBe("demo");
  });
  it("menolak MFA_ENCRYPTION_KEY dengan byte teratur di live", () => {
    for (const bytes of [Buffer.alloc(32, 7), Buffer.from(Array.from({ length: 32 }, (_, i) => i % 4))]) {
      expect(() => loadEnv({ ...live, MFA_ENCRYPTION_KEY: bytes.toString("base64") })).toThrow(/MFA_ENCRYPTION_KEY terlalu lemah/);
    }
  });
});

describe("akun simulasi di live", () => {
  it("domain cadangan (.test, .example, .invalid, .localhost) dikenali sebagai akun simulasi", () => {
    for (const l of ["owner@ngajigaes.test", "a@b.example", "x@y.invalid", "demo-owner.test", "u@host.localhost"]) expect(RESERVED_LOGIN_RE.test(l), l).toBe(true);
    for (const l of ["zen@ngajigaes.id", "cs@labbaika.co.id", "testing@gmail.com", "latest@ngajigaes.id"]) expect(RESERVED_LOGIN_RE.test(l), l).toBe(false);
  });
});

describe("cakupan proxy (CSRF dan CSP)", () => {
  const kena = (url: string) => unstable_doesMiddlewareMatch({ config, url });

  it("semua jalur API, juga yang memuat titik di segmen dinamis", () => {
    for (const url of ["/api/v1/tasks", "/api/v1/tasks/a.b", "/api/v1/pipelines/x/monitor.json", "/api/v1/products/x.css"]) expect(kena(url), url).toBe(true);
  });
  it("halaman dengan titik di segmen dinamis tetap mendapat CSP", () => {
    for (const url of ["/kontak/a.b", "/pipeline/x.y/editor", "/order/NG1.5"]) expect(kena(url), url).toBe(true);
  });
  it("aset statis dilewati", () => {
    for (const url of ["/_next/static/chunk.js", "/fonts/dm.woff2", "/favicon.ico"]) expect(kena(url), url).toBe(false);
  });
});
