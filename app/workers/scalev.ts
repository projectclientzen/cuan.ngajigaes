// Handler pekerjaan Scalev (didaftarkan saat modul ini diimpor oleh workers/index.ts).
//   inbox:event.apply         terapkan satu event event_inbox (payload {eventId})
//   reconcile:orders.sync     rekonsiliasi/backfill lewat API baca (payload {connectionId, kind, from?, to?});
//                             kind 'nightly' dijadwalkan tiap 02.30 WIB di live
//   reconcile:order.verify    periksa ulang satu order yang statusnya konflik (payload {externalId})
//   reconcile:catalog.sync    sinkron katalog Scalev harian ke products/product_map (hanya dijadwalkan di live)
//   reconcile:pixel.audit     audit pixel Scalev harian, agregat saja (hanya dijadwalkan di live)
//   outbox:order.postpurchase mengantrekan satu pesan pascapembelian (tabel messages, dedup `postpurchase:<orderId>`) ke
//                             pengendali kirim WooWa (tiruan). Job dibuat sekali per order saat paid pertama.
// Tanpa panggilan keluar: klien baca dipilih per koneksi (simulasi = sumber sintetis; live terkunci).
import { wibDate } from "../src/domain/metrics";
import { scheduleSlot } from "../src/domain/retention";
import { enqueue, type JobRow } from "../src/server/db/jobs";
import { getPool } from "../src/server/db/pool";
import { maybeOne, rows, withTx } from "../src/server/db/tx";
import type { Pool } from "pg";
import { getEnv, type Env } from "../src/server/env";
import { applyInboxEvent, applySnapshot, type ApplyDeps } from "../src/server/scalev/apply";
import { sinkronSemuaToko } from "../src/server/scalev/catalog-sync";
import { auditPixelSemuaToko } from "../src/server/scalev/pixel-audit";
import { DetailUnavailableError } from "../src/server/scalev/errors";
import { createReadClientForConnection, type ScalevReadClient } from "../src/server/scalev/read-client";
import { runScalevReconcile, type SyncKind } from "../src/server/scalev/reconcile";
import { enqueuePostpurchase } from "../src/server/woowa/pg-outbound";
import { registerHandler } from "./registry";

export interface ScalevWorkerConfig {
  readClientFor: (connectionId: string) => Promise<ScalevReadClient>;
  now: () => Date;
}

async function defaultReadClientFor(connectionId: string): Promise<ScalevReadClient> {
  const c = await maybeOne<{ id: string; mode: "simulation" | "live"; secret_ref: string | null; capabilities: Record<string, unknown> }>(
    getPool(), "select id::text, mode, secret_ref, capabilities from connections where id = $1 and provider = 'scalev'", [connectionId]);
  if (!c) throw new Error("Koneksi Scalev tidak ditemukan.");
  return createReadClientForConnection(c, getEnv());
}

let cfg: ScalevWorkerConfig = { readClientFor: defaultReadClientFor, now: () => new Date() };

/** Untuk uji: ganti klien baca dan jam. */
export function configureScalevWorker(next: Partial<ScalevWorkerConfig>): void {
  cfg = { ...cfg, ...next };
}

const payloadOf = <T extends object>(job: JobRow): T => (job.payload ?? {}) as T;

