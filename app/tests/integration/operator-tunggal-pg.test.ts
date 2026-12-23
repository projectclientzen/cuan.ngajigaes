// Operator tunggal (mode test, DB sementara sendiri): tinjau sendiri rekonsiliasi Meta hanya bila tidak ada peninjau lain
// dan dengan kode MFA baru; reset MFA darurat dari shell.
import { execFile } from "node:child_process";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { emergencyMfaReset } from "../../scripts/lib/mfa-reset";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { confirmEnrollment, startEnrollment } from "../../src/server/auth-mfa";
import { loginWithPassword } from "../../src/server/auth-login";
import { confirmMfaCode, type AuthContext } from "../../src/server/auth";
import { ACCOUNT_POLICY, MFA_POLICY } from "../../src/server/auth-ratelimit";
import { withDatabase } from "../../src/server/db/url";
import { withTx } from "../../src/server/db/tx";
import type { ApiError, ReconListResponse, ReconRowDto } from "../../src/types/api";
import { codeAt, fakeSession, get, MFA_KEY, newPool, send, useTestMode } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
const OWNER = "owner@ngajigaes.test";
const FINANCE = "finance@ngajigaes.test";
const ACC = "1200000001";
const FROM = "2026-12-08";
const TO = "2026-12-14";

let dbName: string;
let dbUrl: string;
let pool: Pool;
let passwords: Record<string, string>;
let secret: string;
let ownerId: string;
const body = async <T>(r: Response) => (await r.json()) as T;

