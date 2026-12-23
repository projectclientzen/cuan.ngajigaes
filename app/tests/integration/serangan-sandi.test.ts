/// <reference types="vite/client" />
// Audit Agen AJ: serangan terhadap sandi sementara, ganti sandi dan MFA pemilik (R-48..).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { aturSandi, sandiSementara } from "../../scripts/aktivasi/jalankan";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { loginWithPassword } from "../../src/server/auth-login";
import { confirmEnrollment, startEnrollment } from "../../src/server/auth-mfa";
import { ACCOUNT_POLICY } from "../../src/server/auth-ratelimit";
import { resolveSession } from "../../src/server/auth-session";
import { hashPassword } from "../../src/server/db/password";
import { withDatabase } from "../../src/server/db/url";
import { codeAt, fakeSession, get, MFA_KEY, newPool, send, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const MODULES = import.meta.glob<Record<string, (r: Request) => Promise<Response>>>("../../src/app/api/v1/**/route.ts");
const serverUrl = inject("serverUrl");
const SANDI = "sandi-lama-uji-123";
let dbName: string;
let url: string;
let pool: Pool;
let n = 0;

beforeAll(async () => {
  dbName = `ng_it_serang_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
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

/** Pemilik seperti di server: peran owner; `mfaRequired` sengaja bisa false (kolom itu diatur impor, bukan jaminan). */
async function pengguna(o: { role?: string; mfa?: boolean; mfaRequired?: boolean } = {}): Promise<{ id: string; login: string; secret: string }> {
  const role = o.role ?? "owner";
  const login = `serang-${++n}@ngajigaes.test`;
  const id = (
    await pool.query<{ id: string }>(
      "insert into users (login, display_name, initials, roles, password_hash, mfa_required) values ($1, 'Uji', 'UJ', $2, $3, $4) returning id",
      [login, [role], await hashPassword(SANDI), o.mfaRequired ?? true],
    )
  ).rows[0]!.id;
  await pool.query("insert into access_grants (user_id, store_id, scope, roles) select $1, id, 'store', $2 from stores where code = 'store-demo'", [id, [role]]);
  const secret = o.mfa ? await daftarMfa(id, login) : "";
  return { id, login, secret };
}
async function daftarMfa(id: string, login: string): Promise<string> {
  const { secret } = await startEnrollment(pool, MFA_KEY, { id, login });
  expect(await confirmEnrollment(pool, MFA_KEY, id, codeAt(secret, Date.now() - 30_000), Date.now())).not.toBeNull();
  return secret;
}

const masuk = (login: string, password: string, extra: Partial<Parameters<typeof loginWithPassword>[1]> = {}, via: Pool = pool) =>
  loginWithPassword(via, { login, password, ip: null, userAgent: "vitest", mfaKey: MFA_KEY, ...extra });

async function http(path: string, req: Request): Promise<{ status: number; code?: string; body: Record<string, unknown> }> {
  const mod = await MODULES[`../../src/app/api/v1/${path}/route.ts`]!();
  const res = await mod[req.method]!(req);
  const body = (await res.clone().json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, code: (body.error as { code?: string } | undefined)?.code, body };
}
async function pakaiSesi(login: string, password: string, code?: string): Promise<string> {
  sess.current = fakeSession();
  const r = await http("session", send("POST", "/session", { login, password, code }));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (sess.current as { sid: string }).sid;
}

const DATA = ["overview", "finance", "contacts", "orders", "me"] as const;

describe("R-48: pemilik tanpa MFA terverifikasi tidak bisa membaca data", () => {
  it("belum mendaftar: keuangan, kontak dan order tertutup; setelah daftar terbuka", async () => {
    const u = await pengguna();
    await pakaiSesi(u.login, SANDI);
    for (const p of DATA) expect([p, (await http(p, get(`/${p}`))).code]).toEqual([p, "MFA_ENROLL_REQUIRED"]);
    const { currentContext } = await import("../../src/server/auth");
    expect((await currentContext())?.permissions).toEqual([]);
    // Ganti toko, cabut sesi dan ganti sandi biasa juga tertahan.
    expect((await http("session/store", send("POST", "/session/store", { store_id: "store-demo" }))).code).toBe("MFA_ENROLL_REQUIRED");
    expect((await http("auth/sessions", send("POST", "/auth/sessions", {}))).code).toBe("MFA_ENROLL_REQUIRED");
    expect((await http("auth/password", send("POST", "/auth/password", { current_password: SANDI, new_password: SANDI + "-baru", confirm_password: SANDI + "-baru" }))).code).toBe("MFA_ENROLL_REQUIRED");

    const mulai = await http("auth/mfa/enroll", send("POST", "/auth/mfa/enroll", {}));
    expect(mulai.status).toBe(200);
    const ok = await http("auth/mfa/confirm", send("POST", "/auth/mfa/confirm", { code: codeAt(mulai.body.secret as string) }));
    expect(ok.status).toBe(200);
    expect((await http("finance", get("/finance"))).status).toBe(200);
    expect((await currentContext())?.permissions).toContain("finance.read");
  });

  it("sudah mendaftar: login meminta kode walau mfa_required=false", async () => {
    const u = await pengguna({ mfa: true, mfaRequired: false });
    expect((await masuk(u.login, SANDI)).status).toBe("mfa_required");
    expect((await masuk(u.login, SANDI, { code: codeAt(u.secret) })).status).toBe("ok");
  });

  it("sesi yang dibuat sebelum MFA didaftarkan tetap tertutup sesudahnya", async () => {
    const u = await pengguna();
    await pakaiSesi(u.login, SANDI);
    await daftarMfa(u.id, u.login);
    expect((await http("finance", get("/finance"))).code).toBe("MFA_REQUIRED");
  });

  it("peran lain tidak berubah: keuangan tanpa MFA tetap bisa membaca", async () => {
    const u = await pengguna({ role: "finance" });
    await pakaiSesi(u.login, SANDI);
    expect((await http("finance", get("/finance"))).status).toBe(200);
  });
});

describe("R-49: login yang berjalan saat sandi diganti tidak meninggalkan sesi", () => {
  /** Pool yang mengganti sandi tepat sesudah sandi lama diverifikasi, sebelum sesi dibuat. */
  const disela = (ganti: () => Promise<unknown>): Pool =>
    ({ query: pool.query.bind(pool), connect: async () => (await ganti(), pool.connect()) }) as unknown as Pool;
  const sesiHidup = async (id: string) => (await pool.query("select 1 from auth_sessions where user_id = $1 and revoked_at is null", [id])).rowCount;

  it("sandi sementara terbit di tengah login sandi lama: login ditolak", async () => {
    const u = await pengguna();
    const r = await masuk(u.login, SANDI, {}, disela(() => sandiSementara(pool, u.login)));
    expect(r.status).toBe("invalid");
    expect(await sesiHidup(u.id)).toBe(0);
  });

  it("sandi diganti di tengah login sandi lama: login ditolak", async () => {
    const u = await pengguna();
    const r = await masuk(u.login, SANDI, {}, disela(() => aturSandi(pool, u.login, "sandi-pengganti-999")));
    expect(r.status).toBe("invalid");
    expect(await sesiHidup(u.id)).toBe(0);
  });
});

describe("R-50: pembaca chat yang lebih cepat bisa dikeluarkan tanpa terminal", () => {
  const run = promisify(execFile);
  const cli = (args: string[]) =>
    run("npx", ["tsx", "scripts/aktivasi/cli.ts", "atur-sandi", ...args], { env: { ...process.env, APP_MODE: "test", DATABASE_URL: url } });

  it("MFA penyerang bertahan pada penerbitan ulang biasa (dengan peringatan); --reset-mfa menghapusnya", async () => {
    const u = await pengguna();
    // Penyerang: masuk duluan, ganti sandi, daftarkan authenticator miliknya.
    const t = (await sandiSementara(pool, u.login)).sandi;
    const sid = await pakaiSesi(u.login, t);
    expect((await http("auth/password", send("POST", "/auth/password", { current_password: t, new_password: "milik-penyerang-1", confirm_password: "milik-penyerang-1" }))).status).toBe(200);
    await daftarMfa(u.id, u.login);

    const biasa = await cli(["--login", u.login, "--sementara"]);
    expect(biasa.stdout).toContain("--reset-mfa");
    expect(biasa.stdout).toMatch(/MFA terdaftar sejak /);
    expect(await resolveSession(pool, sid)).toBeNull();
    const t2 = biasa.stdout.match(/[a-z2-9]{5}(?:-[a-z2-9]{5}){3}/)![0];
    expect((await masuk(u.login, t2)).status).toBe("mfa_required");

    const reset = await cli(["--login", u.login, "--sementara", "--reset-mfa"]);
    const t3 = reset.stdout.match(/[a-z2-9]{5}(?:-[a-z2-9]{5}){3}/)![0];
    expect(await masuk(u.login, t3)).toMatchObject({ status: "ok", mfaEnrollRequired: true, passwordChangeRequired: true });
    const jejak = JSON.stringify((await pool.query("select action, after_redacted, reason from audit_log where entity_id = $1", [u.id])).rows);
    expect(jejak).toContain("mfa.emergency_reset");
    for (const rahasia of [t, t2, t3]) expect(jejak).not.toContain(rahasia);
  });

  it("--reset-mfa tanpa --sementara ditolak", async () => {
    const u = await pengguna({ mfa: true });
    await expect(cli(["--login", u.login, "--reset-mfa"])).rejects.toMatchObject({ stderr: expect.stringContaining("--sementara") });
    expect((await pool.query("select 1 from user_mfa where user_id = $1", [u.id])).rowCount).toBe(1);
  });
});

describe("tebakan, enumerasi dan ganti sandi (bertahan)", () => {
  it("tebakan sandi sementara serentak berhenti di ambang; login tak ada diperlakukan sama", async () => {
    const u = await pengguna();
    await sandiSementara(pool, u.login);
    for (const login of [u.login, "tidak-ada@ngajigaes.test"]) {
      const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => masuk(login, `tebakan-${i}`)));
      expect(rs.filter((r) => r.status === "invalid")).toHaveLength(ACCOUNT_POLICY.threshold);
      expect(rs.filter((r) => r.status === "blocked")).toHaveLength(12 - ACCOUNT_POLICY.threshold);
    }
  });

  it("sandi sementara kedaluwarsa dengan tebakan salah tidak bisa dibedakan dari login tak ada", async () => {
    const u = await pengguna();
    await sandiSementara(pool, u.login, new Date(Date.now() - 25 * 3600_000));
    const jawab = async (login: string) => {
      sess.current = fakeSession();
      return http("session", send("POST", "/session", { login, password: "salah-sama-sekali" }));
    };
    const a = await jawab(u.login);
    const b = await jawab("tidak-ada-2@ngajigaes.test");
    expect([a.status, a.body]).toEqual([b.status, b.body]);
  });

  it("ganti sandi menolak origin lain dan bukan JSON; kode cadangan habis sekali pakai", async () => {
    const u = await pengguna();
    const { secret } = await startEnrollment(pool, MFA_KEY, { id: u.id, login: u.login });
    const cadangan = (await confirmEnrollment(pool, MFA_KEY, u.id, codeAt(secret, Date.now() - 30_000), Date.now()))!.recoveryCodes;
    await pakaiSesi(u.login, SANDI, codeAt(secret));
    const body = { current_password: SANDI, new_password: "sandi-baru-sah-001", confirm_password: "sandi-baru-sah-001", code: cadangan[0] };
    expect((await http("auth/password", send("POST", "/auth/password", body, { origin: "https://jahat.example" }))).code).toBe("BAD_ORIGIN");
    expect((await http("auth/password", new Request("http://localhost/api/v1/auth/password", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(body) }))).status).toBe(415);
    expect((await http("auth/password", send("POST", "/auth/password", body))).status).toBe(200);
    const ulang = await http("auth/password", send("POST", "/auth/password", { ...body, current_password: body.new_password, new_password: "sandi-baru-sah-002", confirm_password: "sandi-baru-sah-002" }));
    expect(ulang.code).toBe("INVALID_CODE");
  });
});
