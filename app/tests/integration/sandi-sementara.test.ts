/// <reference types="vite/client" />
// Sandi sementara sekali pakai (aktivasi:atur-sandi --sementara) dan ganti sandi, di PostgreSQL.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { aturSandi, sandiAcak, sandiSementara } from "../../scripts/aktivasi/jalankan";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { loginWithPassword } from "../../src/server/auth-login";
import { confirmEnrollment, startEnrollment } from "../../src/server/auth-mfa";
import { ACCOUNT_POLICY } from "../../src/server/auth-ratelimit";
import { resolveSession } from "../../src/server/auth-session";
import { hashPassword } from "../../src/server/db/password";
import { withDatabase } from "../../src/server/db/url";
import { lolosMfa, codeAt, fakeSession, get, MFA_KEY, newPool, send, useTestMode, type FakeSession } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const MODULES = import.meta.glob<Record<string, (r: Request) => Promise<Response>>>("../../src/app/api/v1/**/route.ts");
const serverUrl = inject("serverUrl");
let dbName: string;
let url: string;
let pool: Pool;
let n = 0;

beforeAll(async () => {
  dbName = `ng_it_sandi_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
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

/** Pengguna baru per tes: bucket percobaan dan sesi tidak saling mengganggu. */
async function pengguna(opts: { mfa?: boolean } = {}): Promise<{ id: string; login: string; secret: string }> {
  const login = `sementara-${++n}@ngajigaes.test`;
  const id = (
    await pool.query<{ id: string }>(
      "insert into users (login, display_name, initials, roles, password_hash, mfa_required) values ($1, 'Uji', 'UJ', '{owner}', $2, true) returning id",
      [login, await hashPassword("sandi-lama-uji-123")],
    )
  ).rows[0]!.id;
  await pool.query("insert into access_grants (user_id, store_id, scope, roles) select $1, id, 'store', '{owner}' from stores where code = 'store-demo'", [id]);
  let secret = "";
  if (opts.mfa) {
    secret = (await startEnrollment(pool, MFA_KEY, { id, login })).secret;
    // Langkah waktu sebelumnya, supaya kode "sekarang" dan "berikutnya" masih bisa dipakai tes.
    expect(await confirmEnrollment(pool, MFA_KEY, id, codeAt(secret, Date.now() - 30_000), Date.now())).not.toBeNull();
  }
  return { id, login, secret };
}

const masuk = (login: string, password: string, extra: Partial<Parameters<typeof loginWithPassword>[1]> = {}) =>
  loginWithPassword(pool, { login, password, ip: null, userAgent: "vitest", mfaKey: MFA_KEY, ...extra });
const audit = async (): Promise<string> => JSON.stringify((await pool.query("select * from audit_log")).rows);
const baris = async (id: string) => (await pool.query("select * from users where id = $1", [id])).rows[0];

async function http(path: string, req: Request): Promise<{ res: Response; body: { ok?: boolean; error?: { code: string }; [k: string]: unknown } }> {
  const mod = await MODULES[`../../src/app/api/v1/${path}/route.ts`]!();
  const res = await mod[req.method]!(req);
  return { res, body: (await res.clone().json()) as never };
}
/** Sesi HTTP baru yang sudah masuk lewat POST /api/v1/session. */
async function sesiHttp(login: string, password: string, code?: string): Promise<FakeSession> {
  sess.current = fakeSession();
  const r = await http("session", send("POST", "/session", { login, password, code }));
  expect(r.res.status, JSON.stringify(r.body)).toBe(200);
  return sess.current as FakeSession;
}
const ganti = (current: string, next: string, extra: Record<string, unknown> = {}) =>
  http("auth/password", send("POST", "/auth/password", { current_password: current, new_password: next, confirm_password: next, ...extra }));

const run = promisify(execFile);
const cli = (args: string[], env: Record<string, string>) =>
  run("npx", ["tsx", "scripts/aktivasi/cli.ts", "atur-sandi", ...args], { env: { ...process.env, ...env } });

describe("CLI atur-sandi --sementara", () => {
  it("tanpa TTY: sandi tercetak sekali, hanya hash tersimpan, sesi dicabut, audit tanpa sandi", async () => {
    const u = await pengguna();
    const lama = await masuk(u.login, "sandi-lama-uji-123");
    if (lama.status !== "ok") throw new Error(lama.status);

    const { stdout, stderr } = await cli(["--login", u.login, "--sementara"], { APP_MODE: "test", DATABASE_URL: url });
    const temp = stdout.match(/[a-z2-9]{5}(?:-[a-z2-9]{5}){3}/g);
    expect(temp).toHaveLength(1);
    expect(stderr).not.toContain(temp![0]);

    const b = await baris(u.id);
    expect(b.password_must_change).toBe(true);
    expect(JSON.stringify(b)).not.toContain(temp![0]);
    const jam = (b.temp_password_expires_at.getTime() - Date.now()) / 3600_000;
    expect(jam).toBeGreaterThan(23.9);
    expect(jam).toBeLessThanOrEqual(24);
    expect(await resolveSession(pool, lama.sessionId)).toBeNull();
    const a = await audit();
    expect(a).toContain("auth.temp_password_issued");
    expect(a).not.toContain(temp![0]);
    expect((await masuk(u.login, "sandi-lama-uji-123")).status).toBe("invalid");
    expect(await masuk(u.login, temp![0]!)).toMatchObject({ status: "ok", passwordChangeRequired: true });
  });

  it("ditolak di APP_MODE=demo, dan mode lama tetap menuntut terminal", async () => {
    const u = await pengguna();
    const sebelum = (await baris(u.id)).password_hash;
    await expect(cli(["--login", u.login, "--sementara"], { APP_MODE: "demo", DATABASE_URL: url })).rejects.toMatchObject({ stderr: expect.stringContaining("APP_MODE=demo") });
    await expect(cli(["--login", u.login], { APP_MODE: "test", DATABASE_URL: url })).rejects.toMatchObject({ stderr: expect.stringContaining("terminal server") });
    expect((await baris(u.id)).password_hash).toBe(sebelum);
  });

  it("sandi acak: 20 karakter dalam 4 kelompok, tanpa huruf yang mirip, tidak berulang", () => {
    const s = Array.from({ length: 50 }, sandiAcak);
    for (const x of s) expect(x).toMatch(/^[a-hjkmnp-z2-9]{5}(-[a-hjkmnp-z2-9]{5}){3}$/);
    expect(new Set(s).size).toBe(50);
  });
});

describe("masuk dengan sandi sementara", () => {
  it("sekali pakai, juga bila dua permintaan datang bersamaan; akun ber-MFA tetap diminta kode", async () => {
    const u = await pengguna();
    const { sandi } = await sandiSementara(pool, u.login);
    const rs = await Promise.all([masuk(u.login, sandi), masuk(u.login, sandi)]);
    expect(rs.map((r) => r.status).sort()).toEqual(["ok", "temp_dead"]);
    expect(await masuk(u.login, sandi)).toEqual({ status: "temp_dead", used: true });
    expect((await pool.query("select 1 from auth_sessions where user_id = $1", [u.id])).rowCount).toBe(1);

    const m = await pengguna({ mfa: true });
    const t = (await sandiSementara(pool, m.login)).sandi;
    expect((await masuk(m.login, t)).status).toBe("mfa_required");
    // Belum mendapat sesi, jadi belum terpakai.
    expect((await masuk(m.login, t, { code: codeAt(m.secret) })).status).toBe("ok");
  });

  it("lewat 24 jam: login ditolak dengan permintaan sandi baru, sesi yang belum mengganti ikut berakhir", async () => {
    const u = await pengguna();
    const kemarin = new Date(Date.now() - 25 * 3600_000);
    const { sandi } = await sandiSementara(pool, u.login, kemarin);
    expect(await masuk(u.login, sandi)).toEqual({ status: "temp_dead", used: false });
    sess.current = fakeSession();
    const r = await http("session", send("POST", "/session", { login: u.login, password: sandi }));
    expect(r.res.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: "TEMP_PASSWORD_EXPIRED", message: expect.stringContaining("Minta sandi baru") });

    // Sudah masuk tetapi belum mengganti saat batasnya lewat.
    const t = (await sandiSementara(pool, u.login)).sandi;
    const baru = await masuk(u.login, t);
    if (baru.status !== "ok") throw new Error(baru.status);
    expect(await resolveSession(pool, baru.sessionId)).not.toBeNull();
    await pool.query("update users set temp_password_expires_at = now() - interval '1 second' where id = $1", [u.id]);
    expect(await resolveSession(pool, baru.sessionId)).toBeNull();
    expect((await pool.query("select revoked_reason from auth_sessions where id = $1", [baru.sessionId])).rows[0].revoked_reason).toBe("temp_password_expired");
  });

  it("atur sandi biasa lewat CLI menghapus tanda wajib ganti", async () => {
    const u = await pengguna();
    await sandiSementara(pool, u.login);
    await aturSandi(pool, u.login, "sandi-biasa-baru-99");
    expect(await baris(u.id)).toMatchObject({ password_must_change: false, temp_password_expires_at: null, temp_password_used_at: null });
    expect(await masuk(u.login, "sandi-biasa-baru-99")).toMatchObject({ status: "ok", passwordChangeRequired: false });
  });
});

describe("POST /api/v1/auth/password", () => {
  it("mengganti sandi sementara: sesi dibatasi sampai selesai, sandi tidak masuk audit atau log", async () => {
    const u = await pengguna();
    const { sandi } = await sandiSementara(pool, u.login);
    const logs = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k));
    const s = await sesiHttp(u.login, sandi);
    expect((await http("me", get("/me"))).body.error?.code).toBe("PASSWORD_CHANGE_REQUIRED");
    const mfa = await http("auth/mfa", get("/auth/mfa"));
    expect(mfa.res.status).toBe(200);
    const { currentContext } = await import("../../src/server/auth");
    expect((await currentContext())?.permissions).toEqual([]);

    const baru = "kopi-tubruk-pagi-77";
    for (const [current, next, extra, code] of [
      ["bukan-sandinya-sama-sekali", baru, {}, "INVALID_CURRENT_PASSWORD"],
      [sandi, "pendek-12", {}, "WEAK_PASSWORD"],
      [sandi, baru, { confirm_password: baru + "x" }, "PASSWORD_MISMATCH"],
      [sandi, sandi, {}, "PASSWORD_UNCHANGED"],
    ] as const) {
      const r = await ganti(current, next, extra);
      expect(r.body.error?.code).toBe(code);
      expect(r.res.status).toBe(422);
    }
    expect((await baris(u.id)).password_must_change).toBe(true);

    const ok = await ganti(sandi, baru);
    // Pemilik belum punya MFA: diarahkan mendaftar.
    expect(ok.body).toEqual({ ok: true, mfa_enroll_required: true });
    expect((await http("me", get("/me"))).body.error?.code).toBe("MFA_ENROLL_REQUIRED");
    await lolosMfa(pool, s.sid as string);
    expect((await http("me", get("/me"))).res.status).toBe(200);
    expect(await baris(u.id)).toMatchObject({ password_must_change: false, temp_password_expires_at: null, temp_password_used_at: null });
    expect(await resolveSession(pool, s.sid as string)).not.toBeNull();

    expect((await masuk(u.login, sandi)).status).toBe("invalid");
    expect(await masuk(u.login, baru)).toMatchObject({ status: "ok", passwordChangeRequired: false });
    const jejak = (await audit()) + JSON.stringify(logs.flatMap((l) => l.mock.calls));
    expect(jejak).toContain("auth.password_changed");
    for (const rahasia of [sandi, baru, "bukan-sandinya"]) expect(jejak).not.toContain(rahasia);
    logs.forEach((l) => l.mockRestore());
  });

  it("ganti biasa: akun ber-MFA wajib kode, kode salah tidak mengganti, sesi lain dicabut", async () => {
    const u = await pengguna({ mfa: true });
    const lain = await masuk(u.login, "sandi-lama-uji-123", { code: codeAt(u.secret) });
    if (lain.status !== "ok") throw new Error(lain.status);
    // Sesi kedua memakai langkah waktu berikutnya (kode TOTP tidak bisa dipakai dua kali).
    const s = await sesiHttp(u.login, "sandi-lama-uji-123", codeAt(u.secret, Date.now() + 30_000));
    await pool.query("update user_mfa set last_used_step = null where user_id = $1", [u.id]);

    const baru = "seduh-v60-sore-2026";
    expect((await ganti("sandi-lama-uji-123", baru)).body.error?.code).toBe("MFA_CODE_REQUIRED");
    const salah = await ganti("sandi-lama-uji-123", baru, { code: "000000" });
    expect([salah.res.status, salah.body.error?.code]).toEqual([401, "INVALID_CODE"]);
    expect((await ganti("sandi-lama-uji-123", baru, { code: codeAt(u.secret) })).body).toEqual({ ok: true, mfa_enroll_required: false });

    expect(await resolveSession(pool, lain.sessionId)).toBeNull();
    expect(await resolveSession(pool, s.sid as string)).not.toBeNull();
    expect((await pool.query("select revoked_reason from auth_sessions where id = $1", [lain.sessionId])).rows[0].revoked_reason).toBe("password_changed");
  });

  it("tebakan sandi lama serentak berhenti di ambang penguncian", async () => {
    const u = await pengguna();
    await lolosMfa(pool, (await sesiHttp(u.login, "sandi-lama-uji-123")).sid as string);
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => ganti(`tebakan-salah-${i}-xx`, "sandi-baru-yang-sah-1")));
    const status = rs.map((r) => r.res.status);
    expect(status.filter((x) => x === 422)).toHaveLength(ACCOUNT_POLICY.threshold);
    expect(status.filter((x) => x === 429)).toHaveLength(12 - ACCOUNT_POLICY.threshold);
    // Sandi benar pun ditahan selama terkunci.
    expect((await ganti("sandi-lama-uji-123", "sandi-baru-yang-sah-1")).res.status).toBe(429);
  });
});
