// Sinkron katalog Scalev dari server. Bawaan dry-run (tidak ada yang ditulis).
//   npm run katalog:scalev [-- --toko <kode>] [--terapkan]
//   npm run katalog:scalev -- --sumber=scalev [--toko <kode>]   baca katalog Scalev NYATA dan bandingkan dengan database
//     (semua APP_MODE, tidak menulis; butuh SCALEV_API_KEY token baca, opsional SCALEV_STORE_ID dan SCALEV_API_BASE_URL)
//   npm run katalog:scalev -- --bentuk      periksa akses baca tanpa basis data: jumlah dan bentuk respons (nama kunci dan tipe)
// Tanpa --sumber=scalev, APP_MODE=test hanya bisa dry-run dengan katalog sintetis. Penerapan hanya di APP_MODE=live
// dengan CONNECTORS_ENABLED=true.
// --bentuk membaca SCALEV_API_KEY (dan opsional SCALEV_STORE_ID, SCALEV_API_BASE_URL) dari env.
import { parseArgs } from "node:util";
import { closePool, getPool } from "../src/server/db/pool";
import { loadEnv } from "../src/server/env";
import { ambilKatalog, bentuk } from "../src/server/scalev/catalog";
import { rencanaNyata, sinkronSemuaToko } from "../src/server/scalev/catalog-sync";
import { safeErrorMessage } from "../src/server/scalev/errors";
import { HttpScalevReadClient } from "../src/server/scalev/read-client";
import { lingkungan } from "./aktivasi/jalankan";

/** Klien baca dengan kunci dari env. Flag eksplisit (--bentuk, --sumber=scalev) adalah izinnya; hanya GET. */
function klienNyata(): HttpScalevReadClient {
  const apiKey = process.env.SCALEV_API_KEY;
  if (!apiKey) throw new Error("SCALEV_API_KEY belum ada. Isi token baca Scalev (scope product:list, product:read) di env perintah ini.");
  return new HttpScalevReadClient({ baseUrl: process.env.SCALEV_API_BASE_URL ?? "https://api.scalev.com/v3", apiKey, enabled: true });
}

const contoh: Record<string, unknown> = {};
const simpanBentuk = (apa: string, body: unknown) => void (contoh[apa] ??= bentuk(body));
const cetakBentuk = () => console.log(`Bentuk respons (tanpa nilai):\n${JSON.stringify(contoh, null, 2)}`);
const daftar = (nama: string[]) => nama.slice(0, 20).join("; ") + (nama.length > 20 ? ` (+${nama.length - 20} lagi)` : "");

const cetakGambar = (g: { varian: number; host: string[] } | undefined) =>
  console.log(g ? `    gambar: ${g.varian} varian · host: ${g.host.join(", ")} (yang tampil hanya host di CSP)` : "    gambar: tidak ada di respons katalog");

async function bandingkanNyata(kode: string | null) {
  const { mode } = lingkungan();
  const r = await rencanaNyata(getPool(), klienNyata(), { env: loadEnv(), kode, storeId: process.env.SCALEV_STORE_ID || null, onSample: simpanBentuk });
  console.log(`BACA SAJA · katalog Scalev NYATA · APP_MODE=${mode} · tidak ada yang ditulis`);
  for (const h of r.hasil) {
    console.log(`  ${h.toko} (store_id: ${h.filter_toko ?? "tanpa filter"}): ${h.varian} varian · ${h.baru} akan ditambah · ${h.berubah} akan diubah · ${h.hilang} hilang · ${h.tidak_cocok} tidak cocok · ${h.bentrok} bentrok · ${h.tanpa_harga} tanpa harga · ${h.fisik} fisik`);
    for (const [label, nama] of [["tambah", h.rincian?.baru], ["ubah", h.rincian?.berubah], ["hilang", h.rincian?.hilang]] as const) if (nama?.length) console.log(`    ${label}: ${daftar(nama)}`);
    cetakGambar(h.gambar);
    const { total, cocok } = h.varian_order;
    console.log(total ? `    ID varian di order: ${cocok} dari ${total} ada di katalog` : "    ID varian di order: belum ada order di database, kecocokan belum bisa dibuktikan");
  }
  for (const g of r.galat) console.log(`  ${g.toko}: GAGAL. ${g.pesan}`);
  if (r.galat.length) cetakBentuk();
  if (!r.hasil.length && !r.galat.length) console.log("Tidak ada toko aktif yang cocok.");
  if (r.galat.length || !r.hasil.length) process.exitCode = 1;
}

async function periksaBentuk() {
  if (process.env.APP_MODE !== "live" || process.env.CONNECTORS_ENABLED !== "true") throw new Error("--bentuk butuh APP_MODE=live dan CONNECTORS_ENABLED=true.");
  const client = klienNyata();
  try {
    const v = await ambilKatalog(client, process.env.SCALEV_STORE_ID || null, simpanBentuk, "SCALEV_STORE_ID");
    console.log(`Produk: ${new Set(v.map((x) => x.productId)).size} · varian: ${v.length} · tanpa harga: ${v.filter((x) => x.harga === null).length} · tanpa jenis: ${v.filter((x) => x.jenis === null).length}`);
    console.log(`item_type: ${[...new Set(v.map((x) => x.itemType))].join(", ")}`);
  } finally {
    // Dicetak juga saat pengurai menolak respons: justru bentuk itu yang perlu dilihat.
    cetakBentuk();
  }
}

async function main() {
  const { values } = parseArgs({ options: { terapkan: { type: "boolean", default: false }, toko: { type: "string" }, bentuk: { type: "boolean", default: false }, sumber: { type: "string" } } });
  if (values.bentuk) return periksaBentuk();
  if (values.sumber !== undefined) {
    if (values.sumber !== "scalev") throw new Error("--sumber hanya menerima nilai scalev.");
    if (values.terapkan) throw new Error("--sumber=scalev hanya membaca; jalankan tanpa --terapkan.");
    return bandingkanNyata(values.toko ?? null);
  }
  const { mode } = lingkungan(); // menolak demo dan database yang tidak aman
  const env = loadEnv();
  const r = await sinkronSemuaToko(getPool(), { env, terapkan: values.terapkan }, values.toko ?? null);
  console.log(`${values.terapkan ? "DITERAPKAN" : "DRY-RUN (tidak ada yang ditulis)"} · APP_MODE=${mode}${mode === "live" ? "" : " · katalog SINTETIS, bukan data Scalev"}`);
  for (const h of r.hasil) console.log(`  ${h.toko}: ${h.varian} varian · ${h.baru} baru · ${h.berubah} berubah · ${h.hilang} hilang · ${h.tidak_cocok} tidak cocok · ${h.bentrok} bentrok · ${h.tanpa_harga} tanpa harga · ${h.fisik} fisik`);
  for (const h of r.hasil) cetakGambar(h.gambar);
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
