// Pekerja pengiriman WooWa (tiruan). Satu pengendali per tujuan memeriksa dan mengirim pesan queued yang jatuh tempo dari semua
// sumber (broadcast, alur P5, pascapembelian), lalu memeriksa pesan yang hasilnya belum diketahui.
//   npm run worker:woowa
// Transport selalu perekam di demo/test (lihat src/server/woowa/index.ts); adaptor nyata hanya di live dengan kedua flag dan kunci.
import { wibDayStart } from "../src/domain/woowa/dispatch";
import { crmNow } from "../src/server/crm/common";
import { warnPendingMigrations } from "../src/server/db/migration-status";
import { closePool, getPool } from "../src/server/db/pool";
import { getEnv } from "../src/server/env";
import { selectTransport } from "../src/server/woowa";
import { NotifapiTransport } from "../src/server/woowa/notifapi";
import { reconcileReport } from "../src/server/woowa/reconcile";
import { depsFor, woowaTick } from "../src/server/woowa/tick";
import { startHeartbeat } from "./ops";
import { registerHandler } from "./registry";

export { woowaTick };

// Pekerjaan penjadwalan broadcast: jatuh tempo pada waktu jadwal, lalu dikirim lewat putaran yang sama.
// Antrean pekerjaan dijalankan worker utama. Bila adaptor nyata terpilih, pekerjaan ini tidak melakukan apa pun di sana: satu
// proses (worker-woowa) yang mengirim, sehingga jeda dan pemutus berlaku utuh dan hanya ia yang butuh jalan keluar (R-79).
registerHandler("outbox", "broadcast.dispatch", async (job) => {
  if (!job.store_id) throw new Error("Pekerjaan broadcast.dispatch tanpa toko.");
  if (selectTransport(getEnv()).real) return;
  await woowaTick(job.store_id, await crmNow(job.store_id));
});

// Pekerjaan lama `woowa.report` dibiarkan selesai tanpa efek; rekap harian dijalankan worker-woowa sendiri (R-79).
registerHandler("outbox", "woowa.report", async () => {});

const reported = new Map<string, number>();
/** Rekonsiliasi harian lewat report_json dan cek sesi, sekali per toko per hari WIB. Hanya dengan adaptor nyata. */
async function dailyReport(storeId: string, now: Date): Promise<void> {
  const { store, transport } = depsFor(storeId, now);
  const day = wibDayStart(now).getTime();
  if (!(transport instanceof NotifapiTransport) || reported.get(storeId) === day) return;
  reported.set(storeId, day);
  if ((await transport.health()) !== "ok") console.error("[woowa-worker] sesi WooWa tidak menjawab; periksa QR di dashboard.");
  await reconcileReport(getPool(), store, transport, now);
}

export async function tickAllStores(): Promise<number> {
  const pool = getPool();
  const stores = await pool.query<{ id: string }>("select id from stores where status = 'active' order by code");
  let n = 0;
  for (const s of stores.rows) {
    const now = await crmNow(s.id, pool);
    const r = await woowaTick(s.id, now);
    await dailyReport(s.id, now);
    n += r.sent + r.unknown + r.checked;
  }
  return n;
}

export async function startWoowaWorker(pollMs = 5000): Promise<() => Promise<void>> {
  const env = getEnv();
  let stop = false;
  const stopBeat = startHeartbeat("woowa");
  await warnPendingMigrations("woowa-worker", getPool());
  const loop = (async () => {
    while (!stop) {
      const n = await tickAllStores().catch((e) => {
        console.error("[woowa-worker] putaran gagal:", e instanceof Error ? e.message : "galat");
        return 0;
      });
      if (n === 0) await new Promise((r) => setTimeout(r, pollMs));
    }
  })();
  console.log(`[woowa-worker] berjalan (mode ${env.mode}); transport ${selectTransport(env).name}.`);
  return async () => {
    stop = true;
    stopBeat();
    await loop;
    await closePool();
  };
}

if (process.argv[1] && /workers[\\/]woowa\.[tj]s$/.test(process.argv[1])) {
  startWoowaWorker().then((shutdown) => {
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => void shutdown().then(() => process.exit(0)));
  }).catch((e) => {
    console.error("[woowa-worker] gagal mulai:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