beforeAll(async () => {
  dbName = `ng_it_solo_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  dbUrl = withDatabase(serverUrl, dbName);
  await migrate(dbUrl);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(dbUrl, passwords);
  useTestMode(dbUrl);
  pool = newPool(dbUrl);
  ownerId = (await pool.query<{ id: string }>("select id from users where login = $1", [OWNER])).rows[0]!.id;
});
afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

async function loginOwner(): Promise<string> {
  // Pemilik ber-MFA selalu diminta kode saat masuk (R-48).
  const code = secret ? await freshCode() : undefined;
  const r = await loginWithPassword(pool, { login: OWNER, password: passwords[OWNER]!, code, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  await pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [r.sessionId]);
  return r.sessionId;
}
async function enrol(): Promise<void> {
  secret = (await startEnrollment(pool, MFA_KEY, { id: ownerId, login: OWNER })).secret;
  expect(await confirmEnrollment(pool, MFA_KEY, ownerId, codeAt(secret), Date.now())).not.toBeNull();
}
/** Kode yang belum pernah dipakai (tes berjalan dalam satu langkah 30 detik). */
async function freshCode(): Promise<string> {
  await pool.query("update user_mfa set last_used_step = null where user_id = $1", [ownerId]);
  return codeAt(secret);
}
const setFinance = (active: boolean) => pool.query("update users set active = $2 where login = $1", [FINANCE, active]);

const routes = async () => ({
  list: await import("../../src/app/api/v1/ads/reconciliations/route"),
  review: (await import("../../src/app/api/v1/ads/reconciliations/[id]/review/route")).POST,
});
const reviewReq = async (id: string, b: Record<string, unknown> = {}) =>
  (await routes()).review(send("POST", `/ads/reconciliations/${id}/review`, { decision: "matched", evidence_ref: "ekspor-ads-manager.csv", ...b }), { params: Promise.resolve({ id }) });
const code = async (r: Response) => (await body<ApiError>(r)).error.code;
const list = async () => body<ReconListResponse>(await (await routes()).list.GET(get("/ads/reconciliations")));

async function create(spendExtra = 0): Promise<ReconRowDto> {
  const t = (
    await pool.query<{ s: string; i: string; c: string }>(
      `select coalesce(sum(i.spend),0)::text s, coalesce(sum(i.impressions),0)::text i, coalesce(sum(i.link_clicks),0)::text c
         from ad_insights i join ad_accounts a on a.id = i.account_id where a.account_ext = $1 and i.report_date between $2 and $3`,
      [ACC, FROM, TO],
    )
  ).rows[0]!;
  const res = await (await routes()).list.POST(send("POST", "/ads/reconciliations", { account_ext: ACC, from: FROM, to: TO, expected_spend: String(Number(t.s) + spendExtra), expected_impressions: Number(t.i), expected_link_clicks: Number(t.c) }));
  expect(res.status, await res.clone().text()).toBe(201);
  return (await body<{ reconciliation: ReconRowDto }>(res)).reconciliation;
}

describe("rekonsiliasi: operator tunggal", () => {
  it("ada pengguna keuangan lain: empat mata tetap berlaku walau membawa kode MFA", async () => {
    await loginOwner();
    await enrol();
    const row = await create();
    expect(row.self_review_allowed).toBe(false);
    const res = await reviewReq(row.id, { mfa_code: await freshCode() });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("SAME_USER");
    expect((await list()).sole_reviewer).toBe(false);
  });

  it("satu-satunya peninjau aktif: wajib kode MFA baru; audit mencatat self_review", async () => {
    await setFinance(false);
    const view = await list();
    expect(view.sole_reviewer).toBe(true);
    const row = view.reconciliations.find((r) => r.status === "pending_review")!;
    expect(row.self_review_allowed).toBe(true);

    const none = await reviewReq(row.id);
    expect(none.status).toBe(422);
    expect(await code(none)).toBe("MFA_CONFIRM_REQUIRED");
    const good = await freshCode();
    const wrong = await reviewReq(row.id, { mfa_code: good === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(422);
    expect(await code(wrong)).toBe("INVALID_CODE");
    expect((await pool.query("select 1 from audit_log where action = 'mfa.verify_failed' and actor_id = $1", [ownerId])).rowCount).toBe(1);

    const ok = await reviewReq(row.id, { mfa_code: good });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await body<{ reconciliation: ReconRowDto }>(ok)).reconciliation).toMatchObject({ status: "matched", self_reviewed: true });
    const a = await pool.query<{ after_redacted: unknown }>("select after_redacted from audit_log where action = 'ad_reconciliation.matched' and entity_id = $1", [row.id]);
    expect(a.rows[0]!.after_redacted).toMatchObject({ self_review: true });
    expect((await pool.query("select self_review from ad_reconciliations where id = $1", [row.id])).rows[0]).toEqual({ self_review: true });
  });

  it("selisih dan data berubah tetap memblokir, tanpa menghabiskan kode", async () => {
    const beda = await create(1);
    const c1 = await freshCode();
    const r1 = await reviewReq(beda.id, { mfa_code: c1 });
    expect(await code(r1)).toBe("HAS_DISCREPANCY");

    const row = await create();
    const bump = (delta: number) =>
      pool.query("update ad_insights set spend = spend + $3 where id = (select i.id from ad_insights i join ad_accounts a on a.id = i.account_id where a.account_ext = $1 and i.report_date = $2 order by i.id limit 1)", [ACC, FROM, delta]);
    await bump(1);
    const r2 = await reviewReq(row.id, { mfa_code: await freshCode() });
    expect(await code(r2)).toBe("DATA_CHANGED");
    await bump(-1);
    expect((await pool.query("select last_used_step from user_mfa where user_id = $1", [ownerId])).rows[0]).toEqual({ last_used_step: null });
  });

  it("pengguna keuangan kedua aktif lagi: empat mata kembali otomatis; basis data menolak tinjau sendiri tanpa tanda", async () => {
    await setFinance(true);
    const row = (await list()).reconciliations.find((r) => r.status === "pending_review" && r.discrepancy_count === 0)!;
    expect(row.self_review_allowed).toBe(false);
    const res = await reviewReq(row.id, { mfa_code: await freshCode() });
    expect(await code(res)).toBe("SAME_USER");
    await expect(pool.query("update ad_reconciliations set status = 'matched', reviewer_id = created_by, reviewed_at = now(), evidence_ref = 'abc' where id = $1", [row.id])).rejects.toThrow(/four_eyes/);
  });
});

describe("batas dan pemakaian ulang kode MFA pada tinjau sendiri", () => {
  const clear = () => pool.query("delete from auth_attempts where bucket = $1", [`mfa:${ownerId}`]);

  it("kode yang sudah dipakai untuk verifikasi masuk ditolak saat tinjau sendiri", async () => {
    await setFinance(false);
    await loginOwner();
    const row = await create();
    const used = await freshCode();
    const { POST: verify } = await import("../../src/app/api/v1/auth/mfa/verify/route");
    expect((await verify(send("POST", "/auth/mfa/verify", { code: used }))).status).toBe(200);
    expect(await code(await reviewReq(row.id, { mfa_code: used }))).toBe("INVALID_CODE");
    await setFinance(true);
    await clear();
  });

  it("R-40: tebakan serentak berhenti di ambang bucket yang sama dengan verifikasi masuk", async () => {
    const sid = await loginOwner();
    await clear();
    const ctx = { user: { id: ownerId }, sessionId: sid, storeUuid: null } as unknown as AuthContext;
    const good = await freshCode();
    const bad = good === "000000" ? "111111" : "000000";
    const res = await Promise.all(Array.from({ length: 12 }, () => withTx((tx) => confirmMfaCode(tx, ctx, bad), pool)));
    expect(res.filter((r) => !r.ok && r.retryAfter === null)).toHaveLength(MFA_POLICY.threshold);
    const { POST: verify } = await import("../../src/app/api/v1/auth/mfa/verify/route");
    expect((await verify(send("POST", "/auth/mfa/verify", { code: good }))).status).toBe(429);
    await clear();
  });

  it("R-40: login serentak tidak melewati ambang penguncian akun (sandi maupun kode MFA)", async () => {
    const coba = (password: string, extra: { code?: string } = {}) => loginWithPassword(pool, { login: OWNER, password, ip: null, userAgent: "vitest", mfaKey: MFA_KEY, ...extra });
    const serentak = async (f: () => ReturnType<typeof coba>) => {
      await pool.query("delete from auth_attempts");
      const r = await Promise.all(Array.from({ length: 20 }, f));
      return [r.filter((x) => x.status === "invalid").length, r.filter((x) => x.status === "blocked").length];
    };
    const terkunci = [ACCOUNT_POLICY.threshold, 20 - ACCOUNT_POLICY.threshold];
    expect(await serentak(() => coba("sandi-salah-123456"))).toEqual(terkunci);
    await pool.query("update users set mfa_required = true where id = $1", [ownerId]);
    const good = await freshCode();
    expect(await serentak(() => coba(passwords[OWNER]!, { code: good === "000000" ? "111111" : "000000" }))).toEqual(terkunci);
    await pool.query("update users set mfa_required = false where id = $1", [ownerId]);
    await pool.query("delete from auth_attempts");
  });
});

describe("reset MFA darurat", () => {
  const cli = (env: Record<string, string>, args: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      const p = execFile("npx", ["tsx", "scripts/ops-mfa-reset.ts", ...args], { env: { ...process.env, ...env } }, (err, stdout, stderr) => done({ code: err ? Number(err.code) || 1 : 0, out: stdout + stderr }));
      p.stdin?.end(`${OWNER}\n`);
    });

  it("menghapus enrol dan semua sesi pengguna itu saja, tercatat di audit", async () => {
    await loginOwner().catch(() => undefined);
    const other = await loginWithPassword(pool, { login: "marketing@ngajigaes.test", password: passwords["marketing@ngajigaes.test"]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
    expect(other.status).toBe("ok");
    const open = async (login: string) => (await pool.query("select 1 from auth_sessions s join users u on u.id = s.user_id where u.login = $1 and s.revoked_at is null", [login])).rowCount;
    expect(await open(OWNER)).toBeGreaterThan(0);

    await expect(withTx((tx) => emergencyMfaReset(tx, "tidak.ada@ngajigaes.test"), pool)).rejects.toThrow(/tidak ditemukan/);
    const res = await withTx((tx) => emergencyMfaReset(tx, ` ${OWNER.toUpperCase()} `), pool);
    expect(res).toMatchObject({ enrolled: true });
    expect(res.sessions).toBeGreaterThan(0);
    expect((await pool.query("select 1 from user_mfa where user_id = $1", [ownerId])).rowCount).toBe(0);
    expect(await open(OWNER)).toBe(0);
    expect(await open("marketing@ngajigaes.test")).toBeGreaterThan(0);
    const a = await pool.query<{ entity_id: string; actor_id: string | null }>("select entity_id, actor_id from audit_log where action = 'mfa.emergency_reset'");
    expect(a.rows).toEqual([{ entity_id: ownerId, actor_id: null }]);
  });

  it("CLI menolak APP_MODE=demo dan masukan yang bukan terminal", async () => {
    const demo = await cli({ APP_MODE: "demo" }, ["--email", OWNER]);
    expect(demo.code).not.toBe(0);
    expect(demo.out).toMatch(/demo/);
    const pipe = await cli({ APP_MODE: "test", DATABASE_URL: dbUrl }, ["--email", OWNER]);
    expect(pipe.code).not.toBe(0);
    expect(pipe.out).toMatch(/terminal/);
    expect((await pool.query("select 1 from audit_log where action = 'mfa.emergency_reset'")).rowCount).toBe(1);
  });
});
