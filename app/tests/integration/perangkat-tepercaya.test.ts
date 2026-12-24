// Perangkat tepercaya (migrasi 1230): melewati kode saat masuk, tidak pernah memenuhi MFA segar.
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { aturSandi, sandiSementara } from "../../scripts/aktivasi/jalankan";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { emergencyMfaReset } from "../../scripts/lib/mfa-reset";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { currentContext, requireFreshMfa, requirePermission } from "../../src/server/auth";
import { loginWithPassword, type LoginInput } from "../../src/server/auth-login";
import { confirmEnrollment, startEnrollment } from "../../src/server/auth-mfa";
import { hashPassword } from "../../src/server/db/password";
import { withDatabase } from "../../src/server/db/url";
import { createTrustedDevice, listTrustedDevices, revokeTrustedDevices } from "../../src/server/trusted-device";
import { codeAt, fakeSession, MFA_KEY, newPool, send, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const SANDI = "sandi-uji-perangkat-tepercaya";
const HARI = 24 * 3600_000;
let dbName: string;
let url: string;
let pool: Pool;
let n = 0;

beforeAll(async () => {
  dbName = `ng_it_perangkat_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  url = withDatabase(serverUrl, dbName);
  await migrate(url);
  await seedTestData(url, Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"])));
  useTestMode(url);
  pool = newPool(url);
}, 120_000);

afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

interface Pengguna {
  id: string;
  login: string;
  secret: string;
}

/** Pemilik baru per tes dengan authenticator terdaftar. */
async function pemilik(): Promise<Pengguna> {
  const login = `perangkat-${++n}@ngajigaes.test`;
  const id = (
    await pool.query<{ id: string }>("insert into users (login, display_name, initials, roles, mfa_required, password_hash) values ($1, 'Uji', 'UJ', '{owner}', true, $2) returning id", [login, await hashPassword(SANDI)])
  ).rows[0]!.id;
  await pool.query("insert into access_grants (user_id, store_id, scope, roles) select $1, id, 'store', '{owner}' from stores where code = 'store-demo'", [id]);
  const { secret } = await startEnrollment(pool, MFA_KEY, { id, login });
  // Konfirmasi dengan kode 90 detik lalu supaya kode sekarang belum terpakai.
  const lalu = Date.now() - 90_000;
  expect(await confirmEnrollment(pool, MFA_KEY, id, codeAt(secret, lalu), lalu)).not.toBeNull();
  return { id, login, secret };
}

const masuk = (p: Pengguna, extra: Partial<LoginInput> = {}) =>
  loginWithPassword(pool, { login: p.login, password: SANDI, ip: null, userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36", mfaKey: MFA_KEY, ...extra });

/** Perangkat yang dibuat di masa lalu (kode TOTP tidak bisa dipakai mundur). */
const dibuat = async (p: Pengguna, hariLalu: number) => (await createTrustedDevice(pool, { userId: p.id, userAgent: null, now: new Date(Date.now() - hariLalu * HARI) })).token;

/** Masuk dengan kode dan centang "ingat"; mengembalikan token cookie. */
async function ingat(p: Pengguna): Promise<string> {
  const r = await masuk(p, { code: codeAt(p.secret), remember: true });
  if (r.status !== "ok" || !r.deviceToken) throw new Error(`gagal mengingat perangkat: ${r.status}`);
  return r.deviceToken;
}

const aktif = async (userId: string) => (await pool.query<{ n: number }>("select count(*)::int as n from trusted_devices where user_id = $1 and revoked_at is null", [userId])).rows[0]!.n;

describe("membuat perangkat tepercaya", () => {
  it("token acak 32 byte; yang tersimpan hanya sha256; berlaku 30 hari; audit tanpa token", async () => {
    const p = await pemilik();
    const token = await ingat(p);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    const rows = (await pool.query("select * from trusted_devices where user_id = $1", [p.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(rows[0].label).toBe("Chrome · Linux");
    expect(rows[0].expires_at.getTime() - rows[0].created_at.getTime()).toBe(30 * HARI);
    const semua = JSON.stringify((await pool.query("select * from trusted_devices where user_id = $1", [p.id])).rows) + JSON.stringify((await pool.query("select * from audit_log where actor_id = $1", [p.id])).rows);
    expect(semua).not.toContain(token);
  });

  it("tanpa centang, atau kode salah: tidak ada perangkat", async () => {
    const p = await pemilik();
    const r = await masuk(p, { code: codeAt(p.secret) });
    expect(r).toMatchObject({ status: "ok", deviceToken: null });
    expect(await masuk(p, { code: "000000", remember: true })).toEqual({ status: "invalid" });
    expect(await aktif(p.id)).toBe(0);
  });
});

describe("login dengan perangkat tepercaya", () => {
  it("sandi benar tanpa kode diterima, dicatat, expires_at tidak diperpanjang", async () => {
    const p = await pemilik();
    const token = await dibuat(p, 10);
    const sebelum = (await pool.query("select expires_at from trusted_devices where user_id = $1", [p.id])).rows[0].expires_at;
    const r = await masuk(p, { deviceToken: token });
    expect(r).toMatchObject({ status: "ok", deviceToken: null });
    if (r.status !== "ok") return;
    const s = (await pool.query("select mfa_verified_at, trusted_device_id from auth_sessions where id = $1", [r.sessionId])).rows[0];
    expect(s.mfa_verified_at).toBeNull();
    expect(s.trusted_device_id).not.toBeNull();
    expect((await pool.query("select 1 from audit_log where entity_id = $1 and action = 'mfa.skipped_trusted_device'", [r.sessionId])).rowCount).toBe(1);
    const d = (await pool.query("select expires_at, last_used_at from trusted_devices where user_id = $1", [p.id])).rows[0];
    expect(d.expires_at).toEqual(sebelum);
    expect(d.last_used_at).not.toBeNull();
  });

  it("sandi salah tetap gagal dan tetap dihitung sampai terkunci, walau cookie perangkat sah", async () => {
    const p = await pemilik();
    const token = await ingat(p);
    for (let i = 0; i < 5; i++) expect(await masuk(p, { password: "salah-sekali-ini", deviceToken: token })).toEqual({ status: "invalid" });
    expect((await masuk(p, { deviceToken: token })).status).toBe("blocked");
  });

  it("cookie palsu, milik pengguna lain, kedaluwarsa atau dicabut: kode tetap diminta", async () => {
    const [p, q] = [await pemilik(), await pemilik()];
    const milikQ = await ingat(q);
    const lama = await dibuat(p, 31);
    expect((await masuk(p, { deviceToken: "x".repeat(43) })).status).toBe("mfa_required");
    expect((await masuk(p, { deviceToken: milikQ })).status).toBe("mfa_required");
    expect((await masuk(p, { deviceToken: lama })).status).toBe("mfa_required");
    expect(await revokeTrustedDevices(pool, q.id, null)).toBe(1);
    expect((await masuk(q, { deviceToken: milikQ })).status).toBe("mfa_required");
  });

  it("kode yang dikirim tetap diperiksa walau cookie sah", async () => {
    const p = await pemilik();
    const token = await ingat(p);
    expect(await masuk(p, { deviceToken: token, code: "000000" })).toEqual({ status: "invalid" });
  });
});

describe("MFA segar tidak dipenuhi perangkat tepercaya", () => {
  it("gerbang pemilik terbuka, aksi sensitif tetap meminta kode, sekalipun perangkat baru saja dibuat", async () => {
    const p = await pemilik();
    const token = await ingat(p);
    const r = await masuk(p, { deviceToken: token });
    if (r.status !== "ok") throw new Error(r.status);
    sess.current = fakeSession();
    sess.current.sid = r.sessionId;
    const ctx = (await currentContext())!;
    expect(ctx.mustVerifyMfa).toBe(false);
    expect(ctx.permissions).toContain("settings.write");
    expect((await requirePermission("overview.read")).ok).toBe(true);
    for (const perm of ["settings.write", "export.create"] as const) {
      const a = await requirePermission(perm, send("POST", "/x", {}));
      expect(a.ok, perm).toBe(false);
      if (!a.ok) expect((await a.response.json()).error.code).toBe("MFA_REQUIRED");
    }
    expect((await requireFreshMfa(ctx, 600)).ok).toBe(false);
  });
});

describe("pencabutan otomatis", () => {
  it.each([
    ["atur sandi lewat CLI", (p: Pengguna) => aturSandi(pool, p.login, "sandi-baru-dari-cli-123")],
    ["sandi sementara", (p: Pengguna) => sandiSementara(pool, p.login)],
    ["reset MFA darurat", (p: Pengguna) => emergencyMfaReset(pool, p.login)],
    ["penonaktifan pengguna", (p: Pengguna) => pool.query("update users set active = false where id = $1", [p.id])],
  ])("%s mencabut semua perangkat pengguna itu saja", async (_, aksi) => {
    const [p, q] = [await pemilik(), await pemilik()];
    await ingat(p);
    await ingat(q);
    await aksi(p);
    expect(await aktif(p.id)).toBe(0);
    expect(await aktif(q.id)).toBe(1);
  });

  it("ubahan lain pada baris pengguna tidak mencabut", async () => {
    const p = await pemilik();
    await ingat(p);
    await pool.query("update users set display_name = 'Lain', active = true, password_hash = password_hash where id = $1", [p.id]);
    expect(await aktif(p.id)).toBe(1);
  });
});

describe("rute", () => {
  const sesi = async (p: Pengguna, token?: string) => {
    const r = await masuk(p, token ? { deviceToken: token } : { code: codeAt(p.secret) });
    if (r.status !== "ok") throw new Error(r.status);
    sess.current = fakeSession();
    sess.current.sid = r.sessionId;
  };

  it("POST /session: kode + remember memasang cookie __Host-ng_device; login berikutnya dengan cookie itu tanpa kode", async () => {
    const p = await pemilik();
    const { POST } = await import("@/app/api/v1/session/route");
    sess.current = fakeSession();
    const res = await POST(send("POST", "/session", { login: p.login, password: SANDI, code: codeAt(p.secret), remember: true }));
    expect(res.status).toBe(200);
    const set = res.headers.get("set-cookie")!;
    expect(set).toMatch(/^__Host-ng_device=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    sess.current = fakeSession();
    const lagi = await POST(send("POST", "/session", { login: p.login, password: SANDI }, { cookie: set.split(";")[0]! }));
    expect(lagi.status).toBe(200);
    expect(lagi.headers.get("set-cookie")).toBeNull();
  });

  it("POST /auth/password mencabut semua perangkat", async () => {
    const p = await pemilik();
    const token = await ingat(p);
    await sesi(p, token);
    const { POST } = await import("@/app/api/v1/auth/password/route");
    // Kode langkah berikutnya: kode langkah ini sudah dipakai saat mengingat perangkat.
    const res = await POST(send("POST", "/auth/password", { current_password: SANDI, new_password: "sandi-baru-lewat-web-1", confirm_password: "sandi-baru-lewat-web-1", code: codeAt(p.secret, Date.now() + 30_000) }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await aktif(p.id)).toBe(0);
  });

  it("POST /auth/devices: tanpa kode, hanya milik sendiri", async () => {
    const [p, q] = [await pemilik(), await pemilik()];
    const token = await ingat(p);
    await ingat(q);
    const idQ = (await listTrustedDevices(pool, q.id, null))[0]!.id;
    const daftar = await listTrustedDevices(pool, p.id, token);
    expect(daftar).toMatchObject([{ label: "Chrome · Linux", current: true, last_used_at: null }]);
    await sesi(p, token);
    const { POST } = await import("@/app/api/v1/auth/devices/route");
    const asing = await POST(send("POST", "/auth/devices", { id: idQ }));
    expect(await asing.json()).toEqual({ ok: true, revoked: 0 });
    expect(await aktif(q.id)).toBe(1);
    for (const salah of [{}, { id: idQ, all: true }, { id: "bukan-uuid" }]) expect((await POST(send("POST", "/auth/devices", salah))).status).toBe(422);
    expect(await (await POST(send("POST", "/auth/devices", { id: daftar[0]!.id }))).json()).toEqual({ ok: true, revoked: 1 });
    expect(await aktif(p.id)).toBe(0);
    expect(await (await POST(send("POST", "/auth/devices", { all: true }))).json()).toEqual({ ok: true, revoked: 0 });
  });
});
