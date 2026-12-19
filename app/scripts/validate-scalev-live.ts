// Validasi live Scalev (API baca + rekonsiliasi). Pola sama dengan validate-meta-live.ts:
// HANYA manual, tidak diimpor build/worker/tes, tidak ada skrip npm. GET saja (HttpScalevReadClient).
// Menolak jalan kecuali APP_MODE=live dan CONNECTORS_ENABLED=true.
//   DATABASE_URL=<url-live> APP_MODE=live CONNECTORS_ENABLED=true \
//     NG_SCALEV_CONNECTION_ID=<uuid> SCALEV_API_KEY=<kunci> tsx scripts/validate-scalev-live.ts
// Kunci dibaca dari env (SCALEV_API_KEY), bukan berkas/commit.
import { Pool } from "pg";
import { runScalevReconcile } from "../src/server/scalev/reconcile";
import { HttpScalevReadClient } from "../src/server/scalev/read-client";

async function main() {
  const mode = process.env.APP_MODE ?? "";
  const connectors = process.env.CONNECTORS_ENABLED ?? "false";
  const key = process.env.SCALEV_API_KEY ?? "";
  const connectionId = process.env.NG_SCALEV_CONNECTION_ID ?? "";
  const baseUrl = process.env.SCALEV_API_BASE_URL ?? "https://api.scalev.com/v3";
  console.log("== Validasi Scalev Live ==");
  console.log("mode:", mode, "| connectors:", connectors, "| connection:", connectionId ? "ada" : "kosong");
  if (mode !== "live") throw new Error("APP_MODE bukan live — skrip validasi live menolak jalan.");
  if (connectors !== "true") throw new Error("CONNECTORS_ENABLED bukan true — konektor live terkunci.");
  if (!connectionId) throw new Error("NG_SCALEV_CONNECTION_ID kosong.");
  if (!key) throw new Error("SCALEV_API_KEY kosong.");

  const pool = new Pool({ connectionString: process.env.DATABASE_URL!, max: 3 });
  const client = new HttpScalevReadClient({ apiKey: key, baseUrl, enabled: true });
  try {
    const res = await runScalevReconcile(pool, client, { connectionId, kind: "manual", pageSize: 100, maxPages: 1000 });
    const summary = {
      status: res.status,
      pages: res.pages,
      examined: res.examined,
      fetched: res.fetched,
      changed: res.changed,
      created: res.created,
      errors: res.errors.length,
      watermark: res.watermark ? res.watermark.toISOString() : null,
    };
    console.log("ringkasan rekonsiliasi:", JSON.stringify(summary));
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});