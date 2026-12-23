// npm run db:roles — dijalankan superuser sebelum `db:migrate` (compose: service `roles`) dan sesudah pemulihan backup.
//   ADMIN_DATABASE_URL (superuser, database aplikasi); NG_MIGRATE_DB_PASSWORD, NG_APP_DB_PASSWORD, NG_WORKER_DB_PASSWORD
//   (yang kosong tidak diubah). Tidak pernah mencetak sandi.
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { ROLES, setupRoles, type RolePasswords } from "./lib/roles";

async function main() {
  const url = process.env.ADMIN_DATABASE_URL?.trim() || resolveDatabaseUrl();
  if (!url) throw new Error("ADMIN_DATABASE_URL belum diatur.");
  assertSafeDatabaseUrl(url);
  const passwords: RolePasswords = {
    migrate: process.env.NG_MIGRATE_DB_PASSWORD?.trim(),
    app: process.env.NG_APP_DB_PASSWORD?.trim(),
    worker: process.env.NG_WORKER_DB_PASSWORD?.trim(),
  };
  for (const [kind, pw] of Object.entries(passwords)) {
    if (pw && (pw.length < 24 || pw.includes("GANTI"))) throw new Error(`Sandi peran ${kind} harus acak, minimal 24 karakter (openssl rand -hex 32).`);
  }
  await setupRoles(url, passwords);
  const diubah = (Object.keys(ROLES) as (keyof typeof ROLES)[]).filter((k) => passwords[k]).map((k) => ROLES[k]);
  console.log(`Peran siap di ${redactUrl(url)}. Sandi dipasang: ${diubah.join(", ") || "tidak ada"}.`);
}

main().catch((e) => {
  console.error("GAGAL:", e instanceof Error ? e.message : e);
  process.exit(1);
});
