// Tugas operasi berkala di worker utama (Fase A2 dan A3): evaluasi alarm dan pembersihan retensi. Didaftarkan saat modul
// diimpor oleh workers/index.ts. Penjadwal mengantre satu job per slot waktu (idempoten per kunci), jadi banyak proses
// worker tidak menggandakan pekerjaan. Detak proses (ops_heartbeats) dicatat di sini juga.
//   outbox:ops.alerts      evaluasi ops:check, kirim alarm lewat kanal terpilih (perekam di demo/test)
//   outbox:ops.retention   pembersih retensi data pribadi harian (03.00 WIB), juga mendaftarkan `live-retention` (change_outbox)
import type { Pool } from "pg";
import { alertConfigSchema, PROPOSED_ALERT_CONFIG } from "../src/domain/alerts";
import { scheduleSlot } from "../src/domain/retention";
import { enqueue } from "../src/server/db/jobs";
import { getPool } from "../src/server/db/pool";
import { getEnv } from "../src/server/env";
import { runPgAlertCycle } from "../src/server/alerts/service";
import { RETENTION_JOB, runPgRetention } from "../src/server/privacy/retention";
import { pgSettings, recordBeat } from "../src/server/ops/settings";
import { safeErrorMessage } from "../src/server/scalev/errors";
import { registerHandler } from "./registry";

export const OPS_QUEUE = "outbox";
export const ALERT_KIND = "ops.alerts";
export const RETENTION_KIND = RETENTION_JOB.kind;

registerHandler(OPS_QUEUE, ALERT_KIND, async () => {
  const r = await runPgAlertCycle(getPool());
  if (r && r.actions.length > 0) console.log(`[worker] alarm: ${r.actions.map((a) => `${a.kind}:${a.key}:${a.delivery}`).join(", ")}`);
});

registerHandler(OPS_QUEUE, RETENTION_KIND, async () => {
  const r = await runPgRetention(getPool(), { dryRun: false });
  if (r) console.log(`[worker] retensi data: ${r.results.filter((x) => x.count > 0).map((x) => `${x.kind}=${x.count}`).join(", ") || "tidak ada yang terkena"}`);
});

/** Antrekan tugas berkala untuk slot waktu ini. Dipanggil tiap menit oleh worker utama. */
export async function scheduleOpsJobs(pool: Pool, now: Date): Promise<void> {
  const cfg = (await pgSettings(pool).get("alerts.config", alertConfigSchema, PROPOSED_ALERT_CONFIG)).value;
  const every = cfg.eval_every_minutes * 60_000;
  const slot = Math.floor(now.getTime() / every);
  await enqueue(pool, { queue: OPS_QUEUE, kind: ALERT_KIND, dedupeKey: `ops-alerts:${slot}`, runAt: new Date(slot * every), maxAttempts: 2 });
  // Retensi: satu job per hari UTC pada 20.00 UTC (03.00 WIB). Dedupe per hari mencegah ganda antar proses worker.
  const day = scheduleSlot(now);
  await enqueue(pool, { queue: OPS_QUEUE, kind: RETENTION_KIND, dedupeKey: `ops-retention:${day.key}`, runAt: day.runAt, maxAttempts: 3 });
}

/** Detak tiap 30 detik. Mengembalikan fungsi penghenti. Kegagalan mencatat detak tidak boleh mematikan worker. */
export function startHeartbeat(worker: "worker" | "crm" | "woowa", pollMs = 30_000): () => void {
  const beat = () => {
    recordBeat(getPool(), worker, { mode: getEnv().mode, pid: process.pid }).catch((e) => console.error(`[${worker}] detak gagal:`, safeErrorMessage(e)));
  };
  beat();
  const t = setInterval(beat, pollMs);
  t.unref();
  return () => clearInterval(t);
}
