// Tes T1.3 dan T1.4 (validasi Scalev nyata, branch hermes/scalev-nyata):
//  - business.test_event tanpa tanda tangan → 200 test_ok dan TIDAK menulis apa pun.
//  - business.test_event dengan tanda tangan salah → ditolak.
//  - rute /api/webhooks/orderscalev menolak 503 saat tidak ada koneksi live, dan menolak
//    409 saat ada lebih dari satu koneksi Scalev live (tidak diam-diam memilih satu).
import { Buffer } from "node:buffer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneSeeded, count, signedHeaders, uid, type ScalevCtx } from "./scalev-helpers";

process.env.APP_MODE = "test";
let ctx: ScalevCtx;

beforeAll(async () => {
  ctx = await cloneSeeded();
  process.env.DATABASE_URL = ctx.url;
});
afterAll(async () => {
  const { closePool } = await import("../../src/server/db/pool");
  await closePool();
  await ctx.drop();
});

const testEventBody = (): Buffer => Buffer.from(JSON.stringify({ event: "business.test_event", unique_id: uid("test"), created_at: "2026-12-19T10:00:00Z", data: {} }), "utf8");

describe("business.test_event tanpa tanda tangan: tidak menulis apa pun", () => {
  it("membalas 200 test_ok dan tidak ada baris baru di inbox/orders/jobs/outbox/audit", async () => {
    const before = {
      inbox: await count(ctx, "select 1 from event_inbox"),
      orders: await count(ctx, "select 1 from orders"),
      jobs: await count(ctx, "select 1 from jobs"),
      outbox: await count(ctx, "select 1 from change_outbox"),
      audit: await count(ctx, "select 1 from audit_log"),
    };
    const { receiveScalevWebhook } = await import("../../src/server/scalev/webhook");
    const r = await receiveScalevWebhook(
      { pool: ctx.pool, mode: "test" },
      { connectionId: ctx.demo.connectionId, rawBody: testEventBody(), signatureHeaders: new Headers() },
    );
    expect(r).toEqual({ status: 200, body: { status: "test_ok" } });

    expect(await count(ctx, "select 1 from event_inbox")).toBe(before.inbox);
    expect(await count(ctx, "select 1 from orders")).toBe(before.orders);
    expect(await count(ctx, "select 1 from jobs")).toBe(before.jobs);
    expect(await count(ctx, "select 1 from change_outbox")).toBe(before.outbox);
    expect(await count(ctx, "select 1 from audit_log")).toBe(before.audit);
  });

  it("business.test_event dengan tanda tangan salah tetap ditolak 401", async () => {
    const { receiveScalevWebhook } = await import("../../src/server/scalev/webhook");
    const raw = testEventBody();
    const wrong = signedHeaders(raw, "kunci-palsu-yang-salah-0000000000");
    const r = await receiveScalevWebhook({ pool: ctx.pool, mode: "test" }, { connectionId: ctx.demo.connectionId, rawBody: raw, signatureHeaders: wrong });
    expect(r.status).toBe(401);
  });
});

describe("rute /api/webhooks/orderscalev: ambiguitas koneksi live", () => {
  const call = async (init: RequestInit = {}) => {
    const { POST } = await import("../../src/app/api/webhooks/orderscalev/route");
    const req = new Request("http://127.0.0.1:3100/api/webhooks/orderscalev", { method: "POST", ...init });
    return POST(req);
  };

  it("seed memakai koneksi simulasi → rute fixed tidak menemukan koneksi live: 503 (bukan 409)", async () => {
    const r = await call({ body: new Uint8Array(testEventBody()), headers: { "content-type": "application/json" } });
    expect(r.status).toBe(503);
  });

  it("dua koneksi Scalev live: 409 AMBIGUOUS_CONNECTION (tidak diam-diam memilih satu)", async () => {
    await ctx.pool.query(`insert into connections (store_id, provider, external_account, mode, status, secret_ref, webhook_secret_ref)
      values ($1, 'scalev', 'ambig-live-1', 'live', 'pending_validation', 'env:NG_TEST_SCALEV_SECRET', 'env:NG_TEST_SCALEV_SECRET')`, [ctx.demo.storeUuid]);
    await ctx.pool.query(`insert into connections (store_id, provider, external_account, mode, status, secret_ref, webhook_secret_ref)
      values ($1, 'scalev', 'ambig-live-2', 'live', 'pending_validation', 'env:NG_TEST_SCALEV_SECRET', 'env:NG_TEST_SCALEV_SECRET')`, [ctx.storeB.storeUuid]);
    const r = await call({ body: new Uint8Array(testEventBody()), headers: { "content-type": "application/json" } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ status: "lebih_dari_satu_koneksi_scalev_live", code: "AMBIGUOUS_CONNECTION" });
  });
});