export function registerScalevHandlers(): void {
  registerHandler("inbox", "event.apply", async (job) => {
    const { eventId } = payloadOf<{ eventId?: string }>(job);
    if (!eventId) throw new Error("Pekerjaan event.apply tanpa eventId.");
    const deps: ApplyDeps = { now: cfg.now, readClientFor: cfg.readClientFor };
    await applyInboxEvent(getPool(), eventId, deps);
  });

  registerHandler("reconcile", "orders.sync", async (job) => {
    const p = payloadOf<{ connectionId?: string; kind?: SyncKind; from?: string | null; to?: string | null }>(job);
    if (!p.connectionId) throw new Error("Pekerjaan orders.sync tanpa connectionId.");
    const client = await cfg.readClientFor(p.connectionId);
    const r = await runScalevReconcile(getPool(), client, {
      connectionId: p.connectionId, kind: p.kind ?? "reconcile", from: p.from ? new Date(p.from) : null, to: p.to ? new Date(p.to) : null, now: cfg.now,
    });
    if (r.status === "failed") throw new Error("Rekonsiliasi gagal; lihat sync_runs.");
  });

  registerHandler("reconcile", "order.verify", async (job) => {
    const { externalId } = payloadOf<{ externalId?: string }>(job);
    if (!externalId || !job.store_id) throw new Error("Pekerjaan order.verify tidak lengkap.");
    const pool = getPool();
    const conn = await maybeOne<{ id: string }>(
      pool, "select id::text from connections where store_id = $1 and provider = 'scalev' order by (mode = 'live') desc, enabled desc, created_at limit 1", [job.store_id]);
    if (!conn) throw new Error("Koneksi Scalev toko tidak ditemukan.");
    const snap = await (await cfg.readClientFor(conn.id)).getOrder(externalId);
    if (!snap) throw new DetailUnavailableError();
    await withTx((tx) => applySnapshot(tx, { storeUuid: job.store_id!, snapshot: snap, eventTime: snap.updatedAt ?? cfg.now(), origin: "reconcile", eventId: null }), pool);
  });

  registerHandler("reconcile", "catalog.sync", async () => {
    const r = await sinkronSemuaToko(getPool(), { env: getEnv(), terapkan: true, kind: "daily", now: cfg.now() });
    for (const h of r.hasil) console.log(`[worker] katalog ${h.toko}: ${h.baru} baru, ${h.berubah} berubah, ${h.hilang} hilang, ${h.tidak_cocok} tidak cocok, ${h.bentrok} bentrok`);
    if (r.galat.length) throw new Error(`Sinkron katalog gagal untuk ${r.galat.map((g) => g.toko).join(", ")}: ${r.galat[0]!.pesan}`);
  });

  registerHandler("reconcile", "pixel.audit", async () => {
    const r = await auditPixelSemuaToko(getPool(), { env: getEnv() });
    if (r.galat.length) throw new Error(`Audit pixel gagal: ${r.galat.join("; ")}`);
  });
  registerHandler("outbox", "order.postpurchase", async (job) => {
    // P6: antrekan satu pesan pascapembelian ke pengendali kirim (transport tiruan). Dikirim oleh worker WooWa setelah
    // pemeriksaan terakhir; pembayaran yang belum terbukti ditahan. Kunci `postpurchase:<orderId>` menjamin satu pesan per order.
    const { orderId } = payloadOf<{ orderId?: string }>(job);
    if (!orderId || !job.store_id) throw new Error("Pekerjaan order.postpurchase tidak lengkap.");
    await withTx((tx) => enqueuePostpurchase(tx, job.store_id!, orderId, cfg.now()), getPool());
  });
}

/** Satu sinkron katalog per hari (03.00 WIB), hanya bila konektor live menyala. Demo/test tidak menulis katalog contoh sendiri. */
export async function scheduleCatalogJob(pool: Pool, now: Date, env: Pick<Env, "connectorsEnabled"> = getEnv()): Promise<boolean> {
  if (!env.connectorsEnabled) return false; // selalu false di demo/test
  const day = scheduleSlot(now);
  return (await enqueue(pool, { queue: "reconcile", kind: "catalog.sync", dedupeKey: `catalog:${day.key}`, runAt: day.runAt, maxAttempts: 3 })).created;
}

/** Audit pixel harian (slot 03.00 WIB). Mati di demo/test. */
export async function schedulePixelAuditJob(pool: Pool, now: Date, env: Pick<Env, "connectorsEnabled"> = getEnv()): Promise<boolean> {
  if (!env.connectorsEnabled) return false;
  const day = scheduleSlot(now);
  return (await enqueue(pool, { queue: "reconcile", kind: "pixel.audit", dedupeKey: `pixel:${day.key}`, runAt: day.runAt, maxAttempts: 3 })).created;
}

/** Jendela rekonsiliasi harian: hari ini sampai 3 hari ke belakang (WIB). */
const NIGHTLY_DAYS = 3;

/**
 * Rekonsiliasi order harian (02.30 WIB, jam sepi) untuk tiap koneksi Scalev live yang aktif; webhook bisa hilang.
 * Satu job per koneksi per tanggal WIB (dedupe), jadi aman dipanggil tiap menit. Mati di demo/test.
 */
export async function scheduleScalevReconcileJobs(pool: Pool, now: Date, env: Pick<Env, "connectorsEnabled"> = getEnv()): Promise<number> {
  if (!env.connectorsEnabled) return 0;
  const today = wibDate(now);
  const runAt = new Date(`${today}T02:30:00+07:00`);
  const from = new Date(Date.parse(`${today}T00:00:00+07:00`) - NIGHTLY_DAYS * 86_400_000);
  const conns = await rows<{ id: string; store_id: string }>(
    pool, "select id::text, store_id::text from connections where provider = 'scalev' and mode = 'live' and enabled and store_id is not null and secret_ref is not null");
  let n = 0;
  for (const c of conns) {
    const j = await enqueue(pool, {
      queue: "reconcile", kind: "orders.sync", storeId: c.store_id, dedupeKey: `orders.sync:nightly:${c.id}:${today}`, runAt, maxAttempts: 3,
      payload: { connectionId: c.id, kind: "nightly", from: from.toISOString() },
    });
    if (j.created) n++;
  }
  return n;
}

registerScalevHandlers();
