// Pekerja CRM: menemukan pemicu baru dan memproses token alur yang jatuh tempo, per toko.
//   npm run worker:crm
// Tanpa panggilan keluar: efek pesan hanya dicatat di flow_history (transport WooWa baru ada di P6).
import { crmNow } from "../src/server/crm/common";
import { runTick } from "../src/server/crm/runtime";
import { warnPendingMigrations } from "../src/server/db/migration-status";
import { closePool, getPool } from "../src/server/db/pool";
import { getEnv } from "../src/server/env";
import { startHeartbeat } from "./ops";

export async function tickAllStores(): Promise<number> {
  const pool = getPool();
  const stores = await pool.query<{ id: string }>("select id from stores where status = 'active' order by code");
  let n = 0;
  for (const s of stores.rows) {
    const st = await runTick(pool, s.id, await crmNow(s.id, pool));
    n += st.started + st.processed + st.dealsWon;
  }
  return n;
}

export async function startCrmWorker(pollMs = 5000): Promise<() => Promise<void>> {
  const env = getEnv();
  let stop = false;
  const stopBeat = startHeartbeat("crm");
  await warnPendingMigrations("crm-worker", getPool());
  const loop = (async () => {
    while (!stop) {
      const n = await tickAllStores().catch((e) => {
        console.error("[crm-worker] putaran gagal:", e instanceof Error ? e.message : "galat");
        return 0;
      });
      if (n === 0) await new Promise((r) => setTimeout(r, pollMs));
    }
  })();
  console.log(`[crm-worker] berjalan (mode ${env.mode}); tanpa panggilan keluar.`);
  return async () => {
    stop = true;
    stopBeat();
    await loop;
    await closePool();
  };
}

if (process.argv[1] && /workers[\\/]crm\.[tj]s$/.test(process.argv[1])) {
  startCrmWorker().then((shutdown) => {
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => void shutdown().then(() => process.exit(0)));
  }).catch((e) => {
    console.error("[crm-worker] gagal mulai:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
