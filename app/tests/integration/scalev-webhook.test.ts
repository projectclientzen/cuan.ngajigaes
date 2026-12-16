import { Buffer } from "node:buffer";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { computeSignature, signatureScheme } from "../../src/server/scalev/signature";
import { isJsonContentType, MAX_WEBHOOK_BYTES, readBodyLimited, receiveScalevWebhook } from "../../src/server/scalev/webhook";
import { bytes } from "../fixtures/scalev/builders";
import { cloneSeeded, count, eventIdOf, fx, receive, signedHeaders, TEST_SECRET, uid, type ScalevCtx } from "./scalev-helpers";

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

const inboxRows = (unique: string) => count(ctx, "select 1 from event_inbox where external_event_id = $1", [unique]);

describe("webhook Scalev: simpan lalu balas", () => {
  it("event valid: baris inbox + pekerjaan inbox dibuat bersama, balas 200 diterima", async () => {
    const body = fx("order-created", uid("O"));
    const r = await receive(ctx, body);
    expect(r).toEqual({ status: 200, body: { status: "diterima" } });
    const id = await eventIdOf(ctx, String(body.unique_id));
    const row = (await ctx.pool.query("select state, signature_valid, kind, source, payload_sha256, occurred_at from event_inbox where id = $1", [id])).rows[0];
    expect(row).toMatchObject({ state: "received", signature_valid: true, kind: "order.created", source: "scalev" });
    expect(row.payload_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.occurred_at.toISOString()).toBe("2026-12-10T02:00:00.000Z");
    const jobs = (await ctx.pool.query("select queue, kind, dedupe_key, state, store_id::text from jobs where dedupe_key = $1", [`inbox:${id}`])).rows;
    expect(jobs).toEqual([{ queue: "inbox", kind: "event.apply", dedupe_key: `inbox:${id}`, state: "queued", store_id: ctx.demo.storeUuid }]);
  });

  it("duplikat: tetap 200, tanpa baris atau pekerjaan baru", async () => {
    const body = fx("order-created", uid("O"));
    expect((await receive(ctx, body)).body.status).toBe("diterima");
    const again = await receive(ctx, body);
    expect(again).toEqual({ status: 200, body: { status: "duplikat" } });
    expect(await inboxRows(String(body.unique_id))).toBe(1);
    const id = await eventIdOf(ctx, String(body.unique_id));
    expect(await count(ctx, "select 1 from jobs where dedupe_key = $1", [`inbox:${id}`])).toBe(1);
  });

  it("ID event yang sama di toko lain tidak bertabrakan (kunci unik per koneksi/toko)", async () => {
    const body = fx("order-created", uid("O"));
    expect((await receive(ctx, body)).status).toBe(200);
    const b = await receive(ctx, body, { connectionId: ctx.storeB.connectionId });
    expect(b.body.status).toBe("diterima");
    expect(await inboxRows(String(body.unique_id))).toBe(2);
  });

  it("enqueue gagal: inbox ikut batal dan balasan bukan 2xx (kegagalan melempar)", async () => {
    const real = ctx.pool;
    const failing = {
      query: real.query.bind(real),
      connect: async () => {
        const c = await real.connect();
        const q = c.query.bind(c) as (...a: unknown[]) => unknown;
        return new Proxy(c, {
          get(t, p) {
            if (p === "query") {
              return (...a: unknown[]) => (typeof a[0] === "string" && a[0].includes("insert into jobs") ? Promise.reject(new Error("disk penuh (simulasi)")) : q(...a));
            }
            const v = Reflect.get(t, p) as unknown;
            return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(t) : v;
          },
        });
      },
    } as unknown as Pool;
    const body = fx("order-created", uid("O"));
    const raw = bytes(body);
    await expect(
      receiveScalevWebhook({ pool: failing, mode: "test" }, { connectionId: ctx.demo.connectionId, rawBody: raw, signatureHeaders: signedHeaders(raw) }),
    ).rejects.toThrow("disk penuh");
    expect(await inboxRows(String(body.unique_id))).toBe(0);
    // penyedia mengulang: sekarang berhasil
    expect((await receive(ctx, body)).body.status).toBe("diterima");
  });
});

