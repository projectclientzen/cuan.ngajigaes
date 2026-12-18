// npm run db:seed:woowa — telepon sintetis untuk uji WooWa/CRM di APP_MODE=test, di atas `npm run db:seed:test`. Idempoten.
// Tidak ada pesan keluar dan tidak ada koneksi eksternal; nomor memakai rentang sintetis 0812 0000 01xx.
import { Pool } from "pg";
import { closePool } from "../src/server/db/pool";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { seedPhones } from "./lib/seed-phones";

async function main() {
  if (process.env.APP_MODE === "live") throw new Error("Seed telepon tidak boleh dijalankan pada APP_MODE=live.");
  process.env.APP_MODE = process.env.APP_MODE ?? "test";
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` dulu.");
  assertSafeDatabaseUrl(url);
  process.env.DATABASE_URL = url;
  const pool = new Pool({ connectionString: url, max: 2 });
  try {
    console.log(`Seed telepon ke ${redactUrl(url)}`);
    const r = await seedPhones(pool);
    console.log(`Selesai: ${r.created} nomor dibuat, ${r.existing} sudah ada. ${Object.entries(r.byScenario).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  } finally {
    await pool.end();
    await closePool();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
