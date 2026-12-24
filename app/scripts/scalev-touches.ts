// Isi jejak atribusi (UTM/klik) untuk order Scalev yang sudah ada. Bawaan dry-run; ringkasan tanpa data pelanggan.
//   npm run scalev:touches [-- --kering] [--terapkan] [--api] [--sejak=YYYY-MM-DD]
// Tanpa --api hanya membaca payload webhook tersimpan. --api membaca ulang order dari Scalev (hanya GET; butuh
// APP_MODE=live dan CONNECTORS_ENABLED=true). Bawaan --sejak: 30 hari terakhir.
import { parseArgs } from "node:util";
import { closePool, getPool } from "../src/server/db/pool";
import { loadEnv } from "../src/server/env";
import { backfillTouches } from "../src/server/scalev/backfill-touches";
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
  const r = await backfillTouches(getPool(), {
    terapkan: values.terapkan,
    sejak,
    klienUntuk: values.api ? (c) => createReadClientForConnection(c, env) : undefined,
  });
  console.log(`${values.terapkan ? "DITERAPKAN" : "DRY-RUN (tidak ada yang ditulis)"} · APP_MODE=${mode} · order sejak ${sejak.toISOString()}`);
  console.log(`  dibaca: ${r.payload_dibaca} payload webhook · ${r.detail_api_dibaca} detail API`);
  console.log(`  order dengan UTM/klik: ${r.order_beratribusi}`);
  console.log(`  jejak: ${r.jejak_baru} baru · ${r.jejak_diperbarui} diperbarui · ${r.jejak_sama} sama`);
  console.log(`  cocok ID iklan: ${r.cocok_id} · cocok nama: ${r.cocok_nama} · ambigu: ${r.ambigu} · order tanpa UTM: ${r.tanpa_utm}`);
  console.log(`  sumber UTM: bidang utm_* (detail) ${r.utm_detail} · query event_source_url ${r.utm_url}`);
  console.log(`  kelas: ${Object.entries(r.kelas).map(([k, n]) => `${k}=${n}`).join(" · ") || "-"}`);
  console.log(`  nama bidang atribusi terlihat (tanpa nilai): ${r.bidang.join(", ") || "tidak ada"}`);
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
