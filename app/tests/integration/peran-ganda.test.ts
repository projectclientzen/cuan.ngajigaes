// Peran ganda dan peran per toko (PRD 02) pada rute HTTP sungguhan: DB sementara sendiri karena mengubah pengguna seed.
import { cpSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { MIGRATIONS_DIR, migrate } from "../../scripts/lib/migrate";
import { seedTestData, SEED_USERS } from "../../scripts/lib/seed";
import { parseSse } from "../../src/domain/live";
import { permissionsOf, ROLES } from "../../src/domain/permissions";
import { loginWithPassword } from "../../src/server/auth-login";
import { appendOutbox } from "../../src/server/db/outbox";
import { withTx } from "../../src/server/db/tx";
import { withDatabase } from "../../src/server/db/url";
import type { ApiError, MeResponse, ReconRowDto } from "../../src/types/api";
import { connect, tempDatabase } from "./helpers";
import { lolosMfa, fakeSession, get, MFA_KEY, newPool, send, useTestMode, type FakeSession } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const serverUrl = inject("serverUrl");
// Akun seed yang dijadikan peran ganda: store-demo = marketing + keuangan, store-b = CS.
const GANDA = "marketing@ngajigaes.test";
const CS_KEUANGAN = "cs@ngajigaes.test";
const OWNER = "owner@ngajigaes.test";
const FINANCE = "finance@ngajigaes.test";
const RANGE = "from=2026-12-01&to=2026-12-15";

let dbName: string;
let pool: Pool;
let passwords: Record<string, string>;
const body = async <T>(r: Response) => (await r.json()) as T;
const uid = async (login: string) => (await pool.query<{ id: string }>("select id from users where login = $1", [login])).rows[0]!.id;
const storeId = async (code: string) => (await pool.query<{ id: string }>("select id from stores where code = $1", [code])).rows[0]!.id;

beforeAll(async () => {
  dbName = `ng_it_peran_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await createDatabase(serverUrl, dbName);
  const url = withDatabase(serverUrl, dbName);
  await migrate(url);
  passwords = Object.fromEntries(SEED_USERS.map((u) => [u.login, "Sandi-" + u.key + "-12345"]));
  await seedTestData(url, passwords);
  useTestMode(url);
  process.env.NG_LIVE_RECHECK_MS = "200";
  pool = newPool(url);
  await pool.query("update users set roles = $2 where login = $1", [GANDA, ["marketing", "finance", "cs"]]);
  await pool.query("update access_grants set roles = $2 where user_id = $1", [await uid(GANDA), ["marketing", "finance"]]);
  await pool.query("insert into access_grants (user_id, store_id, scope, roles) values ($1, $2, 'store', $3)", [await uid(GANDA), await storeId("store-b"), ["cs"]]);
  await pool.query("update users set roles = $2 where login = $1", [CS_KEUANGAN, ["cs", "finance"]]);
  await pool.query("update access_grants set roles = $2 where user_id = $1", [await uid(CS_KEUANGAN), ["cs", "finance"]]);
});
afterAll(async () => {
  sess.current = null;
  delete process.env.NG_LIVE_RECHECK_MS;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
  await dropDatabase(serverUrl, dbName);
});

async function loginAs(login: string, o: { mfa?: boolean; store?: string } = {}): Promise<FakeSession> {
  const r = await loginWithPassword(pool, { login, password: passwords[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  await lolosMfa(pool, r.sessionId);
  if (o.mfa) await pool.query("update auth_sessions set mfa_verified_at = now() where id = $1", [r.sessionId]);
  if (o.store) await pool.query("update auth_sessions set store_id = $2 where id = $1", [r.sessionId, await storeId(o.store)]);
  return s;
}

const routes = async () => ({
  me: (await import("../../src/app/api/v1/me/route")).GET,
  orders: (await import("../../src/app/api/v1/orders/route")).GET,
  finance: (await import("../../src/app/api/v1/finance/route")).GET,
  ads: (await import("../../src/app/api/v1/ads/insights/route")).GET,
  exports: (await import("../../src/app/api/v1/exports/route")).POST,
  events: (await import("../../src/app/api/v1/events/route")).GET,
  recon: await import("../../src/app/api/v1/ads/reconciliations/route"),
  review: (await import("../../src/app/api/v1/ads/reconciliations/[id]/review/route")).POST,
  revoke: (await import("../../src/app/api/v1/auth/sessions/route")).POST,
});
const me = async (r: Awaited<ReturnType<typeof routes>>) => body<MeResponse>(await r.me(get("/me")));
const exportOrders = (r: Awaited<ReturnType<typeof routes>>) => r.exports(send("POST", "/exports", { kind: "orders", filters: { from: "2026-12-01", to: "2026-12-15" } }));

describe("izin gabungan per toko", () => {
  it("satu peran: izin sama dengan sebelumnya", async () => {
    const r = await routes();
    for (const role of ["owner", "finance"] as const) {
      await loginAs(role === "owner" ? OWNER : FINANCE);
      expect((await me(r)).permissions).toEqual(permissionsOf(role));
    }
  });

  it("toko demo: marketing + keuangan; toko B: hanya CS; tidak ada yang merembes", async () => {
    const r = await routes();
    await loginAs(GANDA);
    const demo = await me(r);
    expect(demo.permissions).toEqual(expect.arrayContaining(["ads.read", "experiments.write", "finance.read", "finance.write", "export.create"]));
    expect(demo.permissions).not.toContain("orders.contact.read");
    expect(demo.user.role_label).toBe("Marketing + Keuangan");
    expect((await r.finance(get(`/finance?${RANGE}`))).status).toBe(200);
    expect((await r.ads(get("/ads/insights"))).status).toBe(200);

    await loginAs(GANDA, { store: "store-b" });
    const b = await me(r);
    expect(b.permissions).toEqual(permissionsOf("cs"));
    expect(b.user.role_label).toBe("CS");
    expect((await r.finance(get(`/finance?${RANGE}`))).status).toBe(403);
    expect((await r.ads(get("/ads/insights"))).status).toBe(403);
    expect((await exportOrders(r)).status).toBe(403);
  });

  it("CS + keuangan: daftar order seperti CS, ekspor tanpa identitas penuh, tanpa tandai lunas", async () => {
    const r = await routes();
    await loginAs(CS_KEUANGAN, { mfa: true });
    const perms = (await me(r)).permissions;
    expect(perms).not.toContain("orders.mark_paid");
    const list = await body<{ rows: { contact_label: string }[] }>(await r.orders(get(`/orders?${RANGE}`)));
    const names = [...new Set(list.rows.map((o) => o.contact_label))];
    expect(names.length).toBeGreaterThan(0);
    const res = await exportOrders(r);
    expect(res.status).toBe(200);
    const csv = await res.text();
    for (const n of names) expect(csv, n).not.toContain(n);
    // Pemilik tetap mendapat identitas penuh pada ekspor yang sama.
    await loginAs(OWNER, { mfa: true });
    const full = await (await exportOrders(r)).text();
    expect(names.some((n) => full.includes(n))).toBe(true);
  });

  it("empat mata: orang dengan dua peran tidak bisa meninjau buatannya sendiri", async () => {
    const r = await routes();
    await loginAs(GANDA, { mfa: true });
    const t = (await pool.query<{ s: string; i: string; c: string }>(
      "select coalesce(sum(i.spend),0)::text s, coalesce(sum(i.impressions),0)::text i, coalesce(sum(i.link_clicks),0)::text c from ad_insights i join ad_accounts a on a.id = i.account_id where a.account_ext = '1200000001' and i.report_date between '2026-12-08' and '2026-12-14'",
    )).rows[0]!;
    const created = await r.recon.POST(send("POST", "/ads/reconciliations", { account_ext: "1200000001", from: "2026-12-08", to: "2026-12-14", expected_spend: String(Number(t.s)), expected_impressions: Number(t.i), expected_link_clicks: Number(t.c) }));
    expect(created.status).toBe(201);
    const id = (await body<{ reconciliation: ReconRowDto }>(created)).reconciliation.id;
    const review = () => r.review(send("POST", `/ads/reconciliations/${id}/review`, { decision: "matched", evidence_ref: "ekspor.csv" }), { params: Promise.resolve({ id }) });
    const own = await review();
    expect(own.status).toBe(409);
    expect((await body<ApiError>(own)).error.code).toBe("SAME_USER");
    await loginAs(FINANCE, { mfa: true });
    expect((await review()).status).toBe(200);
  });

  it("SSE: jenis perubahan mengikuti peran toko sesi; perubahan peran memaksa resync", async () => {
    const r = await routes();
    const b = await storeId("store-b");
    await loginAs(GANDA, { store: "store-b" });
    const ctl = new AbortController();
    const res = await r.events(new Request("http://localhost/api/v1/events", { signal: ctl.signal }));
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (cond: () => boolean) => {
      const end = Date.now() + 8000;
      while (!cond()) {
        const { value, done } = await reader.read();
        if (done || Date.now() > end) throw new Error("aliran berakhir sebelum kondisi terpenuhi: " + text);
        text += dec.decode(value, { stream: true });
      }
    };
    const kinds = () => parseSse(text).frames.filter((f) => f.event === "change").flatMap((f) => (JSON.parse(f.data) as { kinds: string[] }).kinds);
    await until(() => text.includes("event: hello"));
    for (const kind of ["ad", "order"] as const) await withTx((tx) => appendOutbox(tx, b, kind, null), pool);
    await until(() => kinds().includes("order"));
    expect(kinds()).not.toContain("ad");
    await pool.query("update access_grants set roles = $3 where user_id = $1 and store_id = $2", [await uid(GANDA), b, ["finance"]]);
    await until(() => text.includes("forbidden_scope"));
    ctl.abort();
    await reader.cancel().catch(() => {});
    await pool.query("update access_grants set roles = $3 where user_id = $1 and store_id = $2", [await uid(GANDA), b, ["cs"]]);
  });

  it("cabut sesi orang lain dibatasi ke pengguna yang punya akses ke toko sesi", async () => {
    const r = await routes();
    await loginAs(OWNER, { mfa: true });
    const revoke = (user_id: string) => r.revoke(send("POST", "/auth/sessions", { user_id }, { origin: "http://localhost", host: "localhost" }));
    expect((await revoke(await uid("cs.b@ngajigaes.test"))).status).toBe(403);
    expect((await revoke(await uid(FINANCE))).status).toBe(200);
  });

  it("peran yang dicabut dari akun hilang di semua toko seketika", async () => {
    const r = await routes();
    await loginAs(GANDA);
    await pool.query("update users set roles = $2 where login = $1", [GANDA, ["marketing", "cs"]]);
    const after = await me(r);
    expect(after.permissions).toEqual(permissionsOf("marketing"));
    await pool.query("update users set roles = $2 where login = $1", [GANDA, ["marketing", "finance", "cs"]]);
  });
});

describe("migrasi 0990 pada data lama", () => {
  it("baris akses lama mendapat peran akun; grant baru tanpa peran mewarisinya; peran tak sah ditolak", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ng-peran-"));
    const db = await tempDatabase(serverUrl);
    try {
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      for (const f of readdirSync(dir)) if (f >= "0990") unlinkSync(join(dir, f));
      await migrate(db.url, { dir });
      const c = await connect(db.url);
      try {
        const s = (await c.query<{ id: string }>("insert into stores (code, name) values ('lama', 'Lama') returning id")).rows[0]!.id;
        for (const [i, role] of ROLES.entries()) {
          const u = (await c.query<{ id: string }>("insert into users (login, display_name, roles) values ($1, $1, $2) returning id", [`lama${i}`, [role]])).rows[0]!.id;
          await c.query("insert into access_grants (user_id, store_id, scope) values ($1, $2, 'store')", [u, s]);
        }
        await migrate(db.url);
        const bad = await c.query("select 1 from access_grants g join users u on u.id = g.user_id where g.roles <> u.roles");
        expect(bad.rowCount).toBe(0);
        const u = (await c.query<{ id: string }>("insert into users (login, display_name, roles) values ('baru', 'baru', $1) returning id", [["cs", "finance"]])).rows[0]!.id;
        const g = await c.query<{ roles: string[] }>("insert into access_grants (user_id, store_id, scope) values ($1, $2, 'store') returning roles", [u, s]);
        expect(g.rows[0]!.roles).toEqual(["cs", "finance"]);
        await expect(c.query("update access_grants set roles = '{admin}'")).rejects.toThrow(/access_grants_roles_check/);
      } finally {
        await c.end();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await db.drop();
    }
  });
});
