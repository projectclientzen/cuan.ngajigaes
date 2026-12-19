import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { loginWithPassword, type LoginResult } from "../../src/server/auth-login";
import { resolveSession, revokeAllSessions, revokeSession, SESSION_ABSOLUTE_SEC, SESSION_IDLE_SEC } from "../../src/server/auth-session";
import { hmacId } from "../../src/server/auth-keys";
import { MFA_KEY, newPool, useTestMode } from "./auth-helpers";

const seededUrl = inject("seededUrl");
const pw = inject("seedPasswords");
const LOGIN = { owner: "owner@ngajigaes.test", viewer: "viewer@ngajigaes.test", cs: "cs@ngajigaes.test", marketing: "marketing@ngajigaes.test", finance: "finance@ngajigaes.test" };

let pool: Pool;
beforeAll(() => {
  useTestMode(seededUrl);
  pool = newPool(seededUrl);
});
afterAll(async () => {
  await pool.end();
});

const login = (l: string, password: string, extra: Partial<Parameters<typeof loginWithPassword>[1]> = {}): Promise<LoginResult> =>
  loginWithPassword(pool, { login: l, password, ip: null, userAgent: "vitest", mfaKey: MFA_KEY, ...extra });

async function ok(l: string, password: string, extra = {}) {
  const r = await login(l, password, extra);
  if (r.status !== "ok") throw new Error(`login gagal: ${r.status}`);
  return r;
}

