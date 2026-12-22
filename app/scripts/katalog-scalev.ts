// Sinkron katalog Scalev dari server. Bawaan dry-run (tidak ada yang ditulis).
//   npm run katalog:scalev [-- --toko <kode>] [--terapkan]
//   npm run katalog:scalev -- --bentuk      periksa akses baca tanpa basis data: jumlah dan bentuk respons (nama kunci dan tipe)
// APP_MODE=test hanya bisa dry-run (katalog sintetis). Akun nyata hanya di APP_MODE=live dengan CONNECTORS_ENABLED=true.
// --bentuk membaca SCALEV_API_KEY (dan opsional SCALEV_STORE_ID, SCALEV_API_BASE_URL) dari env.
import { parseArgs } from "node:util";
import { closePool, getPool } from "../src/server/db/pool";
import { loadEnv } from "../src/server/env";
import { ambilKatalog, bentuk } from "../src/server/scalev/catalog";
import { sinkronSemuaToko } from "../src/server/scalev/catalog-sync";
import { safeErrorMessage } from "../src/server/scalev/errors";
import { HttpScalevReadClient } from "../src/server/scalev/read-client";
import { lingkungan } from "./aktivasi/jalankan";

async function periksaBentuk() {
  if (process.env.APP_MODE !== "live" || process.env.CONNECTORS_ENABLED !== "true") throw new Error("--bentuk butuh APP_MODE=live dan CONNECTORS_ENABLED=true.");
  const client = new HttpScalevReadClient({ baseUrl: process.env.SCALEV_API_BASE_URL ?? "https://api.scalev.com/v3", apiKey: process.env.SCALEV_API_KEY ?? "", enabled: true });
  const contoh: Record<string, unknown> = {};
  const simpan = (apa: string, body: unknown) => void (contoh[apa] ??= bentuk(body));
  try {
    const v = await ambilKatalog(client, process.env.SCALEV_STORE_ID || null, simpan);
    console.log(`Produk: ${new Set(v.map((x) => x.productId)).size} · varian: ${v.length} · tanpa harga: ${v.filter((x) => x.harga === null).length} · tanpa jenis: ${v.filter((x) => x.jenis === null).length}`);
    console.log(`item_type: ${[...new Set(v.map((x) => x.itemType))].join(", ")}`);
  } finally {
    // Dicetak juga saat pengurai menolak respons: justru bentuk itu yang perlu dilihat.
    console.log(`Bentuk respons (tanpa nilai):\n${JSON.stringify(contoh, null, 2)}`);
  }
}

async function main() {
  const { values } = parseArgs({ options: { terapkan: { type: "boolean", default: false }, toko: { type: "string" }, bentuk: { type: "boolean", default: false } } });
  if (values.bentuk) return periksaBentuk();
  const { mode } = lingkungan(); // menolak demo dan database yang tidak aman
  const env = loadEnv();
  const r = await sinkronSemuaToko(getPool(), { env, terapkan: values.terapkan }, values.toko ?? null);
  console.log(`${values.terapkan ? "DITERAPKAN" : "DRY-RUN (tidak ada yang ditulis)"} · APP_MODE=${mode}${mode === "live" ? "" : " · katalog SINTETIS"}`);
  for (const h of r.hasil) console.log(`  ${h.toko}: ${h.varian} varian · ${h.baru} baru · ${h.berubah} berubah · ${h.hilang} hilang · ${h.tidak_cocok} tidak cocok · ${h.bentrok} bentrok · ${h.tanpa_harga} tanpa harga · ${h.fisik} fisik`);
  for (const g of r.galat) console.log(`  ${g.toko}: GAGAL, tidak ada yang diubah. ${g.pesan}`);
  if (!r.hasil.length && !r.galat.length) console.log("Tidak ada toko yang cocok (live: butuh koneksi Scalev live).");
  if (r.galat.length || !r.hasil.length) process.exitCode = 1;
}

main()
  .then(() => closePool())
  .catch(async (e) => {
    console.error(safeErrorMessage(e));
    await closePool().catch(() => undefined);
    process.exit(1);
  });
