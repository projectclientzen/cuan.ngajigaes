// npm run fase0:samarkan -- --masuk fase0-mentah/scalev --keluar fase0-samar/scalev --sumber scalev
// Menyamarkan sampel payload (nama, telepon, email, alamat, token, tanda tangan, teks bebas) secara deterministik.
// TIDAK memanggil jaringan, tidak mencetak nilai asli. Keluaran selalu pembungkus { _meta, body }.
// Kode keluar: 0 bersih, 1 ada sisa data pribadi (keluaran tidak boleh dibagikan), 2 galat masukan.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { bacaSampel, daftarBerkas, InputError, jenisSampel, type Meta, type Sumber } from "./lib/format";
import { ambilGaram } from "./lib/garam";
import { jumlahDisamarkan, periksaSisa, samarkan } from "./lib/samarkan";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}

function main(): number {
  const masuk = arg("masuk");
  const keluar = arg("keluar");
  const sumber = arg("sumber") as Sumber | undefined;
  if (!masuk || !keluar || (sumber !== "scalev" && sumber !== "woowa")) {
    console.error("Pemakaian: npm run fase0:samarkan -- --masuk <folder|berkas> --keluar <folder> --sumber scalev|woowa [--salt <teks>]");
    return 2;
  }
  const { akar, berkas } = daftarBerkas(masuk);
  if (!berkas.length) throw new InputError("Tidak ada berkas .json di masukan.");
  if (resolve(keluar) === akar) throw new InputError("Folder keluaran tidak boleh sama dengan masukan.");
  const { salt, asal } = ambilGaram(arg("salt"));
  console.log(`Garam: ${asal} (jangan dibagikan)`);
  let sisa = 0;
  let total = 0;
  for (const f of berkas) {
    const s = bacaSampel(akar, f);
    const jenis = jenisSampel(sumber, s);
    // meta ikut disamarkan (mis. header tanda tangan), tetapi bidang penanda dibiarkan
    const { out: bodyOut, hitung, asli, hasil, peringatan } = samarkan(s.body, { salt, jenis });
    const metaSamar = samarkan(s.meta.headers ?? {}, { salt, jenis });
    const meta: Meta = {
      ...s.meta,
      sumber: s.meta.sumber ?? sumber,
      jenis: s.meta.jenis ?? jenis ?? undefined,
      dimasamarkan: true,
      ...(s.meta.headers ? { headers: metaSamar.out as Record<string, string> } : {}),
    };
    const keluaranDoc = { _meta: meta, body: bodyOut };
    const temuan = [
      ...periksaSisa(bodyOut, { asli, hasil }),
      ...periksaSisa(meta.headers ?? {}, { asli: metaSamar.asli, hasil: metaSamar.hasil }),
    ];
    const tujuan = join(resolve(keluar), s.berkas);
    mkdirSync(dirname(tujuan), { recursive: true });
    const n = jumlahDisamarkan(hitung) + jumlahDisamarkan(metaSamar.hitung);
    total += n;
    const ringkas = Object.entries(hitung).filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`).join(" ") || "tidak ada yang disamarkan";
    if (temuan.length) {
      sisa += temuan.length;
      console.log(`GAGAL  ${s.berkas}: ${temuan.length} sisa data pribadi, berkas TIDAK ditulis`);
      for (const t of temuan) console.log(`         - ${t}`);
      continue;
    }
    writeFileSync(tujuan, JSON.stringify(keluaranDoc, null, 2) + "\n");
    console.log(`OK     ${s.berkas}: ${ringkas}`);
    for (const w of peringatan) console.log(`  PERIKSA ${w}`);
  }
  console.log(`\n${berkas.length} berkas, ${total} nilai disamarkan, ${sisa} sisa.`);
  if (sisa) {
    console.log("Ada sisa data pribadi. Jangan bagikan hasilnya. Tambahkan aturan atau samarkan manual, lalu jalankan ulang.");
    return 1;
  }
  console.log("Bersih menurut pemeriksaan otomatis. Tetap baca sekilas hasilnya sebelum dibagikan (lihat PERIKSA di atas bila ada).");
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 2;
}
