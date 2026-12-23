// Bantuan tes Scalev: salin DB seed ke DB sementara per berkas (agar tes tidak mengubah data tes lain),
// koneksi uji bertanda tangan, dan pengiriman webhook ke inti penerima.
import { randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
import { inject } from "vitest";
import { databaseName, withDatabase } from "../../src/server/db/url";
import { applyInboxEvent, type ApplyDeps, type InboxOutcome } from "../../src/server/scalev/apply";
import { computeSignature, signatureScheme } from "../../src/server/scalev/signature";
import { receiveScalevWebhook, type WebhookResult } from "../../src/server/scalev/webhook";
import { loadFixture, type Json } from "../fixtures/scalev/builders";
import { sleep } from "./helpers";
import { asRole } from "./roles-helpers";

export const TEST_SECRET = "rahasia-uji-webhook-" + "k".repeat(24);
process.env.NG_TEST_SCALEV_SECRET = TEST_SECRET;

export interface ScalevCtx {
  /** Koneksi sebagai peran aplikasi: dipakai kode yang diuji. */
  pool: Pool;
  url: string;
  /** Superuser: hanya untuk fixture dan pemeriksaan yang butuh DDL atau mengubah tabel append-only. */
  admin: Pool;
  adminUrl: string;
  /** Peran worker: satu-satunya yang boleh memanggil pembersih retensi. */
  worker: Pool;
  dbName: string;
  demo: { connectionId: string; storeUuid: string };
  storeB: { connectionId: string; storeUuid: string };
  drop: () => Promise<void>;
}

/** Salin DB seed (template) ke DB baru. Tes berjalan serial, jadi template tidak sedang dipakai. */
export async function cloneSeeded(): Promise<ScalevCtx> {
  const seeded = inject("seededAdminUrl");
  const server = inject("serverUrl");
  const dbName = `ng_sv_${process.pid}_${randomBytes(3).toString("hex")}`;
  const admin = new Client({ connectionString: withDatabase(server, "postgres") });
  await admin.connect();
  try {
    for (let i = 0; ; i++) {
      try {
        await admin.query(`create database ${dbName} template ${databaseName(seeded)}`);
        // Hak tingkat database tidak ikut tersalin dari template.
        await admin.query(`revoke temporary on database ${dbName} from public`);
        break;
      } catch (e) {
        if (i >= 20) throw e;
        await sleep(500); // template masih dipakai sesi lain: coba lagi
      }
    }
  } finally {
    await admin.end();
  }
  const adminUrl = withDatabase(server, dbName);
  const url = asRole(adminUrl, "app");
  const pool = new Pool({ connectionString: url, max: 10 });
  await pool.query("update connections set webhook_secret_ref = 'env:NG_TEST_SCALEV_SECRET' where provider = 'scalev'");
  const conns = await pool.query<{ code: string; id: string; store_id: string }>(
    "select s.code, c.id::text, c.store_id::text from connections c join stores s on s.id = c.store_id where c.provider = 'scalev'",
  );
  const pick = (code: string) => {
    const r = conns.rows.find((x) => x.code === code)!;
    return { connectionId: r.id, storeUuid: r.store_id };
  };
  const ctx: ScalevCtx = {
    pool, url, admin: new Pool({ connectionString: adminUrl, max: 4 }), adminUrl,
    worker: new Pool({ connectionString: asRole(adminUrl, "worker"), max: 4 }), dbName, demo: pick("store-demo"), storeB: pick("store-b"),
    drop: async () => {
      await pool.end();
      await ctx.admin.end();
      await ctx.worker.end();
      const a = new Client({ connectionString: withDatabase(server, "postgres") });
      await a.connect();
      await a.query(`drop database if exists ${dbName} with (force)`);
      await a.end();
    },
  };
  return ctx;
}

export const bodyBytes = (o: unknown): Buffer => (Buffer.isBuffer(o) ? o : Buffer.from(typeof o === "string" ? o : JSON.stringify(o), "utf8"));

export function signedHeaders(raw: Buffer, secret = TEST_SECRET): Headers {
  const scheme = signatureScheme();
  return new Headers({ [scheme.header]: computeSignature(secret, raw, scheme) });
}

export function receive(ctx: ScalevCtx, body: unknown, opts: { connectionId?: string; secret?: string; headers?: Headers; mode?: "test" | "live" | "demo" } = {}): Promise<WebhookResult> {
  const raw = bodyBytes(body);
  return receiveScalevWebhook(
    { pool: ctx.pool, mode: opts.mode ?? "test" },
    { connectionId: opts.connectionId ?? ctx.demo.connectionId, rawBody: raw, signatureHeaders: opts.headers ?? signedHeaders(raw, opts.secret) },
  );
}

export async function eventIdOf(ctx: ScalevCtx, uniqueId: string, connectionId = ctx.demo.connectionId): Promise<string> {
  const r = await ctx.pool.query<{ id: string }>("select id::text from event_inbox where connection_id = $1 and external_event_id = $2", [connectionId, uniqueId]);
  if (r.rows.length !== 1) throw new Error(`Event ${uniqueId} tidak ada di inbox`);
  return r.rows[0]!.id;
}

let seq = 0;
export const uid = (p: string) => `${p}-${process.pid}-${Date.now().toString(36)}-${++seq}`;

/** Kirim lewat webhook (harus 200 diterima) lalu terapkan langsung (tanpa worker). */
export async function ingest(ctx: ScalevCtx, body: Json, deps: ApplyDeps = {}, connectionId = ctx.demo.connectionId): Promise<InboxOutcome> {
  const r = await receive(ctx, body, { connectionId });
  if (r.status !== 200) throw new Error(`Webhook ditolak ${r.status} ${JSON.stringify(r.body)}`);
  return applyInboxEvent(ctx.pool, await eventIdOf(ctx, String(body.unique_id), connectionId), deps);
}

export const fx = (name: string, order: string, event = uid("evt"), patch: { envelope?: Json; data?: Json } = {}): Json => loadFixture(name, { order, event }, patch);

export async function orderRow(ctx: ScalevCtx, externalId: string, storeUuid = ctx.demo.storeUuid) {
  const r = await ctx.pool.query(
    `select id::text, order_status, payment_status, paid_at, settled_at, goods_net::int8::text as goods_net, invoice_total::int8::text as invoice_total,
            last_event_at, paid_on::text as paid_on, ordered_on::text as ordered_on, paid_at_missing, contact_id::text
       from orders where store_id = $1 and external_id = $2`,
    [storeUuid, externalId],
  );
  return r.rows[0] as undefined | {
    id: string; order_status: string; payment_status: string; paid_at: Date | null; settled_at: Date | null; goods_net: string; invoice_total: string;
    last_event_at: Date | null; paid_on: string | null; ordered_on: string; paid_at_missing: boolean; contact_id: string | null;
  };
}

export async function count(ctx: ScalevCtx, sql: string, values: unknown[] = []): Promise<number> {
  const r = await ctx.pool.query<{ n: string }>(`select count(*)::text as n from (${sql}) t`, values);
  return Number(r.rows[0]!.n);
}

export async function maxRevision(ctx: ScalevCtx, storeUuid = ctx.demo.storeUuid): Promise<number> {
  const r = await ctx.pool.query<{ m: string | null }>("select max(revision)::text as m from change_outbox where store_id = $1", [storeUuid]);
  return Number(r.rows[0]!.m ?? 0);
}

export async function postpurchaseJobs(ctx: ScalevCtx, orderId: string): Promise<number> {
  return count(ctx, "select 1 from jobs where queue = 'outbox' and dedupe_key = $1", [`postpurchase:${orderId}`]);
}
