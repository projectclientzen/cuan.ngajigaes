// npm run db:migrate [-- --status]
import { Client } from "pg";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { loadMigrations, migrate } from "./lib/migrate";

async function main() {
  // Peran pemilik skema bila dipisah (R-01); lokal dan test cukup DATABASE_URL.
  const url = process.env.MIGRATE_DATABASE_URL?.trim() || resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` dulu.");
  assertSafeDatabaseUrl(url);
  if (process.argv.includes("--status")) {
    const files = loadMigrations();
    const c = new Client({ connectionString: url });
    await c.connect();
    const have = new Set<string>(
      await c.query("select name from schema_migrations").then((r) => r.rows.map((x: { name: string }) => x.name), () => []),
    );
    await c.end();
    for (const f of files) console.log(`${have.has(f.name) ? "[x]" : "[ ]"} ${f.name}`);
    return;
  }
  console.log(`Migrasi ke ${redactUrl(url)}`);
  const r = await migrate(url, { log: (m) => console.log("  " + m) });
  console.log(`Selesai: ${r.applied.length} diterapkan, ${r.skipped.length} sudah ada.`);
}

main().catch((e) => {
  console.error("GAGAL:", e instanceof Error ? e.message : e);
  process.exit(1);
});
