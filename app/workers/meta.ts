// Handler dan penjadwal pekerjaan Meta Ads (baca saja). Didaftarkan saat modul diimpor oleh workers/index.ts.
//   reconcile:meta.daily     hari berjalan akun, tiap META_SYNC_INTERVAL_MINUTES (usulan 30)
//   reconcile:meta.nightly   cek ulang 7 hari tutup terakhir tiap malam
//   reconcile:meta.backfill  histori awal (META_BACKFILL_DAYS) bila belum pernah terbit
//   reconcile:meta.period    reach/frequency per tingkat untuk 7 hari tutup
// Tanpa panggilan keluar: klien dipilih per koneksi (simulasi = sumber sintetis; live terkunci, menunggu validasi Hermes).
// Hasil gagal/parsial dicatat di jendela sinkron dan TIDAK membuat pekerjaan diulang (akses ditolak tidak boleh loop);
// penjadwal melewati akun berstatus access_error sampai divalidasi ulang.
import type { Pool } from "pg";
import { addDays, localDate } from "../src/domain/meta";
import type { JobRow } from "../src/server/db/jobs";
import { enqueue } from "../src/server/db/jobs";
import { getPool } from "../src/server/db/pool";
import { maybeOne, rows } from "../src/server/db/tx";
import { getEnv } from "../src/server/env";
import { loadMetaConfig, type MetaConfig } from "../src/server/meta/config";
import { createMetaClientForConnection } from "../src/server/meta/http-client";
import { simulationMetaSource, type MetaLevel, type MetaReadClient } from "../src/server/meta/source";
import { runDailySync, runPeriodSync, type DailyKind } from "../src/server/meta/sync";
import { registerHandler } from "./registry";

export interface MetaWorkerConfig {
  clientFor: (connectionId: string) => Promise<MetaReadClient>;
  now: () => Date;
  config: MetaConfig;
  sleep?: (ms: number) => Promise<void>;
}

async function defaultClientFor(connectionId: string): Promise<MetaReadClient> {
  const c = await maybeOne<{ id: string; mode: "simulation" | "live"; secret_ref: string | null; capabilities: Record<string, unknown> }>(
    getPool(), "select id::text, mode, secret_ref, capabilities from connections where id = $1 and provider = 'meta'", [connectionId]);
  if (!c) throw new Error("Koneksi Meta tidak ditemukan.");
  return createMetaClientForConnection(c, getEnv(), simulationMetaSource);
}

let cfg: MetaWorkerConfig = { clientFor: defaultClientFor, now: () => new Date(), config: loadMetaConfig() };

/** Untuk uji: ganti klien, jam dan konfigurasi. */
export function configureMetaWorker(next: Partial<MetaWorkerConfig>): void {
  cfg = { ...cfg, ...next };
}

const payloadOf = <T extends object>(job: JobRow): T => (job.payload ?? {}) as T;

async function accountConnection(pool: Pool, accountId: string): Promise<string> {
  const a = await maybeOne<{ connection_id: string }>(pool, "select connection_id::text from ad_accounts where id = $1", [accountId]);
  if (!a) throw new Error("Akun iklan tidak ditemukan.");
  return a.connection_id;
}

export function registerMetaHandlers(): void {
  const daily = (kind: DailyKind) => async (job: JobRow) => {
    const { accountId } = payloadOf<{ accountId?: string }>(job);
    if (!accountId) throw new Error("Pekerjaan Meta tanpa accountId.");
    const pool = getPool();
    const client = await cfg.clientFor(await accountConnection(pool, accountId));
    await runDailySync(pool, { client, now: cfg.now, config: cfg.config, sleep: cfg.sleep }, { accountId, kind });
  };
  registerHandler("reconcile", "meta.daily", daily("daily"));
  registerHandler("reconcile", "meta.nightly", daily("nightly"));
  registerHandler("reconcile", "meta.backfill", daily("backfill"));
  registerHandler("reconcile", "meta.period", async (job) => {
    const { accountId, level, since, until } = payloadOf<{ accountId?: string; level?: MetaLevel; since?: string; until?: string }>(job);
    if (!accountId || !level || !since || !until) throw new Error("Pekerjaan meta.period tidak lengkap.");
    const pool = getPool();
    const client = await cfg.clientFor(await accountConnection(pool, accountId));
    await runPeriodSync(pool, { client, now: cfg.now, config: cfg.config, sleep: cfg.sleep }, { accountId, level, since, until });
  });
}

export interface ScheduleOptions {
  /** Abaikan META_SYNC_ENABLED dan pemeriksaan sumber sintetis (uji). */
  force?: boolean;
}

/**
 * Antre pekerjaan yang jatuh tempo. Idempoten: kunci dedupe per slot waktu, jadi dipanggil berkali-kali aman.
 * Mati bila META_SYNC_ENABLED=false (bawaan). Akun access_error dilewati sampai divalidasi ulang.
 */
export async function scheduleMetaJobs(pool: Pool, now: Date, config: MetaConfig = cfg.config, opts: ScheduleOptions = {}): Promise<number> {
  if (!config.syncEnabled && !opts.force) return 0;
  const accs = await rows<{ id: string; account_ext: string; tz: string; mode: "simulation" | "live"; store_id: string | null; published: boolean }>(
    pool,
    `select a.id::text, a.account_ext, a.timezone_name as tz, c.mode, c.store_id::text,
            exists (select 1 from ad_sync_windows w where w.account_id = a.id and w.report_kind = 'daily' and w.status = 'published') as published
       from ad_accounts a join connections c on c.id = a.connection_id
      where a.enabled and a.status in ('ok', 'pending_validation')`,
  );
  let n = 0;
  const add = async (a: { id: string; store_id: string | null }, kind: string, key: string, payload: object) => {
    const r = await enqueue(pool, { queue: "reconcile", kind, storeId: a.store_id, payload: { accountId: a.id, ...payload }, dedupeKey: key, maxAttempts: 3 });
    if (r.created) n++;
  };
  for (const a of accs) {
    if (!opts.force && a.mode === "simulation" && !simulationMetaSource().knows(a.account_ext)) continue;
    const today = localDate(a.tz, now);
    const localHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: a.tz, hour: "2-digit", hourCycle: "h23" }).format(now));
    if (!a.published) await add(a, "meta.backfill", `meta.backfill:${a.id}:${today}`, {});
    await add(a, "meta.daily", `meta.daily:${a.id}:${Math.floor(now.getTime() / (config.intervalMinutes * 60_000))}`, {});
    if (localHour >= 1) {
      await add(a, "meta.nightly", `meta.nightly:${a.id}:${today}`, {});
      const since = addDays(today, -config.recheckDays);
      const until = addDays(today, -1);
      for (const level of ["ad", "adset", "campaign", "account"] as const) {
        await add(a, "meta.period", `meta.period:${a.id}:${level}:${today}`, { level, since, until });
      }
    }
  }
  return n;
}

registerMetaHandlers();
