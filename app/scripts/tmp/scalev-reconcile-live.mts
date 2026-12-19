import { Pool } from "pg";
// Catatan: scripts/tmp/scalev-reconcile-live.mts dipakai alat validasi live saja, tidak bagian deploy.
import { runScalevReconcile } from "../../src/server/scalev/reconcile";
import { HttpScalevReadClient } from "../../src/server/scalev/read-client";

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL! });
  const key = process.env.SCALEV_API_KEY!;
  const client = new HttpScalevReadClient({ apiKey: key, baseUrl: "https://api.scalev.com/v3", enabled: true });
  const res = await runScalevReconcile(pool, client, { connectionId: process.env.CONN_ID!, kind: "manual", pageSize: 100, maxPages: 1000 });
  console.log(JSON.stringify(res, (k, v) => k === "cursor" || k === "watermark" ? undefined : v, 2));
  await pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
