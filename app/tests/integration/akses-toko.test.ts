// U12/F13: isolasi toko dan izin pada tingkat rute HTTP (mode test, PostgreSQL). Sesi diganti dengan fakeSession
// berisi `sid` dari login sungguhan; keabsahan, peran dan grant tetap dibaca dari DB pada setiap permintaan.
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { loginWithPassword } from "../../src/server/auth-login";
import { lolosMfa, fakeSession, get, MFA_KEY, newPool, send, useTestMode, type FakeSession } from "./auth-helpers";

const sess = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/server/session", () => ({ getSession: async () => sess.current }));

const seededUrl = inject("seededUrl");
const pw = inject("seedPasswords");
const CS = "cs@ngajigaes.test";
const CS_B = "cs.b@ngajigaes.test";
const OWNER = "owner@ngajigaes.test";

let pool: Pool;
beforeAll(() => {
  useTestMode(seededUrl);
  pool = newPool(seededUrl);
});
afterAll(async () => {
  sess.current = null;
  await pool.end();
  const { getPool } = await import("../../src/server/db/pool");
  await getPool().end().catch(() => {});
});

async function loginAs(login: string): Promise<FakeSession> {
  const r = await loginWithPassword(pool, { login, password: pw[login]!, ip: null, userAgent: "vitest", mfaKey: MFA_KEY });
  if (r.status !== "ok") throw new Error("login gagal: " + r.status);
  const s = fakeSession();
  s.sid = r.sessionId;
  sess.current = s;
  await lolosMfa(pool, r.sessionId);
  return s;
}

const routes = async () => ({
  orders: (await import("../../src/app/api/v1/orders/route")).GET,
  overview: (await import("../../src/app/api/v1/overview/route")).GET,
  exports: (await import("../../src/app/api/v1/exports/route")).POST,
  store: (await import("../../src/app/api/v1/session/store/route")).POST,
});

// Batas waktu dari jam DATABASE, bukan jam Node: Date memotong ke milidetik sehingga baris audit permintaan sebelumnya
// yang ditulis dalam milidetik yang sama ikut terhitung (sebelumnya gagal sekitar 1 dari 10 run dengan "length 1 but got 2").
const dbNow = async () => (await pool.query("select clock_timestamp() as t")).rows[0].t as Date;
const denied = async (since: Date) =>
  (await pool.query("select * from audit_log where action = 'access.denied' and at >= $1 order by at", [since])).rows;
const PII = /ngajigaes\.test|@|\b08\d{8,}|\+62|NG\d{4}/;
const dateRange = "from=2026-12-01&to=2026-12-15";

describe("U12/F13 (a): toko lain lewat parameter atau header ditolak 403 FORBIDDEN_STORE", () => {
  it("GET orders, overview dan POST exports dengan ?store_id=store-b / x-store-id", async () => {
    const r = await routes();
    await loginAs(CS);
    // kontrol positif: tanpa menyebut toko lain, order toko sendiri terbaca
    const own = await r.orders(get(`/orders?${dateRange}`));
    expect(own.status).toBe(200);
    const sameStore = await r.orders(get(`/orders?${dateRange}&store_id=store-demo`));
    expect(sameStore.status).toBe(200);

    const since = await dbNow();
    const cases: [string, Promise<Response>][] = [
      ["orders ?store_id", r.orders(get(`/orders?${dateRange}&store_id=store-b`))],
      ["orders header", r.orders(get(`/orders?${dateRange}`, { "x-store-id": "store-b" }))],
      ["overview ?store_id", r.overview(get(`/overview?${dateRange}&store_id=store-b`))],
      ["overview header", r.overview(get(`/overview?${dateRange}`, { "x-store-id": "store-b" }))],
      ["exports ?store_id", r.exports(send("POST", "/exports?store_id=store-b", { kind: "orders", filters: {} }))],
      ["exports header", r.exports(send("POST", "/exports", { kind: "orders", filters: {} }, { "x-store-id": "store-b" }))],
    ];
    for (const [label, p] of cases) {
      const res = await p;
      expect(res.status, label).toBe(403);
      const text = await res.text();
      expect(JSON.parse(text).error.code, label).toBe("FORBIDDEN_STORE");
      expect(text, label).not.toMatch(PII);
      expect(text, label).not.toMatch(/"(orders|total|rows|data)"/);
    }

    const rows = await denied(since);
    expect(rows).toHaveLength(cases.length);
    for (const row of rows) {
      expect(row.entity).toBe("store");
      expect(row.entity_id).toBe("store-b");
      expect(row.actor_id).not.toBeNull();
      expect(JSON.stringify(row)).not.toMatch(PII);
    }
  });

  it("pemilik dengan grant dua toko pun hanya melihat toko sesi; menyebut toko lain tanpa ganti toko resmi tetap 403", async () => {
    const r = await routes();
    await loginAs(OWNER);
    const res = await r.orders(get(`/orders?${dateRange}&store_id=store-b`));
    expect(res.status).toBe(403);
  });
});

