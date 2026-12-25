// Isi nomor HP pelanggan (identitas telepon terenkripsi) untuk order Scalev yang sudah ada. Bawaan dry-run; hanya angka.
//   npm run scalev:nomor [-- --kering] [--terapkan] [--api] [--sejak=YYYY-MM-DD]
// Tanpa --api hanya membaca payload webhook tersimpan. --api membaca detail order dari Scalev (hanya GET; butuh
// APP_MODE=live dan CONNECTORS_ENABLED=true). Bawaan --sejak: 30 hari terakhir.
import { parseArgs } from "node:util";
import { closePool, getPool } from "../src/server/db/pool";
import { loadEnv } from "../src/server/env";
import { backfillPhones } from "../src/server/scalev/backfill-phones";
import { safeErrorMessage } from "../src/server/scalev/errors";
import { createReadClientForConnection } from "../src/server/scalev/read-client";
import { lingkungan } from "./aktivasi/jalankan";

async function main() {
  const { values } = parseArgs({ options: { terapkan: { type: "boolean", default: false }, kering: { type: "boolean", default: false }, api: { type: "boolean", default: false }, sejak: { type: "string" } } });
  if (values.terapkan && values.kering) throw new Error("Pilih salah satu: --kering atau --terapkan.");
  if (values.sejak !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(values.sejak)) throw new Error("--sejak harus YYYY-MM-DD.");
  const { mode } = lingkungan();
  const env = loadEnv();
  if (values.api && (mode !== "live" || !env.connectorsEnabled)) throw new Error("--api butuh APP_MODE=live dan CONNECTORS_ENABLED=true.");
  const sejak = values.sejak ? new Date(`${values.sejak}T00:00:00+07:00`) : new Date(Date.now() - 30 * 86_400_000);
  const r = await backfillPhones(getPool(), {
    terapkan: values.terapkan,
    sejak,
    klienUntuk: values.api ? (c) => createReadClientForConnection(c, env) : undefined,
  });
  console.log(`${values.terapkan ? "DITERAPKAN" : "DRY-RUN (tidak ada yang ditulis)"} · APP_MODE=${mode} · order sejak ${sejak.toISOString()}`);
  console.log(`  order dibaca: ${r.order_dibaca} (detail API: ${r.detail_api_dibaca})`);
  console.log(`  nomor valid: ${r.nomor_valid} · tidak valid: ${r.nomor_tidak_valid} · tanpa bidang nomor: ${r.tanpa_bidang}`);
  console.log(`  identitas baru: ${r.identitas_baru} · kontak tanpa nomor: ${r.kontak_tanpa_nomor}`);
  console.log(`  nama bidang nomor terlihat (tanpa nilai): ${r.bidang.join(", ") || "tidak ada"}`);
  if (r.galat.length) {
    console.log(`  galat: ${r.galat.length}; contoh: ${[...new Set(r.galat)].slice(0, 5).join(" | ")}`);
    process.exitCode = 1;
  }
}

main()
  .then(() => closePool())
  .catch(async (e) => {
    console.error(safeErrorMessage(e));
    await closePool().catch(() => undefined);
    process.exit(1);
  });