describe("webhook Scalev: tanda tangan", () => {
  it("tanda tangan salah: 401, dikarantina (signature_valid=false), tanpa pekerjaan", async () => {
    const body = fx("payment-received", uid("O"));
    const before = await count(ctx, "select 1 from jobs");
    const r = await receive(ctx, body, { secret: "rahasia-lain-yang-salah-0000000000" });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("SIGNATURE_INVALID");
    const q = (await ctx.pool.query("select state, signature_valid, kind, payload from event_inbox where state = 'quarantined' and signature_valid = false order by received_at desc limit 1")).rows[0];
    expect(q.kind).toBe("unverified");
    // isi dari pihak tak terverifikasi tidak disimpan (tidak ada data pelanggan di karantina)
    expect(JSON.stringify(q.payload)).not.toContain("Pelanggan");
    expect(await count(ctx, "select 1 from jobs")).toBe(before);
    expect(await inboxRows(String(body.unique_id))).toBe(0);
  });

  it("tanpa header tanda tangan: 401", async () => {
    const r = await receive(ctx, fx("order-created", uid("O")), { headers: new Headers() });
    expect(r.status).toBe(401);
  });

  it("ID event palsu bertanda tangan salah tidak memblokir event asli dengan ID sama", async () => {
    const eventId = uid("evt");
    const forged = fx("order-created", uid("O"), eventId);
    expect((await receive(ctx, forged, { secret: "rahasia-penyerang-0000000000000" })).status).toBe(401);
    const real = fx("order-created", uid("O"), eventId);
    expect(await receive(ctx, real)).toEqual({ status: 200, body: { status: "diterima" } });
  });

  it("tanda tangan dihitung pada isi mentah: spasi berbeda = tanda tangan tidak cocok", async () => {
    const body = fx("order-created", uid("O"));
    const compact = Buffer.from(JSON.stringify(body), "utf8");
    const spaced = Buffer.from(JSON.stringify(body, null, 2), "utf8");
    expect((await receive(ctx, spaced, { headers: signedHeaders(compact) })).status).toBe(401);
    expect((await receive(ctx, spaced, { headers: signedHeaders(spaced) })).status).toBe(200);
  });

  it("skema dapat diganti lewat env tanpa ubah kode (hex + awalan)", async () => {
    const scheme = { ...signatureScheme(), encoding: "hex" as const, prefix: "sha256=", header: "x-tanda" };
    const body = bytes(fx("order-created", uid("O")));
    const sig = computeSignature(TEST_SECRET, body, scheme);
    const ok = await receiveScalevWebhook({ pool: ctx.pool, mode: "test", scheme }, { connectionId: ctx.demo.connectionId, rawBody: body, signatureHeaders: new Headers({ "x-tanda": sig }) });
    expect(ok.status).toBe(200);
    const bad = await receiveScalevWebhook({ pool: ctx.pool, mode: "test" }, { connectionId: ctx.demo.connectionId, rawBody: body, signatureHeaders: new Headers({ "x-tanda": sig }) });
    expect(bad.status).toBe(401);
  });
});

