// npm run db:seed:test — idempoten. Sandi uji acak, ditulis ke .pgdata/seed-credentials.json (diabaikan git).
// NG_SEED_PASSWORD=<sandi> memakai sandi yang sama untuk semua akun (tidak ditulis ke berkas).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { assertSafeDatabaseUrl, redactUrl, resolveDatabaseUrl } from "../src/server/db/url";
import { SEED_USERS, seedTestData } from "./lib/seed";

async function main() {
  if (process.env.APP_MODE === "live") throw new Error("Seed uji tidak boleh dijalankan pada APP_MODE=live.");
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` dulu.");
  assertSafeDatabaseUrl(url);

  const file = resolve(process.cwd(), ".pgdata/seed-credentials.json");
  let passwords: Record<string, string> = {};
  const shared = process.env.NG_SEED_PASSWORD;
  if (shared) {
    for (const u of SEED_USERS) passwords[u.login] = shared;
  } else {
    if (existsSync(file)) passwords = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    let changed = false;
    for (const u of SEED_USERS) {
      if (!passwords[u.login]) {
        passwords[u.login] = randomBytes(12).toString("base64url");
        changed = true;
      }
    }
    if (changed || !existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(passwords, null, 2) + "\n", { mode: 0o600 });
    }
  }

  console.log(`Seed ke ${redactUrl(url)}`);
  const s = await seedTestData(url, passwords);
  console.log(`Selesai: ${s.stores} toko, ${s.users} pengguna, order ${JSON.stringify(s.orders)}.`);
  console.log(shared ? "Sandi: dari NG_SEED_PASSWORD." : "Sandi uji: .pgdata/seed-credentials.json (tidak masuk git).");
}

main().catch((e) => {
  console.error("GAGAL:", e instanceof Error ? e.message : e);
  process.exit(1);
});