describe("login sandi dan sesi di server", () => {
  it("berhasil: sesi baru di auth_sessions, toko dari grant, audit auth.login tanpa PII", async () => {
    const r = await ok(LOGIN.owner, pw[LOGIN.owner]!, { ip: "203.0.113.7" });
    expect(r.storeCode).toBe("store-demo");
    expect(r.role).toBe("owner");
    const s = (await pool.query("select * from auth_sessions where id = $1", [r.sessionId])).rows[0];
    expect(s.revoked_at).toBeNull();
    expect(s.ip_hash).toBe(hmacId("ip", "203.0.113.7"));
    expect(s.ip_hash).not.toContain("203");
    expect(s.user_agent_hash).toMatch(/^[0-9a-f]{32}$/);
    const a = (await pool.query("select * from audit_log where entity_id = $1 and action = 'auth.login'", [r.sessionId])).rows;
    expect(a).toHaveLength(1);
    expect(JSON.stringify(a[0])).not.toContain(LOGIN.owner);
    expect(JSON.stringify(a[0])).not.toContain("203.0.113.7");
  });

  it("sandi salah, pengguna tidak ada dan akun nonaktif memberi hasil yang sama persis (tidak membocorkan keberadaan akun)", async () => {
    await pool.query("update users set active = false where login = $1", [LOGIN.finance]);
    try {
      const rs = await Promise.all([
        login(LOGIN.cs, "sandi-salah-sekali"),
        login("tidak.ada@ngajigaes.test", "sandi-salah-sekali"),
        login(LOGIN.finance, pw[LOGIN.finance]!),
      ]);
      for (const r of rs) expect(r).toEqual({ status: "invalid" });
    } finally {
      await pool.query("update users set active = true where login = $1", [LOGIN.finance]);
    }
    const audit = (await pool.query("select reason, after_redacted from audit_log where action = 'auth.login_failed' order by at desc limit 3")).rows;
    for (const a of audit) expect(JSON.stringify(a)).not.toMatch(/ngajigaes\.test|sandi-salah/);
  });

  it("mode live menolak akun simulasi (.test) walau sandinya benar; hasilnya sama dengan sandi salah dan tidak membuat sesi", async () => {
    const before = Number((await pool.query("select count(*) as n from auth_sessions")).rows[0].n);
    const r = await login(LOGIN.finance, pw[LOGIN.finance]!, { live: true });
    expect(r).toEqual({ status: "invalid" });
    expect(Number((await pool.query("select count(*) as n from auth_sessions")).rows[0].n)).toBe(before);
    const a = (await pool.query("select reason from audit_log where action = 'auth.login_failed' order by at desc limit 1")).rows[0];
    expect(a.reason).toMatch(/simulasi/i);
    // mode test (bukan live) tetap menerima akun yang sama
    expect((await login(LOGIN.finance, pw[LOGIN.finance]!, { live: false })).status).toBe("ok");
  });

  it("login dinormalkan (huruf besar dan spasi)", async () => {
    const r = await login(`  ${LOGIN.marketing.toUpperCase()} `, pw[LOGIN.marketing]!);
    expect(r.status).toBe("ok");
  });

  it("rotasi: id sesi baru tiap login dan sesi lama dicabut", async () => {
    const a = await ok(LOGIN.cs, pw[LOGIN.cs]!);
    const b = await ok(LOGIN.cs, pw[LOGIN.cs]!, { previousSessionId: a.sessionId });
    expect(b.sessionId).not.toBe(a.sessionId);
    expect(await resolveSession(pool, a.sessionId)).toBeNull();
    expect(await resolveSession(pool, b.sessionId)).not.toBeNull();
    const old = (await pool.query("select revoked_reason from auth_sessions where id = $1", [a.sessionId])).rows[0];
    expect(old.revoked_reason).toBe("rotated");
  });

  it("kedaluwarsa menganggur dan absolut", async () => {
    const r = await ok(LOGIN.cs, pw[LOGIN.cs]!);
    const base = new Date();
    expect(await resolveSession(pool, r.sessionId, base)).not.toBeNull();
    // menganggur: tanpa permintaan lebih lama dari batas idle
    expect(await resolveSession(pool, r.sessionId, new Date(base.getTime() + (SESSION_IDLE_SEC + 5) * 1000))).toBeNull();
    // aktivitas terus-menerus tetap tidak melewati batas absolut
    const r2 = await ok(LOGIN.cs, pw[LOGIN.cs]!);
    let t = new Date();
    const stepMs = (SESSION_IDLE_SEC - 60) * 1000;
    const end = t.getTime() + (SESSION_ABSOLUTE_SEC + 60) * 1000;
    let alive = true;
    while (t.getTime() < end && alive) {
      t = new Date(t.getTime() + stepMs);
      alive = (await resolveSession(pool, r2.sessionId, t)) !== null;
    }
    expect(alive).toBe(false);
    expect(t.getTime()).toBeGreaterThanOrEqual(new Date(r2.expiresAt).getTime());
  });

  it("logout dan pencabutan semua sesi pengguna berlaku seketika", async () => {
    const a = await ok(LOGIN.viewer, pw[LOGIN.viewer]!);
    const b = await ok(LOGIN.viewer, pw[LOGIN.viewer]!);
    const c = await ok(LOGIN.viewer, pw[LOGIN.viewer]!);
    expect(await revokeSession(pool, a.sessionId, "logout")).toBe(true);
    expect(await revokeSession(pool, a.sessionId, "logout")).toBe(false);
    expect(await resolveSession(pool, a.sessionId)).toBeNull();
    const n = await revokeAllSessions(pool, b.userId, "revoked_all", { exceptId: c.sessionId });
    expect(n).toBeGreaterThanOrEqual(1);
    expect(await resolveSession(pool, b.sessionId)).toBeNull();
    expect(await resolveSession(pool, c.sessionId)).not.toBeNull();
    await revokeAllSessions(pool, b.userId, "revoked_all");
    expect(await resolveSession(pool, c.sessionId)).toBeNull();
  });

  it("pengguna dinonaktifkan: sesi aktif langsung tidak sah dan dicabut", async () => {
    const r = await ok(LOGIN.finance, pw[LOGIN.finance]!);
    await pool.query("update users set active = false where login = $1", [LOGIN.finance]);
    try {
      expect(await resolveSession(pool, r.sessionId)).toBeNull();
    } finally {
      await pool.query("update users set active = true where login = $1", [LOGIN.finance]);
    }
    expect((await pool.query("select revoked_reason from auth_sessions where id = $1", [r.sessionId])).rows[0].revoked_reason).toBe("user_inactive");
  });

  it("id sesi bukan UUID atau tidak dikenal ditolak tanpa galat basis data", async () => {
    expect(await resolveSession(pool, "bukan-uuid")).toBeNull();
    expect(await resolveSession(pool, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });
});

describe("pembatas laju bertahap (auth_attempts)", () => {
  const L = "ratelimit.uji@ngajigaes.test";
  it("5 kegagalan mengunci akun; sandi benar pun ditolak 429 dengan Retry-After; kunci menggandakan sampai batas", async () => {
    const t0 = new Date("2026-12-16T01:00:00Z");
    const at = (sec: number) => new Date(t0.getTime() + sec * 1000);
    const wrong = (sec: number) => login(LOGIN.marketing, "salah-salah-salah", { now: at(sec) });
    await pool.query("delete from auth_attempts");
    for (let i = 0; i < 4; i++) expect(await wrong(i)).toEqual({ status: "invalid" });
    expect(await wrong(4)).toEqual({ status: "invalid" }); // kegagalan ke-5 memasang kunci 30 dtk
    const blocked = await login(LOGIN.marketing, pw[LOGIN.marketing]!, { now: at(10) });
    expect(blocked.status).toBe("blocked");
    if (blocked.status === "blocked") expect(blocked.retryAfterSec).toBe(24); // 30 dtk dari detik ke-4
    // setelah kunci lewat, kegagalan berikutnya menggandakan kunci (60 dtk)
    expect(await wrong(40)).toEqual({ status: "invalid" });
    const second = await login(LOGIN.marketing, pw[LOGIN.marketing]!, { now: at(41) });
    expect(second.status === "blocked" && second.retryAfterSec).toBe(59);
    // pengguna lain tidak terdampak
    expect((await login(LOGIN.viewer, pw[LOGIN.viewer]!, { now: at(41) })).status).toBe("ok");
    // setelah kunci kedua lewat, sandi benar berhasil dan menghapus bucket
    expect((await login(LOGIN.marketing, pw[LOGIN.marketing]!, { now: at(101) })).status).toBe("ok");
    const left = await pool.query("select 1 from auth_attempts where bucket = $1", [`login:acct:${hmacId("login", LOGIN.marketing)}`]);
    expect(left.rowCount).toBe(0);
  });

  it("login yang tidak ada ikut dibatasi dengan cara yang sama (keberadaan akun tidak terbuka)", async () => {
    await pool.query("delete from auth_attempts");
    const t0 = new Date("2026-12-16T02:00:00Z");
    for (let i = 0; i < 5; i++) await login(L, "salah-salah-salah", { now: new Date(t0.getTime() + i * 1000) });
    const r = await login(L, "salah-salah-salah", { now: new Date(t0.getTime() + 6000) });
    expect(r.status).toBe("blocked");
  });

  it("bucket per alamat: banyak akun berbeda dari satu IP terkunci setelah 20 kegagalan", async () => {
    await pool.query("delete from auth_attempts");
    const t0 = new Date("2026-12-16T03:00:00Z");
    for (let i = 0; i < 20; i++) await login(`orang${i}@ngajigaes.test`, "salah-salah-salah", { ip: "198.51.100.9", now: new Date(t0.getTime() + i * 100) });
    const r = await login(LOGIN.cs, pw[LOGIN.cs]!, { ip: "198.51.100.9", now: new Date(t0.getTime() + 5000) });
    expect(r.status).toBe("blocked");
    expect((await login(LOGIN.cs, pw[LOGIN.cs]!, { ip: "198.51.100.10", now: new Date(t0.getTime() + 5000) })).status).toBe("ok");
  });

  it("jendela habis: kegagalan lama tidak terakumulasi selamanya", async () => {
    await pool.query("delete from auth_attempts");
    const t0 = new Date("2026-12-16T04:00:00Z");
    for (let i = 0; i < 3; i++) await login(LOGIN.finance, "salah-salah-salah", { now: new Date(t0.getTime() + i * 1000) });
    for (let i = 0; i < 3; i++) await login(LOGIN.finance, "salah-salah-salah", { now: new Date(t0.getTime() + (1000 + i) * 1000) });
    const r = await login(LOGIN.finance, pw[LOGIN.finance]!, { now: new Date(t0.getTime() + 1100 * 1000) });
    expect(r.status).toBe("ok");
  });
});
