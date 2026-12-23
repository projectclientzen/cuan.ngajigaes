// Worker latar (proses terpisah dari web). Rangka minimal: agen Scalev mengisi handler inbox/outbox/rekonsiliasi.
//   npm run worker
// Hanya berjalan di APP_MODE demo/test terhadap DB uji kecuali live dikonfigurasi lengkap.
import { randomUUID } from "node:crypto";
import { getEnv } from "../src/server/env";
import { closePool, getPool } from "../src/server/db/pool";
import { warnPendingMigrations } from "../src/server/db/migration-status";
import { claim, complete, fail, requeueStale } from "../src/server/db/jobs";
import { safeErrorMessage } from "../src/server/scalev/errors";
import { getHandler, QUEUES, registerHandler, type JobHandler } from "./registry";
import { scheduleCatalogJob, schedulePixelAuditJob, scheduleScalevReconcileJobs } from "./scalev";
import "./woowa";
import { scheduleMetaJobs } from "./meta";
import { scheduleOpsJobs, startHeartbeat } from "./ops";
import { ensureRetentionScheduled, registerLiveRetention } from "./live-retention";

// Retensi change_outbox (live/SSE): handler harian; jadwal pertama dipastikan saat worker mulai, berikutnya dijadwalkan sendiri.
registerLiveRetention(registerHandler);

// API publik tetap: registerHandler/JobHandler/QUEUES diekspor dari sini.
export { registerHandler, QUEUES };
export type { JobHandler };

/**
 * Satu putaran: klaim dan jalankan pekerjaan per antrean. `shouldStop` diperiksa antar pekerjaan; pekerjaan
 * yang sudah diklaim tetapi belum dijalankan dikembalikan ke antrean (percobaan tidak dihitung).
 */
export async function tick(workerId: string, shouldStop: () => boolean = () => false, queues: readonly (typeof QUEUES)[number][] = QUEUES): Promise<number> {
  const pool = getPool();
  let n = 0;
  for (const queue of queues) {
    if (shouldStop()) break;
    await requeueStale(pool, queue);
    const jobs = await claim(pool, queue, workerId, 10);
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i]!;
      if (shouldStop()) {
        const rest = jobs.slice(i).map((j) => j.id);
        await pool.query("update jobs set state = 'queued', locked_by = null, locked_at = null, attempts = greatest(attempts - 1, 0) where id = any($1::bigint[])", [rest]);
        break;
      }
      n++;
      const h = getHandler(job.queue, job.kind);
      try {
        if (!h) throw new Error(`Handler ${job.queue}:${job.kind} belum terdaftar`);
        await h(job);
        await complete(pool, job.id);
      } catch (e) {
        // Pesan galat disimpan di jobs.last_error: harus bebas PII dan rahasia.
        await fail(pool, job.id, safeErrorMessage(e));
      }
    }
  }
  return n;
}

export async function startWorker(pollMs = 1000): Promise<() => Promise<void>> {
  const env = getEnv();
  if (env.mode === "live" && !env.databaseUrl) throw new Error("Worker live butuh DATABASE_URL.");
  const id = `worker-${randomUUID().slice(0, 8)}`;
  let stop = false;
  let lastSchedule = 0;
  let lastOps = 0;
  const stopBeat = startHeartbeat("worker");
  await warnPendingMigrations("worker", getPool());
  await ensureRetentionScheduled().catch((e) => console.error("[worker] jadwal retensi live gagal:", safeErrorMessage(e)));
  const run = async (queues: readonly (typeof QUEUES)[number][]) => {
    const n = await tick(id, () => stop, queues).catch((e) => {
      console.error("[worker] tick gagal:", safeErrorMessage(e));
      return 0;
    });
    if (n === 0) await new Promise((r) => setTimeout(r, pollMs));
  };
  // Antrean reconcile punya putaran sendiri: tarik ulang 90 hari tidak menahan webhook (inbox) dan outbox.
  const slow = (async () => {
    while (!stop) await run(["reconcile"]);
  })();
  const loop = (async () => {
    while (!stop) {
      // Penjadwal Meta: mati bila META_SYNC_ENABLED=false; antre per slot waktu (idempoten).
      if (Date.now() - lastSchedule >= 60_000) {
        lastSchedule = Date.now();
        await scheduleMetaJobs(getPool(), new Date()).catch((e) => console.error("[worker] jadwal Meta gagal:", safeErrorMessage(e)));
      }
      // Tugas operasi berkala (alarm A2, retensi A3): antre per slot, idempoten.
      if (Date.now() - lastOps >= 60_000) {
        lastOps = Date.now();
        await scheduleOpsJobs(getPool(), new Date()).catch((e) => console.error("[worker] jadwal operasi gagal:", safeErrorMessage(e)));
        await scheduleCatalogJob(getPool(), new Date()).catch((e) => console.error("[worker] jadwal katalog gagal:", safeErrorMessage(e)));
        await schedulePixelAuditJob(getPool(), new Date()).catch((e) => console.error("[worker] jadwal audit pixel gagal:", safeErrorMessage(e)));
        await scheduleScalevReconcileJobs(getPool(), new Date()).catch((e) => console.error("[worker] jadwal rekonsiliasi order gagal:", safeErrorMessage(e)));
      }
      await run(QUEUES.filter((q) => q !== "reconcile"));
    }
  })();
  console.log(`[worker] ${id} berjalan (mode ${env.mode}, simulasi=${env.simulation}); tanpa panggilan keluar ke penyedia.`);
  return async () => {
    stop = true;
    stopBeat();
    await Promise.all([loop, slow]);
    await closePool();
  };
}

// Jalankan hanya bila dipanggil langsung (npm run worker), bukan saat diimpor tes.
if (process.argv[1] && /workers[\\/]index\.[tj]s$/.test(process.argv[1])) {
  startWorker().then((shutdown) => {
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => void shutdown().then(() => process.exit(0)));
  }).catch((e) => {
    console.error("[worker] gagal mulai:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
