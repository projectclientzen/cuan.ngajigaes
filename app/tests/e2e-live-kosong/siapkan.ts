// Menyiapkan database "produksi kosong" seperti di VPS: db:roles (superuser) → migrasi (peran migrate) → aktivasi:impor
// berkas satu pemilik (peran worker) → sandi sementara. Dipanggil webServer playwright.live-kosong.config.ts.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { migrate } from "../../scripts/lib/migrate";
import { setupRoles } from "../../scripts/lib/roles";
import { withDatabase } from "../../src/server/db/url";
import { wibDate } from "../../src/domain/metrics";
import { LOGIN } from "./akun";

const DB = "ngajigaes_kosong";

async function main() {
  const dir = process.env.NG_KOSONG_DIR!;
  const url = (peran: "app" | "worker" | "migrate") => {
    const u = new URL(process.env.DATABASE_URL!);
    u.username = `ngajigaes_${peran}`;
    u.password = process.env[`NG_KOSONG_PW_${peran.toUpperCase()}`]!;
    return u.toString();
  };
  const admin = readFileSync(".pgdata/database-url", "utf8").trim();
  const c = new Client({ connectionString: admin });
  await c.connect();
  await c.query(`drop database if exists ${DB} with (force)`);
  await c.query(`create database ${DB}`);
  await c.end();

  await setupRoles(withDatabase(admin, DB), {
    migrate: process.env.NG_KOSONG_PW_MIGRATE,
    app: process.env.NG_KOSONG_PW_APP,
    worker: process.env.NG_KOSONG_PW_WORKER,
  });
  await migrate(url("migrate"), { log: () => undefined });

  // Bulan target sengaja bulan depan: bulan berjalan belum punya target (keadaan "Atur target").
  const hari = wibDate(new Date());
  const [y, m] = hari.split("-").map(Number) as [number, number];
  const depan = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  const berkas = join(dir, "keputusan.yaml");
  writeFileSync(
    berkas,
    readFileSync("../eksekusi/keputusan/keputusan.satu-owner.contoh.yaml", "utf8")
      .replace(/^contoh: true/m, "contoh: false")
      .replaceAll("pemilik@ganti.example", LOGIN)
      .replace(/^bulan_target: .*$/m, `bulan_target: "${depan}"`)
      .replace(/^hpp_berlaku_sejak: .*$/m, `hpp_berlaku_sejak: "${hari.slice(0, 7)}-01"`),
    { mode: 0o600 },
  );

  const cli = (...args: string[]) =>
    execFileSync("npx", ["tsx", "scripts/aktivasi/cli.ts", ...args], { env: { ...process.env, DATABASE_URL: url("worker") }, encoding: "utf8" });
  cli("impor", "--berkas", berkas, "--terapkan");
  const sandi = cli("atur-sandi", "--login", LOGIN, "--sementara").match(/[a-z2-9]{5}(?:-[a-z2-9]{5}){3}/)![0];
  writeFileSync(join(dir, "sandi"), sandi, { mode: 0o600 });
}

main().catch((e) => {
  console.error("siapkan gagal:", e instanceof Error ? e.message : e);
  process.exit(1);
});