describe("U12/F13 (b): POST /session/store ke toko tanpa grant", () => {
  it("CS toko demo → store-b 403, toko sesi tidak berubah, audit access.denied tanpa PII", async () => {
    const r = await routes();
    const s = await loginAs(CS);
    const since = await dbNow();
    const before = (await pool.query("select store_id from auth_sessions where id = $1", [s.sid])).rows[0].store_id;
    const res = await r.store(send("POST", "/session/store", { store_id: "store-b" }));
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe("FORBIDDEN_STORE");
    expect(text).not.toMatch(PII);
    expect((await pool.query("select store_id from auth_sessions where id = $1", [s.sid])).rows[0].store_id).toBe(before);
    const rows = await denied(since);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity: "store", entity_id: "store-b" });
    expect(JSON.stringify(rows[0])).not.toMatch(PII);
    // toko yang tidak ada memberi respons yang sama persis (tidak membocorkan keberadaan toko)
    const ghost = await r.store(send("POST", "/session/store", { store_id: "store-tidak-ada" }));
    expect(ghost.status).toBe(403);
    expect(JSON.parse(await ghost.text())).toEqual(JSON.parse(text));
  });

  it("arah sebaliknya: CS khusus store-b tidak bisa masuk store-demo; pemilik dua toko bisa berpindah (kontrol positif)", async () => {
    const r = await routes();
    await loginAs(CS_B);
    expect((await r.store(send("POST", "/session/store", { store_id: "store-demo" }))).status).toBe(403);
    await loginAs(OWNER);
    const ok = await r.store(send("POST", "/session/store", { store_id: "store-b" }));
    expect(ok.status).toBe(200);
    expect((await r.orders(get(`/orders?${dateRange}&store_id=store-demo`))).status).toBe(403); // kini toko sesi = store-b
    expect((await r.store(send("POST", "/session/store", { store_id: "store-demo" }))).status).toBe(200);
  });
});

describe("U12/F13 (c): CS tidak bisa ekspor atau aksi sensitif", () => {
  it("POST /exports oleh CS 403 FORBIDDEN, tanpa data, tercatat sebagai izin tidak cukup", async () => {
    const r = await routes();
    await loginAs(CS);
    for (const kind of ["orders", "ads", "overview"]) {
      const since = await dbNow();
      const res = await r.exports(send("POST", "/exports", { kind, filters: {} }));
      expect(res.status, kind).toBe(403);
      expect(res.headers.get("content-type")).not.toMatch(/csv/);
      expect(res.headers.get("content-disposition")).toBeNull();
      const text = await res.text();
      expect(JSON.parse(text).error.code).toBe("FORBIDDEN");
      expect(text, kind).not.toMatch(PII);
      expect(text, kind).not.toMatch(/Cakupan|Revisi|\d{6,}/);
      const rows = await denied(since);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ entity: "permission", entity_id: "export.create" });
      expect(JSON.stringify(rows[0])).not.toMatch(PII);
    }
    // tidak ada baris sensitive.access: izin ditolak sebelum langkah MFA
    expect((await pool.query("select 1 from audit_log where action = 'sensitive.access' and entity_id = 'export.create'")).rowCount).toBe(0);
  });

  it("keuangan: izin finance.read/orders.mark_paid tidak dimiliki CS (API keuangan baru di P3, diuji lewat peran)", async () => {
    const { ctxCan, currentContext } = await import("../../src/server/auth");
    await loginAs(CS);
    const ctx = (await currentContext())!;
    expect(ctx.role).toBe("cs");
    for (const p of ["finance.read", "orders.mark_paid", "export.create", "settings.write", "access.manage", "targets.write"] as const) expect(ctxCan(ctx, p), p).toBe(false);
  });

  it("sesi tanpa login: 401 pada semua rute, tidak ada data", async () => {
    const r = await routes();
    sess.current = fakeSession();
    expect((await r.orders(get(`/orders?${dateRange}`))).status).toBe(401);
    expect((await r.exports(send("POST", "/exports", { kind: "orders", filters: {} }))).status).toBe(401);
  });
});
