// Worker latar (proses terpisah dari web). Rangka minimal: agen Scalev mengisi handler inbox/outbox/rekonsiliasi.
//   npm run worker
// Hanya berjalan di APP_MODE demo/test terhadap DB uji kecuali live dikonfigurasi lengkap.
import { randomUUID } from "node:crypto";
import { getEnv } from "../src/server/env";
import { closePool, getPool } from "../src/server/db/pool";
import { claim, complete, fail, requeueStale, type JobRow } from "../src/server/db/jobs";

export type JobHandler = (job: JobRow) => Promise<void>;

/** Daftar handler per `queue:kind`. Modul lain mendaftar lewat registerHandler sebelum startWorker. */
const handlers = new Map<string, JobHandler>();
export function registerHandler(queue: string, kind: string, h: JobHandler): void {
  handlers.set(`${queue}:${kind}`, h);
}

export const QUEUES = ["inbox", "outbox", "reconcile"] as const;

export async function tick(workerId: string): Promise<number> {
  const pool = getPool();
  let n = 0;
  for (const queue of QUEUES) {
    await requeueStale(pool, queue);
    for (const job of await claim(pool, queue, workerId, 10)) {
      n++;
      const h = handlers.get(`${job.queue}:${job.kind}`);
      try {
        if (!h) throw new Error(`Handler ${job.queue}:${job.kind} belum terdaftar`);
        await h(job);
        await complete(pool, job.id);
      } catch (e) {
        await fail(pool, job.id, e instanceof Error ? e.message : String(e));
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
  const loop = (async () => {
    while (!stop) {
      const n = await tick(id).catch((e) => {
        console.error("[worker] tick gagal:", e instanceof Error ? e.message : e);
        return 0;
      });
      if (n === 0) await new Promise((r) => setTimeout(r, pollMs));
    }
  })();
  console.log(`[worker] ${id} berjalan (mode ${env.mode}, simulasi=${env.simulation}); tanpa panggilan keluar ke penyedia.`);
  return async () => {
    stop = true;
    await loop;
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
