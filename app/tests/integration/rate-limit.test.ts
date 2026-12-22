// R-06: batas laju API dengan angka nyata (tanpa NG_RATE_FACTOR), lewat rute sungguhan dan PostgreSQL.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { loginWithPassword } from "../../src/server/auth-login";
import { withDatabase } from "../../src/server/db/url";
import { RATE_CLASSES, SSE_PER_USER } from "../../src/server/rate-limit";
import { fakeSession, get, MFA_KEY, newPool, send, useTestMode, type FakeSession } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const MODULES = import.meta.glob<Record<string, Handler>>("../../src/app/api/**/route.ts");

const OWNER = "owner@ngajigaes.test";
const MARKETING = "marketing@ngajigaes.test";

const serverUrl = inject("serverUrl");
let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const sessions = new Map<string, FakeSession>();

async function as(login: string | null): Promise<void> {
  if (login === null) {
    sess.current = fakeSession();
    return;
  }
  let s = sessions.get(login);
  if (!s) {
    const r = await loginWithPassword(pool, { login, password: passwords[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
    if (r.status !== "ok") throw new Error(`login ${login} gagal: ${r.status}`);
    s = fakeSession();
    s.sid = r.sessionId;
    await pool.query("update auth_sessions set mfa_verified_at = now() + interval '1 hour' where id = $1", [r.sessionId]);
    sessions.set(login, s);
  }
  sess.current = s;
}

async function run(route: string, req: Request, params: Record<string, string> = {}): Promise<Response> {
  const mod = await MODULES[`../../src/app/api/${route}/route.ts`]!();
  return mod[req.method]!(req, { params: Promise.resolve(params) });
}
/** Isi sengaja tidak sah: hitungan terjadi sebelum handler, jadi tidak ada data yang berubah. */
const post = (path: string, params: Record<string, string> = {}, route = path) => run(`v1/${route}`, send("POST", `/${path}`, {}), params);
const getQ = (path: string, query: string) => run(`v1/${path}`, get(`/${path}${query}`));

async function fill(n: number, call: () => Promise<Response>): Promise<void> {
  for (let i = 1; i <= n; i++) {
    const res = await call();
    expect(res.status, `permintaan ke-${i}`).not.toBe(429);
  }
}

async function blocked(res: Response, windowSec: number): Promise<void> {
  expect(res.status).toBe(429);
  const wait = Number(res.headers.get("retry-after"));
  expect(wait).toBeGreaterThan(0);
  expect(wait).toBeLessThanOrEqual(windowSec);
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(body.error.code).toBe("RATE_LIMITED");
  expect(body.error.message).toMatch(/^Terlalu banyak .* Coba lagi dalam \d+ (detik|menit)\.$/);
}

/** Geser jendela ke masa lalu (setara menunggu), tanpa memalsukan jam. */
const lewatiJendela = () => pool.query("update auth_attempts set window_start = window_start - interval '1 hour' where bucket like 'rl:%'");
const auditRows = async (cls: string) =>
  (await pool.query<{ actor_id: string | null; after_redacted: Record<string, unknown> }>("select actor_id, after_redacted from audit_log where action = 'rate_limit.blocked' and entity_id = $1", [cls])).rows;

beforeAll(async () => {
  dbName = `ng_it_laju_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(url, passwords);
  useTestMode(url);
  delete process.env.NG_RATE_FACTOR;
  pool = newPool(url);
  // Pemilik juga punya toko B, untuk membuktikan batas dihitung per toko.
  await pool.query(
    "insert into access_grants (user_id, store_id, scope, roles) select u.id, s.id, 'store', '{owner}' from users u, stores s where u.login = $1 and s.code = 'store-b' on conflict do nothing",
    [OWNER],
  );
}, 120_000);

afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

describe("R-06: batas laju per pengguna dan toko", () => {
  it("mutasi: batas tercapai 429, diaudit sekali tanpa data pribadi, pengguna dan toko lain bebas, pulih setelah jendela", async () => {
    const { limit, windowSec } = RATE_CLASSES.mutation;
    await as(OWNER);
    await fill(limit, () => post("decisions"));
    await blocked(await post("decisions"), windowSec);
    await blocked(await post("targets"), windowSec); // satu kuota untuk semua mutasi umum
    const rows = await auditRows("mutation");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_id).not.toBeNull();
    expect(rows[0]!.after_redacted).toEqual({ method: "POST", path: "/api/v1/decisions", limit });

    // Kelas lain, rem darurat dan baca biasa tidak ikut tertahan.
    expect((await post("exports")).status).not.toBe(429);
    expect((await post("woowa/emergency-stop")).status).not.toBe(429);
    expect((await getQ("orders", "")).status).toBe(200);

    await as(MARKETING);
    expect((await post("decisions")).status).not.toBe(429);

    await as(OWNER);
    expect((await post("session/store")).status).not.toBe(429);
    const toko = await run("v1/session/store", send("POST", "/session/store", { store_id: "store-b" }));
    expect(toko.status).toBe(200);
    expect((await post("decisions")).status).not.toBe(429);
    expect((await run("v1/session/store", send("POST", "/session/store", { store_id: "store-demo" }))).status).toBe(200);
    await blocked(await post("decisions"), windowSec);

    await lewatiJendela();
    expect((await post("decisions")).status).not.toBe(429);
  });

  it("impor dan aktivasinya berbagi satu kuota", async () => {
    const { limit, windowSec } = RATE_CLASSES.import;
    await as(OWNER);
    await fill(limit, () => post("ads/imports"));
    await blocked(await post("ads/imports"), windowSec);
    await blocked(await post("contacts/tags/import"), windowSec);
    await blocked(await post("ads/imports/x/approve", { id: "x" }, "ads/imports/[id]/approve"), windowSec);
    expect((await getQ("ads/imports", "")).status).toBe(200);
    await as(MARKETING);
    expect((await post("ads/imports")).status).not.toBe(429);
    await as(OWNER);
    await lewatiJendela();
    expect((await post("ads/imports")).status).not.toBe(429);
  });

  it("ekspor", async () => {
    const { limit, windowSec } = RATE_CLASSES.export;
    await lewatiJendela();
    await as(OWNER);
    await fill(limit, () => post("exports"));
    await blocked(await post("exports"), windowSec);
    await blocked(await post("products/export"), windowSec);
    await blocked(await post("experiments/export"), windowSec);
    await as(MARKETING);
    expect((await post("exports")).status).not.toBe(429);
    await as(OWNER);
    await lewatiJendela();
    expect((await post("exports")).status).not.toBe(429);
  });

  it("pencarian", async () => {
    const { limit, windowSec } = RATE_CLASSES.search;
    await as(OWNER);
    await fill(limit, () => getQ("contacts", "?q=a"));
    await blocked(await getQ("contacts", "?q=a"), windowSec);
    await blocked(await getQ("orders", "?q=a"), windowSec);
    expect((await getQ("contacts", "")).status).toBe(200);
    await as(MARKETING);
    expect((await getQ("orders", "?q=a")).status).not.toBe(429);
    await as(OWNER);
    await lewatiJendela();
    expect((await getQ("contacts", "?q=a")).status).toBe(200);
  });

  it("anonim dibatasi per IP; tanpa alamat klien tidak dibatasi", async () => {
    const { limit, windowSec } = RATE_CLASSES.anon;
    const me = (ip?: string) => run("v1/me", get("/me", ip ? { "x-forwarded-for": ip } : {}));
    await as(null);
    await fill(limit, () => me("203.0.113.7"));
    await blocked(await me("203.0.113.7"), windowSec);
    expect((await me("203.0.113.8")).status).toBe(401);
    expect((await me()).status).toBe(401);
    const rows = await auditRows("anon");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("203.0.113");
    // Pengguna sah dari alamat yang sama tidak terdampak.
    await as(OWNER);
    expect((await me("203.0.113.7")).status).toBe(200);
  });

  it("SSE: aliran serentak per pengguna dibatasi; menutup satu membuka tempat", async () => {
    const open: AbortController[] = [];
    const events = async () => {
      const ctl = new AbortController();
      const res = await run("v1/events", new Request("http://localhost/api/v1/events", { signal: ctl.signal }));
      if (res.status === 200) open.push(ctl);
      return res;
    };
    try {
      await as(OWNER);
      for (let i = 0; i < SSE_PER_USER; i++) expect((await events()).status).toBe(200);
      await blocked(await events(), 30);
      await blocked(await events(), 30);
      expect(await auditRows("sse")).toHaveLength(1);
      await as(MARKETING);
      expect((await events()).status).toBe(200);
      await as(OWNER);
      open.shift()!.abort();
      expect((await events()).status).toBe(200);
    } finally {
      for (const c of open) c.abort();
    }
  });
});
