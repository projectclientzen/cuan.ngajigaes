// Handler retensi change_outbox untuk worker. Didaftarkan dari workers/index.ts (lihat catatan integrasi):
//   import { registerLiveRetention } from "./live-retention"; registerLiveRetention(registerHandler);
// Tanpa import balik ke index.ts agar tidak ada siklus modul.
import type { JobRow } from "../src/server/db/jobs";
import { getPool } from "../src/server/db/pool";
import { purgeOutbox, RETENTION_KIND, RETENTION_QUEUE, scheduleRetention } from "../src/server/live/retention";

type Register = (queue: string, kind: string, h: (job: JobRow) => Promise<void>) => void;

export function registerLiveRetention(register: Register): void {
  register(RETENTION_QUEUE, RETENTION_KIND, async () => {
    const pool = getPool();
    const n = await purgeOutbox(pool);
    console.log(`[worker] retensi outbox: ${n} baris dihapus`);
    await scheduleRetention(pool, new Date(), true); // jadwal harian berikutnya
  });
}

/** Panggil sekali saat worker mulai: memastikan ada pekerjaan hari ini (dedupe per hari). */
export async function ensureRetentionScheduled(): Promise<void> {
  await scheduleRetention(getPool());
}
