// npm run fase0:cocokkan -- --sumber scalev --masuk tests/fixtures/fase0/scalev [--json] [--ketat]
// Memutar sampel (yang sudah disamarkan) melalui adaptor yang ada dan mencetak laporan selisih kontrak.
// TIDAK memanggil jaringan. Kode keluar: 0 tidak ada selisih, 1 ada selisih (atau kriteria belum terbukti bila --ketat), 2 galat masukan.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bacaSampel, daftarBerkas, InputError, type Sumber } from "./lib/format";
import { kodeKeluar, teks } from "./lib/laporan";
import { cocokkanScalev } from "./lib/scalev";
import { cocokkanWoowa } from "./lib/woowa";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function main(): number {
  const sumber = arg("sumber") as Sumber | undefined;
  const masuk = arg("masuk");
  if (!masuk || (sumber !== "scalev" && sumber !== "woowa")) {
    console.error("Pemakaian: npm run fase0:cocokkan -- --sumber scalev|woowa --masuk <folder|berkas> [--json] [--ketat]");
    return 2;
  }
  const { akar, berkas } = daftarBerkas(masuk);
  if (!berkas.length) throw new InputError("Tidak ada berkas .json di masukan.");
  const sampel = berkas.map((f) => bacaSampel(akar, f));
  let laporan;
  if (sumber === "scalev") laporan = cocokkanScalev(sampel);
  else {
    const pm = join(akar, "pemetaan.json");
    let pemetaan: unknown;
    if (existsSync(pm)) {
      try { pemetaan = JSON.parse(readFileSync(pm, "utf8")); } catch { throw new InputError("pemetaan.json bukan JSON valid."); }
    }
    laporan = cocokkanWoowa(sampel, pemetaan);
  }
  const ketat = flag("ketat");
  console.log(flag("json") ? JSON.stringify(laporan, null, 2) : teks(laporan, ketat));
  return kodeKeluar(laporan, ketat);
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 2;
}