describe("webhook Scalev: mode, koneksi dan rahasia", () => {
  it("demo: nonaktif (404); koneksi tidak dikenal atau UUID rusak: 404", async () => {
    const body = fx("order-created", uid("O"));
    expect((await receive(ctx, body, { mode: "demo" })).status).toBe(404);
    expect((await receive(ctx, body, { connectionId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
    expect((await receive(ctx, body, { connectionId: "bukan-uuid" })).status).toBe(404);
  });

  it("simulasi dan live tidak bercampur: koneksi simulasi di mode live = 404, koneksi live di mode test = 404", async () => {
    const body = fx("order-created", uid("O"));
    expect((await receive(ctx, body, { mode: "live" })).status).toBe(404);
    const live = await ctx.pool.query<{ id: string }>(
      `insert into connections (store_id, provider, external_account, mode, status, secret_ref, webhook_secret_ref)
       values ($1, 'scalev', 'akun-live-uji', 'live', 'pending_validation', 'env:NG_TEST_SCALEV_SECRET', 'env:NG_TEST_SCALEV_SECRET') returning id::text`,
      [ctx.demo.storeUuid],
    );
    expect((await receive(ctx, body, { connectionId: live.rows[0]!.id, mode: "test" })).status).toBe(404);
    // di mode live koneksi live tetap menolak tanda tangan salah
    expect((await receive(ctx, body, { connectionId: live.rows[0]!.id, mode: "live", secret: "salah-salah-salah-salah-0000" })).status).toBe(401);
    expect((await receive(ctx, body, { connectionId: live.rows[0]!.id, mode: "live" })).status).toBe(200);
  });

  it("live tanpa rahasia webhook: tertutup (503), tidak ada yang tersimpan", async () => {
    const live = await ctx.pool.query<{ id: string }>(
      `insert into connections (store_id, provider, external_account, mode, status, secret_ref)
       values ($1, 'scalev', 'akun-live-tanpa-webhook', 'live', 'pending_validation', 'env:NG_TEST_SCALEV_SECRET') returning id::text`,
      [ctx.demo.storeUuid],
    );
    const body = fx("order-created", uid("O"));
    const r = await receive(ctx, body, { connectionId: live.rows[0]!.id, mode: "live" });
    expect(r).toMatchObject({ status: 503, body: { code: "SECRET_MISSING" } });
    expect(await inboxRows(String(body.unique_id))).toBe(0);
  });

  it("referensi rahasia tidak terselesaikan atau terlalu pendek: 503", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ng-secrets-"));
    vi.stubEnv("NG_SECRETS_DIR", dir);
    try {
      await ctx.pool.query("update connections set webhook_secret_ref = null where id = $1", [ctx.storeB.connectionId]); // bawaan: berkas lokal yang tidak ada
      const body = fx("order-created", uid("O"));
      expect((await receive(ctx, body, { connectionId: ctx.storeB.connectionId })).status).toBe(503);
      await ctx.pool.query("update connections set webhook_secret_ref = 'env:NG_TEST_PENDEK' where id = $1", [ctx.storeB.connectionId]);
      vi.stubEnv("NG_TEST_PENDEK", "pendek");
      expect((await receive(ctx, body, { connectionId: ctx.storeB.connectionId, secret: "pendek" })).status).toBe(503);
      expect(await inboxRows(String(body.unique_id))).toBe(0);
    } finally {
      vi.unstubAllEnvs();
      await ctx.pool.query("update connections set webhook_secret_ref = 'env:NG_TEST_SCALEV_SECRET' where id = $1", [ctx.storeB.connectionId]);
    }
  });

  it("rahasia bawaan simulasi dibaca dari berkas lokal yang diabaikan git", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "ng-secrets-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "sim-scalev-webhook"), "rahasia-berkas-lokal-" + "z".repeat(20) + "\n");
    vi.stubEnv("NG_SECRETS_DIR", dir);
    try {
      await ctx.pool.query("update connections set webhook_secret_ref = null where id = $1", [ctx.storeB.connectionId]);
      const body = fx("order-created", uid("O"));
      const r = await receive(ctx, body, { connectionId: ctx.storeB.connectionId, secret: "rahasia-berkas-lokal-" + "z".repeat(20) });
      expect(r.status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
      await ctx.pool.query("update connections set webhook_secret_ref = 'env:NG_TEST_SCALEV_SECRET' where id = $1", [ctx.storeB.connectionId]);
    }
  });
});

describe("webhook Scalev: isi cacat", () => {
  it("tanda tangan sah tetapi bukan JSON / tanpa unique_id: 422, karantina, tanpa pekerjaan", async () => {
    const before = await count(ctx, "select 1 from jobs");
    expect((await receive(ctx, "ini bukan json {")).status).toBe(422);
    const noId = await receive(ctx, fx("malformed-no-unique-id", uid("O")));
    expect(noId).toMatchObject({ status: 422, body: { code: "PAYLOAD_INVALID" } });
    expect(await count(ctx, "select 1 from jobs")).toBe(before);
    expect(await count(ctx, "select 1 from event_inbox where state = 'quarantined' and signature_valid = true and kind = 'malformed'")).toBeGreaterThanOrEqual(2);
  });
});

describe("rute HTTP /api/webhooks/scalev/[connection]", () => {
  const call = async (path: string, init: RequestInit & { connection?: string } = {}) => {
    const { POST } = await import("../../src/app/api/webhooks/scalev/[connection]/route");
    const { connection, ...rest } = init;
    const req = new Request(`http://127.0.0.1:3100/api/webhooks/scalev/${path}`, { method: "POST", ...rest });
    return POST(req, { params: Promise.resolve({ connection: connection ?? path }) });
  };

  it("content-type salah: 415; badan melewati batas: 413 (header dan aliran tanpa content-length)", async () => {
    const raw = bytes(fx("order-created", uid("O")));
    const hdr = (extra: Record<string, string> = {}) => ({ ...Object.fromEntries(signedHeaders(raw).entries()), ...extra });
    expect((await call(ctx.demo.connectionId, { body: new Uint8Array(raw), headers: hdr({ "content-type": "text/plain" }) })).status).toBe(415);
    expect((await call(ctx.demo.connectionId, { body: new Uint8Array(raw), headers: hdr({ "content-type": "application/json", "content-length": String(MAX_WEBHOOK_BYTES + 1) }) })).status).toBe(413);
    const big = new Uint8Array(MAX_WEBHOOK_BYTES + 10).fill(65);
    const stream = new ReadableStream({ start(c) { c.enqueue(big); c.close(); } });
    expect((await call(ctx.demo.connectionId, { body: stream, headers: hdr({ "content-type": "application/json" }), duplex: "half" } as RequestInit)).status).toBe(413);
  });

  it("alur lengkap lewat rute (mode test dari env): 200 lalu duplikat 200", async () => {
    const body = fx("order-created", uid("O"));
    const raw = bytes(body);
    const init = { body: new Uint8Array(raw), headers: { "content-type": "application/json; charset=utf-8", ...Object.fromEntries(signedHeaders(raw).entries()) } };
    const a = await call(ctx.demo.connectionId, init);
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual({ status: "diterima" });
    expect(a.headers.get("cache-control")).toBe("no-store");
    const b = await call(ctx.demo.connectionId, init);
    expect(b.status).toBe(200);
    expect(await b.json()).toEqual({ status: "duplikat" });
    expect((await call("bukan-uuid", { body: new Uint8Array(raw), headers: init.headers })).status).toBe(404);
  });

  it("mode demo: rute nonaktif (404) tanpa menyentuh DB", async () => {
    vi.resetModules();
    vi.stubEnv("APP_MODE", "demo");
    try {
      const { POST } = await import("../../src/app/api/webhooks/scalev/[connection]/route");
      const raw = bytes(fx("order-created", uid("O")));
      const req = new Request("http://127.0.0.1:3100/api/webhooks/scalev/x", { method: "POST", body: new Uint8Array(raw), headers: { "content-type": "application/json" } });
      expect((await POST(req, { params: Promise.resolve({ connection: ctx.demo.connectionId }) })).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("util", () => {
  it("isJsonContentType dan readBodyLimited", async () => {
    expect(isJsonContentType("application/json")).toBe(true);
    expect(isJsonContentType("Application/JSON; charset=utf-8")).toBe(true);
    expect(isJsonContentType("application/jsonx")).toBe(false);
    expect(isJsonContentType(null)).toBe(false);
    const ok = await readBodyLimited(new Request("http://x", { method: "POST", body: "halo" }), 10);
    expect(Buffer.isBuffer(ok) && ok.toString()).toBe("halo");
    expect(await readBodyLimited(new Request("http://x", { method: "POST", body: "terlalu panjang" }), 5)).toBe("too_large");
  });
});
